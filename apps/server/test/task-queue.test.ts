import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { boardAt } from "../src/taskBoards.js";
import { AutomationWatcher } from "../src/automationWatch.js";
import { chainHooks, taskFinished } from "../src/taskChain.js";
import { TaskQueue } from "../src/taskQueue.js";
import { readSchedules, saveSchedule } from "../src/schedules.js";
import { TaskScheduler } from "../src/taskScheduler.js";
import { addTasks, deleteTask, linkTask, readTasks, unlinkTask, updateTask } from "../src/tasks.js";
import { removeLater } from "./removeLater.js";

let data: string;
const dir = path.resolve("/p/shop");
beforeEach(() => {
  data = mkdtempSync(path.join(os.tmpdir(), "seework-queue-"));
  process.env.SEEWORK_DATA_DIR = data;
});
afterEach(() => removeLater(data));

function setup(limit = 2) {
  const { scope } = boardAt(dir);
  const ids = addTasks(scope, dir, ["A", "B", "C", "D"].map((title) => ({ title }))).map((t) => t.id);
  const memory = { scope: "other", dir: null };
  const sessions = new Map<string, { id: string; engine: string; status: string; closed: boolean; memory?: typeof memory }>();
  const events: ServerEvent[] = [];
  let max = limit;
  let fail = "";
  const start = vi.fn(async (_ctx: unknown, cmd: { engine?: string; task?: { id: string } }) => {
    if (fail) throw new Error(fail);
    const id = `s-${cmd.task!.id}-${cmd.engine}`;
    sessions.set(id, { id, engine: cmd.engine!, status: "running", closed: false, memory });
    updateTask(scope, dir, cmd.task!.id, { attempt: id });
    return id;
  });
  const q = new TaskQueue({ sessions, broadcast: (e: ServerEvent) => events.push(e) } as never, () => max, start as never);
  const run = (n: number, engine = "codex", attempt = false) => q.run({ type: "start-session", cwd: dir, engine: engine as "codex", task: { id: ids[n]!, ...(attempt ? { attempt } : {}) } });
  const started = () => start.mock.calls.map(([, c]) => `${"ABCD"[ids.indexOf(c.task!.id)]}:${c.engine}`);
  const waiting = () => q.list().map((x) => "ABCD"[ids.indexOf(x.id)]);
  return { q, run, started, waiting, sessions, events, scope, ids, setMax: (n: number) => { max = n; q.wake(); }, setFail: (m: string) => { fail = m; } };
}
const settle = () => new Promise((r) => setTimeout(r, 450));

describe("حد المهام على الوكيل الواحد", () => {
  it("الزايد ينتظر ويبدأ بالترتيب لما يفضى، وكل محرّك حسابه لحاله", async () => {
    const { q, run, started, waiting, sessions, events } = setup();
    expect(await run(0)).toMatch(/^s-/);
    await run(1);
    expect(await run(2)).toBeUndefined();
    await run(3, "codex", true);
    await run(3, "codex", true);
    expect(waiting()).toEqual(["C", "D"]);
    expect(events.at(-1)).toMatchObject({ type: "task-queue", waiting: [{ engine: "codex" }, { engine: "codex" }] });
    await run(3, "claude-code", true);
    expect(started()).toEqual(["A:codex", "B:codex", "D:claude-code"]);
    [...sessions.values()][0]!.status = "idle";
    q.wake();
    await settle();
    expect(started().at(-1)).toBe("C:codex");
    expect(waiting()).toEqual(["D"]);
    q.stop();
  });

  it("تنتظر موافقتك: ما تاخذ دور غيرها. وبدون حد كلها تبدأ", async () => {
    const { q, run, started, waiting, sessions, setMax } = setup(1);
    await run(0);
    await run(1);
    [...sessions.values()][0]!.status = "awaiting-approval";
    q.wake();
    await settle();
    expect(started()).toHaveLength(2);
    await run(2);
    await run(3);
    expect(waiting()).toEqual(["C", "D"]);
    setMax(0);
    await settle();
    expect(started()).toHaveLength(4);
    q.stop();
  });

  it("«ابدأ الحين» و«إلغاء»، والمحذوفة واللي بدأها المستخدم بيده ما تبدأ", async () => {
    const { q, run, started, waiting, sessions, scope, ids } = setup(1);
    await run(0);
    for (const n of [1, 2, 3]) await run(n);
    await q.decide(scope, ids[1], "start");
    expect(started().at(-1)).toBe("B:codex");
    await q.decide(scope, ids[2], "nope");
    expect(waiting()).toEqual(["C", "D"]);
    deleteTask(scope, dir, ids[2]);
    sessions.set("mine", { id: "mine", engine: "claude-code", status: "idle", closed: false });
    updateTask(scope, dir, ids[3], { sessionId: "mine" });
    for (const s of sessions.values()) s.status = "idle";
    q.wake();
    await settle();
    expect([started().length, waiting()]).toEqual([2, []]);
    q.stop();
  });

  it("فشل البدء لما وصل دورها يوصل للمستخدم أو لصاحب الطلب", async () => {
    const { q, run, sessions, events, setFail, ids } = setup(1);
    await run(0);
    await run(1);
    const failed = vi.fn();
    await q.run({ type: "start-session", cwd: dir, engine: "codex", task: { id: ids[2]! } }, undefined, { failed });
    setFail("المحرّك غير متاح.");
    [...sessions.values()][0]!.status = "idle";
    q.wake();
    await settle();
    await settle();
    expect(events.some((e) => e.type === "error" && e.message.includes("غير متاح"))).toBe(true);
    expect(failed).toHaveBeenCalledTimes(1);
    q.stop();
  });

  it("«ابدأ الحين» لمحاولتين: فشل الأولى ما يضيّع الثانية", async () => {
    const { q, run, started, scope, ids, setFail, events } = setup(1);
    for (const e of ["codex", "claude-code"]) await run(0, e, true);
    for (const e of ["codex", "claude-code"]) await run(1, e, true);
    setFail("x");
    await q.decide(scope, ids[1], "start");
    expect(started().slice(-2)).toEqual(["B:codex", "B:claude-code"]);
    expect(events.filter((e) => e.type === "error")).toHaveLength(2);
    q.stop();
  });

  it("إلغاء مهمة مربوطة: ينشال ربطها، فما ترجع تبدأ لحالها", async () => {
    const { q, run, scope, ids } = setup(1);
    linkTask(scope, dir, ids[1], { task: ids[0], engine: "codex", approvalMode: "partial", lang: "ar" }, { live: () => false, merged: () => false });
    await run(0);
    await run(1);
    await q.decide(scope, ids[1], "cancel");
    expect(readTasks(scope).find((t) => t.id === ids[1])!.after).toBeUndefined();
    q.stop();
  });
});

