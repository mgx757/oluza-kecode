/**
 * صفحة النشاط: نموذج مشترك بين الخادم (التصفية والتصدير) والواجهة (العرض).
 * الأحداث تُقرأ من سجل النشاط كما هي (سطر JSON لكل حدث: at + type + حقوله).
 */

/** حدث كما هو مخزّن: الوقت (ms) والنوع، وباقي الحقول حسب النوع */
export interface ActivityRecord {
  at: number;
  type: string;
  [field: string]: unknown;
}

export type ActivityGroupId = "approvals" | "tasks" | "review" | "merge" | "brain" | "manual" | "schedule" | "command";

export const ACTIVITY_GROUPS: { id: ActivityGroupId; label: string; types: readonly string[] }[] = [
  { id: "approvals", label: "الموافقات", types: ["auto-approved", "approval-decided"] },
  { id: "tasks", label: "المهام", types: ["task-status", "task-blocked", "task-unblocked", "task-retry", "plan-created", "plan-approved", "plan-discarded"] },
  { id: "review", label: "المراجعة", types: ["review-decision", "review-invalidated", "review-checks"] },
  { id: "merge", label: "الدمج وGitHub", types: ["merge-done", "merge-conflicts", "merge-aborted", "review-pr", "review-cleanup", "github-import", "managed-clone", "managed-fetch", "managed-move", "managed-cleanup"] },
  { id: "brain", label: "عقل المشروع", types: ["brain-changed"] },
  { id: "manual", label: "التعديلات اليدوية", types: ["manual-edit", "session-renamed", "terminal-opened", "terminal-closed"] },
  { id: "schedule", label: "الجدولة", types: ["schedule-run"] },
  { id: "command", label: "شريط الأوامر", types: ["command-asked", "command-executed", "command-cancelled"] },
];

export const ACTIVITY_TYPE_GROUP: Record<string, ActivityGroupId> = Object.fromEntries(ACTIVITY_GROUPS.flatMap((g) => g.types.map((t) => [t, g.id])));
export const activityGroupOf = (type: string): ActivityGroupId | undefined => ACTIVITY_TYPE_GROUP[type];

/**
 * فئات صفحة النشاط (الشريط): الموافقات مقسومة (يدوية / تلقائية / رفض)، والطرفية منفصلة عن التعديلات اليدوية.
 * كل حدث له فئة وحدة بالكثير.
 */
export type ActivityCategoryId =
  | "approvals-manual"
  | "approvals-auto"
  | "approvals-rejected"
  | "tasks"
  | "review"
  | "merge"
  | "brain"
  | "manual"
  | "schedule"
  | "terminal"
  | "command";
export const ACTIVITY_CATEGORIES: { id: ActivityCategoryId; label: string; parent?: "approvals" }[] = [
  { id: "approvals-manual", label: "يدوية", parent: "approvals" },
  { id: "approvals-auto", label: "تلقائية", parent: "approvals" },
  { id: "approvals-rejected", label: "رفض", parent: "approvals" },
  { id: "tasks", label: "المهام" },
  { id: "review", label: "المراجعة" },
  { id: "merge", label: "الدمج وGitHub" },
  { id: "brain", label: "عقل المشروع" },
  { id: "manual", label: "التعديلات اليدوية" },
  { id: "schedule", label: "الجدولة" },
  { id: "terminal", label: "الطرفية" },
  { id: "command", label: "شريط الأوامر" },
];

export function activityCategory(rec: ActivityRecord): ActivityCategoryId | undefined {
  if (rec.type === "auto-approved") return "approvals-auto";
  if (rec.type === "approval-decided") return rec.decision === "rejected" ? "approvals-rejected" : "approvals-manual";
  if (rec.type === "terminal-opened" || rec.type === "terminal-closed") return "terminal";
  const g = activityGroupOf(rec.type);
  return g === "approvals" ? undefined : g;
}

