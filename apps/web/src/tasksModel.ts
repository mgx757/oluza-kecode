import { ENGINES, TASK_QUEUED_LABEL, TASK_STATUS_LABEL, type Task, type TaskEngine, type TaskStatus } from "@kecode/shared";

/** فلتر الحالة: حالة من الخمس، أو «في الانتظار»، أو الكل */
export type StatusFilter = TaskStatus | "queued" | "all";
export type EngineFilter = TaskEngine | "all";

export interface TaskFilter {
  status: StatusFilter;
  engine: EngineFilter;
  query: string;
}

export const EMPTY_FILTER: TaskFilter = { status: "all", engine: "all", query: "" };

/** نص الحالة كما يظهر: الجديدة اللي في الطابور «في الانتظار» */
export const taskStatusLabel = (t: Pick<Task, "status" | "queued">) => (t.status === "new" && t.queued ? TASK_QUEUED_LABEL : TASK_STATUS_LABEL[t.status]);

/** لون شارة الحالة */
export function taskTone(t: Pick<Task, "status" | "queued">): "neutral" | "accent" | "warning" | "success" | "danger" {
  if (t.status === "new") return t.queued ? "warning" : "neutral";
  if (t.status === "running") return "accent";
  if (t.status === "review") return "warning";
  if (t.status === "done") return "success";
  return "danger";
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
  if (f.status === "queued" ? !(t.status === "new" && t.queued) : f.status !== "all" && t.status !== f.status) return false;
  if (f.engine !== "all" && t.engine !== f.engine) return false;
  const q = norm(f.query.trim());
  if (!q) return true;
  return [t.title, t.description, t.acceptance ?? ""].some((x) => norm(x).includes(q));
}

export const filterTasks = (tasks: Task[], f: TaskFilter) => tasks.filter((t) => matchesTask(t, f));

/** عدد كل حالة في القائمة (للعدّادات فوق) */
export function statusCounts(tasks: Task[]): Record<StatusFilter, number> {
  const c: Record<StatusFilter, number> = { all: tasks.length, new: 0, queued: 0, running: 0, review: 0, done: 0, failed: 0 };
  for (const t of tasks) {
    if (t.status === "new" && t.queued) c.queued++;
    else c[t.status]++;
  }
  return c;
}

/** المهام الجديدة اللي «تشغيل القائمة» بيشغّلها */
export const runnable = (tasks: Task[], listId: string) => tasks.filter((t) => t.listId === listId && t.status === "new" && !t.queued);

/** الإجراءات المتاحة لمهمة حسب حالتها */
export function taskActions(t: Pick<Task, "status" | "queued" | "sessionId">) {
  return {
    run: t.status === "new" && !t.queued,
    dequeue: t.status === "new" && !!t.queued,
    approve: t.status === "review",
    reset: t.status === "failed",
    edit: t.status !== "running" && !t.queued,
    remove: t.status !== "running",
    session: !!t.sessionId,
  };
}
