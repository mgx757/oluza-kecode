import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type Engine, type ServerEvent, type SessionInfo } from "@seework/shared";
import { judgePrompt, parseVerdict } from "../src/judge.js";
import { Logger, setLogger } from "../src/log.js";
import { PreferencesStore } from "../src/preferences.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

describe("الحَكَم: الرسالة والرد", () => {
  it("يقرأ الحكم حتى لو حوله كلام، ويرفض رقماً غير موجود أو بدون سبب", () => {
    expect(parseVerdict('Here {it} is:\n```json\n{"pick": 2, "reason": " Handles {empty} carts. ", "notes": ["a", "b"]}\n```', 2)).toEqual({ pick: 2, reason: "Handles {empty} carts.", notes: ["a", "b"] });
    expect(parseVerdict('{"pick": null, "reason": "Same", "notes": ["a"]}', 2)).toEqual({ pick: null, reason: "Same", notes: [] });
    for (const bad of ["", "Attempt 1 is better", '{"pick": 3, "reason": "x"}', '{"pick": 0, "reason": "x"}', '{"pick": 1}', '{"reason": "x"}']) expect(parseVerdict(bad, 2), bad).toBeNull();
  });

  it("المحاولات بأرقام بدون أسماء المحرّكات، والأسرار محجوبة", () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const entry = (diff: string) => ({ diff, omitted: ["big.bin"], checks: "passed" });
    const p = judgePrompt({ title: "Fix cart", detail: "Empty carts" }, [entry(`+const t = "${secret}"`), entry("+ok")], "ar");
    expect(p).toContain('<attempt number="2">');
    expect(p).toContain("Empty carts");
    expect(p).toContain("in Arabic");
    expect(p).not.toContain(secret);
  });

  it("الإعداد: محرّك معروف أو فاضي، ومطفّي من البداية", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-judge-prefs-"));
    try {
      const file = path.join(dir, "preferences.json");
      const store = new PreferencesStore(file);
      expect(store.get()).toMatchObject({ autoEngine: false, judgeEngine: "" });
      store.set("judgeEngine", "codex");
      store.set("autoEngine", true);
      for (const bad of ["nope", 1, true, null]) expect(() => store.set("judgeEngine", bad)).toThrow();
      expect(new PreferencesStore(file).get()).toMatchObject({ autoEngine: true, judgeEngine: "codex" });
      store.set("judgeEngine", "");
      expect(new PreferencesStore(file).get().judgeEngine).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("سؤال الحَكَم عبر الخادم", () => {
  let dirs: string[];
  let proj: string;
  let h: ServerHandle;
  let ws: WebSocket;
  let got: ServerEvent[];
  let adapters: Array<FakeAdapter & { asked: Engine }>;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, stdio: "ignore" });
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(type: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === type);
  const sessions = () => [...new Map(of("session").map((e) => [e.session.id, e.session] as [string, SessionInfo])).values()];
  const task = () => of("tasks").at(-1)!.tasks[0]!;
  async function waitFor(cond: () => boolean) {
    const end = Date.now() + 15_000;
    while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(cond()).toBe(true);
  }
  beforeEach(async () => {
    dirs = ["data", "proj", "log"].map((n) => mkdtempSync(path.join(os.tmpdir(), `seework-judge-${n}-`)));
    proj = dirs[1]!;
    process.env.SEEWORK_DATA_DIR = dirs[0];
    setLogger(new Logger({ dir: dirs[2]!, level: "debug", console: false }));
    git("init", "-q", "-b", "main");
    for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["core.autocrlf", "false"]] as const) git("config", k, v);
    writeFileSync(path.join(proj, "a.txt"), "1\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    adapters = [];
    got = [];
    h = await startServer({
      port: 0, host: "127.0.0.1", checkEngines: async () => [{ engine: "claude-code", state: "ready" }, { engine: "codex", state: "ready" }],
      createAdapter: (engine) => {
        const a = Object.assign(new FakeAdapter(), { asked: engine });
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
    await new Promise((r) => setTimeout(r, 100));
    setLogger(null);
    for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  /** جلسة أصلية تضيف المهمة، ومحاولتين خلصوا دورهم وكل وحدة كتبت قيمة */
  async function twoAttempts() {
    send({ type: "start-session", cwd: proj });
    await waitFor(() => adapters.length === 1 && sessions().length === 1);
    const root = sessions()[0]!.id;
    send({ type: "add-tasks", sessionId: root, tasks: [{ title: "Set a.txt to two" }] });
    await waitFor(() => of("tasks").length > 0);
    for (const engine of ["claude-code", "codex"] as const) {
      const n = adapters.length;
      send({ type: "start-session", cwd: proj, engine, isolation: "worktree", task: { id: task().id, attempt: true } });
      await waitFor(() => adapters[n]?.sent.length === 1);
      writeFileSync(path.join(sessions().at(-1)!.cwd, "a.txt"), `two by ${n}\n`);
      adapters[n]!.host.onTurnDone({ isError: false });
      await waitFor(() => sessions().at(-1)!.status === "idle");
    }
    await waitFor(() => task().attempts?.length === 2);
    return { root, attempts: task().attempts! };
  }

  it("مطفّي: ما يشغّل محرّك. مفعّل: للقراءة فقط، والرأي ينحفظ على المهمة", async () => {
    const { root, attempts } = await twoAttempts();
    send({ type: "judge-task", sessionId: root, id: task().id });
    await waitFor(() => of("error").some((e) => e.message.includes("مطفّي")));
    expect(adapters).toHaveLength(3);

    send({ type: "set-preference", key: "judgeEngine", value: "codex" });
    send({ type: "judge-task", sessionId: root, id: task().id, lang: "en" });
    await waitFor(() => adapters[3]?.sent.length === 1);
    const a = adapters[3]!;
    expect(a.asked).toBe("codex");
    expect(a.options).toMatchObject({ planMode: true });
    expect(path.resolve(a.options.cwd).toLowerCase()).toBe(path.resolve(proj).toLowerCase());
    expect(a.sent[0]).toContain("+two by 1");
    expect(a.sent[0]).toContain("+two by 2");
    expect(a.sent[0]).not.toMatch(/codex|claude/i);
    const ask = (tool: string, input: Record<string, unknown>) => a.host.requestApproval({ kind: "tool", tool, input, signal: new AbortController().signal } as never);
    expect((await ask("Bash", { command: "echo hi" })).approved).toBe(false);
    // سؤال ثاني وهو يقارن
    send({ type: "judge-task", sessionId: root, id: task().id });
    await waitFor(() => of("error").some((e) => e.message.includes("يقارن المحاولات الحين")));

    a.host.onText('{"pick": 2, "reason": "Clearer value", "notes": ["Old wording", "Clear"]}');
    a.host.onTurnDone({ isError: false });
    await waitFor(() => of("judge").at(-1)?.running === false);
    expect(of("judge").map((e) => e.running)).toEqual([true, false]);
    expect(of("judge").at(-1)!.error).toBeUndefined();
    expect(task().verdict).toMatchObject({ engine: "codex", attempts, pick: attempts[1], reason: "Clearer value", notes: { [attempts[0]!]: "Old wording", [attempts[1]!]: "Clear" } });
    expect(a.closed).toBe(true);
  }, 40_000);

  it("رد مو مفهوم يطلع سببه بدون رأي، وإيقاف الخادم يقفل محرّكه", async () => {
    const { root } = await twoAttempts();
    send({ type: "set-preference", key: "judgeEngine", value: "codex" });
    send({ type: "judge-task", sessionId: root, id: task().id });
    await waitFor(() => adapters[3]?.sent.length === 1);
    adapters[3]!.host.onText("I like the second one.");
    adapters[3]!.host.onTurnDone({ isError: false });
    await waitFor(() => of("judge").at(-1)?.running === false);
    expect(of("judge").at(-1)!.error).toContain("مو مفهوم");
    expect(task().verdict).toBeUndefined();

    // فشل حفظ الرأي يوصل سببه، وما يبقى الحَكَم «يقارن»
    const tasksDir = path.join(process.env.SEEWORK_DATA_DIR!, "tasks");
    const blocker = path.join(tasksDir, `${readdirSync(tasksDir).find((f) => f.endsWith(".json"))!}.${process.pid}.tmp`);
    mkdirSync(blocker);
    send({ type: "judge-task", sessionId: root, id: task().id });
    await waitFor(() => adapters[4]?.sent.length === 1);
    adapters[4]!.host.onText('{"pick": 1, "reason": "Simpler"}');
    adapters[4]!.host.onTurnDone({ isError: false });
    await waitFor(() => of("judge").length === 4);
    expect(of("judge").at(-1)).toMatchObject({ running: false, error: expect.any(String) });
    expect(task().verdict).toBeUndefined();
    rmSync(blocker, { recursive: true });

    send({ type: "judge-task", sessionId: root, id: task().id });
    await waitFor(() => adapters[5]?.sent.length === 1);
    await h.stop();
    expect(adapters[5]!.closed).toBe(true);
  }, 40_000);
});