/** من سوّى الحدث: أنت، أو SeeWork تلقائياً، أو الوكيل (تشغيل المهمة والمخطّط) */
export type ActivityActor = "user" | "auto" | "agent";
export const ACTIVITY_ACTOR_LABEL: Record<ActivityActor, string> = { user: "أنت", auto: "SeeWork تلقائي", agent: "الوكيل" };
export function activityActor(rec: ActivityRecord): ActivityActor {
  switch (rec.type) {
    case "auto-approved":
    case "schedule-run":
    case "task-blocked":
    case "task-unblocked":
    case "review-invalidated":
    case "managed-fetch":
    case "merge-conflicts":
      return "auto";
    case "managed-cleanup":
      return rec.by === "auto" ? "auto" : "user";
    case "merge-aborted":
      return rec.by === "external" ? "auto" : "user";
    case "task-status":
    case "plan-created":
      return "agent";
    default:
      return "user";
  }
}

export interface ActivityFilter {
  /** مفتاح المشروع (project في الحدث) */
  project?: string;
  session?: string;
  task?: string;
  group?: ActivityGroupId;
  /** نوع حدث محدد (يتقدّم على group لو الاثنين موجودين: لازم يتطابقان) */
  type?: string;
  /** ms، شاملة */
  from?: number;
  /** ms، شاملة */
  to?: number;
  /** بحث نصي (حروف صغيرة/كبيرة سواء) في الملخص وقيم الحقول */
  q?: string;
  /** فئات (أي وحدة منها) */
  groups?: string[];
  /** مفاتيح مشاريع (أي واحد منها) */
  projects?: string[];
  actor?: ActivityActor;
  /** المحرّك المسجّل في الحدث (الأحداث الأقدم بدونه ما تطابق) */
  engine?: string;
}

/** عدّادات الفترة (رد activity-get مع counts) */
export interface ActivityCounts {
  total: number;
  categories: Partial<Record<string, number>>;
  projects: Record<string, number>;
  summary: { manual: number; auto: number; rejected: number; merges: number };
}

export const ACTIVITY_PAGE_SIZE = 50;

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** كل نص وأرقام داخل الحدث (للبحث): القيم فقط بدون أسماء الحقول */
function collect(v: unknown, out: string[], depth = 0) {
  if (depth > 4 || v === null || v === undefined) return;
  if (typeof v === "string") out.push(v);
  else if (typeof v === "number" || typeof v === "boolean") out.push(String(v));
  else if (Array.isArray(v)) for (const x of v) collect(x, out, depth + 1);
  else if (typeof v === "object") for (const [k, x] of Object.entries(v)) if (k !== "at") collect(x, out, depth + 1);
}

export function matchActivity(rec: ActivityRecord, f: ActivityFilter): boolean {
  if (f.project && rec.project !== f.project) return false;
  if (f.session && rec.sessionId !== f.session) return false;
  if (f.task) {
    const ids = Array.isArray(rec.taskIds) ? (rec.taskIds as unknown[]) : [];
    if (rec.taskId !== f.task && !ids.includes(f.task)) return false;
  }
  if (f.type && rec.type !== f.type) return false;
  if (f.groups?.length) {
    const c = activityCategory(rec);
    if (!c || !f.groups.includes(c)) return false;
  }
  if (f.projects?.length && !f.projects.includes(str(rec.project))) return false;
  if (f.actor && activityActor(rec) !== f.actor) return false;
  if (f.engine && rec.engine !== f.engine) return false;
  if (f.group && activityGroupOf(rec.type) !== f.group) return false;
  if (typeof f.from === "number" && rec.at < f.from) return false;
  if (typeof f.to === "number" && rec.at > f.to) return false;
  const q = f.q?.trim().toLowerCase();
  if (q) {
    const parts: string[] = [activitySummary(rec), rec.type];
    collect(rec, parts);
    if (!parts.join("\n").toLowerCase().includes(q)) return false;
  }
  return true;
}