it("انربطت بمهمة ثانية وهي تنتظر: الطلب الجديد ياخذ مكان القديم", async () => {
  const { q, run, started, ids, sessions } = setup(1);
  await run(0);
  const ask = (valid: () => boolean) => q.run({ type: "start-session", cwd: dir, engine: "codex", task: { id: ids[1]! } }, undefined, { valid });
  let first = true;
  await ask(() => first);
  first = false;
  await ask(() => true);
  expect(q.list()).toHaveLength(1);
  [...sessions.values()][0]!.status = "idle";
  q.wake();
  await settle();
  expect(started().at(-1)).toBe("B:codex");
  q.stop();
});

it("مهمة فُك ربطها وهي تنتظر: ما تبدأ لحالها", async () => {
  const { q, run, started, scope, ids, sessions } = setup(1);
  await run(0);
  const dropped = vi.fn();
  let linked = true;
  await q.run({ type: "start-session", cwd: dir, engine: "codex", task: { id: ids[1]! } }, undefined, { valid: () => linked, dropped });
  linked = false;
  [...sessions.values()][0]!.status = "idle";
  q.wake();
  await settle();
  expect([started().length, dropped.mock.calls.length, q.list().length]).toEqual([1, 1, 0]);
  expect(readTasks(scope).some((t) => t.id === ids[1])).toBe(true);
  q.stop();
});

