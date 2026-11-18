import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { REVIEW_REJECT_REASON, WS_PROTOCOL, WS_TOKEN_PREFIX, sharedFiles, summarizeChecks, type ClientCommand, type ServerEvent, type SessionInfo } from "@kecode/shared";
import { readActivity } from "../src/activity.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeDirs } from "./tmp-helper.js";

// كل اختبار ينشئ نسخاً ولقطات git (بطيئة في ويندوز، وأبطأ مع باقي الاختبارات بالتوازي)
vi.setConfig({ testTimeout: 90_000 });

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-review-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "kecode-review-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@kecode.local"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "hi\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  await removeDirs([dataDir, repo]);
});

async function waitFor(cond: () => boolean, what: string, ms = 10_000) {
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
  const send = (c: ClientCommand) => ws.send(JSON.stringify(c));
  /** جلسة يدوية في نسخة مستقلة */
  const start = async (): Promise<SessionInfo> => {
    const n = of("session").length;
    const known = new Set(of("session").map((e) => e.session.id));
    send({ type: "start-session", cwd: repo, isolation: "worktree" });
    await waitFor(() => of("session").slice(n).some((e) => !known.has(e.session.id)), "جلسة جديدة");
    return of("session").slice(n).find((e) => !known.has(e.session.id))!.session;
  };
  const review = (sessionId: string) => ask({ type: "review-get", sessionId }, "review");
  return { adapters, ask, of, send, start, review };
}

describe("المراجعة: بصمة الـ diff", () => {
  it("الاعتماد يحفظ بصمة الـ diff، وأي تغيير بعده يرجّعها «بانتظار المراجعة» تلقائياً ويُسجّل؛ والقرار على diff قديم يُرفض", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.cwd, "a.txt"), "hello\n");
    const r1 = await c.review(s.id);
    expect(r1.status).toBe("pending");
    expect(r1.files.map((f) => [f.path, f.status])).toEqual([["a.txt", "modified"]]);
    expect(r1.diffHash).toMatch(/^[0-9a-f]{64}$/);

    const ok = await c.ask({ type: "review-decide", sessionId: s.id, decision: "approved", note: "looks good", diffHash: r1.diffHash! }, "review");
    expect(ok.error).toBeUndefined();
    expect(ok.status).toBe("approved");
    expect(ok.decision).toMatchObject({ kind: "approved", note: "looks good", diffHash: r1.diffHash });
    expect(readActivity().filter((e) => e.type === "review-decision")).toMatchObject([{ sessionId: s.id, decision: "approved", note: "looks good", diffHash: r1.diffHash }]);

    // نفس الـ diff: القرار باقٍ
    expect((await c.review(s.id)).status).toBe("approved");

    writeFileSync(path.join(s.cwd, "b.txt"), "new\n");
    const r2 = await c.review(s.id);
    expect(r2.diffHash).not.toBe(r1.diffHash);
    expect(r2.status).toBe("pending");
    expect(r2.decision).toBeUndefined();
    expect(readActivity().filter((e) => e.type === "review-invalidated")).toMatchObject([{ sessionId: s.id, decision: "approved", reviewedHash: r1.diffHash, diffHash: r2.diffHash }]);

    // قرار على البصمة القديمة يُرفض بدون ما ينحفظ
    const stale = await c.ask({ type: "review-decide", sessionId: s.id, decision: "approved", note: "", diffHash: r1.diffHash! }, "review");
    expect(stale.error).toMatch(/الـ diff تغيّر/);
    expect(stale.status).toBe("pending");
  });

  it("«تنزيل patch» يرجّع git diff للنسخة", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.cwd, "a.txt"), "hello\n");
    const p = await c.ask({ type: "review-patch", sessionId: s.id }, "review-patch");
    expect(p.error).toBeUndefined();
    expect(p.fileName).toMatch(/^kecode-[0-9a-f]{8}\.patch$/);
    expect(p.patch).toContain("diff --git a/a.txt b/a.txt");
    expect(p.patch).toContain("+hello");
  });
});

