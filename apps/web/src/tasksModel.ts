import { ENGINES, TASK_STATUSES, isOpenTask, TASK_STATUS_LABEL, blockedReason, canEditTask, canRetryTask, findDependencyCycle, planTaskRun, type Task, type TaskEngine, type TaskRun, type TaskStatus } from "@seework/shared";

/** open = المفتوحة (جديدة، طابور، انتظار، قيد التنفيذ، مراجعة) */
export type StatusFilter = TaskStatus | "all" | "open";
export type EngineFilter = TaskEngine | "all";

export interface TaskFilter {
  /** معرّف القائمة أو الكل */
  list: string;
  status: StatusFilter;
  engine: EngineFilter;
  query: string;
}

export const EMPTY_FILTER: TaskFilter = { list: "all", status: "all", engine: "all", query: "" };

export const taskStatusLabel = (t: Pick<Task, "status">) => TASK_STATUS_LABEL[t.status];

export type Tone = "neutral" | "accent" | "warning" | "success" | "danger";

/** لون شارة الحالة */
export function taskTone(t: Pick<Task, "status">): Tone {
  switch (t.status) {
    case "new":
      return "neutral";
    case "queued":
    case "blocked":
    case "review":
      return "warning";
    case "running":
      return "accent";
    case "done":
      return "success";
    case "failed":
    case "stopped":
      return "danger";
  }
}

export const engineLabel = (e: TaskEngine) => ENGINES.find((x) => x.id === e)?.label ?? e;

/** توحيد للبحث: حروف صغيرة، وبدون تشكيل، والألف والياء والتاء المربوطة بشكل واحد */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[ً-ْـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");

export function matchesTask(t: Task, f: TaskFilter): boolean {
  if (f.list !== "all" && t.listId !== f.list) return false;
  if (f.status === "open" ? !isOpenTask(t) : f.status !== "all" && t.status !== f.status) return false;
  if (f.engine !== "all" && t.engine !== f.engine) return false;
  const q = norm(f.query.trim());
  if (!q) return true;
  return [t.title, t.description, t.acceptance ?? ""].some((x) => norm(x).includes(q));
}

export const filterTasks = (tasks: Task[], f: TaskFilter) => tasks.filter((t) => matchesTask(t, f));

/** عدد كل حالة (للفلتر) */
export function statusCounts(tasks: Task[]): Record<StatusFilter, number> {
  const c = Object.fromEntries([["all", tasks.length], ["open", 0], ...TASK_STATUSES.map((s) => [s, 0])]) as Record<StatusFilter, number>;
  for (const t of tasks) {
    c[t.status]++;
    if (isOpenTask(t)) c.open++;
  }
  return c;
}

/** المهام الجديدة اللي «تشغيل القائمة» يشغّلها (قائمة محددة أو الكل) */
export const runnable = (tasks: Task[], listId: string) => tasks.filter((t) => (listId === "all" || t.listId === listId) && t.status === "new");

/** الإجراءات المتاحة لمهمة حسب حالتها */
export function taskActions(t: Pick<Task, "status" | "sessionId">) {
  return {
    run: t.status === "new",
    dequeue: t.status === "queued" || t.status === "blocked",
    approve: t.status === "review",
    retry: canRetryTask(t),
    reset: canRetryTask(t),
    edit: canEditTask(t),
    remove: t.status !== "running",
    session: !!t.sessionId,
  };
}

export const RUN_RESULT_LABEL: Record<NonNullable<TaskRun["result"]> | "running", string> = {
  running: "قيد التنفيذ",
  review: "بانتظار المراجعة",
  done: "اعتُمدت",
  failed: "فشلت",
  stopped: "توقفت",
};

export function runTone(r: TaskRun): Tone {
  if (!r.result) return "accent";
  if (r.result === "done") return "success";
  if (r.result === "review") return "warning";
  return "danger";
}

export const lastRun = (t: Pick<Task, "runs">): TaskRun | undefined => t.runs?.at(-1);

/** وقت نسبي قصير بالعربي */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "الحين";
  const m = Math.round(s / 60);
  if (m < 60) return `قبل ${m} د`;
  const h = Math.round(m / 60);
  if (h < 24) return `قبل ${h} س`;
  return `قبل ${Math.round(h / 24)} يوم`;
}

/** سبب الانتظار (للمهام بانتظار مهمة أخرى) */
export const waitingReason = (t: Task, tasks: Task[]) => (t.status === "blocked" ? blockedReason(t, tasks) : null);

/** المهام اللي يمدي هذي المهمة تعتمد عليها: غيرها في نفس المشروع وما تصنع حلقة */
export function dependencyOptions(tasks: Task[], taskId: string | null): Task[] {
  return tasks.filter((x) => x.id !== taskId && (!taskId || !findDependencyCycle(tasks, taskId, [x.id])));
}

/** معاينة «تشغيل القائمة»: الأماكن الفاضية = السقف − الشغّال − الطابور (على مستوى الخادم) */
export function runPreview(tasks: Task[], ids: string[], s: { concurrency: number; active?: number; queued?: number }) {
  const free = s.concurrency - (s.active ?? tasks.filter((t) => t.status === "running").length) - (s.queued ?? tasks.filter((t) => t.status === "queued").length);
  return planTaskRun(tasks, ids, free);
}

