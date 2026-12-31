import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ENGINES, MAX_SCHEDULE_KEEP, toApprovalMode, type ScheduleRun, type TaskSchedule } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { normalizeModel } from "./sessionSupport.js";
import { MAX_TASK_DETAIL, MAX_TASK_TITLE, TasksError } from "./tasks.js";
import { parseLimits } from "./workLimits.js";

/**
 * المهام المجدولة: مهمة تتكرر في وقت وأيام محددة، لكل مشروع
 * (<مجلد البيانات>/schedules/<مفتاح المشروع>.json، مو في المستودع). التوقيت بتوقيت الجهاز.
 * هنا التخزين وحساب المواعيد بس؛ التشغيل في taskScheduler.ts
 */

export const MAX_SCHEDULES = 20;

/** handled: آخر موعد انتهينا منه (بدأ أو انتخطى أو فات)، فما يشتغل الموعد مرتين */
export type StoredSchedule = Omit<TaskSchedule, "next"> & { handled: number };

interface SchedulesFile {
  dir: string;
  schedules: StoredSchedule[];
}

const schedulesDir = () => path.join(userDataDir(), "schedules");
const fileFor = (scope: string) => path.join(schedulesDir(), `${scope}.json`);
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** YYYY-MM-DD لليوم المحلي */
export const localDate = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

type Slot = Pick<TaskSchedule, "time" | "days" | "date">;

/** موعد الجدولة اللي لمرة وحدة، أو null لو التاريخ مو صحيح (مثل 2026-02-31) */
function onceAt(s: Slot): number | null {
  const [, y, mo, d] = DATE.exec(s.date ?? "") ?? [];
  const [, h, m] = TIME.exec(s.time) ?? [];
  if (!y || !h) return null;
  const at = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(m));
  return localDate(at.getTime()) === s.date ? at.getTime() : null;
}

const isSchedule = (x: unknown): x is StoredSchedule => {
  const s = x as StoredSchedule;
  return !!s && typeof s.id === "string" && typeof s.title === "string" && typeof s.time === "string" && TIME.test(s.time) && Array.isArray(s.days) && typeof s.handled === "number";
};

function readFile(file: string): SchedulesFile | null {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as SchedulesFile;
    return typeof raw.dir === "string" && Array.isArray(raw.schedules) ? { dir: raw.dir, schedules: raw.schedules.filter(isSchedule) } : null;
  } catch {
    return null;
  }
}

export const readSchedules = (scope: string): StoredSchedule[] => readFile(fileFor(scope))?.schedules ?? [];

/** كل المشاريع اللي فيها جدولة، حتى اللي ما لها محادثة مفتوحة */
export function allSchedules(): Array<{ scope: string } & SchedulesFile> {
  let files: string[];
  try {
    files = readdirSync(schedulesDir()).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return files.flatMap((f) => {
    const got = readFile(path.join(schedulesDir(), f));
    return got ? [{ scope: f.slice(0, -5), ...got }] : [];
  });
}

function write(scope: string, dir: string, schedules: StoredSchedule[]) {
  mkdirSync(schedulesDir(), { recursive: true });
  const file = fileFor(scope);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ dir, schedules } satisfies SchedulesFile, null, 1));
  renameSync(tmp, file);
}

/** موعد الجدولة في يوم يبعد offset عن اليوم، أو null لو اليوم مو من أيامها */
function slotOn(s: Slot, now: number, offset: number): number | null {
  const [, h, m] = TIME.exec(s.time)!;
  const d = new Date(now);
  // بناء التاريخ من أجزائه (مو جمع 24 ساعة) يحترم التوقيت الصيفي
  const at = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, Number(h), Number(m));
  return s.days.includes(at.getDay()) ? at.getTime() : null;
}

/** آخر موعد وصل وقته */
export function lastSlot(s: Slot, now: number): number | null {
  if (s.date) {
    const at = onceAt(s);
    return at !== null && at <= now ? at : null;
  }
  for (let i = 0; i >= -7; i--) {
    const at = slotOn(s, now, i);
    if (at !== null && at <= now) return at;
  }
  return null;
}

/** الموعد الجاي */
export function nextSlot(s: Slot, now: number): number | null {
  if (s.date) {
    const at = onceAt(s);
    return at !== null && at > now ? at : null;
  }
  for (let i = 0; i <= 7; i++) {
    const at = slotOn(s, now, i);
    if (at !== null && at > now) return at;
  }
  return null;
}