describe("مهمة مجدولة تنتظر دورها", () => {
  const due = (scope: string, once = true) => saveSchedule(scope, dir, { title: "Nightly", engine: "codex", approvalMode: "partial", lang: "en", time: "10:00", days: once ? [] : [1], ...(once ? { date: "2030-01-01" } : {}) }, 0).at(-1)!.id;
  async function queued(once?: boolean) {
    const t = setup(1);
    const ctx = { sessions: t.sessions, broadcast: () => {}, remind: () => {}, taskQueue: t.q } as never;
    const scheduler = new TaskScheduler(ctx);
    const id = due(t.scope, once);
    await t.run(0);
    await scheduler.runNow(t.scope, dir, id);
    // ضغطة ثانية وهي تنتظر ما تضيف مهمة ثانية
    await scheduler.runNow(t.scope, dir, id);
    expect(t.q.list()).toHaveLength(1);
    const schedule = () => readSchedules(t.scope).find((s) => s.id === id);
    expect(schedule()!.last).toBeUndefined();
    const free = async () => { [...t.sessions.values()][0]!.status = "idle"; t.q.wake(); await settle(); };
    return { ...t, id, schedule, free, scheduler };
  }

  it("ما تنكتب «بدأت» ولا تنحذف إلا لما تبدأ فعلاً", async () => {
    const t = await queued();
    await t.free();
    expect(t.started().at(-1)).toMatch(/:codex$/);
    expect(t.schedule()).toBeUndefined();
    t.q.stop();
  });

  it("المستخدم خلاها متكررة وهي تنتظر: ما تنحذف لما تبدأ", async () => {
    const t = await queued();
    saveSchedule(t.scope, dir, { id: t.id, title: "Nightly", engine: "codex", approvalMode: "partial", lang: "en", time: "10:00", days: [1] }, 0);
    await t.free();
    expect(t.schedule()).toMatchObject({ days: [1], last: { result: "started" } });
    t.q.stop();
  });

  it("فشلت لما وصل دورها: تبقى الجدولة بسببها، ومهمتها اللي ما بدأت تنشال", async () => {
    const t = await queued();
    t.setFail("المحرّك غير متاح.");
    await t.free();
    expect(t.schedule()!.last).toMatchObject({ result: "failed", message: "المحرّك غير متاح." });
    expect(readTasks(t.scope).some((x) => x.schedule === t.id)).toBe(false);
    t.q.stop();
  });

  it("انشالت من الدور: ينكتب السبب، وتقدر تشغّلها مرة ثانية", async () => {
    const t = await queued(false);
    await t.q.decide(t.scope, t.q.list()[0]!.id, "cancel");
    await settle();
    expect(t.schedule()!.last).toMatchObject({ result: "failed", message: expect.stringContaining("أُزيلت") });
    await t.scheduler.runNow(t.scope, dir, t.id);
    expect(t.q.list()).toHaveLength(1);
    t.q.stop();
  });
});