/** هل القرار آلي (النظام وافق نيابة عنك)؟ للتمييز البصري عن قرارات البشر */
export const isAutoDecision = (rec: ActivityRecord) => rec.type === "auto-approved";
/** هل القرار من إنسان (مراجعة، دمج، إلغاء، تعديل يدوي…) */
export const isHumanDecision = (rec: ActivityRecord) => rec.type === "approval-decided" || rec.type === "review-decision" || rec.type === "manual-edit" || rec.type === "session-renamed" || (rec.type === "merge-aborted" && rec.by === "user");

export type ActivityTone = "success" | "danger" | "warning" | "accent" | "neutral";

export function activityTone(rec: ActivityRecord): ActivityTone {
  switch (rec.type) {
    case "auto-approved":
      return "accent";
    case "approval-decided":
      return rec.decision === "rejected" ? "danger" : "success";
    case "task-status":
      return rec.to === "done" ? "success" : rec.to === "failed" ? "danger" : rec.to === "stopped" ? "warning" : "neutral";
    case "task-blocked":
      return "warning";
    case "review-decision":
      return rec.decision === "approved" ? "success" : rec.decision === "rejected" ? "danger" : "warning";
    case "review-invalidated":
      return "warning";
    case "review-checks": {
      const rs = Array.isArray(rec.results) ? (rec.results as { required?: boolean; exitCode?: number | null }[]) : [];
      return rs.some((r) => r.required && r.exitCode !== 0) ? "danger" : "success";
    }
    case "merge-done":
      return "success";
    case "merge-conflicts":
      return "danger";
    case "merge-aborted":
      return rec.problem ? "danger" : "warning";
    case "review-pr":
      return rec.result === "opened" ? "success" : "danger";
    case "github-import":
    case "managed-clone":
      return rec.result === "cloned" ? "success" : rec.result === "failed" ? "danger" : "warning";
    case "managed-fetch":
      return rec.result === "failed" ? "warning" : "success";
    case "managed-move":
      return rec.result === "moved" ? "success" : "danger";
    case "managed-cleanup":
      return rec.result === "deleted" ? "success" : rec.result === "blocked" ? "warning" : "danger";
    case "schedule-run":
      return rec.result === "started" ? "success" : rec.result === "failed" ? "danger" : "warning";
    case "command-executed":
      return "success";
    case "command-asked":
      return "accent";
    default:
      return "neutral";
  }
}

const TASK_LABEL: Record<string, string> = {
  new: "جديدة",
  queued: "في الطابور",
  blocked: "بانتظار مهمة أخرى",
  running: "قيد التنفيذ",
  review: "بانتظار المراجعة",
  done: "مكتملة",
  failed: "فشلت",
  stopped: "توقفت",
};
const taskLabel = (s: unknown) => TASK_LABEL[str(s)] ?? str(s);
const DECISION: Record<string, string> = { approved: "اعتماد", "changes-requested": "طلب تعديلات", rejected: "رفض" };
const SCHEDULE_RESULT: Record<string, string> = { started: "بدأ", skipped: "تخطّى", failed: "فشل", missed: "فات والخادم مطفي" };
const base = (p: unknown) => str(p).split(/[\\/]/).filter(Boolean).pop() ?? str(p);
const short = (h: unknown) => str(h).slice(0, 8);
/** سبب بقاء الطلب للمستخدم في «محمي» (تصنيف الخطر) */
export const HOLD_LABEL: Record<string, string> = { danger: "خطر", outside: "خارج المشروع", install: "تثبيت", unknown: "غير مصنّف" };

