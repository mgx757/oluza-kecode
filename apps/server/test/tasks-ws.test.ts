import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { readActivity } from "../src/activity.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeDir, removeDirs } from "./tmp-helper.js";

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).trim();

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-tasksws-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "seework-tasksws-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@seework.local"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "hi\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  await removeDirs([dataDir, repo]);
});

async function waitFor(cond: () => boolean, what: string, ms = 8000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

async function boot() {
  const adapters: FakeAdapter[] = [];
  const h = await startServer({
    port: 0,
    host: "127.0.0.1",
    checkEngines: async () => [],
    createAdapter: () => {
      const a = new FakeAdapter();
      adapters.push(a);
      return a;
    },
  });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const ask = async <T extends ServerEvent["type"]>(cmd: ClientCommand, t: T) => {
    const n = of(t).length;
    ws.send(JSON.stringify(cmd));
    await waitFor(() => of(t).length > n, t);
    return of(t).at(-1)!;
  };
  return { adapters, ask, of, send: (c: ClientCommand) => ws.send(JSON.stringify(c)) };
}

describe("المهام عبر WebSocket", () => {
  it("تشغيل مهمة: جلسة في نسخة مستقلة بوضع محمي، والعقل والوصف ومعايير القبول في الرسالة، ونهايتها → بانتظار المراجعة", async () => {
    const c = await boot();
    await c.ask({ type: "brain-save", scope: "project", path: repo, docs: [{ id: "r", title: "Rules", content: "use tabs", updatedAt: 0 }] }, "brain");
    const saved = await c.ask({ type: "task-save", path: repo, task: { listId: "default", title: "Fix bug", description: "the login fails", acceptance: "- login works", engine: "claude-code", approvalMode: "protected" } }, "tasks");
    const id = saved.tasks[0].id;
    c.send({ type: "task-run", path: repo, taskId: id });
    await waitFor(() => c.of("session").some((e) => e.session.task?.id === id), "جلسة المهمة");
    const s = c.of("session").find((e) => e.session.task?.id === id)!.session;
    expect(s.approvalMode).toBe("protected");
    expect(s.workspace.mode).toBe("worktree");
    const a = c.adapters.at(-1)!;
    await waitFor(() => a.sent.length > 0, "الرسالة");
    expect(a.sent[0]).toContain("# Task: Fix bug");
    expect(a.sent[0]).toContain("the login fails");
    expect(a.sent[0]).toContain("- login works");
    expect(a.options.brain).toContain("use tabs");
    await waitFor(() => c.of("tasks").at(-1)?.tasks[0].status === "running", "قيد التنفيذ");
    expect(c.of("tasks").at(-1)?.tasks[0].sessionId).toBe(s.id);

    a.host.onTurnDone({ usage: {}, isError: false });
    await waitFor(() => c.of("tasks").at(-1)?.tasks[0].status === "review", "بانتظار المراجعة");
    const r = await c.ask({ type: "task-approve", path: repo, taskId: id }, "tasks");
    expect(r.tasks[0].status).toBe("done");
    expect(readActivity().filter((e) => e.type === "task-status").map((e) => e.type === "task-status" && e.to)).toEqual(["new", "queued", "running", "review", "done"]);
  });

  it("إيقاف جلسة المهمة → توقفت؛ وأمر مرفوض يرجع السبب للطالب", async () => {
    const c = await boot();
    const saved = await c.ask({ type: "task-save", path: repo, task: { listId: "default", title: "T", description: "", engine: "claude-code", approvalMode: "manual" } }, "tasks");
    const id = saved.tasks[0].id;
    expect((await c.ask({ type: "task-approve", path: repo, taskId: id }, "tasks")).error).toMatch(/بانتظار المراجعة/);
    c.send({ type: "task-run", path: repo, taskId: id });
    await waitFor(() => c.of("session").some((e) => e.session.task?.id === id), "جلسة المهمة");
    const s = c.of("session").find((e) => e.session.task?.id === id)!.session;
    expect(s.approvalMode).toBe("manual");
    const a = c.adapters.at(-1)!;
    await waitFor(() => a.sent.length > 0, "الرسالة");
    c.send({ type: "interrupt", sessionId: s.id });
    await new Promise((r) => setTimeout(r, 50));
    a.host.onTurnDone({ usage: {}, isError: false });
    await waitFor(() => c.of("tasks").at(-1)?.tasks[0].status === "stopped", "توقفت");
  });

  it("مجلد مو git: المهمة تفشل بالسبب", async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), "seework-tasksws-plain-"));
    const c = await boot();
    const saved = await c.ask({ type: "task-save", path: plain, task: { listId: "default", title: "T", description: "x", engine: "claude-code", approvalMode: "protected" } }, "tasks");
    c.send({ type: "task-run", path: plain, taskId: saved.tasks[0].id });
    await waitFor(() => c.of("tasks").at(-1)?.tasks[0].status === "failed", "فشلت");
    expect(c.of("tasks").at(-1)?.tasks[0].error).toMatch(/نسخة مستقلة/);
    await removeDir(plain);
  });

  it("وضع الجلسة: الدردشة يدوي افتراضياً، ويتغيّر بأمر set-approval-mode", async () => {
    const c = await boot();
    c.send({ type: "start-session", cwd: repo });
    await waitFor(() => c.of("session").length > 0, "جلسة");
    const s = c.of("session")[0].session;
    expect(s.approvalMode).toBe("manual");
    const next = await c.ask({ type: "set-approval-mode", sessionId: s.id, mode: "protected" }, "session");
    expect(next.session.approvalMode).toBe("protected");
  });
});

