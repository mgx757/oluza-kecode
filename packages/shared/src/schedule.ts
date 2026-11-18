/**
 * «الجدولة»: جدول يومي واحد لكل مشروع (قائمة + وقت HH:MM + منطقة زمنية).
 * الحساب هنا بدالة نقية (بدون ساعة النظام) عشان ينختبر؛ الخادم هو اللي ينفّذ.
 */

export const SCHEDULE_DEFAULT_TZ = "Asia/Riyadh";

/** نتيجة آخر تشغيل مجدول: بدأ / تخطّى (مع السبب) / فشل (مع السبب) / فات (الخادم كان مطفي وقته؛ ما يُشغَّل تلقائياً) */
export type ScheduleResult = "started" | "skipped" | "failed" | "missed";

export const SCHEDULE_RESULT_LABEL: Record<ScheduleResult, string> = { started: "بدأت", skipped: "تخطّت", failed: "فشلت", missed: "فات" };

export interface ScheduleLastRun {
  /** وقت الموعد المجدول (مو وقت التنفيذ) */
  at: number;
  result: ScheduleResult;
  reason?: string;
  /** عدد المهام اللي دخلت الطابور أو الانتظار (لنتيجة «بدأت») */
  tasks?: number;
}

/** الجدول كما تراه الواجهة */
export interface ProjectSchedule {
  listId: string;
  /** HH:MM بتوقيت المنطقة */
  time: string;
  timeZone: string;
  enabled: boolean;
  /** الموعد الجاي (null لو معطّل) */
  nextRun: number | null;
  lastRun?: ScheduleLastRun;
}

export const isValidTime = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

export function isValidTimeZone(v: unknown): v is string {
  if (typeof v !== "string" || !v || v.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function parts(utcMs: number, tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    fmtCache.set(tz, f);
  }
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(utcMs))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** فرق المنطقة عن UTC بالملي ثانية في لحظة معيّنة */
export function tzOffsetMs(utcMs: number, tz: string): number {
  const p = parts(utcMs, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000;
}

/** لحظة UTC لوقت محلي في منطقة. وقت يتكرر (نهاية التوقيت الصيفي) = أوله؛ وقت ما يوجد (بدايته) = بعد الفجوة */
export function zonedTimeToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const DAY = 86_400_000;
  const offs = [...new Set([tzOffsetMs(guess - DAY, tz), tzOffsetMs(guess + DAY, tz)])];
  const valid = offs.map((o) => guess - o).filter((c) => tzOffsetMs(c, tz) === guess - c);
  if (valid.length) return Math.min(...valid);
  return guess - Math.min(...offs);
}

/** موعد اليوم المحلي (حسب تاريخ `ref` في المنطقة) مزاحاً بـ dayShift أيام */
function slotOn(ref: number, dayShift: number, time: string, tz: string): number {
  const p = parts(ref, tz);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day + dayShift));
  const [h, m] = time.split(":").map(Number);
  return zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, m, tz);
}

/** أول موعد بعد `after` (صارم) */
export function nextRun(time: string, tz: string, after: number): number {
  for (let k = -1; k <= 2; k++) {
    const t = slotOn(after, k, time, tz);
    if (t > after) return t;
  }
  throw new Error("تعذّر حساب الموعد الجاي");
}

/** آخر موعد قبل `at` أو عنده */
export function lastSlot(time: string, tz: string, at: number): number {
  for (let k = 1; k >= -2; k--) {
    const t = slotOn(at, k, time, tz);
    if (t <= at) return t;
  }
  throw new Error("تعذّر حساب آخر موعد");
}

/**
 * موعد فات والخادم مطفي: آخر موعد (≤ now) أحدث من المحسوب `handledUntil` والجدول مفعّل.
 * يرجّع وقته، أو null لو ما فات شي.
 */
export function missedSlot(s: { time: string; timeZone: string; enabled: boolean; handledUntil: number }, now: number): number | null {
  if (!s.enabled) return null;
  const slot = lastSlot(s.time, s.timeZone, now);
  return slot > s.handledUntil ? slot : null;
}

export type ScheduleCheck = { ok: true; listId: string; time: string; timeZone: string; enabled: boolean } | { ok: false; error: string };

/** تحقق من مدخلات الحفظ */
export function checkScheduleInput(v: unknown, listIds: readonly string[]): ScheduleCheck {
  const x = v as { listId?: unknown; time?: unknown; timeZone?: unknown; enabled?: unknown } | null;
  if (!x || typeof x !== "object") return { ok: false, error: "صيغة الجدول غير صالحة." };
  if (typeof x.listId !== "string" || !listIds.includes(x.listId)) return { ok: false, error: "القائمة غير موجودة." };
  if (!isValidTime(x.time)) return { ok: false, error: "الوقت لازم يكون بصيغة HH:MM (مثل 09:30)." };
  const timeZone = x.timeZone === undefined || x.timeZone === "" ? SCHEDULE_DEFAULT_TZ : x.timeZone;
  if (!isValidTimeZone(timeZone)) return { ok: false, error: "المنطقة الزمنية غير معروفة." };
  if (typeof x.enabled !== "boolean") return { ok: false, error: "حالة التفعيل غير صالحة." };
  return { ok: true, listId: x.listId, time: x.time, timeZone, enabled: x.enabled };
}
