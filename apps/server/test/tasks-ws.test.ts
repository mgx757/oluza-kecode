import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@kecode/shared";
import { readActivity } from "../src/activity.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-tasksws-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "kecode-tasksws-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@kecode.local"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "hi\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const d of [dataDir, repo]) {
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(d, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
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
    expect(readActivity().filter((e) => e.type === "task-status").map((e) => e.type === "task-status" && e.to)).toEqual(["new", "running", "review", "done"]);
  });

  it("إيقاف جلسة المهمة → فشلت؛ وأمر مرفوض يرجع السبب للطالب", async () => {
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
    await waitFor(() => c.of("tasks").at(-1)?.tasks[0].status === "failed", "فشلت");
  });

  it("مجلد مو git: المهمة تفشل بالسبب", async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), "kecode-tasksws-plain-"));
    const c = await boot();
    const saved = await c.ask({ type: "task-save", path: plain, task: { listId: "default", title: "T", description: "x", engine: "claude-code", approvalMode: "protected" } }, "tasks");
    c.send({ type: "task-run", path: plain, taskId: saved.tasks[0].id });
    await waitFor(() => c.of("tasks").at(-1)?.tasks[0].status === "failed", "فشلت");
    expect(c.of("tasks").at(-1)?.tasks[0].error).toMatch(/نسخة مستقلة/);
    rmSync(plain, { recursive: true, force: true });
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