describe("«إنشاء خطة» عبر WebSocket", () => {
  const planJson = JSON.stringify({ tasks: [{ title: "A", description: "a", acceptanceCriteria: ["ok"], engine: "codex", dependsOn: [] }, { title: "B", description: "b", acceptanceCriteria: [], dependsOn: [1] }] });

  it("المخطّط قراءة فقط بالعقل، والمسودة ما تنحفظ إلا بالاعتماد، والسجل فيه الإنشاء والاعتماد", async () => {
    const c = await boot();
    await c.ask({ type: "brain-save", scope: "project", path: repo, docs: [{ id: "r", title: "Rules", content: "use tabs", updatedAt: 0 }] }, "brain");
    c.send({ type: "plan-create", path: repo, planId: "p1", goal: "build login", plannerEngine: "claude-code", defaultEngine: "claude-code" });
    await waitFor(() => c.adapters.length === 1 && c.adapters[0].sent.length === 1, "إرسال المخطّط");
    const a = c.adapters[0];
    expect(a.options).toMatchObject({ cwd: repo, readOnly: true });
    expect(a.options.brain).toContain("use tabs");
    expect(c.of("plan").map((e) => e.state)).toEqual(["running"]);
    a.host.onText("```json\n" + planJson + "\n```");
    a.host.onTurnDone({ isError: false });
    await waitFor(() => c.of("plan").some((e) => e.state === "ready"), "الخطة جاهزة");
    const ready = c.of("plan").at(-1)!;
    expect(ready.tasks?.map((t) => [t.title, t.engine, t.dependsOn])).toEqual([
      ["A", "codex", []],
      ["B", "claude-code", ["t1"]],
    ]);
    // ما انحفظ شي، وما انفتحت جلسة
    expect((await c.ask({ type: "tasks-get", path: repo }, "tasks")).tasks).toEqual([]);
    expect(c.of("session")).toEqual([]);
    expect(readActivity().filter((e) => e.type === "plan-created")).toMatchObject([{ planId: "p1", tasks: 2, goal: "build login" }]);

    // تعديل المسودة: B بمحرّك ثاني، ثم الاعتماد في قائمة جديدة
    const edited = ready.tasks!.map((t) => (t.key === "t2" ? { ...t, engine: "codex" as const } : t));
    c.send({ type: "plan-approve", path: repo, planId: "p1", listId: "", newList: "Login", tasks: edited });
    await waitFor(() => c.of("plan").some((e) => e.state === "approved"), "الاعتماد");
    const board = c.of("tasks").at(-1)!;
    expect(board.tasks.map((t) => [t.title, t.status, t.engine])).toEqual([
      ["A", "new", "codex"],
      ["B", "new", "codex"],
    ]);
    expect(board.tasks[1].dependsOn).toEqual([board.tasks[0].id]);
    expect(board.lists.find((l) => l.id === board.tasks[0].listId)?.name).toBe("Login");
    expect(readActivity().filter((e) => e.type === "plan-approved")).toMatchObject([{ planId: "p1", taskIds: board.tasks.map((t) => t.id) }]);
  });

  it("رد مو JSON = invalid مع النص الخام؛ الاعتماد بحلقة يُرفض؛ الترك يُسجّل", async () => {
    const c = await boot();
    c.send({ type: "plan-create", path: repo, planId: "p2", goal: "g", plannerEngine: "claude-code", defaultEngine: "codex" });
    await waitFor(() => c.adapters[0]?.sent.length === 1, "إرسال المخطّط");
    c.adapters[0].host.onText("sorry, no plan");
    c.adapters[0].host.onTurnDone({ isError: false });
    await waitFor(() => c.of("plan").some((e) => e.state === "invalid"), "invalid");
    expect(c.of("plan").at(-1)).toMatchObject({ raw: "sorry, no plan", error: expect.any(String) });

    const cyc = [
      { key: "a", title: "A", description: "", acceptanceCriteria: [], engine: "codex" as const, dependsOn: ["b"] },
      { key: "b", title: "B", description: "", acceptanceCriteria: [], engine: "codex" as const, dependsOn: ["a"] },
    ];
    c.send({ type: "plan-approve", path: repo, planId: "p2", listId: "default", tasks: cyc });
    await waitFor(() => c.of("plan").some((e) => e.state === "approve-failed"), "رفض الاعتماد");
    expect(c.of("plan").at(-1)!.error).toContain("حلقة");

    c.send({ type: "plan-discard", path: repo, planId: "p2", tasks: 2 });
    await waitFor(() => readActivity().some((e) => e.type === "plan-discarded"), "سجل الترك");
    expect(readActivity().filter((e) => e.type === "plan-discarded")).toMatchObject([{ planId: "p2", tasks: 2 }]);
    expect((await c.ask({ type: "tasks-get", path: repo }, "tasks")).tasks).toEqual([]);
  });

  it("إلغاء مخطّط شغّال: cancelled والمحوّل ينقفل", async () => {
    const c = await boot();
    c.send({ type: "plan-create", path: repo, planId: "p3", goal: "g", plannerEngine: "claude-code", defaultEngine: "codex" });
    await waitFor(() => c.adapters[0]?.sent.length === 1, "إرسال المخطّط");
    c.send({ type: "plan-cancel", planId: "p3" });
    await waitFor(() => c.of("plan").some((e) => e.state === "cancelled"), "الإلغاء");
    expect(c.adapters[0].closed).toBe(true);
  });
});
