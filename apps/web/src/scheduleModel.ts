import { SCHEDULE_DAILY, SCHEDULE_DEFAULT_TZ, SCHEDULE_RESULT_LABEL, checkRepeat, isValidTime, isValidTimeZone, nextRunsOf, type ProjectSchedule, type ScheduleRepeat, type ScheduleLastRun, type ScheduleResult } from "@seework/shared";
import { getSetting } from "./appSettings";
import type { Tone } from "./tasksModel";

/** مناطق شائعة في القائمة (الرياض أولاً)؛ أي منطقة IANA ثانية تنكتب يدوياً */
export const SCHEDULE_TIME_ZONES: readonly string[] = [SCHEDULE_DEFAULT_TZ, "Asia/Dubai", "Africa/Cairo", "Europe/London", "Europe/Paris", "America/New_York", "America/Los_Angeles", "Asia/Kolkata", "Asia/Tokyo", "UTC"];

/** الوقت بتوقيت المنطقة نفسها (مو توقيت جهاز المستخدم) */
export function whenText(at: number, timeZone: string): string {
  try {
    return new Date(at).toLocaleString("ar", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  } catch {
    return new Date(at).toISOString();
  }
}

/** «الموعد الجاي» */
export function nextRunText(s: Pick<ProjectSchedule, "enabled" | "nextRun" | "timeZone"> | null): string {
  if (!s) return "ما فيه جدول.";
  if (!s.enabled || s.nextRun === null) return "معطّل";
  return whenText(s.nextRun, s.timeZone);
}

/** «آخر تشغيل مجدول»: النتيجة ووقت الموعد والسبب */
export function lastRunText(l: ScheduleLastRun | undefined, timeZone: string): string {
  if (!l) return "ما اشتغل بعد.";
  return `${SCHEDULE_RESULT_LABEL[l.result]} — ${whenText(l.at, timeZone)}${l.reason ? ` — ${l.reason}` : ""}`;
}

export const lastRunTone = (r: ScheduleResult): Tone => (r === "started" ? "success" : r === "failed" ? "danger" : r === "missed" ? "warning" : "neutral");

export interface ScheduleForm {
  listId: string;
  repeat: ScheduleRepeat;
  time: string;
  timeZone: string;
  enabled: boolean;
}

/** القيم الابتدائية للنموذج: الجدول الحالي، أو الافتراضي (الرياض، 09:00، معطّل لين تفعّله) */
export function initialScheduleForm(s: ProjectSchedule | null, listId: string): ScheduleForm {
  return s ? { listId: s.listId, repeat: s.repeat ?? SCHEDULE_DAILY, time: s.time, timeZone: s.timeZone, enabled: s.enabled } : { listId, repeat: SCHEDULE_DAILY, time: "09:00", timeZone: getSetting<string>("tasks.timeZone") || SCHEDULE_DEFAULT_TZ, enabled: true };
}

/** سبب عدم صلاحية النموذج (null = صالح) */
export function scheduleProblem(f: ScheduleForm, listIds: readonly string[]): string | null {
  if (!listIds.includes(f.listId)) return "اختر قائمة.";
  if (f.repeat.kind === "weekly" && !f.repeat.days.length) return "اختر يوماً واحداً على الأقل.";
  if (!checkRepeat(f.repeat)) return f.repeat.kind === "once" ? "اختر تاريخاً صحيحاً." : "التكرار غير صالح.";
  if (!isValidTime(f.time)) return "اكتب الوقت بصيغة HH:MM.";
  if (!isValidTimeZone(f.timeZone)) return "المنطقة الزمنية غير معروفة (مثل Asia/Riyadh).";
  return null;
}

/** نص إشعار «مهمة مجدولة تنتظر موافقتك» */
export function attentionNotice(a: { title: string }): { title: string; body: string } {
  return { title: "مهمة مجدولة تنتظر موافقتك", body: a.title };
}

export const REPEAT_KINDS: readonly { kind: ScheduleRepeat["kind"]; label: string }[] = [
  { kind: "once", label: "مرة واحدة" },
  { kind: "daily", label: "يومياً" },
  { kind: "weekdays", label: "أيام العمل (الأحد–الخميس)" },
  { kind: "weekly", label: "أسبوعياً" },
  { kind: "monthly", label: "شهرياً" },
];

/** أيام الأسبوع بترتيب الأسبوع العربي (الأحد أولاً)؛ الرقم = getUTCDay */
export const WEEK_DAYS: readonly { n: number; label: string; short: string }[] = [
  { n: 0, label: "أحد", short: "أحد" },
  { n: 1, label: "اثنين", short: "اثنين" },
  { n: 2, label: "ثلاثاء", short: "ثلاثاء" },
  { n: 3, label: "أربعاء", short: "أربعاء" },
  { n: 4, label: "خميس", short: "خميس" },
  { n: 5, label: "جمعة", short: "جمعة" },
  { n: 6, label: "سبت", short: "سبت" },
];

/** تغيير نوع التكرار بقيم ابتدائية معقولة */
export function repeatOfKind(kind: ScheduleRepeat["kind"], now = Date.now()): ScheduleRepeat {
  if (kind === "once") return { kind, date: new Date(now + 86_400_000).toISOString().slice(0, 10) };
  if (kind === "weekly") return { kind, days: [0] };
  if (kind === "monthly") return { kind, day: 1 };
  return { kind };
}

/** «9:00 ص» */
export function timeText(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, "0")} ${h < 12 ? "ص" : "م"}`;
}

/** «كل أحد وثلاثاء» ثم الوقت: «يعمل كل أحد وثلاثاء 9:00 ص» */
export function schedulePreview(f: Pick<ScheduleForm, "repeat" | "time">): string {
  const t = timeText(f.time);
  const r = f.repeat;
  switch (r.kind) {
    case "once":
      return `يعمل مرة واحدة يوم ${r.date} ${t}`;
    case "daily":
      return `يعمل كل يوم ${t}`;
    case "weekdays":
      return `يعمل كل يوم عمل (الأحد–الخميس) ${t}`;
    case "weekly": {
      const names = WEEK_DAYS.filter((d) => r.days.includes(d.n)).map((d) => d.label);
      return `يعمل كل ${names.length > 1 ? `${names.slice(0, -1).join("، ")} و${names[names.length - 1]}` : (names[0] ?? "—")} ${t}`;
    }
    case "monthly":
      return `يعمل يوم ${r.day} من كل شهر ${t}${r.day > 28 ? " (آخر يوم لو الشهر أقصر)" : ""}`;
  }
}

/** المواعيد الجاية (3) بتوقيت المنطقة */
export const upcomingRuns = (f: ScheduleForm, now = Date.now(), n = 3): string[] => (isValidTimeZone(f.timeZone) && isValidTime(f.time) && checkRepeat(f.repeat) ? nextRunsOf(f, now, n).map((t) => whenText(t, f.timeZone)) : []);

/** نص تكرار الجدول الحالي (للحالة والنظرة العامة) */
export const repeatLabel = (r: ScheduleRepeat | undefined): string => REPEAT_KINDS.find((k) => k.kind === (r ?? SCHEDULE_DAILY).kind)?.label ?? "يومياً";
