import { ENGINES, type SessionInfo } from "@kecode/shared";
import { composerText as tx } from "./composerLocale";

/** المجلد اللي اختاره المستخدم (مو مسار النسخة داخل مجلد البيانات) */
export const projectDir = (s: SessionInfo) => s.workspace?.originalDir ?? s.cwd;
export const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
/** مفتاح المشروع: المسار موحّد الفواصل وحالة الأحرف، فنفس المجلد بكتابتين يكون مشروعاً واحداً */
export const projectKey = (dir: string) => dir.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
export const engineLabel = (s: SessionInfo) => ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine;

export interface Project {
  key: string;
  dir: string;
  name: string;
  /** الأحدث نشاطاً أولاً */
  sessions: SessionInfo[];
  lastActivity: number;
}

/** محادثة سريعة (بلا مشروع): تشتغل في مجلد مؤقت خاص بها، وما تنحسب مشروعاً */
export const isScratch = (s: SessionInfo) => s.workspace?.scratch === true;

/** المشاريع من الجلسات: المشروع = مجلد الجلسة الأصلي، الأحدث نشاطاً أولاً. المحادثات السريعة ما تدخل */
export function groupProjects(sessions: SessionInfo[]): Project[] {
  const map = new Map<string, Project>();
  for (const s of sessions) {
    if (isScratch(s)) continue;
    const dir = projectDir(s);
    const key = projectKey(dir);
    const p = map.get(key) ?? { key, dir, name: folderName(dir), sessions: [], lastActivity: 0 };
    p.sessions.push(s);
    p.lastActivity = Math.max(p.lastActivity, s.lastActivity);
    map.set(key, p);
  }
  const list = [...map.values()];
  for (const p of list) p.sessions.sort((a, b) => b.lastActivity - a.lastActivity);
  return list.sort((a, b) => b.lastActivity - a.lastActivity);
}

