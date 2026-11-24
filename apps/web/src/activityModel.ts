import { matchActivity, type ActivityCounts, type ActivityFilter, type ActivityRecord } from "@seework/shared";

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
  /** عدّادات الفترة (الشريط والملخص) من أول صفحة */
  counts?: ActivityCounts;
  /** البث الحي موقوف: الأحداث الجديدة تنتظر في buffer */
  paused: boolean;
  buffer: ActivityRow[];
}

export const emptyActivity = (): ActivityState => ({ reqId: "", rows: [], next: null, loading: false, archive: null, projects: {}, archives: [], keepDays: 90, rotated: 0, paused: false, buffer: [] });

/** بداية عرض جديد (مرشّح/أرشيف تغيّر): يفرّغ الصفوف ويحجز رقم الطلب */
export const startActivity = (s: ActivityState, reqId: string, archive: string | null): ActivityState => ({ ...s, reqId, rows: [], next: null, loading: true, archive, buffer: [] });

/** صفحة تالية بنفس العرض: تبقي الصفوف وتضيف بعدها */
export const startMore = (s: ActivityState, reqId: string): ActivityState => ({ ...s, reqId, loading: true });

export function applyPage(s: ActivityState, ev: { reqId: string; events: ActivityRow[]; next: string | null; projects: ActivityState["projects"]; archives: ActivityState["archives"]; keepDays: number; counts?: ActivityCounts }, append: boolean): ActivityState {
  const meta = { projects: ev.projects, archives: ev.archives, keepDays: ev.keepDays };
  if (ev.reqId !== s.reqId) return { ...s, ...meta };
  const seen = new Set(append ? s.rows.map((r) => r.id) : []);
  const rows = [...(append ? s.rows : []), ...ev.events.filter((r) => !seen.has(r.id))];
  return { ...s, ...meta, rows, next: ev.next, loading: false, ...(ev.counts ? { counts: ev.counts } : {}) };
}

/** حدث حي: يدخل أعلى القائمة لو يطابق المرشّحات ونحن على السجل الحالي (مو أرشيف) */
export function applyLive(s: ActivityState, rec: ActivityRecord, filter: ActivityFilter): ActivityState {
  if (s.archive !== null || !matchActivity(rec, filter)) return s;
  const id = `live-${rec.at}-${s.rows.length + s.buffer.length}-${rec.type}`;
  // موقوف: ينتظر في الطابور لين يرجع البث
  if (s.paused) return { ...s, buffer: [{ id, rec }, ...s.buffer] };
  return { ...s, rows: [{ id, rec }, ...s.rows] };
}

/** إيقاف البث الحي أو استئنافه (الاستئناف يدخل المنتظر أعلى القائمة) */
export function setPaused(s: ActivityState, paused: boolean): ActivityState {
  if (paused) return { ...s, paused: true };
  return { ...s, paused: false, rows: [...s.buffer, ...s.rows], buffer: [] };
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
  return `seework-activity-${new Date(now).toISOString().slice(0, 10)}.${format}`;
}

export const archiveLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("ar", { year: "numeric", month: "long", timeZone: "UTC" });
export const bytesLabel = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

const startOfDay = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** الفترة الجاهزة → from (اليوم، 7 أيام، 30 يوم)؛ «مخصص» يبقي from/to من المرشّحات */
export function rangeFrom(range: "today" | "7d" | "30d" | "custom", now = Date.now()): number | undefined {
  if (range === "custom") return undefined;
  const back = range === "today" ? 0 : range === "7d" ? 6 : 29;
  return startOfDay(now) - back * 86_400_000;
}

export function withRange(f: ActivityFilter, range: "today" | "7d" | "30d" | "custom", now = Date.now()): ActivityFilter {
  if (range === "custom") return f;
  const { to: _to, ...rest } = f;
  void _to;
  return { ...rest, from: rangeFrom(range, now)! };
}

// ---------------------------------------------------------------- جمل الخط الزمني

const s_ = (v: unknown) => (typeof v === "string" ? v : "");
const baseName = (p: unknown) => s_(p).split(/[\/]/).filter(Boolean).pop() ?? s_(p);

/** فعل الأداة بالعربي (تعديل ملف، تشغيل أمر، قراءة…) */
export function toolAction(tool: string): string {
  const t = tool.toLowerCase();
  if (/^(edit|write|multiedit|notebookedit|apply_patch|patch)$/.test(t) || t.includes("edit") || t.includes("write")) return "تعديل";
  if (/(bash|shell|powershell|exec|command)/.test(t)) return "تشغيل أمر";
  if (/(read|grep|glob|ls|search|view)/.test(t)) return "قراءة";
  if (t.includes("delete")) return "حذف";
  if (t.includes("fetch") || t.includes("web")) return "طلب من الشبكة";
  return tool;
}

/** جملة الحدث في الخط الزمني (بصيغة الفاعل)؛ والباقي من activitySummary */
export function activitySentence(rec: ActivityRecord, fallback: (r: ActivityRecord) => string): string {
  const file = rec.file ? ` ${baseName(rec.file)}` : "";
  switch (rec.type) {
    case "auto-approved":
      return `وافق تلقائياً على ${toolAction(s_(rec.tool))}${file}`;
    case "approval-decided":
      return rec.decision === "rejected" ? `رفضتَ ${toolAction(s_(rec.tool))}${file}` : `وافقتَ على ${toolAction(s_(rec.tool))}${file}`;
    case "review-decision": {
      const h = s_(rec.diffHash).slice(0, 8);
      const v = rec.decision === "approved" ? "اعتمدتَ" : rec.decision === "rejected" ? "رفضتَ" : "طلبتَ تعديلات على";
      return `${v} التغييرات${h ? ` (#${h})` : ""}`;
    }
    case "merge-done":
      return `دمج ناجح في ${s_(rec.target)}${rec.commit ? ` · ${s_(rec.commit).slice(0, 7)}` : ""}${rec.afterConflicts ? " بعد حل تعارض" : ""}`;
    case "review-pr":
      return rec.result === "opened" ? `فتحتَ PR إلى ${s_(rec.base)}` : `تعذّر فتح PR إلى ${s_(rec.base)}`;
    case "merge-aborted":
      return rec.by === "user" ? `ألغيتَ دمج ${s_(rec.target)}` : `انتهى دمج ${s_(rec.target)} من خارج SeeWork`;
    case "manual-edit":
      return `حفظتَ ${baseName(rec.file)} يدوياً`;
    case "terminal-opened":
      return `فتحتَ طرفية في ${baseName(rec.root)}`;
    case "terminal-closed":
      return `أغلقتَ طرفية في ${baseName(rec.root)}`;
    default:
      return fallback(rec);
  }
}

/** HH:mm محلي (أرقام لاتينية) */
export const hhmm = (at: number) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
