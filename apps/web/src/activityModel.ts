import { matchActivity, type ActivityFilter, type ActivityRecord } from "@kecode/shared";

export interface ActivityRow {
  id: string;
  rec: ActivityRecord;
}

/** حالة صفحة النشاط عند الواجهة: العرض الحالي (صفحات متراكمة) + إعدادات الاحتفاظ */
export interface ActivityState {
  /** رقم الطلب الحالي؛ الردود بغيره (مرشّح قديم) تُهمل */
  reqId: string;
  rows: ActivityRow[];
  next: string | null;
  loading: boolean;
  /** أرشيف مفتوح (YYYY-MM) أو null = السجل الحالي */
  archive: string | null;
  projects: Record<string, { name: string; dir: string }>;
  archives: { month: string; bytes: number }[];
  keepDays: number;
  /** نتيجة آخر أرشفة (للإشعار) */
  rotated: number;
  settingsError?: string;
}

export const emptyActivity = (): ActivityState => ({ reqId: "", rows: [], next: null, loading: false, archive: null, projects: {}, archives: [], keepDays: 90, rotated: 0 });

/** بداية عرض جديد (مرشّح/أرشيف تغيّر): يفرّغ الصفوف ويحجز رقم الطلب */
export const startActivity = (s: ActivityState, reqId: string, archive: string | null): ActivityState => ({ ...s, reqId, rows: [], next: null, loading: true, archive });

/** صفحة تالية بنفس العرض: تبقي الصفوف وتضيف بعدها */
export const startMore = (s: ActivityState, reqId: string): ActivityState => ({ ...s, reqId, loading: true });

export function applyPage(s: ActivityState, ev: { reqId: string; events: ActivityRow[]; next: string | null; projects: ActivityState["projects"]; archives: ActivityState["archives"]; keepDays: number }, append: boolean): ActivityState {
  const meta = { projects: ev.projects, archives: ev.archives, keepDays: ev.keepDays };
  if (ev.reqId !== s.reqId) return { ...s, ...meta };
  const seen = new Set(append ? s.rows.map((r) => r.id) : []);
  const rows = [...(append ? s.rows : []), ...ev.events.filter((r) => !seen.has(r.id))];
  return { ...s, ...meta, rows, next: ev.next, loading: false };
}

/** حدث حي: يدخل أعلى القائمة لو يطابق المرشّحات ونحن على السجل الحالي (مو أرشيف) */
export function applyLive(s: ActivityState, rec: ActivityRecord, filter: ActivityFilter): ActivityState {
  if (s.archive !== null || !matchActivity(rec, filter)) return s;
  const id = `live-${rec.at}-${s.rows.length}-${rec.type}`;
  return { ...s, rows: [{ id, rec }, ...s.rows] };
}

export function applySettings(s: ActivityState, ev: { keepDays: number; archives: ActivityState["archives"]; rotated?: number; error?: string }): ActivityState {
  return { ...s, keepDays: ev.keepDays, archives: ev.archives, rotated: ev.rotated ?? 0, settingsError: ev.error };
}

const dayKey = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** تجميع بالأيام (محلياً) مع الحفاظ على الترتيب؛ label = اليوم/أمس/تاريخ */
export function groupByDay(rows: ActivityRow[], now = Date.now()): { key: string; label: string; rows: ActivityRow[] }[] {
  const today = dayKey(now);
  const yesterday = dayKey(now - 86_400_000);
  const out: { key: string; label: string; rows: ActivityRow[] }[] = [];
  for (const r of rows) {
    const key = dayKey(r.rec.at);
    let g = out.at(-1);
    if (!g || g.key !== key) {
      const label = key === today ? "اليوم" : key === yesterday ? "أمس" : new Date(r.rec.at).toLocaleDateString("ar", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
      g = { key, label, rows: [] };
      out.push(g);
    }
    g.rows.push(r);
  }
  return out;
}

/** تحويل حقول «من/إلى» (input type=date، محلي) إلى ms: «إلى» تشمل اليوم كله */
export function dateToMs(value: string, end: boolean): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return undefined;
  const d = end ? new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59, 999) : new Date(+m[1], +m[2] - 1, +m[3], 0, 0, 0, 0);
  return Number.isNaN(d.getTime()) ? undefined : d.getTime();
}
export function msToDate(ms: number | undefined): string {
  return ms === undefined ? "" : dayKey(ms);
}

export const hasFilter = (f: ActivityFilter) => Object.values(f).some((v) => v !== undefined && v !== "");

export function exportFileName(format: "json" | "csv", now = Date.now()): string {
  return `kecode-activity-${new Date(now).toISOString().slice(0, 10)}.${format}`;
}

export const archiveLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("ar", { year: "numeric", month: "long", timeZone: "UTC" });
export const bytesLabel = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
