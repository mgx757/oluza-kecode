/** تواريخ المحادثات: فاصل اليوم ووقت الرسالة (بدون React، قابلة للاختبار) */

export type DateGroup = "today" | "yesterday" | "week" | "older";

const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** مجموعة التاريخ لوقت آخر نشاط: اليوم، أمس، آخر ٧ أيام، أقدم (بالتوقيت المحلي) */
export function dateGroup(ts: number, now = Date.now()): DateGroup {
  const today = startOfDay(now);
  if (ts >= today) return "today";
  const day = 86_400_000;
  if (ts >= today - day) return "yesterday";
  if (ts >= today - 6 * day) return "week";
  return "older";
}

/** نفس اليوم بالتوقيت المحلي */
export const sameDay = (a: number, b: number) => startOfDay(a) === startOfDay(b);

/** عنوان فاصل اليوم في المحادثة: اليوم، أمس، أو التاريخ */
export function dayLabel(ts: number, now = Date.now()): string {
  const g = dateGroup(ts, now);
  if (g === "today") return "اليوم";
  if (g === "yesterday") return "أمس";
  return new Date(ts).toLocaleDateString("ar", { weekday: "long", day: "numeric", month: "long", ...(new Date(ts).getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) });
}

/** وقت الرسالة القصير (س:د) */
export const timeLabel = (ts: number) => new Date(ts).toLocaleTimeString("ar", { hour: "numeric", minute: "2-digit" });