/** ملخص من سطر واحد بالعربية (بدون اسم المشروع والجلسة: الواجهة تعرضهما كشارات) */
export function activitySummary(rec: ActivityRecord): string {
  switch (rec.type) {
    case "auto-approved":
      return `موافقة تلقائية على ${str(rec.tool)}${rec.file ? ` ‎${base(rec.file)}` : ""}`;
    case "approval-decided":
      return `${rec.decision === "rejected" ? "رفض" : "موافقة يدوية على"} ${str(rec.tool)}${rec.file ? ` ‎${base(rec.file)}` : ""}`;
    case "task-status":
      return `المهمة «${str(rec.title)}»: ${rec.from ? `${taskLabel(rec.from)} ← ` : ""}${taskLabel(rec.to)}`;
    case "task-blocked":
      return `المهمة «${str(rec.title)}» تنتظر ${(Array.isArray(rec.waitingOn) ? rec.waitingOn.length : 0) || ""} مهمة`.replace(/ {2,}/g, " ");
    case "task-unblocked":
      return `المهمة «${str(rec.title)}» اكتملت اعتمادياتها ودخلت الطابور`;
    case "task-retry":
      return `إعادة محاولة «${str(rec.title)}» (المحاولة ${Number(rec.attempt) || "؟"})`;
    case "plan-created":
      return `خطة جديدة: ${Number(rec.tasks) || 0} مهمة — ${str(rec.goal)}`;
    case "plan-approved":
      return `اعتماد خطة: ${Array.isArray(rec.taskIds) ? rec.taskIds.length : 0} مهمة`;
    case "plan-discarded":
      return `تجاهل خطة (${Number(rec.tasks) || 0} مهمة)`;
    case "review-decision":
      return `قرار المراجعة: ${DECISION[str(rec.decision)] ?? str(rec.decision)}`;
    case "review-invalidated":
      return "تغيّر الكود بعد المراجعة فرجعت «بانتظار المراجعة»";
    case "review-checks": {
      const rs = Array.isArray(rec.results) ? (rec.results as { exitCode?: number | null }[]) : [];
      const bad = rs.filter((r) => r.exitCode !== 0).length;
      return `تشغيل الفحوص: ${rs.length - bad} نجح${bad ? `، ${bad} فشل` : ""}`;
    }
    case "merge-done":
      return `دمج إلى ${str(rec.target)}${rec.afterConflicts ? " بعد حل تعارض" : ""}`;
    case "merge-conflicts":
      return `دمج إلى ${str(rec.target)} توقّف بتعارضات (${Array.isArray(rec.files) ? rec.files.length : 0} ملف)`;
    case "merge-aborted":
      return `إلغاء دمج ${str(rec.target)}${rec.by === "external" ? " (انتهى من خارج SeeWork)" : ""}`;
    case "review-pr":
      return rec.result === "opened" ? `فتح PR إلى ${str(rec.base)}` : `فشل فتح PR إلى ${str(rec.base)}`;
    case "review-cleanup":
      return `حذف النسخة والفرع بعد ${rec.after === "merge" ? "الدمج" : "الـ PR"}`;
    case "managed-clone":
      return `تنزيل نسخة مُدارة من ${str(rec.repo)}: ${rec.result === "cloned" ? "تم" : rec.result === "cancelled" ? "أُلغي" : "فشل"}`;
    case "managed-fetch":
      return rec.result === "failed" ? `تعذّر جلب ${str(rec.repo)} قبل الجلسة` : `جلب ${str(rec.repo)} قبل الجلسة${typeof rec.behind === "number" && rec.behind ? ` (${rec.behind} commit جديد${rec.forwarded ? "، تقدّمت النسخة" : ""})` : " (محدّثة)"}`;
    case "managed-move":
      return rec.result === "moved" ? `نقل ${str(rec.repo)} لمجلد على الجهاز` : `تعذّر نقل ${str(rec.repo)}`;
    case "managed-cleanup":
      return `${rec.result === "deleted" ? "حذف" : rec.result === "blocked" ? "ما انحذفت" : "تعذّر حذف"} النسخة المُدارة لـ ${str(rec.repo)}${rec.by === "auto" ? " (تلقائي)" : ""}`;
    case "github-import":
      return `استيراد ${str(rec.repo)}: ${rec.result === "cloned" ? "تم" : rec.result === "cancelled" ? "أُلغي" : "فشل"}`;
    case "brain-changed":
      return `عقل المشروع (${rec.scope === "global" ? "عام" : "المشروع"}): ${Array.isArray(rec.added) ? rec.added.length : 0} جديدة، ${Array.isArray(rec.changed) ? rec.changed.length : 0} معدّلة، ${Array.isArray(rec.removed) ? rec.removed.length : 0} محذوفة`;
    case "terminal-opened":
      return `فُتحت طرفية في ${base(rec.root)}`;
    case "terminal-closed":
      return `أُغلقت طرفية في ${base(rec.root)}`;
    case "session-renamed":
      return `إعادة تسمية الجلسة: «${str(rec.from)}» ← «${str(rec.to)}»`;
    case "manual-edit":
      return `حفظ يدوي: ${base(rec.file)}`;
    case "schedule-run":
      return `موعد مجدول: ${SCHEDULE_RESULT[str(rec.result)] ?? str(rec.result)}${typeof rec.tasks === "number" ? ` (${rec.tasks} مهمة)` : ""}`;
    case "command-asked":
      return `طلب في شريط الأوامر: ${str(rec.text)}`;
    case "command-executed":
      return `نُفّذ من شريط الأوامر: ${str(rec.summary)}`;
    case "command-cancelled":
      return `أُلغي من شريط الأوامر: ${str(rec.summary)}`;
    default:
      return rec.type;
  }
}

