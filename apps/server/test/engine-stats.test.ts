import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type EngineStats, type ServerEvent, type SessionInfo } from "@kecode/shared";
import { engineStats, pruneStats } from "../src/engineStats.js";
import { Logger, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const file = () => path.join(dataDir, "engine-stats.jsonl");

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-stats-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "kecode-stats-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "kecode-stats-log-"));
  process.env.KECODE_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const DAY = 86_400_000;

describe("حساب نتائج المحرّكات", () => {
  it("المدة، والمتوسط من الأدوار اللي خلصت، وتجاهل السطور التالفة", () => {
    const now = Date.now();
    const turn = (engine: string, ago: number, outcome: string, ms: number, costUsd?: number) => ({ at: now - ago * DAY, engine, kind: "turn", outcome, ms, ...(costUsd === undefined ? {} : { costUsd }) });
    const rows = [
      turn("codex", 1, "ok", 1000), turn("codex", 2, "ok", 3000), turn("codex", 2, "failed", 90_000), turn("codex", 2, "blocked", 5), turn("codex", 2, "stopped", 5),
      turn("claude-code", 1, "ok", 2000, 0.5), turn("claude-code", 10, "ok", 4000, 1.5), turn("claude-code", 40, "ok", 9000, 9),
      { at: now - DAY, engine: "codex", kind: "checks", ok: true }, { at: now - DAY, engine: "codex", kind: "checks", ok: false }, { at: now - DAY, engine: "codex", kind: "merge" },
    ];
    expect(engineStats(30).engines).toEqual([]);
    writeFileSync(file(), rows.map((r) => JSON.stringify(r)).join("\n") + '\n{"at":1,"eng');
    const month = engineStats(30, now);
    expect(month.engines).toEqual([
      { engine: "codex", ok: 2, failed: 1, blocked: 1, stopped: 1, checks: 2, checksPassed: 1, merged: 1, avgMs: 2000 },
      { engine: "claude-code", ok: 2, failed: 0, blocked: 0, stopped: 0, checks: 0, checksPassed: 0, merged: 0, avgMs: 3000, avgCostUsd: 1 },
    ]);
    expect(engineStats(7, now).engines[1]).toMatchObject({ ok: 1, avgCostUsd: 0.5 });
    expect(engineStats("x", now).days).toBe(30);
  });

  it("نتائج كل نوع مهمة لحالها، والمجموع فيه القديم اللي بدون نوع", () => {
    const at = Date.now() - 1000;
    const rows = [
      { at, engine: "codex", kind: "turn", outcome: "ok", ms: 10 },
      { at, engine: "codex", kind: "turn", outcome: "failed", ms: 10, task: "fix" },
      { at, engine: "codex", kind: "checks", ok: true, task: "tests" },
      { at, engine: "claude-code", kind: "turn", outcome: "ok", ms: 10, task: "fix" },
    ];
    writeFileSync(file(), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
    const s = engineStats(30);
    expect(s.engines.map((e) => [e.engine, e.ok, e.failed, e.checks])).toEqual([["codex", 1, 1, 1], ["claude-code", 1, 0, 0]]);
    expect(Object.keys(s.kinds)).toEqual(["fix", "tests"]);
    expect(s.kinds.fix!.map((e) => [e.engine, e.ok, e.failed])).toEqual([["claude-code", 1, 0], ["codex", 0, 1]]);
  });

  it("التنظيف يشيل القديم لما يكبر الملف بس", () => {
    const old = `${JSON.stringify({ at: Date.now() - 100 * DAY, engine: "codex", kind: "merge" })}\n`;
    const fresh = `${JSON.stringify({ at: Date.now(), engine: "codex", kind: "merge" })}\n`;
    writeFileSync(file(), old + fresh);
    pruneStats();
    expect(readFileSync(file(), "utf8")).toBe(old + fresh);
    appendFileSync(file(), old.repeat(20_000));
    pruneStats();
    expect(readFileSync(file(), "utf8")).toBe(fresh);
  });
});

describe("تسجيل النتائج من الشغل", () => {
  let h: ServerHandle;
  let ws: WebSocket;
  let got: ServerEvent[];
  let adapters: FakeAdapter[];
  const git = (...args: string[]) => execFileSync("git", args, { cwd: projectDir, stdio: "ignore" });
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const session = () => got.filter((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session").at(-1)?.session as SessionInfo;
  async function waitFor(cond: () => boolean, ms = 15_000) {
    const end = Date.now() + ms;
    while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(cond()).toBe(true);
  }
  const codex = () => engineStats(30).engines.find((e) => e.engine === "codex") as EngineStats;

  beforeEach(async () => {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    writeFileSync(path.join(projectDir, "ok.js"), "process.exit(require('fs').existsSync('good') ? 0 : 1)\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    adapters = [];
    got = [];
    h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [{ engine: "claude-code", state: "ready" }, { engine: "codex", state: "ready" }],
      createAdapter: () => {
        const a = new FakeAdapter();
        adapters.push(a);
        return a;
      },
    });
    ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
  });
  afterEach(async () => {
    ws.terminate();
    await h.stop();
  });

  it("النجاح والفشل والحد والإيقاف، والفحص الأول بعد الدور، والدمج", async () => {
    send({ type: "start-session", cwd: projectDir, engine: "codex", isolation: "worktree" });
    await waitFor(() => adapters.length === 1 && session()?.status === "idle");
    const id = session().id;
    const a = adapters[0]!;
    const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
    const turn = async (end: () => void) => {
      const n = a.sent.length;
      send({ type: "prompt", sessionId: id, text: `go ${n}` });
      await waitFor(() => a.sent.length === n + 1 && session().status === "running");
      end();
      await waitFor(() => session().status !== "running");
    };
    const checks = async () => {
      const n = got.filter((e) => e.type === "checks-result").length;
      send({ type: "run-checks", sessionId: id });
      await waitFor(() => got.filter((e) => e.type === "checks-result").length === n + 1);
    };
    send({ type: "set-checks", sessionId: id, commands: ["node ok.js"], auto: false });

    await turn(() => a.host.onTurnDone({ isError: false, usage: { ...zero, costUsd: 0.2 } }));
    expect(codex()).toMatchObject({ ok: 1, failed: 0, avgCostUsd: 0.2 });
    // الفحص الأول ينحسب، وإعادته بدون دور جديد ما تنحسب
    await checks();
    await checks();
    expect(codex()).toMatchObject({ checks: 1, checksPassed: 0 });

    await turn(() => a.host.onTurnDone({ isError: true, errorMessage: "boom" }));
    expect(codex()).toMatchObject({ ok: 1, failed: 1 });
    await checks();
    expect(codex().checks).toBe(1);
    await turn(() => a.host.onTurnDone({ isError: true, errorMessage: "You’ve hit your usage limit. Upgrade to Pro or try again at 9:36 AM." }));
    expect(codex()).toMatchObject({ failed: 1, blocked: 1 });
    await turn(() => {
      send({ type: "interrupt", sessionId: id });
      setTimeout(() => a.host.onTurnDone({ isError: true, errorMessage: "aborted" }), 200);
    });
    expect(codex()).toMatchObject({ failed: 1, stopped: 1 });

    // التكلفة تراكمية من المحرّك: ينحسب للدور فرقه بس (0.2 ثم 0.4)
    writeFileSync(path.join(session().cwd, "good"), "1");
    await turn(() => a.host.onTurnDone({ isError: false, usage: { ...zero, costUsd: 0.6 } }));
    await checks();
    expect(codex()).toMatchObject({ ok: 2, checks: 2, checksPassed: 1, merged: 0 });
    expect(codex().avgCostUsd).toBeCloseTo(0.3);

    send({ type: "merge-workspace", sessionId: id, message: "done" });
    await waitFor(() => session().workspace.state === "merged");
    expect(codex().merged).toBe(1);

    send({ type: "get-engine-stats", days: 7 });
    await waitFor(() => got.some((e) => e.type === "engine-stats"));
    expect(got.find((e) => e.type === "engine-stats")).toEqual({ type: "engine-stats", days: 7, engines: [codex()], kinds: {} });
    // ما ينحفظ نص الرسائل ولا المسارات
    expect(existsSync(file())).toBe(true);
    expect(readFileSync(file(), "utf8")).not.toMatch(/go \d|boom|kecode-stats-proj/);
  });

  it("نوع الشغل من الرسالة: «كمّل» تكمّل اللي قبلها، والسؤال ما يغيّر نوع الدمج", async () => {
    send({ type: "start-session", cwd: projectDir, engine: "codex", isolation: "worktree" });
    await waitFor(() => adapters.length === 1 && session()?.status === "idle");
    const id = session().id;
    const a = adapters[0]!;
    for (const text of ["أصلح صفحة الدخول", "كمّل", "ليش صار الخطأ؟", "ليش البناء بطيء؟"]) {
      const n = a.sent.length;
      send({ type: "prompt", sessionId: id, text });
      await waitFor(() => a.sent.length === n + 1 && session().status === "running");
      if (n === 0) writeFileSync(path.join(session().cwd, "x.txt"), "1");
      a.host.onTurnDone({ isError: false });
      await waitFor(() => session().status === "idle");
    }
    send({ type: "merge-workspace", sessionId: id, message: "done" });
    await waitFor(() => session().workspace.state === "merged");
    const { kinds } = engineStats(30);
    expect(kinds.fix).toMatchObject([{ engine: "codex", ok: 2, merged: 1 }]);
    expect(kinds.question).toMatchObject([{ engine: "codex", ok: 2, merged: 0 }]);
  });

  it("انتظار الموافقة ما ينحسب من وقت الدور", async () => {
    send({ type: "start-session", cwd: projectDir, engine: "codex" });
    await waitFor(() => adapters.length === 1 && session()?.status === "idle");
    const a = adapters[0]!;
    send({ type: "prompt", sessionId: session().id, text: "go" });
    await waitFor(() => a.sent.length === 1 && session().status === "running");
    const waiting = a.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "rm x" }, signal: new AbortController().signal });
    await waitFor(() => session().status === "awaiting-approval");
    await new Promise((r) => setTimeout(r, 1200));
    const req = got.find((e) => e.type === "tool-request") as Extract<ServerEvent, { type: "tool-request" }>;
    send({ type: "reject", sessionId: session().id, id: req.request.id } as ClientCommand);
    await waiting;
    a.host.onTurnDone({ isError: false });
    await waitFor(() => session().status === "idle");
    expect(codex().avgMs).toBeLessThan(1000);
  });
});
