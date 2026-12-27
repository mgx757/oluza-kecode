import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ProjectTask, type ScheduleInput, type ServerEvent, type SessionInfo, type TaskSchedule } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { deleteSchedule, lastSlot, MAX_SCHEDULES, nextSlot, publicSchedules, readSchedules, recordRun, saveSchedule } from "../src/schedules.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-sched-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-sched-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-sched-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const ALL = [0, 1, 2, 3, 4, 5, 6];
const input = (patch: Record<string, unknown> = {}) => ({ title: "Update deps", engine: "codex", approvalMode: "partial", lang: "en", time: "02:00", days: ALL, ...patch }) as ScheduleInput;
const local = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m - 1, d, h, min).getTime();

describe("مواعيد الجدولة", () => {
  // 2026-12-23 أربعاء (3)
  const now = local(2026, 12, 23, 10);

  it("الموعد الأخير والجاي حسب الوقت والأيام", () => {
    expect(lastSlot({ time: "02:00", days: ALL }, now)).toBe(local(2026, 12, 23, 2));
    expect(nextSlot({ time: "02:00", days: ALL }, now)).toBe(local(2026, 12, 24, 2));
    expect(nextSlot({ time: "23:30", days: ALL }, now)).toBe(local(2026, 12, 23, 23, 30));
    // يوم واحد: الأسبوع اللي فات والجاي، ونهاية السنة
    expect(lastSlot({ time: "12:00", days: [3] }, now)).toBe(local(2026, 12, 16, 12));
    expect(nextSlot({ time: "02:00", days: [5] }, local(2026, 12, 30, 10))).toBe(local(2027, 1, 1, 2));
    // الموعد نفسه ينحسب وصل، والجاي بعده
    expect(lastSlot({ time: "10:00", days: [3] }, now)).toBe(now);
    expect(nextSlot({ time: "10:00", days: [3] }, now)).toBe(local(2026, 12, 30, 10));
  });

  it("الحفظ يتحقق من كل حقل، والتعديل يبدأ من الموعد الجاي ويحفظ آخر نتيجة", () => {
    const [s] = saveSchedule("s1", "C:/p", input({ days: [5, 1, 1], detail: "  all  " }), now);
    expect(s).toMatchObject({ title: "Update deps", detail: "all", days: [1, 5], handled: now });
    expect(publicSchedules("s1", now)[0]).toMatchObject({ next: local(2026, 12, 25, 2) });
    expect(publicSchedules("s1", now)[0]).not.toHaveProperty("handled");
    recordRun("s1", "C:/p", s!.id, { last: { at: now, result: "started" } });
    const [edited] = saveSchedule("s1", "C:/p", input({ id: s!.id, time: "09:00", paused: true }), now + 1000);
    expect(edited).toMatchObject({ id: s!.id, time: "09:00", paused: true, handled: now + 1000, last: { result: "started" } });
    expect(publicSchedules("s1", now)[0]).not.toHaveProperty("next");
    for (const [bad, why] of [
      [{ time: "24:00" }, /وقت/], [{ time: "2:00" }, /وقت/], [{ days: [] }, /يوم/], [{ days: [7] }, /يوم/], [{ title: " " }, /عنوان/],
      [{ engine: "nope" }, /المحرّك/], [{ approvalMode: "full" }, /الوصول الكامل/], [{ keep: 0 }, /عدد المحادثات/], [{ keep: 101 }, /عدد المحادثات/], [{ keep: 2.5 }, /عدد المحادثات/], [{ model: "bad model!" }, /النموذج/], [{ id: "gone" }, /غير موجودة/],
    ] as const) expect(() => saveSchedule("s1", "C:/p", input(bad)), JSON.stringify(bad)).toThrow(why);
    const limited = (patch: Record<string, unknown>) => saveSchedule("s1", "C:/p", input({ id: s!.id, ...patch }))[0]!.limits;
    expect(limited({ limits: { minutes: 45 } })).toEqual({ minutes: 45 });
    expect(limited({ paused: true })).toEqual({ minutes: 45 });
    expect(() => limited({ limits: { minutes: 0 } })).toThrow(/حد الوقت/);
    expect(limited({ limits: {} })).toBeUndefined();
    expect(deleteSchedule("s1", "C:/p", s!.id)).toEqual([]);
    for (let i = 0; i < MAX_SCHEDULES; i++) saveSchedule("s1", "C:/p", input());
    expect(() => saveSchedule("s1", "C:/p", input())).toThrow(/أقصى عدد/);
  });
});

