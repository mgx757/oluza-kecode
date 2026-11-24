import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { activityFile, readActivity } from "../src/activity.js";
import { projectKey } from "../src/brain.js";
import { SCHEDULE_GRACE_MS, Scheduler, readSchedule, saveSchedule, scheduleView } from "../src/schedule.js";
import { TaskError, TaskRunner, deleteList, readBoard, saveList, saveTask, tasksDir, transition } from "../src/tasks.js";

const T = (s: string) => Date.parse(s);
// 09:00 بالرياض = 06:00 UTC
const SLOT = T("2026-11-19T06:00:00Z");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-sched-proj-"));
  rmSync(activityFile(), { force: true });
  rmSync(tasksDir(), { recursive: true, force: true });
  rmSync(path.join(process.env.SEEWORK_DATA_DIR!, "schedules"), { recursive: true, force: true });
});

const add = (title: string, extra: Record<string, unknown> = {}) => saveTask(dir, { listId: "default", title, description: title, engine: "claude-code", approvalMode: "protected", ...extra });
const cfg = (extra: Record<string, unknown> = {}) => ({ listId: "default", time: "09:00", timeZone: "Asia/Riyadh", enabled: true, ...extra });
const runs = () => readActivity().filter((e) => e.type === "schedule-run");

/** مشغّل حقيقي بجلسات وهمية (ما تنتهي)، وساعة يدوية */
function setup(concurrency = 3) {
  const started: string[] = [];
  const changedDirs: string[] = [];
  const marked: string[] = [];
  const runner = new TaskRunner({
    concurrency: () => concurrency,
    changed: () => {},
    start: async (_d, task) => {
      started.push(task.title);
      return { sessionId: `s-${task.id}` };
    },
  });
  let now = T("2026-11-19T00:00:00Z");
  const sched = new Scheduler({
    enqueue: (d, ids) => runner.enqueue(d, ids),
    freeSlots: () => Math.max(0, concurrency - runner.runningCount),
    changed: (d) => void changedDirs.push(d),
    scheduled: (_d, ids) => void marked.push(...ids),
    now: () => now,
  });
  return { runner, sched, started, changedDirs, marked, setNow: (t: number) => void (now = t) };
}
const settle = () => new Promise((r) => setTimeout(r, 30));

describe("حفظ الجدول", () => {
  it("الافتراضي الرياض، والحقول تنحفظ، والموعد الجاي يُحسب", () => {
    saveSchedule(dir, { listId: "default", time: "09:00", enabled: true }, T("2026-11-19T00:00:00Z"));
    const s = readSchedule(dir)!;
    expect(s).toMatchObject({ listId: "default", time: "09:00", timeZone: "Asia/Riyadh", enabled: true });
    expect(new Date(scheduleView(s, T("2026-11-19T00:00:00Z"))!.nextRun!).toISOString()).toBe("2026-11-19T06:00:00.000Z");
    expect(scheduleView({ ...s, enabled: false }, SLOT)!.nextRun).toBeNull();
    expect(scheduleView(null, SLOT)).toBeNull();
  });

  it("يرفض قائمة غير موجودة أو وقتاً أو منطقة غير صالحة", () => {
    expect(() => saveSchedule(dir, cfg({ listId: "nope" }))).toThrow(TaskError);
    expect(() => saveSchedule(dir, cfg({ time: "25:00" }))).toThrow(/HH:MM/);
    expect(() => saveSchedule(dir, cfg({ timeZone: "Mars/Base" }))).toThrow(/المنطقة/);
    expect(readSchedule(dir)).toBeNull();
  });

  it("تفعيل الجدول بعد موعد اليوم ما يشغّل ولا يعلّم فات", () => {
    saveSchedule(dir, cfg(), T("2026-11-19T08:00:00Z"));
    const { sched, setNow } = setup();
    add("A");
    setNow(T("2026-11-19T08:01:00Z"));
    sched.recover();
    sched.tick();
    expect(runs()).toHaveLength(0);
  });
});