describe("الانتظار يكمل بعد إعادة التشغيل", () => {
  /** نفس اللوحة والجلسات بعملية جديدة */
  function again(t: ReturnType<typeof setup>, fail = "") {
    const sessions = new Map([...t.sessions].map(([k, v]) => [k, { ...v, status: "idle" }]));
    const events: ServerEvent[] = [];
    const start = vi.fn(async (_ctx: unknown, cmd: { engine?: string; task?: { id: string } }, _reply: unknown, context?: string) => {
      if (fail) throw new Error(fail);
      const id = `n-${cmd.task!.id}`;
      sessions.set(id, { id, engine: cmd.engine!, status: "running", closed: false });
      updateTask(t.scope, dir, cmd.task!.id, { attempt: id });
      return context;
    });
    const ctx = { sessions, broadcast: (e: ServerEvent) => events.push(e), remind: () => {} } as Record<string, unknown>;
    const q = new TaskQueue(ctx as never, () => 1, start as never);
    ctx.taskQueue = q;
    return { q, start, sessions, events, ctx: ctx as never, started: () => start.mock.calls.map(([, c]) => "ABCD"[t.ids.indexOf(c.task!.id)]) };
  }
  const file = () => path.join(data, "task-queue.json");

  it("ترجع بترتيبها وسياقها، وتنتظر الواجهة، ثم تبدأ حسب الحد", async () => {
    const t = setup(1);
    await t.run(0);
    await t.q.run({ type: "start-session", cwd: dir, engine: "codex", task: { id: t.ids[1]! } }, "نتيجة المهمة السابقة");
    await t.run(2);
    t.q.stop();
    const n = again(t);
    n.q.restore(() => ({}));
    expect(n.q.list().map((x) => x.id)).toEqual([t.ids[1], t.ids[2]]);
    n.q.wake();
    await settle();
    expect(n.started()).toEqual([]);
    n.q.release();
    await settle();
    expect(n.started()).toEqual(["B"]);
    expect(n.start.mock.calls[0]![3]).toBe("نتيجة المهمة السابقة");
    [...n.sessions.values()].at(-1)!.status = "idle";
    n.q.wake();
    await settle();
    expect(n.started()).toEqual(["B", "C"]);
    // ما بقى أحد ينتظر: تشغيل ثالث ما يعيد شي
    expect(existsSync(file())).toBe(false);
    n.q.stop();
  });

  it("انطفى SeeWork وسط البداية: ما تضيع، ولو جلستها انشأت ما تبدأ مرتين", async () => {
    const t = setup(1);
    await t.run(0);
    await t.run(1);
    await t.run(2);
    // وصل دور B وما رجع بدؤها قبل الإيقاف
    let reject!: (e: Error) => void;
    const slow = new TaskQueue({ sessions: new Map(), broadcast: () => {} } as never, () => 1, (() => new Promise((_, no) => (reject = no))) as never);
    t.q.stop();
    slow.restore(() => ({}));
    slow.release();
    await settle();
    const failed = JSON.parse(readFileSync(file(), "utf8")) as { id: string }[];
    expect(failed.map((x) => x.id)).toEqual([t.ids[1], t.ids[2]]);
    slow.stop();
    reject(new Error("closing"));
    await settle();
    expect(existsSync(file())).toBe(true);
    // B انشأت جلستها قبل الإيقاف
    updateTask(t.scope, dir, t.ids[1]!, { attempt: "s-b" });
    t.sessions.set("s-b", { id: "s-b", engine: "codex", status: "idle", closed: false });
    const n = again(t);
    n.q.restore(() => ({}));
    n.q.release();
    await settle();
    expect(n.started()).toEqual(["C"]);
    n.q.stop();
  });

  it("المهمة انحذفت، أو الملف تالف أو فيه أمر لمجلد ثاني: ما يبدأ شي", async () => {
    const t = setup(1);
    await t.run(0);
    await t.run(1);
    t.q.stop();
    deleteTask(t.scope, dir, t.ids[1]!);
    const n = again(t);
    n.q.restore(() => ({}));
    n.q.release();
    await settle();
    expect(n.started()).toEqual([]);
    n.q.stop();

    const row = { scope: t.scope, id: t.ids[2], engine: "codex", at: 1, cmd: { type: "start-session", cwd: path.resolve("/p/other"), engine: "codex", task: { id: t.ids[2] } } };
    for (const text of ["{oops", "{}", JSON.stringify([null, 5, row, { ...row, engine: "nope" }, { ...row, cmd: { type: "delete-session" } }])]) {
      writeFileSync(file(), text);
      const x = again(t);
      x.q.restore(() => ({}));
      expect(x.q.list()).toEqual([]);
      x.q.stop();
    }
  });

  it("مجدولة: نتيجتها تنكتب على جدولتها، والموعد محجوز لين تبدأ", async () => {
    const t = setup(1);
    const ctx = { sessions: t.sessions, broadcast: () => {}, remind: () => {}, taskQueue: t.q } as never;
    const id = saveSchedule(t.scope, dir, { title: "Nightly", engine: "codex", approvalMode: "partial", lang: "en", time: "10:00", days: [1] }, 0).at(-1)!.id;
    await t.run(0);
    await new TaskScheduler(ctx).runNow(t.scope, dir, id);
    t.q.stop();
    const n = again(t);
    const scheduler = new TaskScheduler(n.ctx);
    n.q.restore((o) => (o.kind === "schedule" ? scheduler.resume(o) : {}));
    await scheduler.runNow(t.scope, dir, id);
    expect(n.q.list()).toHaveLength(1);
    n.q.release();
    await settle();
    expect(readSchedules(t.scope)[0]!.last).toMatchObject({ result: "started" });
    expect(n.start).toHaveBeenCalledTimes(1);
    n.q.stop();
  });

  it("مربوطة: فشلها ينكتب عليها، واللي انفك ربطها ما تبدأ", async () => {
    for (const unlink of [false, true]) {
      const t = setup(1);
      linkTask(t.scope, dir, t.ids[1]!, { task: t.ids[0]!, engine: "codex", approvalMode: "partial", lang: "ar" }, { live: () => false, merged: () => false });
      await t.run(2);
      const first = { sessions: t.sessions, broadcast: () => {}, taskQueue: t.q } as never;
      await taskFinished(first, t.scope, dir, t.ids[0]!);
      expect(t.q.list().map((x) => x.id)).toEqual([t.ids[1]]);
      t.q.stop();
      if (unlink) unlinkTask(t.scope, dir, t.ids[1]!);
      const n = again(t, "المحرّك غير متاح.");
      n.q.restore((o) => (o.kind === "chain" ? chainHooks(n.ctx, o) : {}));
      n.q.release();
      await settle();
      expect(n.start).toHaveBeenCalledTimes(unlink ? 0 : 1);
      if (!unlink) expect(JSON.stringify(readTasks(t.scope).find((x) => x.id === t.ids[1]))).toContain("المحرّك غير متاح.");
      n.q.stop();
    }
  });

  it("مهمة حدث من زر «أصلحه»: سبب فشلها يوصل للمستخدم، وما ينكرر الحدث وهو ينتظر", async () => {
    const t = setup(1);
    const n = again(t, "المحرّك غير متاح.");
    const watcher = new AutomationWatcher(n.ctx);
    const owner = { kind: "event", scope: t.scope, dir, task: t.ids[1]!, lock: `${t.scope}:x`, engine: "codex", at: Date.now() } as const;
    writeFileSync(file(), JSON.stringify([{ scope: t.scope, id: t.ids[1], engine: "codex", at: 1, owner, cmd: { type: "start-session", cwd: dir, engine: "codex", task: { id: t.ids[1] } } }]));
    n.q.restore((o) => (o.kind === "event" ? watcher.resume(o) : {}));
    n.q.release();
    await settle();
    expect(n.events.filter((e) => e.type === "error")).toMatchObject([{ message: "المحرّك غير متاح." }]);
    expect(readTasks(t.scope).some((x) => x.id === t.ids[1])).toBe(false);
    n.q.stop();
  });
});