describe("تشغيل المهام المجدولة عبر الخادم", () => {
  let h: ServerHandle;
  let ws: WebSocket;
  let got: ServerEvent[];
  let adapters: FakeAdapter[];
  let codexReady: boolean;
  let scope: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const sessions = () => {
    const last = new Map<string, SessionInfo>();
    for (const e of got) if (e.type === "session") last.set(e.session.id, e.session);
    return [...last.values()];
  };
  const tasks = (): ProjectTask[] => got.filter((e): e is Extract<ServerEvent, { type: "tasks" }> => e.type === "tasks").at(-1)?.tasks ?? [];
  const schedules = (): TaskSchedule[] => got.filter((e): e is Extract<ServerEvent, { type: "schedules" }> => e.type === "schedules").at(-1)?.schedules ?? [];
  async function waitFor(cond: () => boolean, ms = 15_000) {
    const end = Date.now() + ms;
    while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(cond()).toBe(true);
  }
  /** جدولة موعدها قبل minutes دقيقة (الأيام كلها، فمنتصف الليل ما يأثر) */
  const dueAgo = (minutes: number, patch: Record<string, unknown> = {}) => {
    const at = new Date(Date.now() - minutes * 60_000);
    const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    // انحفظت أمس: موعد اليوم ما انتهينا منه
    return saveSchedule(scope, projectDir, input({ time, ...patch }), Date.now() - (minutes + 5) * 60_000).at(-1)!;
  };

  async function boot(before?: () => void) {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    writeFileSync(path.join(projectDir, "a.txt"), "1\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    scope = memoryScope(projectDir)!;
    adapters = [];
    got = [];
    codexReady = true;
    before?.();
    h = await startServer({
      port: 0,
      host: "127.0.0.1",
      scheduleTickMs: 60,
      checkEngines: async () => [
        { engine: "claude-code", state: "ready" },
        codexReady ? { engine: "codex", state: "ready" } : { engine: "codex", state: "not-installed", message: "x" },
      ],
      createAdapter: () => {
        const a = new FakeAdapter();
        adapters.push(a);
        return a;
      },
    });
    ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
  }
  afterEach(async () => {
    ws.terminate();
    await h.stop();
  });

  it("الموعد يبدأ جلسة بنسختها مرة وحدة، والثانية تنتظر لين تنراجع الأولى", async () => {
    await boot();
    const s = dueAgo(1, { limits: { minutes: 45 } });
    await waitFor(() => readSchedules(scope)[0]?.last?.result === "started" && adapters[0]?.sent.length === 1);
    const first = sessions()[0]!;
    expect(first).toMatchObject({ engine: "codex", approvalMode: "partial", workspace: { mode: "worktree" } });
    expect(JSON.stringify(adapters[0]!.sent[0])).toContain("Update deps · ");
    expect(readSchedules(scope)[0]!.last).toMatchObject({ sessionId: first.id });
    // سقف الجدولة صار سقف مهمتها
    expect(tasks()[0]!.limits).toEqual({ minutes: 45 });
    await new Promise((r) => setTimeout(r, 300));
    expect(sessions()).toHaveLength(1);

    // لسه تشتغل
    send({ type: "run-schedule", sessionId: first.id, id: s.id });
    await waitFor(() => schedules()[0]?.last?.result === "skipped");
    expect(schedules()[0]!.last).toMatchObject({ sessionId: first.id });
    // خلصت وفيها تعديل ما اندمج
    writeFileSync(path.join(first.cwd, "a.txt"), "2\n");
    adapters[0]!.host.onTurnDone({ isError: false });
    await waitFor(() => sessions()[0]!.status === "idle");
    const skips = () => got.filter((e) => e.type === "schedules" && e.schedules[0]?.last?.result === "skipped").length;
    const n = skips();
    send({ type: "run-schedule", sessionId: first.id, id: s.id });
    await waitFor(() => skips() > n);
    expect(sessions()).toHaveLength(1);
    // انراجعت: التعديل راح، فالجديدة تبدأ وتحل محل المهمة السابقة في اللوحة
    writeFileSync(path.join(first.cwd, "a.txt"), "1\n");
    send({ type: "run-schedule", sessionId: first.id, id: s.id });
    await waitFor(() => sessions().length === 2 && schedules()[0]?.last?.result === "started");
    expect(tasks()).toHaveLength(1);
    expect(tasks()[0]).toMatchObject({ schedule: s.id, sessionId: sessions()[1]!.id });
  });

  it("موعد فات و SeeWork مقفول: ينكتب إنه فات، والتعويض يشغّله", async () => {
    let missed = "";
    let caught = "";
    await boot(() => {
      missed = dueAgo(120, { title: "missed" }).id;
      caught = dueAgo(120, { title: "caught", catchUp: true }).id;
      dueAgo(1, { title: "paused", paused: true });
    });
    const result = (id: string) => readSchedules(scope).find((x) => x.id === id)?.last?.result;
    await waitFor(() => result(missed) === "missed" && result(caught) === "started" && sessions().length === 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(sessions()).toHaveLength(1);
    expect(readSchedules(scope).find((x) => x.title === "paused")!.last).toBeUndefined();
  });

  it("التنظيف يحذف الأقدم من keep، ويترك اللي كتب فيه المستخدم أو ثبّته أو فيه تعديلات ما اندمجت", { timeout: 60_000 }, async () => {
    await boot();
    send({ type: "start-session", cwd: projectDir });
    await waitFor(() => sessions().length === 1);
    const anchor = sessions()[0]!.id;
    const far = `${String((new Date().getHours() + 12) % 24).padStart(2, "0")}:00`;
    const id = saveSchedule(scope, projectDir, input({ time: far, keep: 1 })).at(-1)!.id;
    const deleted = () => got.flatMap((e) => (e.type === "session-deleted" ? [e.sessionId] : []));
    const seen = new Set([anchor]);
    const starts = () => got.filter((e) => e.type === "schedules" && e.schedules[0]?.last?.result === "started").length;
    /** مرة كاملة: تبدأ وتخلص بدون تعديلات */
    const run = async () => {
      const n = starts();
      send({ type: "run-schedule", sessionId: anchor, id });
      await waitFor(() => starts() > n && adapters.at(-1)!.sent.length === 1);
      const s = sessions().find((x) => !seen.has(x.id))!;
      seen.add(s.id);
      const adapter = adapters.at(-1)!;
      adapter.host.onTurnDone({ isError: false });
      await waitFor(() => sessions().find((x) => x.id === s.id)!.status === "idle");
      return { s, adapter };
    };

    const plain = await run();
    expect(plain.s.schedule).toEqual({ id });
    const pinned = await run();
    await waitFor(() => deleted().includes(plain.s.id) && schedules()[0]?.last?.cleaned === 1);
    expect(existsSync(plain.s.cwd)).toBe(false);

    send({ type: "keep-session", sessionId: pinned.s.id, keep: true });
    await waitFor(() => sessions().find((x) => x.id === pinned.s.id)!.schedule?.kept === true);
    const replied = await run();
    send({ type: "prompt", sessionId: replied.s.id, text: "شكراً" });
    await waitFor(() => replied.adapter.sent.length === 2);
    replied.adapter.host.onTurnDone({ isError: false });
    await waitFor(() => sessions().find((x) => x.id === replied.s.id)!.status === "idle");
    const changed = await run();
    // نحط التعديل بعد ما تبدأ اللي بعدها: قبلها كان الموعد يتخطى لين تنراجع
    saveSchedule(scope, projectDir, { ...input({ time: far, keep: 2 }), id });
    const latest = await run();
    writeFileSync(path.join(changed.s.cwd, "a.txt"), "2\n");
    saveSchedule(scope, projectDir, { ...input({ time: far, keep: 1 }), id });
    const newest = await run();
    await waitFor(() => deleted().includes(latest.s.id) && schedules()[0]?.last?.cleaned === 1);
    expect(deleted().sort()).toEqual([plain.s.id, latest.s.id].sort());
    for (const x of [pinned, replied, changed, newest]) expect(existsSync(x.s.cwd)).toBe(true);
    // جلسة عادية ما لها علاقة بالجدولة
    expect(deleted()).not.toContain(anchor);

    // انشال التثبيت: تنحذف مع المرة الجاية. والحالة تنحفظ مع الجلسة
    const saved = (x: string) => JSON.parse(readFileSync(path.join(dataDir, "sessions", `${x}.json`), "utf8")).schedule;
    await waitFor(() => saved(pinned.s.id)?.kept === true && saved(replied.s.id)?.replied === true);
    send({ type: "keep-session", sessionId: pinned.s.id, keep: false });
    await waitFor(() => !sessions().find((x) => x.id === pinned.s.id)!.schedule?.kept);
    await run();
    await waitFor(() => deleted().includes(pinned.s.id) && deleted().includes(newest.s.id));
    expect(deleted()).not.toContain(replied.s.id);
    expect(deleted()).not.toContain(changed.s.id);
  });

  it("جواب سؤال الوكيل ينحسب كتابة في المحادثة المجدولة", async () => {
    await boot();
    dueAgo(1);
    await waitFor(() => adapters[0]?.sent.length === 1);
    const s = sessions()[0]!;
    const asked = { questions: [{ question: "أي نسخة؟", header: "النسخة", multiSelect: false, options: [{ label: "A", description: "" }, { label: "B", description: "" }] }] };
    const reply = adapters[0]!.host.requestApproval({ kind: "tool", tool: "AskUserQuestion", input: asked, signal: new AbortController().signal });
    await waitFor(() => got.some((e) => e.type === "question-request"));
    const q = got.find((e): e is Extract<ServerEvent, { type: "question-request" }> => e.type === "question-request")!;
    send({ type: "answer", sessionId: s.id, id: q.id, answers: { "أي نسخة؟": "A" } });
    expect((await reply).approved).toBe(true);
    await waitFor(() => JSON.parse(readFileSync(path.join(dataDir, "sessions", `${s.id}.json`), "utf8")).schedule?.replied === true);
    adapters[0]!.host.onTurnDone({ isError: false });
    await waitFor(() => sessions()[0]!.status === "idle");
  });

  it("فشل البدء يظهر على الجدولة وما يترك مهمة في اللوحة، والأوامر ترد بالقائمة", async () => {
    await boot();
    send({ type: "start-session", cwd: projectDir });
    await waitFor(() => sessions().length === 1);
    const anchor = sessions()[0]!.id;
    codexReady = false;
    send({ type: "check-engines" });
    await waitFor(() => got.some((e) => e.type === "engines-status" && e.statuses.some((x) => x.engine === "codex" && x.state === "not-installed")));
    // الموعد بعيد: ما يشتغل لحاله أثناء الاختبار
    const far = `${String((new Date().getHours() + 12) % 24).padStart(2, "0")}:00`;
    send({ type: "save-schedule", sessionId: anchor, schedule: input({ time: far }) });
    await waitFor(() => schedules().length === 1);
    expect(schedules()[0]!.next).toBeGreaterThan(Date.now());
    send({ type: "run-schedule", sessionId: anchor, id: schedules()[0]!.id });
    await waitFor(() => schedules()[0]?.last?.result === "failed");
    expect(schedules()[0]!.last!.message).toBeTruthy();
    expect(tasks()).toEqual([]);

    send({ type: "save-schedule", sessionId: anchor, schedule: input({ days: [] }) });
    await waitFor(() => got.some((e) => e.type === "schedules" && !!e.error));
    expect(schedules()).toHaveLength(1);
    got.length = 0;
    send({ type: "get-tasks", sessionId: anchor });
    await waitFor(() => schedules().length === 1);
    send({ type: "delete-schedule", sessionId: anchor, id: schedules()[0]!.id });
    await waitFor(() => got.at(-1)?.type === "schedules" && schedules().length === 0);
  });
});
