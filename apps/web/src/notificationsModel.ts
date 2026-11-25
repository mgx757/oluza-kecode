import { activitySummary, type ActivityRecord, type EngineStatus, type SessionInfo, type TeamSnapshot } from "@seework/shared";
import type { ActivityRow } from "./activityModel";
import type { NavIconName } from "./icons";
import type { Route } from "./nav";
import { lsGet, lsSet } from "./sessionUi";
import type { FeedItem } from "./useServer";

/** نوع الإشعار: الثلاثة الأولى «تحتاج إجراء» (تبقى حتى تُحسم)، والباقي سجل */
export type NotifType = "approval" | "permission" | "question" | "task-done" | "task-failed" | "task-review" | "merge" | "pr" | "schedule" | "engine" | "team-message" | "team-request";
export type NotifTone = "success" | "danger" | "warning" | "accent";
export type NotifTab = "action" | "all";

export interface Notif {
  id: string;
  type: NotifType;
  group: NotifGroup;
  /** يحتاج إجراء: يبقى في تبويب «تحتاج إجراء» حتى يُحسم مصدره (مو بمجرد القراءة) */
  needsAction: boolean;
  tone: NotifTone;
  icon: NavIconName;
  title: string;
  project?: string;
  session?: string;
  at: number;
  route: Route;
  /** جلسة تُفتح قبل الانتقال (للطلبات) */
  sessionId?: string;
}

/** مجموعات التبديل في الإعدادات «التنبيهات» */
export type NotifGroup = "approvals" | "questions" | "tasks" | "merge" | "schedule" | "engine" | "team";
export const NOTIF_GROUPS: { id: NotifGroup; label: string }[] = [
  { id: "approvals", label: "طلبات الموافقة والأذونات" },
  { id: "questions", label: "أسئلة الوكيل" },
  { id: "tasks", label: "المهام: اكتملت أو فشلت أو تنتظر مراجعة" },
  { id: "merge", label: "نتائج الدمج وطلبات الدمج (PR)" },
  { id: "schedule", label: "نتائج التشغيل المجدول" },
  { id: "engine", label: "مشاكل تسجيل دخول المحرّكات" },
  { id: "team", label: "الفريق: الرسائل والطلبات" },
];
export type NotifTypes = Record<NotifGroup, boolean>;
export const DEFAULT_NOTIF_TYPES: NotifTypes = { approvals: true, questions: true, tasks: true, merge: true, schedule: true, engine: true, team: true };
const TYPES_KEY = "seework.notif.types";

export function loadNotifTypes(): NotifTypes {
  try {
    const raw = JSON.parse(lsGet(TYPES_KEY) ?? "null") as Partial<NotifTypes> | null;
    const out = { ...DEFAULT_NOTIF_TYPES };
    if (raw && typeof raw === "object") for (const g of NOTIF_GROUPS) if (raw[g.id] === false) out[g.id] = false;
    return out;
  } catch {
    return { ...DEFAULT_NOTIF_TYPES };
  }
}
export const saveNotifTypes = (t: NotifTypes) => lsSet(TYPES_KEY, JSON.stringify(t));