describe("التنفيذ: حالة المهام وقت الموعد", () => {
  it("يشغّل «الجديدة» الموجودة وقت الموعد، مو اللي كانت وقت الإعداد", async () => {
    const a = add("A");
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    // بعد الإعداد: A اكتملت (راجعتها يدوياً)، وانضافت B جديدة
    transition(dir, a.id, "queued");
    transition(dir, a.id, "running");
    transition(dir, a.id, "review");
    transition(dir, a.id, "done");
    add("B");
    const { sched, started, setNow, marked } = setup();
    setNow(SLOT + 1000);
    sched.tick();
    await settle();
    expect(started).toEqual(["B"]);
    expect(marked).toHaveLength(1);
    expect(readSchedule(dir)!.lastRun).toMatchObject({ at: SLOT, result: "started", tasks: 1 });
  });

  it("ما يشغّل مهام قوائم ثانية ولا غير الجديدة (فاشلة...)", async () => {
    const other = saveList(dir, { name: "ثانية" });
    add("في الثانية", { listId: other.id });
    const f = add("فاشلة");
    transition(dir, f.id, "queued");
    transition(dir, f.id, "running");
    transition(dir, f.id, "failed", { reason: "x" });
    add("جديدة");
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    const { sched, started, setNow } = setup();
    setNow(SLOT + 500);
    sched.tick();
    await settle();
    expect(started).toEqual(["جديدة"]);
    expect(readBoard(dir).tasks.find((t) => t.title === "فاشلة")!.status).toBe("failed");
  });

  it("يحترم الاعتماديات: المعتمدة تنتظر وما تبدأ قبل اعتماديتها", async () => {
    const a = add("A");
    add("B", { dependsOn: [a.id] });
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    const { sched, started, setNow } = setup();
    setNow(SLOT);
    sched.tick();
    await settle();
    expect(started).toEqual(["A"]);
    expect(readBoard(dir).tasks.find((t) => t.title === "B")!.status).toBe("blocked");
    expect(readSchedule(dir)!.lastRun).toMatchObject({ result: "started", tasks: 2, reason: "1 تنتظر اعتمادية" });
  });

  it("يحترم السقف: الزائد ينتظر في الطابور ويُذكر في السبب", async () => {
    for (const n of ["A", "B", "C"]) add(n);
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    const { sched, started, runner, setNow } = setup(1);
    setNow(SLOT);
    sched.tick();
    await settle();
    expect(started).toEqual(["A"]);
    expect(runner.queued).toHaveLength(2);
    expect(readSchedule(dir)!.lastRun).toMatchObject({ result: "started", tasks: 3, reason: "2 بانتظار مكان فاضي (السقف)" });
  });

  it("بدون مهام جديدة = تخطّى بسبب", () => {
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    const { sched, started, setNow } = setup();
    setNow(SLOT);
    sched.tick();
    expect(started).toEqual([]);
    expect(readSchedule(dir)!.lastRun).toMatchObject({ at: SLOT, result: "skipped", reason: "ما فيه مهام جديدة في القائمة." });
  });

  it("القائمة انحذفت = فشل بسبب", () => {
    const l = saveList(dir, { name: "مؤقتة" });
    saveSchedule(dir, cfg({ listId: l.id }), T("2026-11-19T00:00:00Z"));
    deleteList(dir, l.id);
    const { sched, setNow } = setup();
    setNow(SLOT);
    sched.tick();
    expect(readSchedule(dir)!.lastRun).toMatchObject({ result: "failed", reason: "القائمة المجدولة انحذفت." });
  });

  it("خطأ غير متوقع في التشغيل = فشل بسبب (ما يطيح الخادم)", () => {
    add("A");
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    const sched = new Scheduler({
      enqueue: () => {
        throw new Error("انفجر");
      },
      freeSlots: () => 1,
      changed: () => {},
      scheduled: () => {},
      now: () => SLOT,
    });
    expect(() => sched.tick()).not.toThrow();
    expect(readSchedule(dir)!.lastRun).toMatchObject({ result: "failed", reason: "انفجر" });
  });

  it("كل موعد ينفّذ مرة وحدة، واليوم التالي موعد جديد، وكل تشغيل له حدث نشاط", async () => {
    add("A");
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    const { sched, setNow, changedDirs } = setup();
    setNow(SLOT + 1000);
    sched.tick();
    sched.tick();
    expect(runs()).toHaveLength(1);
    await settle();
    add("B");
    setNow(SLOT + 86_400_000 + 1000);
    sched.tick();
    expect(runs()).toHaveLength(2);
    expect(runs()[1]).toMatchObject({ slot: SLOT + 86_400_000, result: "started", project: projectKey(dir) });
    expect(changedDirs.length).toBe(2);
  });

  it("معطّل = ما يشتغل", () => {
    add("A");
    saveSchedule(dir, cfg({ enabled: false }), T("2026-11-19T00:00:00Z"));
    const { sched, started, setNow } = setup();
    setNow(SLOT + 1000);
    sched.tick();
    expect(started).toEqual([]);
    expect(runs()).toHaveLength(0);
  });
});

describe("الموعد الفائت", () => {
  it("الخادم يشتغل بعد الموعد: «فات» ولا يُشغَّل (حتى لو قريب من الموعد)", async () => {
    add("A");
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    const { sched, started, setNow } = setup();
    setNow(SLOT + 30_000);
    sched.recover();
    await settle();
    expect(started).toEqual([]);
    expect(readBoard(dir).tasks[0].status).toBe("new");
    expect(readSchedule(dir)!.lastRun).toMatchObject({ at: SLOT, result: "missed" });
    expect(runs()).toMatchObject([{ result: "missed", slot: SLOT }]);
    // ما يتكرر في فحص لاحق
    sched.tick();
    expect(runs()).toHaveLength(1);
  });

  it("أيام فاتت: يُسجَّل آخر موعد فقط", () => {
    saveSchedule(dir, cfg(), T("2026-11-10T00:00:00Z"));
    const { sched, setNow } = setup();
    setNow(T("2026-11-19T10:00:00Z"));
    sched.recover();
    expect(readSchedule(dir)!.lastRun).toMatchObject({ at: SLOT, result: "missed" });
    expect(runs()).toHaveLength(1);
  });

  it("الجهاز نام وقت الموعد وصحي بعد المهلة: يُعلَّم فات في الفحص ولا يُشغَّل", async () => {
    add("A");
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    const { sched, started, setNow } = setup();
    setNow(SLOT + SCHEDULE_GRACE_MS + 1000);
    sched.tick();
    await settle();
    expect(started).toEqual([]);
    expect(readSchedule(dir)!.lastRun?.result).toBe("missed");
  });

  it("بعد تشغيل فات، الموعد التالي ينفّذ عادي", async () => {
    add("A");
    saveSchedule(dir, cfg(), T("2026-11-19T00:00:00Z"));
    const { sched, started, setNow } = setup();
    setNow(SLOT + 3_600_000);
    sched.recover();
    setNow(SLOT + 86_400_000 + 1000);
    sched.tick();
    await settle();
    expect(started).toEqual(["A"]);
    expect(runs().map((r) => r.result)).toEqual(["missed", "started"]);
  });
});
