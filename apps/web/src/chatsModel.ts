/** صفحة المحادثات: تجميع القائمة بالتاريخ والبحث فيها (بدون React، قابلة للاختبار) */

export type DateGroup = "today" | "yesterday" | "week" | "older";

export const DATE_GROUP_LABEL: Record<DateGroup, string> = { today: "اليوم", yesterday: "أمس", week: "هذا الأسبوع", older: "أقدم" };
export const DATE_GROUPS: DateGroup[] = ["today", "yesterday", "week", "older"];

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

/** يوزّع العناصر على المجموعات بترتيبها (المجموعات الفاضية ما ترجع) */
export function groupByDate<T>(items: T[], at: (x: T) => number, now = Date.now()): { group: DateGroup; items: T[] }[] {
  const m = new Map<DateGroup, T[]>();
  for (const x of items) {
    const g = dateGroup(at(x), now);
    (m.get(g) ?? m.set(g, []).get(g)!).push(x);
  }
  return DATE_GROUPS.filter((g) => m.has(g)).map((group) => ({ group, items: m.get(group)! }));
}

/** بحث بسيط بدون حساسية لحالة الأحرف في كل الحقول */
export function matches(q: string, ...fields: (string | undefined)[]): boolean {
  const t = q.trim().toLowerCase();
  if (!t) return true;
  return fields.some((f) => !!f && f.toLowerCase().includes(t));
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

/** عرض قائمة المحادثات: بين الحدّين */
export const LIST_MIN = 220;
export const LIST_MAX = 420;
export const LIST_DEFAULT = 280;
export const clampListWidth = (w: number) => Math.round(Math.min(LIST_MAX, Math.max(LIST_MIN, w)));