describe("المراجعة: القرار → حالة المهمة", () => {
  async function taskInReview(c: Awaited<ReturnType<typeof boot>>, title: string) {
    const saved = await c.ask({ type: "task-save", path: repo, task: { listId: "default", title, description: "d", engine: "claude-code", approvalMode: "protected" } }, "tasks");
    const id = saved.tasks.find((t) => t.title === title)!.id;
    c.send({ type: "task-run", path: repo, taskId: id });
    await waitFor(() => c.of("session").some((e) => e.session.task?.id === id), "جلسة المهمة");
    const s = c.of("session").find((e) => e.session.task?.id === id)!.session;
    const a = c.adapters.at(-1)!;
    await waitFor(() => a.sent.length > 0, "رسالة المهمة");
    writeFileSync(path.join(s.cwd, `${title}.txt`), "x\n");
    a.host.onTurnDone({ usage: {}, isError: false });
    const status = () => c.of("tasks").at(-1)?.tasks.find((t) => t.id === id)?.status;
    await waitFor(() => status() === "review", "بانتظار المراجعة");
    return { id, s, a, status, task: () => c.of("tasks").at(-1)!.tasks.find((t) => t.id === id)! };
  }

  it("طلب تعديل: الملاحظة تروح لنفس الجلسة والمهمة قيد التنفيذ، ونهاية الدور ترجّعها للمراجعة؛ الملاحظة مطلوبة", async () => {
    const c = await boot();
    const t = await taskInReview(c, "T1");
    const r = await c.review(t.s.id);
    const empty = await c.ask({ type: "review-decide", sessionId: t.s.id, decision: "changes-requested", note: "  ", diffHash: r.diffHash! }, "review");
    expect(empty.error).toMatch(/الملاحظة/);
    expect(t.status()).toBe("review");

    const sentBefore = t.a.sent.length;
    const done = await c.ask({ type: "review-decide", sessionId: t.s.id, decision: "changes-requested", note: "rename the file", diffHash: r.diffHash! }, "review");
    expect(done.error).toBeUndefined();
    await waitFor(() => t.status() === "running", "قيد التنفيذ");
    expect(t.a.sent.length).toBe(sentBefore + 1);
    expect(t.a.sent.at(-1)).toContain("rename the file");
    expect(t.task().sessionId).toBe(t.s.id);
    expect(readActivity().filter((e) => e.type === "review-decision")).toMatchObject([{ decision: "changes-requested", note: "rename the file", taskId: t.id, diffHash: r.diffHash }]);

    t.a.host.onTurnDone({ usage: {}, isError: false });
    await waitFor(() => t.status() === "review", "رجعت للمراجعة");
  });

  it("رفض: المهمة فشلت بسبب «رُفضت في المراجعة» والنسخة باقية؛ اعتماد: مكتملة", async () => {
    const c = await boot();
    const t1 = await taskInReview(c, "R1");
    const r1 = await c.review(t1.s.id);
    await c.ask({ type: "review-decide", sessionId: t1.s.id, decision: "rejected", note: "wrong approach", diffHash: r1.diffHash! }, "review");
    await waitFor(() => t1.status() === "failed", "فشلت");
    expect(t1.task().error).toBe(REVIEW_REJECT_REASON);
    const after = await c.review(t1.s.id);
    expect(after.status).toBe("rejected");
    expect(after.files.length).toBe(1);
    expect(c.of("session").filter((e) => e.session.id === t1.s.id).at(-1)!.session.workspace.state).toBe("active");

    const t2 = await taskInReview(c, "A1");
    const r2 = await c.review(t2.s.id);
    await c.ask({ type: "review-decide", sessionId: t2.s.id, decision: "approved", note: "", diffHash: r2.diffHash! }, "review");
    await waitFor(() => t2.status() === "done", "مكتملة");
    expect(readActivity().filter((e) => e.type === "review-decision").map((e) => e.type === "review-decision" && [e.taskId, e.decision])).toEqual([
      [t1.id, "rejected"],
      [t2.id, "approved"],
    ]);
  });
});

describe("المراجعة: ملف تعدّله أكثر من جلسة", () => {
  it("الجلسات الثانية النشطة في نفس المشروع تجي بملفاتها، والمشترك ينكشف", async () => {
    const c = await boot();
    const s1 = await c.start();
    const s2 = await c.start();
    writeFileSync(path.join(s1.cwd, "a.txt"), "one\n");
    writeFileSync(path.join(s1.cwd, "only1.txt"), "1\n");
    writeFileSync(path.join(s2.cwd, "a.txt"), "two\n");
    const r = await c.review(s1.id);
    expect(r.peers.map((p) => p.sessionId)).toEqual([s2.id]);
    const shared = sharedFiles([{ sessionId: s1.id, engine: s1.engine, files: r.files.map((f) => ({ path: f.path, status: f.status })) }, ...r.peers]);
    expect(Object.keys(shared)).toEqual(["a.txt"]);
    expect(shared["a.txt"].map((x) => x.sessionId)).toEqual([s1.id, s2.id]);
  });
});