/** الشكل اللي يروح للواجهة */
export function publicSchedules(scope: string, now = Date.now()): TaskSchedule[] {
  return readSchedules(scope).map(({ handled: _handled, ...s }) => {
    const next = s.paused ? null : nextSlot(s, now);
    return { ...s, ...(next ? { next } : {}) };
  });
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** يضيف جدولة أو يعدّلها (id). التعديل يبدأ من الموعد الجاي: ما يشغّل موعد اليوم اللي فات */
export function saveSchedule(scope: string, dir: string, input: unknown, now = Date.now()): StoredSchedule[] {
  const i = (input ?? {}) as Partial<Record<keyof TaskSchedule, unknown>>;
  const schedules = readSchedules(scope);
  const old = i.id === undefined ? undefined : schedules.find((s) => s.id === i.id);
  if (i.id !== undefined && !old) throw new TasksError("الجدولة غير موجودة (ربما حُذفت من نافذة أخرى).");
  if (!old && schedules.length >= MAX_SCHEDULES) throw new TasksError(`أقصى عدد ${MAX_SCHEDULES} مهمة مجدولة في المشروع.`);
  const title = text(i.title, MAX_TASK_TITLE).replace(/\s+/g, " ");
  if (!title) throw new TasksError("عنوان المهمة فارغ.");
  if (typeof i.time !== "string" || !TIME.test(i.time)) throw new TasksError("وقت الجدولة غير صالح.");
  const date = i.date === undefined ? undefined : String(i.date);
  if (date !== undefined) {
    const at = onceAt({ time: i.time, days: [], date });
    if (at === null) throw new TasksError("اختر يوماً وتاريخاً صالحين.");
    // الإيقاف المؤقت بعد الموعد مسموح؛ ما يشتغل شي
    if (at <= now && i.paused !== true) throw new TasksError("هذا الوقت مضى. اختر وقتاً قادماً.");
  }
  const days = date !== undefined ? [] : Array.isArray(i.days) ? [...new Set(i.days)].filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6).sort() : [];
  if (date === undefined && !days.length) throw new TasksError("اختر يوماً واحداً على الأقل.");
  // التذكير ما يشغّل محرّك، فما يوقفه محرّك ناقص
  const remind = i.remind === true;
  const engine = ENGINES.find((e) => e.id === i.engine && e.available)?.id ?? (remind ? ENGINES[0]!.id : undefined);
  if (!engine) throw new TasksError("المحرّك غير متاح.");
  if (toApprovalMode(i.approvalMode) !== "partial") throw new TasksError("المهمة التي تبدأ تلقائياً لا تقبل وضع «الوصول الكامل».");
  let model: string | undefined;
  // بدون الحقل (تعديل من الجوال أو إيقاف مؤقت) يبقى السقف السابق، والفاضي يشيله
  let limits = old?.limits;
  try {
    model = normalizeModel(i.model);
    if (i.limits !== undefined) limits = parseLimits(i.limits);
  } catch (err) {
    throw new TasksError((err as Error).message);
  }
  if (i.keep !== undefined && !(Number.isInteger(i.keep) && (i.keep as number) >= 1 && (i.keep as number) <= MAX_SCHEDULE_KEEP)) throw new TasksError("عدد المحادثات المحفوظة غير صالح.");
  const detail = text(i.detail, MAX_TASK_DETAIL);
  const next: StoredSchedule = {
    id: old?.id ?? randomUUID(),
    title,
    ...(detail ? { detail } : {}),
    ...(remind ? { remind: true as const } : {}),
    engine,
    ...(model ? { model } : {}),
    approvalMode: "partial",
    lang: i.lang === "en" ? "en" : "ar",
    time: i.time,
    days,
    ...(date !== undefined ? { date } : {}),
    ...(i.catchUp === true ? { catchUp: true as const } : {}),
    ...(i.keep !== undefined ? { keep: i.keep as number } : {}),
    ...(limits && Object.keys(limits).length ? { limits } : {}),
    ...(i.paused === true ? { paused: true as const } : {}),
    createdAt: old?.createdAt ?? now,
    ...(old?.last ? { last: old.last } : {}),
    handled: now,
  };
  const out = old ? schedules.map((s) => (s.id === old.id ? next : s)) : [...schedules, next];
  write(scope, dir, out);
  return out;
}

export function deleteSchedule(scope: string, dir: string, id: unknown): StoredSchedule[] {
  const out = readSchedules(scope).filter((s) => s.id !== id);
  write(scope, dir, out);
  return out;
}

/** يسجّل موعد انتهينا منه أو نتيجته. الجدولة ممكن تنحذف أو تتعدل أثناء البدء، فنقرأ الملف من جديد */
export function recordRun(scope: string, dir: string, id: string, patch: { handled?: number; last?: ScheduleRun }): void {
  const schedules = readSchedules(scope);
  const s = schedules.find((x) => x.id === id);
  if (!s) return;
  if (patch.handled !== undefined) s.handled = Math.max(s.handled, patch.handled);
  if (patch.last) s.last = patch.last;
  write(scope, dir, schedules);
}
