import { mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import path from "node:path";
import {
  SCHEDULE_DEFAULT_TZ,
  checkScheduleInput,
  isValidTime,
  isValidTimeZone,
  SCHEDULE_DAILY,
  checkRepeat,
  lastSlotOf,
  missedSlot,
  nextRunOf,
  type ScheduleRepeat,
  type ProjectSchedule,
  type ScheduleLastRun,
  type ScheduleResult,
} from "@seework/shared";
import { appendActivity } from "./activity.js";
import { atomicWriteFileSync } from "./atomic.js";
import { projectKey } from "./brain.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";
import { TaskError, readBoard, type EnqueueResult } from "./tasks.js";

/**
 * «الجدولة»: جدول واحد لكل مشروع (مرة واحدة، يومي، أيام العمل، أسبوعي، شهري)، في <مجلد البيانات>/schedules/<مفتاح المشروع>.json.
 * يشتغل فقط والخادم شغّال: موعد يفوت والخادم مطفي ينعلّم «فات» عند التشغيل التالي ولا يُشغَّل.
 * قائمة المهام تنقرأ وقت التنفيذ: يشغّل المهام «الجديدة» في القائمة الآن، مو لقطة وقت الإعداد.
 */

const log = scope("tasks");

const dirOf = () => path.join(userDataDir(), "schedules");
const fileOf = (dir: string) => path.join(dirOf(), `${projectKey(dir)}.json`);

/** الموعد يُنفَّذ لو مضى أقل من هذي المدة؛ أكثر منها (نوم الجهاز مثلاً) = فات */
export const SCHEDULE_GRACE_MS = 2 * 60_000;
/** فاصل فحص المواعيد */
export const SCHEDULE_TICK_MS = 15_000;

export interface StoredSchedule {
  dir: string;
  listId: string;
  time: string;
  timeZone: string;
  enabled: boolean;
  /** القديم بلا تكرار يُقرأ يومياً */
  repeat: ScheduleRepeat;
  /** آخر موعد حُسب (نُفّذ أو فات أو سبق الإعداد)؛ اللي بعده هو اللي ينتظر */
  handledUntil: number;
  lastRun?: ScheduleLastRun;
}

const RESULTS: readonly ScheduleResult[] = ["started", "skipped", "failed", "missed"];

function parse(raw: unknown): StoredSchedule | null {
  const r = raw as Partial<StoredSchedule> | null;
  if (!r || typeof r !== "object" || typeof r.dir !== "string" || typeof r.listId !== "string" || !isValidTime(r.time)) return null;
  const lr = r.lastRun as Partial<ScheduleLastRun> | undefined;
  const lastRun: ScheduleLastRun | undefined =
    lr && typeof lr.at === "number" && RESULTS.includes(lr.result as ScheduleResult)
      ? { at: lr.at, result: lr.result as ScheduleResult, ...(typeof lr.reason === "string" ? { reason: lr.reason } : {}), ...(typeof lr.tasks === "number" ? { tasks: lr.tasks } : {}) }
      : undefined;
  return {
    dir: r.dir,
    listId: r.listId,
    time: r.time,
    timeZone: isValidTimeZone(r.timeZone) ? r.timeZone : SCHEDULE_DEFAULT_TZ,
    enabled: r.enabled === true,
    repeat: checkRepeat(r.repeat) ?? SCHEDULE_DAILY,
    handledUntil: typeof r.handledUntil === "number" ? r.handledUntil : 0,
    ...(lastRun ? { lastRun } : {}),
  };
}

export function readSchedule(dir: string): StoredSchedule | null {
  const file = fileOf(dir);
  try {
    const s = parse(JSON.parse(readFileSync(file, "utf8")));
    if (s) return { ...s, dir };
    throw new Error("صيغة غير صالحة");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      log.warn("ملف الجدولة تالف؛ حفظته جنبه", { data: { reason: (err as Error).message } });
      try {
        renameSync(file, `${file}.corrupt`);
      } catch {
        /* يبقى مكانه */
      }
    }
    return null;
  }
}

function writeSchedule(s: StoredSchedule) {
  mkdirSync(dirOf(), { recursive: true });
  atomicWriteFileSync(fileOf(s.dir), JSON.stringify({ v: 1, ...s, dir: path.resolve(s.dir) }, null, 2));
}

export function allSchedules(): StoredSchedule[] {
  let names: string[] = [];
  try {
    names = readdirSync(dirOf());
  } catch {
    return [];
  }
  const out: StoredSchedule[] = [];
  for (const n of names) {
    if (!/^[0-9a-f]{32}\.json$/.test(n)) continue;
    try {
      const raw = JSON.parse(readFileSync(path.join(dirOf(), n), "utf8")) as { dir?: unknown };
      const s = typeof raw.dir === "string" ? readSchedule(raw.dir) : null;
      if (s) out.push(s);
    } catch {
      /* التالف ينعالج لما ينفتح مشروعه */
    }
  }
  return out;
}

/** كما تراه الواجهة */
export function scheduleView(s: StoredSchedule | null, now: number): ProjectSchedule | null {
  if (!s) return null;
  return { listId: s.listId, time: s.time, timeZone: s.timeZone, enabled: s.enabled, repeat: s.repeat, nextRun: s.enabled ? nextRunOf(s, now) : null, ...(s.lastRun ? { lastRun: s.lastRun } : {}) };
}