export function visibleProjects(sessions: SessionInfo[], hidden: Record<string, string[]>): Project[] {
  return groupProjects(sessions).filter((project) => {
    const ids = hidden[project.key];
    return !Array.isArray(ids) || project.sessions.some((session) => !ids.includes(session.id));
  });
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * فلترة من جهة الواجهة: اسم المشروع يطابق → تظهر كل جلساته، وإلا تظهر الجلسات المطابقة بس
 * (العنوان أو المحرّك). استعلام فاضي يرجّع الكل.
 */
export function filterProjects(projects: Project[], query: string, titleOf: (s: SessionInfo) => string): Project[] {
  const q = norm(query);
  if (!q) return projects;
  const out: Project[] = [];
  for (const p of projects) {
    if (norm(p.name).includes(q) || norm(p.dir).includes(q)) {
      out.push(p);
      continue;
    }
    const sessions = p.sessions.filter((s) => norm(titleOf(s)).includes(q) || norm(engineLabel(s)).includes(q));
    if (sessions.length) out.push({ ...p, sessions });
  }
  return out;
}

/** المحادثات السريعة، الأحدث نشاطاً أولاً، مفلترة بالعنوان أو المحرّك */
export function quickChats(sessions: SessionInfo[], query: string, titleOf: (s: SessionInfo) => string): SessionInfo[] {
  const q = norm(query);
  return sessions
    .filter(isScratch)
    .filter((s) => !q || norm(titleOf(s)).includes(q) || norm(engineLabel(s)).includes(q))
    .sort((a, b) => b.lastActivity - a.lastActivity);
}

export type DayBucket = "today" | "yesterday" | "week" | "older";
const BUCKET_LABELS: Record<DayBucket, [string, string]> = { today: ["اليوم", "Today"], yesterday: ["أمس", "Yesterday"], week: ["آخر ٧ أيام", "Last 7 days"], older: ["أقدم", "Older"] };
export const bucketLabel = (b: DayBucket) => tx(...BUCKET_LABELS[b]);

/** يقسم قائمة (مرتبة الأحدث أولاً) حسب اليوم بالتوقيت المحلي */
export function bucketByDay<T extends { lastActivity: number }>(items: T[], now = Date.now()): { bucket: DayBucket; items: T[] }[] {
  const d = new Date(now);
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const day = 86_400_000;
  const of = (t: number): DayBucket => (t >= today ? "today" : t >= today - day ? "yesterday" : t >= today - 6 * day ? "week" : "older");
  const out: { bucket: DayBucket; items: T[] }[] = [];
  for (const it of items) {
    const b = of(it.lastActivity);
    const last = out[out.length - 1];
    if (last?.bucket === b) last.items.push(it);
    else out.push({ bucket: b, items: [it] });
  }
  return out;
}

/** وقت نسبي قصير بالعربي: «الآن»، «٥ د»، «٣ س»، «أمس»، «٤ أيام»، أو التاريخ */
export function relTime(t: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return tx("الآن", "now");
  const m = Math.round(s / 60);
  if (m < 60) return tx(`${m} د`, `${m}m`);
  const h = Math.round(m / 60);
  if (h < 24) return tx(`${h} س`, `${h}h`);
  const days = Math.round(h / 24);
  if (days === 1) return tx("أمس", "yesterday");
  if (days < 7) return tx(`${days} أيام`, `${days}d`);
  return new Date(t).toLocaleDateString("ar-SA-u-nu-latn-ca-gregory", { day: "numeric", month: "short" });
}

/** أهم حالة بين جلسات المشروع: ينتظرك > يعمل > لا شي (لنقطة جنب اسم المشروع) */
export function projectPulse(sessions: SessionInfo[]): "wait" | "run" | null {
  if (sessions.some((s) => s.status === "awaiting-approval" || s.status === "awaiting-answer")) return "wait";
  if (sessions.some((s) => s.status === "running")) return "run";
  return null;
}

/** المشروع مطوي افتراضياً؛ ينفتح فقط لو المستخدم فتحه بنفسه (open) أو أثناء البحث */
export const isProjectOpen = (open: Record<string, boolean>, key: string, searching = false) => searching || (open[key] ?? false);

/** عرض القائمة الجانبية: حدّاه وافتراضيه وخطوة الأسهم */
export const SIDEBAR_MIN = 240;
export const SIDEBAR_MAX = 480;
export const SIDEBAR_DEFAULT = 288;
export const SIDEBAR_STEP = 16;
export const SIDEBAR_WIDTH_KEY = "kecode.sidebar.width";

export const clampSidebarWidth = (w: number) => (Number.isFinite(w) ? Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(w))) : SIDEBAR_DEFAULT);

/** القيمة المحفوظة (نص من localStorage) إلى عرض صالح؛ التالف أو الغائب = الافتراضي */
export function parseSidebarWidth(raw: string | null): number {
  if (raw === null || raw.trim() === "") return SIDEBAR_DEFAULT;
  return clampSidebarWidth(Number(raw));
}

/**
 * عرض جديد من موضع المؤشر. القائمة ملتصقة بحافة البداية: في RTL حافتها اليمنى (anchor = right)
 * فالسحب لليسار يوسّعها، وفي LTR حافتها اليسرى فالسحب لليمين يوسّعها.
 */
export const widthFromPointer = (clientX: number, anchor: number, rtl: boolean) => clampSidebarWidth(rtl ? anchor - clientX : clientX - anchor);

/** عرض جديد من سهم لوحة المفاتيح: السهم اللي يشير بعيداً عن القائمة يوسّعها (RTL: يسار، LTR: يمين) */
export function widthFromKey(current: number, key: string, rtl: boolean): number | null {
  if (key === "Home") return SIDEBAR_MIN;
  if (key === "End") return SIDEBAR_MAX;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const widen = rtl ? key === "ArrowLeft" : key === "ArrowRight";
  return clampSidebarWidth(current + (widen ? SIDEBAR_STEP : -SIDEBAR_STEP));
}