describe("المراجعة: الفحوص", () => {
  it("إعداد الفحوص (إلزامي/اختياري) ثم «تشغيل الفحوص» في نسخة الجلسة: رمز الخروج والمدة والمخرجات، والملخص", async () => {
    const c = await boot();
    const bad = await c.ask({ type: "review-checks-save", path: repo, checks: [{ id: "x", command: "", required: true }] }, "review-checks");
    expect(bad.error).toMatch(/الأمر مطلوب/);
    const saved = await c.ask(
      {
        type: "review-checks-save",
        path: repo,
        checks: [
          { id: "ok", command: `node -e "console.log(require('fs').existsSync('a.txt') ? 'in-worktree' : 'elsewhere')"`, required: true },
          { id: "fail", command: `node -e "process.exit(3)"`, required: false },
        ],
      },
      "review-checks",
    );
    expect(saved.error).toBeUndefined();
    expect(saved.checks.map((x) => x.required)).toEqual([true, false]);

    const s = await c.start();
    writeFileSync(path.join(s.cwd, "a.txt"), "changed\n");
    const before = await c.review(s.id);
    expect(summarizeChecks(before.checks, before.runs, before.diffHash).overall).toBe("needs-run");

    c.send({ type: "review-run-checks", sessionId: s.id });
    await waitFor(() => c.of("review").some((e) => e.sessionId === s.id && e.runs.length === 2 && !e.running), "انتهت الفحوص", 60_000);
    const r = c.of("review").filter((e) => e.sessionId === s.id).at(-1)!;
    expect(r.runs.map((x) => [x.checkId, x.exitCode])).toEqual([
      ["ok", 0],
      ["fail", 3],
    ]);
    expect(r.runs[0].output).toContain("in-worktree");
    expect(r.runs[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(r.runs[0].diffHash).toBe(before.diffHash);
    const sum = summarizeChecks(r.checks, r.runs, r.diffHash);
    expect(sum.overall).toBe("passed");
    expect(sum.optional.failed).toBe(1);
    expect(readActivity().filter((e) => e.type === "review-checks")).toMatchObject([{ sessionId: s.id, results: [{ exitCode: 0, required: true }, { exitCode: 3, required: false }] }]);

    // الـ diff تغيّر: النتائج قديمة
    writeFileSync(path.join(s.cwd, "a.txt"), "again\n");
    const later = await c.review(s.id);
    expect(summarizeChecks(later.checks, later.runs, later.diffHash).rows.map((x) => x.state)).toEqual(["stale", "stale"]);
  }, 90_000);

  it("سجل أدوات الجلسة وأوامرها، وأوامر الاختبار معلّمة", async () => {
    const c = await boot();
    const s = await c.start();
    c.send({ type: "prompt", sessionId: s.id, text: "go" });
    const a = c.adapters.at(-1)!;
    await waitFor(() => a.sent.length > 0, "الرسالة");
    a.host.onToolUse("Read", "a.txt");
    const runCmd = async (callId: string, command: string, exitCode: number) => {
      const n = c.of("tool-request").length;
      void a.host.requestApproval({ kind: "tool", tool: "Bash", input: { command }, callId, signal: new AbortController().signal });
      await waitFor(() => c.of("tool-request").length > n, "طلب الأمر");
      await c.ask({ type: "approve", sessionId: s.id, id: c.of("tool-request").at(-1)!.request.id }, "approval-resolved");
      a.host.onToolDone(callId, { exitCode, output: `out ${command}`, durationMs: 50 });
    };
    await runCmd("c1", "pnpm test", 1);
    await runCmd("c2", "ls", 0);
    await waitFor(() => c.of("command-result").length === 2, "نتائج الأوامر");
    const r = await c.review(s.id);
    expect(r.history.map((h) => (h.kind === "tool" ? ["tool", h.tool] : ["command", h.command, h.exitCode, h.test]))).toEqual([
      ["tool", "Read"],
      ["command", "pnpm test", 1, true],
      ["command", "ls", 0, false],
    ]);
  });
});