/**
 * حفظ الجدول (الإعداد أو التعديل): المواعيد اللي سبقت هذا الحفظ ما تُحسب فايتة ولا تُشغَّل
 * (تفعيل الجدول الساعة 10 ما يشغّل موعد 09:00 اللي مضى).
 */
export function saveSchedule(dir: string, input: unknown, now = Date.now()): StoredSchedule {
  const board = readBoard(dir);
  const c = checkScheduleInput(input, board.lists.map((l) => l.id));
  if (!c.ok) throw new TaskError(c.error);
  const old = readSchedule(dir);
  const s: StoredSchedule = { dir, listId: c.listId, time: c.time, timeZone: c.timeZone, enabled: c.enabled, repeat: c.repeat, handledUntil: lastSlotOf(c, now) ?? 0, ...(old?.lastRun ? { lastRun: old.lastRun } : {}) };
  writeSchedule(s);
  return s;
}

export interface SchedulerDeps {
  /** يدخل المهام الجديدة الطابور (يحترم الاعتماديات والسقف) */
  enqueue(dir: string, taskIds: string[]): EnqueueResult;
  /** كم مكان فاضي الحين (للتوضيح في سبب النتيجة) */
  freeSlots(): number;
  /** تغيّر جدول أو نتيجته (للبث) */
  changed(dir: string): void;
  /** مهام دخلت بجدول (لإشعار الموافقة) */
  scheduled(dir: string, taskIds: string[]): void;
  now?: () => number;
  /** فاصل الفحص (الافتراضي SCHEDULE_TICK_MS) */
  tickMs?: number;
}

/** ينفّذ المواعيد اليومية؛ tick() ينادى كل فترة، وrecover() مرة عند تشغيل الخادم */
export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private now: () => number;

  constructor(private deps: SchedulerDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** تشغيل الخادم: كل موعد فات أثناء الإطفاء ينعلّم «فات» (ما يشتغل) */
  recover() {
    const now = this.now();
    for (const s of allSchedules()) {
      const slot = missedSlot(s, now);
      if (slot !== null) this.record(s, slot, { result: "missed", reason: "الخادم كان مطفياً وقت الموعد؛ ما شُغّلت المهام تلقائياً." });
    }
  }

  start() {
    this.recover();
    this.timer = setInterval(() => this.tick(), this.deps.tickMs ?? SCHEDULE_TICK_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** المواعيد المستحقة الحين تنفّذ؛ الأقدم من المهلة تنعلّم «فات» */
  tick() {
    const now = this.now();
    for (const s of allSchedules()) {
      const slot = missedSlot(s, now);
      if (slot === null) continue;
      if (now - slot > SCHEDULE_GRACE_MS) this.record(s, slot, { result: "missed", reason: "فات الموعد (الجهاز أو الخادم كان متوقفاً)؛ ما شُغّلت المهام تلقائياً." });
      else this.fire(s, slot);
    }
  }

  private fire(s: StoredSchedule, slot: number) {
    const dir = s.dir;
    try {
      const board = readBoard(dir);
      if (!board.lists.some((l) => l.id === s.listId)) return this.record(s, slot, { result: "failed", reason: "القائمة المجدولة انحذفت." });
      // حالة المهام الحين، مو وقت الإعداد
      const ids = board.tasks.filter((t) => t.listId === s.listId && t.status === "new").map((t) => t.id);
      if (!ids.length) return this.record(s, slot, { result: "skipped", reason: "ما فيه مهام جديدة في القائمة." });
      const free = this.deps.freeSlots();
      const r = this.deps.enqueue(dir, ids);
      const entered = r.queued + r.blocked;
      if (!entered) return this.record(s, slot, { result: "skipped", reason: "ما دخلت أي مهمة الطابور." });
      this.deps.scheduled(dir, ids);
      const notes = [r.blocked ? `${r.blocked} تنتظر اعتمادية` : "", r.queued > free ? `${r.queued - free} بانتظار مكان فاضي (السقف)` : ""].filter(Boolean);
      this.record(s, slot, { result: "started", tasks: entered, ...(notes.length ? { reason: notes.join("؛ ") } : {}) });
    } catch (err) {
      log.warn("فشل تشغيل مجدول", { err });
      this.record(s, slot, { result: "failed", reason: (err as Error).message });
    }
  }

  private record(s: StoredSchedule, slot: number, r: { result: ScheduleResult; reason?: string; tasks?: number }) {
    const lastRun: ScheduleLastRun = { at: slot, result: r.result, ...(r.reason ? { reason: r.reason } : {}), ...(r.tasks !== undefined ? { tasks: r.tasks } : {}) };
    writeSchedule({ ...s, handledUntil: slot, lastRun });
    appendActivity({ type: "schedule-run", project: projectKey(s.dir), listId: s.listId, slot, result: r.result, ...(r.reason ? { reason: r.reason } : {}), ...(r.tasks !== undefined ? { tasks: r.tasks } : {}) });
    log.info("موعد مجدول", { data: { result: r.result } });
    this.deps.changed(s.dir);
  }
}