/** حالة «مقروء»: المعرّفات في localStorage (ما فيه مخزن حالة مستخدم في الخادم)؛ آخر 500 فقط */
export const READ_KEY = "seework.notif.read";
const READ_CAP = 500;
type Store = Pick<Storage, "getItem" | "setItem">;
const defaultStore = (): Store | undefined => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};
export function loadRead(store: Store | undefined = defaultStore()): string[] {
  try {
    const v = JSON.parse(store?.getItem(READ_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(-READ_CAP) : [];
  } catch {
    return [];
  }
}
export function saveRead(ids: string[], store: Store | undefined = defaultStore()): void {
  try {
    store?.setItem(READ_KEY, JSON.stringify(ids.slice(-READ_CAP)));
  } catch {
    /* التخزين غير متاح: المقروء للجلسة فقط */
  }
}
export const withRead = (read: string[], ids: string[]): string[] => {
  const have = new Set(read);
  const add = ids.filter((i) => !have.has(i));
  return add.length ? [...read, ...add].slice(-READ_CAP) : read;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export interface BuildInput {
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  engines?: EngineStatus[] | null;
  enginesAt?: number;
  /** آخر 100 حدث من سجل النشاط + الأحداث الحية (الأحدث أولاً) */
  rows: ActivityRow[];
  projects: Record<string, { name: string; dir: string }>;
  titleOf: (s: SessionInfo) => string;
  /** وقت أول ظهور لكل طلب معلّق (الطلبات ما لها وقت بالخادم) */
  seenAt: (id: string) => number;
  types: NotifTypes;
  /** اسم عرض المشروع للجلسة */
  projectOf: (s: SessionInfo) => string;
  /** الفريق: غير المقروء والطلبات الواردة */
  team?: TeamSnapshot | null;
}

function decisionTitle(it: Extract<FeedItem, { kind: "edit" | "request" | "question" }>): string {
  if (it.kind === "question") return "سؤال من الوكيل ينتظر إجابتك";
  if (it.kind === "request") return `يطلب تشغيل ${it.request.tool}`;
  const n = 1 + (it.edit.more?.length ?? 0);
  return n === 1 ? "يطلب تعديل ملف" : `يطلب تعديل ${n} ملفات`;
}

/** سجل نشاط → إشعار (أو null لو النوع لا يهم الجرس) */
export function fromRecord(rec: ActivityRecord, i: Pick<BuildInput, "sessions" | "projects" | "titleOf">): Notif | null {
  const sid = str(rec.sessionId) || undefined;
  const session = sid ? i.sessions.find((s) => s.id === sid) : undefined;
  const key = str(rec.project);
  const proj = key ? i.projects[key]?.name ?? base(key) : undefined;
  const id = `rec:${rec.at}:${rec.type}:${str(rec.taskId) || sid || ""}`;
  const common = { id, at: rec.at, needsAction: false, title: activitySummary(rec), ...(proj ? { project: proj } : {}), ...(session ? { session: i.titleOf(session) } : {}) };
  const reviewRoute: Route = sid ? { page: "review", session: sid } : { page: "review" };
  switch (rec.type) {
    case "task-status": {
      if (rec.to === "done") return { ...common, type: "task-done", group: "tasks", tone: "success", icon: "check", route: { page: "tasks" } };
      if (rec.to === "failed") return { ...common, type: "task-failed", group: "tasks", tone: "danger", icon: "alert", route: { page: "tasks" } };
      if (rec.to === "review") return { ...common, type: "task-review", group: "tasks", tone: "warning", icon: "review", route: reviewRoute };
      return null;
    }
    case "merge-done":
      return { ...common, type: "merge", group: "merge", tone: "success", icon: "review", route: reviewRoute };
    case "merge-conflicts":
      return { ...common, type: "merge", group: "merge", tone: "danger", icon: "alert", route: reviewRoute };
    case "review-pr":
      return { ...common, type: "pr", group: "merge", tone: rec.result === "opened" ? "success" : "danger", icon: "review", route: reviewRoute };
    case "schedule-run":
      return { ...common, type: "schedule", group: "schedule", tone: rec.result === "started" ? "success" : rec.result === "failed" ? "danger" : "warning", icon: "tasks", route: { page: "tasks" } };
    default:
      return null;
  }
}

/** كل إشعارات الجرس (الأحدث أولاً): الطلبات المعلّقة الحية + السجل + مشاكل المحرّكات، مصفّاة بإعدادات الأنواع */
export function buildNotifications(i: BuildInput): Notif[] {
  const out: Notif[] = [];
  for (const s of i.sessions) {
    if (i.lost[s.id]) continue;
    const pending = (i.feeds[s.id] ?? []).filter((f): f is Extract<FeedItem, { kind: "edit" | "request" | "question" }> => (f.kind === "edit" || f.kind === "request" || f.kind === "question") && f.state === "pending");
    const waiting = s.status === "awaiting-approval" || s.status === "awaiting-answer";
    const common = { needsAction: true, session: i.titleOf(s), project: i.projectOf(s), sessionId: s.id, route: { page: "workspace", tab: "sessions" } as Route };
    for (const it of pending) {
      const id = `act:${s.id}:${it.key}`;
      const isQ = it.kind === "question";
      out.push({ ...common, id, type: isQ ? "question" : it.kind === "edit" ? "approval" : "permission", group: isQ ? "questions" : "approvals", tone: "warning", icon: isQ ? "question" : "alert", title: decisionTitle(it), at: i.seenAt(id) });
    }
    // جلسة تنتظر وسجلها ما انحمّل: نحسبها طلباً واحداً
    if (!pending.length && waiting) {
      const id = `act:${s.id}:waiting`;
      const isQ = s.status === "awaiting-answer";
      out.push({ ...common, id, type: isQ ? "question" : "approval", group: isQ ? "questions" : "approvals", tone: "warning", icon: isQ ? "question" : "alert", title: isQ ? "سؤال من الوكيل ينتظر إجابتك" : "طلب ينتظر موافقتك", at: i.seenAt(id) });
    }
  }
  const seen = new Set<string>();
  for (const r of i.rows) {
    const n = fromRecord(r.rec, i);
    if (!n || seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
  }
  for (const e of i.engines ?? []) {
    if (e.state !== "needs-login" && e.state !== "needs-api-key" && e.state !== "error") continue;
    out.push({
      id: `eng:${e.engine}:${e.state}`,
      type: "engine",
      group: "engine",
      needsAction: false,
      tone: "danger",
      icon: "agents",
      title: `${e.engine}: ${e.state === "needs-login" ? "يحتاج تسجيل دخول" : e.state === "needs-api-key" ? "يحتاج مفتاح API" : "خطأ في المحرّك"}`,
      at: i.enginesAt ?? 0,
      route: { page: "settings" },
    });
  }
  const team = i.team;
  for (const r of team?.requests ?? []) {
    if (r.status !== "pending" || r.to.publicId !== team!.me.publicId) continue;
    out.push({ id: `team-req:${r.id}`, type: "team-request", group: "team", needsAction: true, tone: "accent", icon: "team", title: `طلب إضافة من ${r.from.name}`, at: r.createdAt, route: { page: "team" } });
  }
  // المحادثة المقروءة تختفي من الجرس، ورسالة جديدة فيها = إشعار جديد
  for (const c of team?.conversations ?? []) {
    if (!c.unread) continue;
    out.push({ id: `team-msg:${c.id}:${c.last?.id ?? ""}`, type: "team-message", group: "team", needsAction: false, tone: "accent", icon: "team", title: `${unreadMessages(c.unread)} ${c.kind === "room" ? "في" : "من"} ${c.title}`, at: c.last?.createdAt ?? 0, route: { page: "team", team: c.id } });
  }
  return out.filter((n) => i.types[n.group]).sort((a, b) => b.at - a.at);
}

export const unreadMessages = (n: number) => (n === 1 ? "رسالة جديدة" : n === 2 ? "رسالتان جديدتان" : n <= 10 ? `${n} رسائل جديدة` : `${n} رسالة جديدة`);

export const tabItems = (items: Notif[], tab: NotifTab) => (tab === "action" ? items.filter((n) => n.needsAction) : items);
export const unreadCount = (items: Notif[], read: string[]) => {
  const r = new Set(read);
  return items.filter((n) => !r.has(n.id)).length;
};
export const badgeText = (n: number) => (n > 9 ? "9+" : String(n));
export const bellLabel = (n: number) => `التنبيهات (${n} غير مقروءة)`;

/** مصدر الجرس من السجل: الحد الأقصى للأحداث المحفوظة */
export const BELL_MAX = 100;
export interface BellState {
  rows: ActivityRow[];
  projects: Record<string, { name: string; dir: string }>;
}
export function applyBellPage(b: BellState, ev: { events: ActivityRow[]; projects: BellState["projects"] }, append: boolean): BellState {
  const seen = new Set(append ? b.rows.map((r) => r.id) : []);
  const rows = [...(append ? b.rows : []), ...ev.events.filter((r) => !seen.has(r.id))].slice(0, BELL_MAX);
  return { rows, projects: { ...b.projects, ...ev.projects } };
}
export const applyBellLive = (b: BellState, rec: ActivityRecord): BellState => ({ ...b, rows: [{ id: `live-${rec.at}-${rec.type}-${b.rows.length}`, rec }, ...b.rows].slice(0, BELL_MAX) });
