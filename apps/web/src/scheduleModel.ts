import { SCHEDULE_DEFAULT_TZ, SCHEDULE_RESULT_LABEL, isValidTime, isValidTimeZone, type ProjectSchedule, type ScheduleLastRun, type ScheduleResult } from "@kecode/shared";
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
  time: string;
  timeZone: string;
  enabled: boolean;
}

/** القيم الابتدائية للنموذج: الجدول الحالي، أو الافتراضي (الرياض، 09:00، معطّل لين تفعّله) */
export function initialScheduleForm(s: ProjectSchedule | null, listId: string): ScheduleForm {
  return s ? { listId: s.listId, time: s.time, timeZone: s.timeZone, enabled: s.enabled } : { listId, time: "09:00", timeZone: getSetting<string>("tasks.timeZone") || SCHEDULE_DEFAULT_TZ, enabled: true };
}

/** سبب عدم صلاحية النموذج (null = صالح) */
export function scheduleProblem(f: ScheduleForm, listIds: readonly string[]): string | null {
  if (!listIds.includes(f.listId)) return "اختر قائمة.";
  if (!isValidTime(f.time)) return "اكتب الوقت بصيغة HH:MM.";
  if (!isValidTimeZone(f.timeZone)) return "المنطقة الزمنية غير معروفة (مثل Asia/Riyadh).";
  return null;
}

/** نص إشعار «مهمة مجدولة تنتظر موافقتك» */
export function attentionNotice(a: { title: string }): { title: string; body: string } {
  return { title: "مهمة مجدولة تنتظر موافقتك", body: a.title };
}