export interface ActivityDetail {
  label: string;
  value: string;
  /** مسار أو بصمة أو أمر: يُعرض من اليسار لليمين */
  ltr?: boolean;
}

/** تفاصيل مقروءة (بدون JSON) للصف المفتوح */
export function activityDetails(rec: ActivityRecord): ActivityDetail[] {
  const out: ActivityDetail[] = [];
  const add = (label: string, value: unknown, ltr = false) => {
    const v = Array.isArray(value) ? value.map(String).join("، ") : value === undefined || value === null ? "" : String(value);
    if (v) out.push({ label, value: v, ...(ltr ? { ltr } : {}) });
  };
  switch (rec.type) {
    case "auto-approved":
      add("الأداة", rec.tool, true);
      add("الملف", rec.file, true);
      add("الطلب", rec.requestId, true);
      break;
    case "approval-decided":
      add("القرار", rec.decision === "rejected" ? "رفض" : "موافقة");
      add("الأداة", rec.tool, true);
      add("الملف", rec.file, true);
      add("تصنيف «محمي»", HOLD_LABEL[str(rec.hold)] ?? rec.hold);
      add("الطلب", rec.requestId, true);
      break;
    case "task-status":
      add("المهمة", rec.title);
      add("من", rec.from ? taskLabel(rec.from) : "");
      add("إلى", taskLabel(rec.to));
      add("السبب", rec.reason);
      break;
    case "task-blocked":
      add("المهمة", rec.title);
      add("تنتظر", (Array.isArray(rec.waitingOn) ? (rec.waitingOn as { title: string; status: string }[]) : []).map((w) => `«${w.title}» ${taskLabel(w.status)}`));
      add("السبب", rec.reason);
      break;
    case "task-unblocked":
    case "task-retry":
      add("المهمة", rec.title);
      add("المحاولة", rec.attempt);
      break;
    case "plan-created":
      add("الهدف", rec.goal);
      add("المهام", rec.tasks);
      add("المحرّك", rec.engine, true);
      break;
    case "plan-approved":
      add("المهام", rec.taskIds, true);
      break;
    case "review-decision":
      add("القرار", DECISION[str(rec.decision)] ?? str(rec.decision));
      add("الملاحظة", rec.note);
      add("بصمة الـ diff", rec.diffHash, true);
      break;
    case "review-invalidated":
      add("القرار السابق", DECISION[str(rec.decision)] ?? str(rec.decision));
      add("البصمة وقت المراجعة", rec.reviewedHash, true);
      add("البصمة الحالية", rec.diffHash, true);
      break;
    case "review-checks":
      add("بصمة الـ diff", rec.diffHash, true);
      for (const r of Array.isArray(rec.results) ? (rec.results as { command: string; required: boolean; exitCode: number | null; durationMs: number }[]) : [])
        add(r.required ? "فحص إلزامي" : "فحص", `${r.command} — ${r.exitCode === 0 ? "نجح" : `رمز ${r.exitCode ?? "؟"}`} (${(r.durationMs / 1000).toFixed(1)}ث)`, true);
      break;
    case "merge-done":
      add("الهدف", rec.target, true);
      add("الـ commit", rec.commit, true);
      add("المكان", rec.where === "project" ? "مجلد المشروع" : "نسخة مؤقتة");
      add("بصمة الـ diff", rec.diffHash, true);
      break;
    case "merge-conflicts":
      add("الهدف", rec.target, true);
      add("الملفات", rec.files, true);
      break;
    case "merge-aborted":
      add("الهدف", rec.target, true);
      add("بواسطة", rec.by === "user" ? "المستخدم" : "من خارج SeeWork");
      add("مشكلة", rec.problem);
      break;
    case "review-pr":
      add("الفرع الهدف", rec.base, true);
      add("الرابط", rec.url, true);
      add("السبب", rec.reason);
      break;
    case "review-cleanup":
      add("الفرع", rec.branch, true);
      break;
    case "github-import":
    case "managed-clone":
      add("المستودع", rec.repo, true);
      add("المجلد", rec.folder, true);
      add("السبب", rec.reason);
      break;
    case "managed-fetch":
      add("المستودع", rec.repo, true);
      add("متأخرة بـ", rec.behind);
      add("السبب", rec.reason);
      break;
    case "managed-move":
      add("المستودع", rec.repo, true);
      add("من", rec.from, true);
      add("إلى", rec.to, true);
      add("السبب", rec.reason);
      break;
    case "managed-cleanup":
      add("المستودع", rec.repo, true);
      add("المجلد", rec.folder, true);
      add("بواسطة", rec.by === "auto" ? "تلقائي" : "المستخدم");
      add("الأسباب", rec.reasons);
      break;
    case "brain-changed":
      add("جديدة", rec.added);
      add("معدّلة", rec.changed);
      add("محذوفة", rec.removed);
      break;
    case "terminal-opened":
    case "terminal-closed":
      add("المجلد", rec.root, true);
      break;
    case "session-renamed":
      add("من", rec.from);
      add("إلى", rec.to);
      break;
    case "manual-edit":
      add("الجذر", rec.root, true);
      add("الملف", rec.file, true);
      break;
    case "schedule-run":
      add("القائمة", rec.listId, true);
      add("الموعد", new Date(Number(rec.slot) || 0).toLocaleString("ar"));
      add("السبب", rec.reason);
      break;
    case "command-asked":
      add("الطلب", rec.text);
      add("الصفحة", rec.page, true);
      add("المقترح", rec.proposed);
      add("النتيجة", rec.result);
      break;
    case "command-executed":
    case "command-cancelled":
      add("الإجراء", rec.summary);
      add("القيم", rec.values, true);
      break;
  }
  return out;
}

/** تصدير: أعمدة CSV */
export const ACTIVITY_CSV_COLUMNS = ["time", "group", "type", "project", "session", "task", "summary", "details"] as const;

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** خلية تبدأ بـ = + - @ تُفسَّر صيغة في Excel؛ نسبقها بفاصلة علوية */
const safeCell = (v: string) => csvCell(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export function activityCsvRow(rec: ActivityRecord): string {
  const group = ACTIVITY_GROUPS.find((g) => g.id === activityGroupOf(rec.type))?.label ?? "";
  const details = activityDetails(rec).map((d) => `${d.label}: ${d.value}`).join(" | ");
  return [new Date(rec.at).toISOString(), group, rec.type, str(rec.project), str(rec.sessionId), str(rec.taskId), activitySummary(rec), details].map((c) => safeCell(c)).join(",");
}

export const activityCsvHeader = () => ACTIVITY_CSV_COLUMNS.join(",");

/** مفاتيح الاستعلام في الرابط: #/activity?project=…&group=…&q=… */
export const ACTIVITY_QUERY_KEYS = ["project", "session", "task", "group", "type", "from", "to", "q", "groups", "projects", "actor", "engine"] as const;