/* ===== تصميم صفحة المهام: عروض ذكية، مجموعات الحالة، وقائمة معايير القبول ===== */

/** «تنتظرني»: بانتظار المراجعة، أو جلستها تنتظر موافقة أو إجابة */
export function waitsForMe(t: Pick<Task, "status" | "sessionId">, sessionStatus?: string): boolean {
  return t.status === "review" || (t.status === "running" && (sessionStatus === "awaiting-approval" || sessionStatus === "awaiting-answer"));
}

export type SmartView = "mine" | "running" | "failed";
export const SMART_VIEWS: SmartView[] = ["mine", "running", "failed"];
export const SMART_VIEW_LABEL: Record<SmartView, string> = { mine: "تنتظرني", running: "قيد التنفيذ", failed: "فشلت" };

/** مهمة في عرض ذكي (عبر كل المشاريع) */
export function inSmartView(v: SmartView, t: Pick<Task, "status" | "sessionId">, sessionStatus?: string): boolean {
  if (v === "mine") return waitsForMe(t, sessionStatus);
  if (v === "running") return t.status === "running" && !waitsForMe(t, sessionStatus);
  return t.status === "failed";
}

/** مجموعات القائمة بالترتيب: تنتظرني، قيد التنفيذ، في الطابور، بانتظار مهمة أخرى، جديدة، فشلت، توقفت، مكتملة */
export type TaskGroup = "mine" | "running" | "queued" | "blocked" | "new" | "failed" | "stopped" | "done";
export const TASK_GROUPS: TaskGroup[] = ["mine", "running", "queued", "blocked", "new", "failed", "stopped", "done"];
export const TASK_GROUP_LABEL: Record<TaskGroup, string> = {
  mine: "تنتظرني",
  running: TASK_STATUS_LABEL.running,
  queued: TASK_STATUS_LABEL.queued,
  blocked: TASK_STATUS_LABEL.blocked,
  new: TASK_STATUS_LABEL.new,
  failed: TASK_STATUS_LABEL.failed,
  stopped: TASK_STATUS_LABEL.stopped,
  done: TASK_STATUS_LABEL.done,
};

export function taskGroup(t: Pick<Task, "status" | "sessionId">, sessionStatus?: string): TaskGroup {
  if (waitsForMe(t, sessionStatus) || t.status === "review") return "mine";
  return t.status;
}

/** يوزّع العناصر على المجموعات بالترتيب (الفاضية ما ترجع) */
export function groupTasks<T>(items: T[], groupOf: (x: T) => TaskGroup): { group: TaskGroup; items: T[] }[] {
  const m = new Map<TaskGroup, T[]>();
  for (const x of items) {
    const g = groupOf(x);
    (m.get(g) ?? m.set(g, []).get(g)!).push(x);
  }
  return TASK_GROUPS.filter((g) => m.has(g)).map((group) => ({ group, items: m.get(group)! }));
}

/** بند في معايير القبول */
export interface CheckItem {
  text: string;
  done: boolean;
}

/** معايير القبول (نص) → بنود: كل سطر غير فاضي بند، و«- [x]» = منجز */
export function parseChecklist(text: string | undefined): CheckItem[] {
  return (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = /^(?:[-*+]|\d+[.)])?\s*(?:\[([ xX])\]\s*)?(.*)$/.exec(l)!;
      return { text: m[2].trim(), done: !!m[1] && m[1] !== " " };
    })
    .filter((i) => i.text);
}

/** البنود → نص markdown بقائمة مهام */
export const formatChecklist = (items: CheckItem[]) =>
  items
    .filter((i) => i.text.trim())
    .map((i) => `- [${i.done ? "x" : " "}] ${i.text.trim()}`)
    .join("\n");

/** نتيجة آخر تشغيل كعلامة: ✓ (اعتُمدت أو للمراجعة)، ✗ (فشلت أو توقفت)، • (شغّالة) */
export function runMark(r: TaskRun | undefined): "ok" | "bad" | "run" | null {
  if (!r) return null;
  if (!r.result) return "run";
  return r.result === "done" || r.result === "review" ? "ok" : "bad";
}

/** الإجراء الأساسي حسب الحالة */
export type PrimaryAction = "run" | "retry" | "resume" | "review" | "open" | null;
export function primaryAction(t: Pick<Task, "status" | "sessionId">): PrimaryAction {
  if (t.status === "new") return "run";
  if (t.status === "failed") return "retry";
  if (t.status === "stopped") return "resume";
  if (t.status === "review") return t.sessionId ? "review" : null;
  if (t.status === "running") return t.sessionId ? "open" : null;
  return null;
}
export const PRIMARY_LABEL: Record<Exclude<PrimaryAction, null>, string> = { run: "تشغيل", retry: "إعادة المحاولة", resume: "استئناف", review: "مراجعة", open: "عرض التشغيل" };
