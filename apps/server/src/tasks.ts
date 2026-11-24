import { mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  APPROVAL_MODES,
  TASK_CONCURRENCY,
  TASK_ENGINES,
  TASK_MAX_DEPS,
  TASK_MAX_LISTS,
  TASK_MAX_RUNS,
  TASK_MAX_TASKS,
  TASK_MAX_TEXT,
  TASK_MAX_TITLE,
  TASK_STATUSES,
  TASK_STATUS_LABEL,
  acceptanceText,
  canEditTask,
  checkPlanDraft,
  canRetryTask,
  canTransition,
  findDependencyCycle,
  isPendingTask,
  unmetDeps,
  type ApprovalMode,
  type PlanDraftTask,
  type Task,
  type TaskEngine,
  type TaskFailedCommand,
  type TaskList,
  type TaskRun,
  type TaskStatus,
} from "@seework/shared";
import { appendActivity } from "./activity.js";
import { atomicWriteFileSync } from "./atomic.js";
import { projectKey } from "./brain.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * المهام: لكل مشروع ملف في مجلد البيانات (نفس مفتاح عقل المشروع):
 *   <مجلد البيانات>/tasks/<مفتاح المشروع>.json   القوائم والمهام، ومسار المشروع (لاستئناف الطابور بعد إعادة التشغيل)
 *   <مجلد البيانات>/tasks/settings.json          سقف المهام المتزامنة
 * كل تغيّر حالة ينكتب في سجل النشاط، ومعه انتظار الاعتماديات وفكّه وإعادة المحاولة.
 *
 * نسخة الملف 2: ثماني حالات (بدل علامة queued على الجديدة)، والاعتماديات، وسجل التشغيلات.
 * ملف النسخة 1 يتحوّل عند أول قراءة وينكتب بالنسخة الجديدة.
 */

const log = scope("tasks");

export class TaskError extends Error {}

export const tasksDir = () => path.join(userDataDir(), "tasks");
const projectFile = (dir: string) => path.join(tasksDir(), `${projectKey(dir)}.json`);
const settingsFile = () => path.join(tasksDir(), "settings.json");

export const BOARD_VERSION = 2;

export interface TaskBoard {
  /** آخر مسار معروف للمشروع */
  dir: string;
  lists: TaskList[];
  tasks: Task[];
}

const DEFAULT_LIST_NAME = "المهام";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const isEngine = (v: unknown): v is TaskEngine => (TASK_ENGINES as readonly unknown[]).includes(v);

function cleanCommand(v: unknown): TaskFailedCommand | undefined {
  const c = v as Partial<TaskFailedCommand> | null;
  if (!c || typeof c !== "object" || typeof c.command !== "string") return undefined;
  return { command: c.command, exitCode: typeof c.exitCode === "number" ? c.exitCode : null, ...(typeof c.output === "string" ? { output: c.output } : {}) };
}

function cleanRun(v: unknown): TaskRun | null {
  const r = v as Partial<TaskRun> | null;
  if (!r || typeof r !== "object" || typeof r.sessionId !== "string") return null;
  const fc = cleanCommand(r.failedCommand);
  return {
    sessionId: r.sessionId,
    engine: isEngine(r.engine) ? r.engine : "claude-code",
    startedAt: typeof r.startedAt === "number" ? r.startedAt : 0,
    ...(typeof r.endedAt === "number" ? { endedAt: r.endedAt } : {}),
    ...(r.result === "review" || r.result === "done" || r.result === "failed" || r.result === "stopped" ? { result: r.result } : {}),
    ...(typeof r.error === "string" ? { error: r.error } : {}),
    ...(fc ? { failedCommand: fc } : {}),
  };
}

/** سبب «أُوقفت» في النسخة 1 (التوقف كان ينحفظ «فشلت» بهذا السبب) */
const V1_STOPPED = /^(أُوقفت|أوقف المستخدم|انحذفت جلسة المهمة)/;

/**
 * يحوّل مهمة من الملف (النسخة 1 أو 2) للشكل الحالي:
 *   جديدة + queued → في الطابور؛ فشلت بسبب إيقاف → توقفت؛ حالة مجهولة → جديدة؛
 *   آخر جلسة بدون سجل تشغيلات → تشغيل واحد بنتيجة الحالة.
 */
export function migrateTask(t: unknown): Task | null {
  const x = t as (Partial<Task> & { queued?: unknown }) | null;
  if (!x || typeof x !== "object" || typeof x.id !== "string" || typeof x.listId !== "string" || typeof x.title !== "string") return null;
  let status: TaskStatus = (TASK_STATUSES as readonly unknown[]).includes(x.status) ? (x.status as TaskStatus) : "new";
  if (status === "new" && x.queued === true) status = "queued";
  if (status === "failed" && typeof x.error === "string" && V1_STOPPED.test(x.error)) status = "stopped";
  const engine = isEngine(x.engine) ? x.engine : "claude-code";
  const updatedAt = typeof x.updatedAt === "number" ? x.updatedAt : Date.now();
  const deps = Array.isArray(x.dependsOn) ? [...new Set(x.dependsOn.filter((d): d is string => typeof d === "string" && d !== x.id))] : [];
  let runs = Array.isArray(x.runs) ? x.runs.map(cleanRun).filter((r): r is TaskRun => !!r) : [];
  if (!runs.length && typeof x.sessionId === "string") {
    const result = status === "review" || status === "done" || status === "failed" || status === "stopped" ? status : undefined;
    runs = [{ sessionId: x.sessionId, engine, startedAt: updatedAt, ...(result ? { result, endedAt: updatedAt } : {}), ...(result && typeof x.error === "string" ? { error: x.error } : {}) }];
  }
  const fc = cleanCommand(x.failedCommand);
  return {
    id: x.id,
    listId: x.listId,
    title: x.title,
    description: str(x.description),
    ...(x.acceptance ? { acceptance: str(x.acceptance) } : {}),
    engine,
    approvalMode: x.approvalMode === "manual" ? "manual" : "protected",
    status,
    ...(deps.length ? { dependsOn: deps } : {}),
    ...(typeof x.sessionId === "string" ? { sessionId: x.sessionId } : {}),
    ...(typeof x.error === "string" && (status === "failed" || status === "stopped") ? { error: x.error } : {}),
    ...(fc && (status === "failed" || status === "stopped") ? { failedCommand: fc } : {}),
    ...(runs.length ? { runs: runs.slice(-TASK_MAX_RUNS) } : {}),
    createdAt: typeof x.createdAt === "number" ? x.createdAt : Date.now(),
    updatedAt,
  };
}

function parseBoard(raw: unknown, dir: string): TaskBoard {
  const r = raw as { lists?: unknown; tasks?: unknown } | null;
  const lists = (Array.isArray(r?.lists) ? r.lists : []).filter((l): l is TaskList => !!l && typeof l.id === "string" && typeof l.name === "string").map((l) => ({ id: l.id, name: l.name, createdAt: typeof l.createdAt === "number" ? l.createdAt : 0 }));
  const tasks = (Array.isArray(r?.tasks) ? r.tasks : []).map(migrateTask).filter((t): t is Task => !!t);
  // اعتمادية على مهمة ما عادت موجودة تنشال
  const ids = new Set(tasks.map((t) => t.id));
  for (const t of tasks) {
    if (!t.dependsOn) continue;
    t.dependsOn = t.dependsOn.filter((d) => ids.has(d));
    if (!t.dependsOn.length) delete t.dependsOn;
  }
  return { dir, lists, tasks };
}

/** مهام المشروع؛ بدون ملف = قائمة افتراضية فاضية. الملف التالف ينحفظ جنبه (.corrupt) وما نمسحه. ملف نسخة قديمة يتحوّل وينكتب */
export function readBoard(dir: string): TaskBoard {
  const file = projectFile(dir);
  let board: TaskBoard;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown };
    board = parseBoard(raw, dir);
    if (raw?.v !== BOARD_VERSION) {
      log.info("تحويل ملف المهام للنسخة الجديدة", { data: { from: typeof raw?.v === "number" ? raw.v : 1, to: BOARD_VERSION, tasks: board.tasks.length } });
      writeBoard(board);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      log.warn("ملف المهام تالف؛ حفظته جنبه وبدأت من جديد", { data: { reason: (err as Error).message } });
      try {
        renameSync(file, `${file}.corrupt`);
      } catch {
        /* ما نقدر ننقله: يبقى مكانه */
      }
    }
    board = { dir, lists: [], tasks: [] };
  }
  if (!board.lists.length) board.lists.push({ id: "default", name: DEFAULT_LIST_NAME, createdAt: 0 });
  return board;
}

function writeBoard(board: TaskBoard) {
  mkdirSync(tasksDir(), { recursive: true });
  atomicWriteFileSync(projectFile(board.dir), JSON.stringify({ v: BOARD_VERSION, dir: path.resolve(board.dir), lists: board.lists, tasks: board.tasks }, null, 2));
}

/** كل ملفات المهام (لاستئناف الطابور وتنظيف «قيد التنفيذ» بعد إعادة التشغيل) */
export function allBoards(): TaskBoard[] {
  let names: string[] = [];
  try {
    names = readdirSync(tasksDir());
  } catch {
    return [];
  }
  const out: TaskBoard[] = [];
  for (const n of names) {
    if (!/^[0-9a-f]{32}\.json$/.test(n)) continue;
    try {
      const raw = JSON.parse(readFileSync(path.join(tasksDir(), n), "utf8")) as { dir?: unknown };
      // readBoard يحوّل النسخة القديمة ويكتبها
      if (typeof raw.dir === "string" && raw.dir) out.push(readBoard(raw.dir));
    } catch {
      /* التالف ينعالج لما ينفتح مشروعه */
    }
  }
  return out;
}

// ---------------------------------------------------------------- التحقق

function checkText(v: unknown, label: string, max: number): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw new TaskError(`${label} غير صالح.`);
  if (v.length > max) throw new TaskError(`${label} أطول من الحد (${max} حرف).`);
  return v;
}

export interface TaskInput {
  id?: string;
  listId: string;
  /** اسم قائمة جديدة تنشأ وتنحط فيها المهمة */
  newList?: string;
  title: string;
  description: string;
  acceptance?: string;
  engine: TaskEngine;
  approvalMode: ApprovalMode;
  dependsOn?: string[];
}

const EDIT_LOCKED = `ما تنعدّل المهمة إلا وهي «${TASK_STATUS_LABEL.new}» أو «${TASK_STATUS_LABEL.failed}» أو «${TASK_STATUS_LABEL.stopped}».`;

/** يتحقق من اعتماديات مهمة: موجودة في نفس المشروع، بدون تكرار ولا نفسها ولا حلقة */
function checkDeps(board: TaskBoard, taskId: string, v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((d) => typeof d !== "string")) throw new TaskError("الاعتماديات غير صالحة.");
  const deps = [...new Set(v as string[])];
  if (deps.length > TASK_MAX_DEPS) throw new TaskError(`الحد الأقصى ${TASK_MAX_DEPS} اعتمادية للمهمة.`);
  if (deps.includes(taskId)) throw new TaskError("المهمة ما تعتمد على نفسها.");
  const byId = new Map(board.tasks.map((t) => [t.id, t]));
  const missing = deps.filter((d) => !byId.has(d));
  if (missing.length) throw new TaskError("فيه اعتمادية على مهمة غير موجودة في هذا المشروع.");
  const cycle = findDependencyCycle(board.tasks, taskId, deps);
  if (cycle) {
    const name = (id: string) => (id === taskId ? "هذي المهمة" : `«${byId.get(id)?.title ?? id}»`);
    throw new TaskError(`الاعتماديات تصنع حلقة: ${cycle.map(name).join(" ← ")}.`);
  }
  return deps;
}

// ---------------------------------------------------------------- العمليات

type TransitionExtra = { sessionId?: string; reason?: string; failedCommand?: TaskFailedCommand };

/** يغيّر حالة مهمة إذا الانتقال مسموح، ويحدّث آخر تشغيل، ويكتب الحدث في سجل النشاط؛ يرجّع المهمة بعد التغيير أو null لو الانتقال مرفوض */
export function transition(dir: string, taskId: string, to: TaskStatus, extra: TransitionExtra = {}): Task | null {
  const board = readBoard(dir);
  const t = board.tasks.find((x) => x.id === taskId);
  if (!t || !canTransition(t.status, to)) return null;
  const from = t.status;
  const now = Date.now();
  t.status = to;
  t.updatedAt = now;
  if (extra.sessionId) t.sessionId = extra.sessionId;
  if (to === "failed" || to === "stopped") {
    t.error = extra.reason ?? (to === "failed" ? "فشلت المهمة." : "أُوقفت المهمة.");
    if (extra.failedCommand) t.failedCommand = extra.failedCommand;
    else delete t.failedCommand;
  } else {
    delete t.error;
    delete t.failedCommand;
  }
  // نتيجة آخر تشغيل
  const run = t.runs?.at(-1);
  if (run && (from === "running" || from === "review") && (to === "review" || to === "done" || to === "failed" || to === "stopped") && (!extra.sessionId || run.sessionId === extra.sessionId)) {
    run.result = to;
    run.endedAt = now;
    if (t.error) run.error = t.error;
    if (t.failedCommand) run.failedCommand = t.failedCommand;
  }
  writeBoard(board);
  appendActivity({ type: "task-status", project: projectKey(dir), taskId, title: t.title, from, to, ...(t.sessionId ? { sessionId: t.sessionId } : {}), ...(extra.reason ? { reason: extra.reason } : {}) });
  log.info("تغيّرت حالة مهمة", { data: { from, to } });
  return t;
}

/** يسجّل تشغيلاً جديداً للمهمة (بعد ما تجهز جلستها) */
function recordRun(dir: string, taskId: string, sessionId: string) {
  const b = readBoard(dir);
  const t = b.tasks.find((x) => x.id === taskId);
  if (!t) return;
  t.sessionId = sessionId;
  t.runs = [...(t.runs ?? []), { sessionId, engine: t.engine, startedAt: Date.now() }].slice(-TASK_MAX_RUNS);
  writeBoard(b);
}

export function saveTask(dir: string, input: unknown): Task {
  const x = input as Partial<TaskInput> | null;
  if (!x || typeof x !== "object") throw new TaskError("صيغة المهمة غير صالحة.");
  const title = checkText(x.title, "العنوان", TASK_MAX_TITLE).trim();
  if (!title) throw new TaskError("عنوان المهمة مطلوب.");
  const description = checkText(x.description, "الوصف", TASK_MAX_TEXT);
  const acceptance = checkText(x.acceptance, "معايير القبول", TASK_MAX_TEXT).trim();
  if (!isEngine(x.engine)) throw new TaskError("محرّك المهمة غير معروف.");
  if (!(APPROVAL_MODES as readonly unknown[]).includes(x.approvalMode)) throw new TaskError("وضع الموافقة غير معروف.");
  const newList = checkText(x.newList, "اسم القائمة", TASK_MAX_TITLE).trim();
  const board = readBoard(dir);
  if (!newList && !board.lists.some((l) => l.id === x.listId)) throw new TaskError("القائمة غير موجودة.");
  const old = x.id ? board.tasks.find((t) => t.id === x.id) : undefined;
  if (x.id && !old) throw new TaskError("المهمة غير موجودة.");
  if (old && !canEditTask(old)) throw new TaskError(EDIT_LOCKED);
  if (!old && board.tasks.length >= TASK_MAX_TASKS) throw new TaskError(`الحد الأقصى ${TASK_MAX_TASKS} مهمة للمشروع.`);
  const id = old?.id ?? randomUUID();
  const deps = checkDeps(board, id, x.dependsOn);
  // القائمة الجديدة تنشأ بعد ما يمر التحقق كله
  let listId = x.listId as string;
  if (newList) {
    if (board.lists.length >= TASK_MAX_LISTS) throw new TaskError(`الحد الأقصى ${TASK_MAX_LISTS} قائمة.`);
    listId = randomUUID();
    board.lists.push({ id: listId, name: newList, createdAt: Date.now() });
  }
  const fields = { listId, title, description, ...(acceptance ? { acceptance } : {}), engine: x.engine, approvalMode: x.approvalMode as ApprovalMode, ...(deps.length ? { dependsOn: deps } : {}) };
  let task: Task;
  if (old) {
    const { acceptance: _a, dependsOn: _d, ...rest } = old;
    task = { ...rest, ...fields, updatedAt: Date.now() };
    board.tasks[board.tasks.indexOf(old)] = task;
  } else {
    const now = Date.now();
    task = { id, ...fields, status: "new", createdAt: now, updatedAt: now };
    board.tasks.push(task);
    appendActivity({ type: "task-status", project: projectKey(dir), taskId: task.id, title, from: null, to: "new" });
  }
  writeBoard(board);
  return task;
}

/**
 * مسودة الخطة → مهام جديدة (بنفس الترتيب): معايير القبول سطر «- » لكل معيار، والاعتماديات من مفاتيح المسودة لمعرّفات المهام.
 * المسودة لازم تكون متحقق منها (checkPlanDraft).
 */
export function draftToTasks(draft: readonly PlanDraftTask[], listId: string, opts: { approvalMode?: ApprovalMode; newId?: () => string; now?: number } = {}): Task[] {
  const newId = opts.newId ?? randomUUID;
  const now = opts.now ?? Date.now();
  const ids = new Map(draft.map((d) => [d.key, newId()]));
  return draft.map((d) => {
    const deps = d.dependsOn.map((k) => ids.get(k)).filter((x): x is string => !!x);
    const acceptance = acceptanceText(d.acceptanceCriteria);
    return {
      id: ids.get(d.key)!,
      listId,
      title: d.title,
      description: d.description,
      ...(acceptance ? { acceptance } : {}),
      engine: d.engine,
      approvalMode: opts.approvalMode ?? "protected",
      status: "new" as const,
      ...(deps.length ? { dependsOn: deps } : {}),
      createdAt: now,
      updatedAt: now,
    };
  });
}

/** «اعتماد الخطة»: يتحقق من المسودة من جديد، وينشئ القائمة الجديدة لو طُلبت، ويضيف المهام كلها «جديدة» دفعة وحدة */
export function approvePlan(dir: string, input: unknown): { tasks: Task[]; listId: string } {
  const x = input as { listId?: unknown; newList?: unknown; approvalMode?: unknown; tasks?: unknown } | null;
  if (!x || typeof x !== "object") throw new TaskError("صيغة الخطة غير صالحة.");
  const check = checkPlanDraft(x.tasks);
  if (!check.ok) throw new TaskError(check.error);
  if (x.approvalMode !== undefined && !(APPROVAL_MODES as readonly unknown[]).includes(x.approvalMode)) throw new TaskError("وضع الموافقة غير معروف.");
  const newList = checkText(x.newList, "اسم القائمة", TASK_MAX_TITLE).trim();
  const board = readBoard(dir);
  if (!newList && !board.lists.some((l) => l.id === x.listId)) throw new TaskError("القائمة غير موجودة.");
  if (board.tasks.length + check.tasks.length > TASK_MAX_TASKS) throw new TaskError(`الحد الأقصى ${TASK_MAX_TASKS} مهمة للمشروع (فيه ${board.tasks.length}، والخطة ${check.tasks.length}).`);
  let listId = x.listId as string;
  if (newList) {
    if (board.lists.length >= TASK_MAX_LISTS) throw new TaskError(`الحد الأقصى ${TASK_MAX_LISTS} قائمة.`);
    listId = randomUUID();
    board.lists.push({ id: listId, name: newList, createdAt: Date.now() });
  }
  const tasks = draftToTasks(check.tasks, listId, x.approvalMode ? { approvalMode: x.approvalMode as ApprovalMode } : {});
  board.tasks.push(...tasks);
  writeBoard(board);
  for (const t of tasks) appendActivity({ type: "task-status", project: projectKey(dir), taskId: t.id, title: t.title, from: null, to: "new" });
  return { tasks, listId };
}

/** مهام تعتمد على أي من ids وما اكتملت (تمنع الحذف) */
function openDependents(board: TaskBoard, ids: Set<string>): Task[] {
  return board.tasks.filter((t) => !ids.has(t.id) && t.status !== "done" && t.dependsOn?.some((d) => ids.has(d)));
}

/** يشيل الاعتماديات على مهام انحذفت (من المكتملة فقط؛ غيرها يمنع الحذف أصلاً) */
function dropRefs(board: TaskBoard, ids: Set<string>) {
  for (const t of board.tasks) {
    if (!t.dependsOn?.some((d) => ids.has(d))) continue;
    t.dependsOn = t.dependsOn.filter((d) => !ids.has(d));
    if (!t.dependsOn.length) delete t.dependsOn;
  }
}

const dependentsError = (deps: Task[]) => new TaskError(`مهام تعتمد عليها: ${deps.map((d) => `«${d.title}»`).join("، ")}؛ شِلها من اعتمادياتها أولاً.`);

export function deleteTask(dir: string, taskId: string) {
  const board = readBoard(dir);
  const t = board.tasks.find((x) => x.id === taskId);
  if (!t) throw new TaskError("المهمة غير موجودة.");
  if (t.status === "running") throw new TaskError("المهمة قيد التنفيذ؛ أوقف جلستها أولاً.");
  const ids = new Set([taskId]);
  const deps = openDependents(board, ids);
  if (deps.length) throw dependentsError(deps);
  board.tasks = board.tasks.filter((x) => x.id !== taskId);
  dropRefs(board, ids);
  writeBoard(board);
}

export function saveList(dir: string, input: unknown): TaskList {
  const x = input as { id?: unknown; name?: unknown } | null;
  const name = checkText(x?.name, "اسم القائمة", TASK_MAX_TITLE).trim();
  if (!name) throw new TaskError("اسم القائمة مطلوب.");
  const board = readBoard(dir);
  if (typeof x?.id === "string" && x.id) {
    const l = board.lists.find((y) => y.id === x.id);
    if (!l) throw new TaskError("القائمة غير موجودة.");
    l.name = name;
    writeBoard(board);
    return l;
  }
  if (board.lists.length >= TASK_MAX_LISTS) throw new TaskError(`الحد الأقصى ${TASK_MAX_LISTS} قائمة.`);
  const list = { id: randomUUID(), name, createdAt: Date.now() };
  board.lists.push(list);
  writeBoard(board);
  return list;
}

export function deleteList(dir: string, listId: string) {
  const board = readBoard(dir);
  if (!board.lists.some((l) => l.id === listId)) throw new TaskError("القائمة غير موجودة.");
  if (board.tasks.some((t) => t.listId === listId && isPendingTask(t))) throw new TaskError("فيها مهام شغّالة أو في الطابور أو تنتظر.");
  const ids = new Set(board.tasks.filter((t) => t.listId === listId).map((t) => t.id));
  const deps = openDependents(board, ids);
  if (deps.length) throw dependentsError(deps);
  board.lists = board.lists.filter((l) => l.id !== listId);
  board.tasks = board.tasks.filter((t) => t.listId !== listId);
  dropRefs(board, ids);
  writeBoard(board);
}

export function readConcurrency(): number {
  try {
    const v = JSON.parse(readFileSync(settingsFile(), "utf8"))?.concurrency;
    if (Number.isInteger(v) && v >= TASK_CONCURRENCY.min && v <= TASK_CONCURRENCY.max) return v;
  } catch {
    /* بدون ملف = الافتراضي */
  }
  return TASK_CONCURRENCY.default;
}

export function writeConcurrency(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < TASK_CONCURRENCY.min || (value as number) > TASK_CONCURRENCY.max) throw new TaskError(`السقف من ${TASK_CONCURRENCY.min} إلى ${TASK_CONCURRENCY.max}.`);
  mkdirSync(tasksDir(), { recursive: true });
  atomicWriteFileSync(settingsFile(), JSON.stringify({ concurrency: value }));
  return value as number;
}

/** رسالة الجلسة الأولى: عنوان المهمة ووصفها ومعايير القبول */
export function taskPrompt(task: Pick<Task, "title" | "description" | "acceptance">): string {
  const parts = [`# Task: ${task.title}`];
  if (task.description.trim()) parts.push(task.description.trim());
  if (task.acceptance?.trim()) parts.push(`## Acceptance criteria\n\n${task.acceptance.trim()}`);
  parts.push("Work only inside this session's workspace. When you are done, summarize what you changed and how each acceptance criterion is met.");
  return parts.join("\n\n");
}

/** «اعتماد» من المراجعة: بانتظار المراجعة → مكتملة (بدون فك الانتظار؛ TaskRunner.approve يفكّه) */
export function approveTask(dir: string, taskId: string, sessionId?: string): Task {
  const t = transition(dir, taskId, "done", sessionId ? { sessionId } : {});
  if (!t) throw new TaskError(`ما يمدي تعتمد المهمة إلا وهي «${TASK_STATUS_LABEL.review}».`);
  return t;
}

/** مهمة فاشلة أو متوقفة ترجع جديدة */
export function resetTask(dir: string, taskId: string): Task {
  const cur = readBoard(dir).tasks.find((x) => x.id === taskId);
  const t = cur && canRetryTask(cur) ? transition(dir, taskId, "new") : null;
  if (!t) throw new TaskError(`ما يرجع لـ«${TASK_STATUS_LABEL.new}» إلا المهام اللي «${TASK_STATUS_LABEL.failed}» أو «${TASK_STATUS_LABEL.stopped}».`);
  return t;
}

// ---------------------------------------------------------------- التشغيل والطابور

export type TaskRunEnd = { result: "ok" | "failed" | "stopped"; reason?: string; failedCommand?: TaskFailedCommand };

export interface TaskRunnerDeps {
  /** يبدأ جلسة المهمة (نسخة مستقلة + العقل + الرسالة) ويرجّع معرّفها؛ onEnd ينادى مرة لما ينتهي تشغيلها. يرمي برسالة عربية لو تعذّر */
  start(dir: string, task: Task, onEnd: (end: TaskRunEnd) => void): Promise<{ sessionId: string }>;
  /** يرسل نصاً لجلسة المهمة الموجودة (طلب تعديل) ويشترك في نهاية تشغيلها؛ يرمي برسالة عربية لو تعذّر */
  resume?(dir: string, task: Task, sessionId: string, text: string, onEnd: (end: TaskRunEnd) => void): Promise<void>;
  /** السقف الحالي */
  concurrency(): number;
  /** تغيّرت مهام المشروع (للبث) */
  changed(dir: string): void;
}

const slotKey = (dir: string, taskId: string) => `${projectKey(dir)}:${taskId}`;
const depInfo = (d: Task) => ({ id: d.id, title: d.title, status: d.status });

/** نتيجة طلب تشغيل: كم دخلت الطابور وكم تنتظر اعتمادية */
export interface EnqueueResult {
  queued: number;
  blocked: number;
}

/**
 * طابور المهام: «تشغيل» يدخل الطابور (أو الانتظار لو فيه اعتمادية ما اكتملت)، والمهام تبدأ لحد السقف.
 * أي مهمة تنتهي (مراجعة أو فشل أو توقف) تفتح مكاناً للي بعدها.
 * المنتظرة ما تدخل الطابور إلا لما تكتمل كل اعتمادياتها، يعني تُعتمد في المراجعة (approve)، مو لما تنتهي جلستها.
 */
export class TaskRunner {
  private queue: { dir: string; taskId: string }[] = [];
  /** المهام اللي تشغل مكاناً (من لحظة البدء، قبل ما تجهز الجلسة) */
  private active = new Set<string>();
  private pumping = false;
  /** الخادم يتوقف: ما يبدأ شي جديد (الحالات تبقى في الملف وترجع بعد التشغيل) */
  private halted = false;

  constructor(private deps: TaskRunnerDeps) {}

  get runningCount() {
    return this.active.size;
  }

  get queued(): readonly { dir: string; taskId: string }[] {
    return this.queue;
  }

  /**
   * بعد إعادة تشغيل الخادم: «قيد التنفيذ» = انقطعت (فشلت)، و«في الطابور» ترجع للطابور بترتيبها،
   * و«بانتظار مهمة أخرى» تنفحص (لو اكتملت اعتمادياتها تدخل الطابور).
   */
  restore() {
    const waiting: { dir: string; task: Task }[] = [];
    const dirs: string[] = [];
    for (const board of allBoards()) {
      dirs.push(board.dir);
      for (const t of board.tasks) {
        if (t.status === "running") {
          transition(board.dir, t.id, "failed", { reason: "انقطعت المهمة بإعادة تشغيل الخادم." });
          this.deps.changed(board.dir);
        } else if (t.status === "queued") waiting.push({ dir: board.dir, task: t });
      }
    }
    waiting.sort((a, b) => a.task.updatedAt - b.task.updatedAt);
    for (const w of waiting) this.queue.push({ dir: w.dir, taskId: w.task.id });
    if (waiting.length) log.info("رجعت مهام للطابور بعد إعادة التشغيل", { data: { count: waiting.length } });
    for (const d of dirs) this.unblock(d);
    void this.pump();
  }

  /**
   * يطلب تشغيل مهام: الجديدة (أو الفاشلة والمتوقفة مع retry) تدخل الطابور لو اعتمادياتها مكتملة، وإلا تنتظر.
   * غيرها يُتجاهل.
   */
  enqueue(dir: string, taskIds: string[], opts: { retry?: boolean } = {}): EnqueueResult {
    const out: EnqueueResult = { queued: 0, blocked: 0 };
    for (const id of taskIds) {
      const board = readBoard(dir);
      const t = board.tasks.find((x) => x.id === id);
      if (!t || this.active.has(slotKey(dir, id))) continue;
      if (!(t.status === "new" || (opts.retry && canRetryTask(t)))) continue;
      const from = t.status;
      const unmet = unmetDeps(t, board.tasks);
      if (opts.retry) appendActivity({ type: "task-retry", project: projectKey(dir), taskId: id, title: t.title, from, attempt: (t.runs?.length ?? 0) + 1 });
      if (unmet.length) {
        if (!transition(dir, id, "blocked")) continue;
        appendActivity({ type: "task-blocked", project: projectKey(dir), taskId: id, title: t.title, waitingOn: unmet.map(depInfo) });
        out.blocked++;
      } else {
        if (!transition(dir, id, "queued")) continue;
        this.queue.push({ dir, taskId: id });
        out.queued++;
      }
    }
    if (out.queued || out.blocked) this.deps.changed(dir);
    void this.pump();
    return out;
  }

  /** «إعادة المحاولة» لمهمة فاشلة أو متوقفة */
  retry(dir: string, taskId: string): EnqueueResult {
    const t = readBoard(dir).tasks.find((x) => x.id === taskId);
    if (!t) throw new TaskError("المهمة غير موجودة.");
    if (!canRetryTask(t)) throw new TaskError(`إعادة المحاولة للمهام اللي «${TASK_STATUS_LABEL.failed}» أو «${TASK_STATUS_LABEL.stopped}» فقط.`);
    return this.enqueue(dir, [taskId], { retry: true });
  }

  /** يشيل مهمة من الطابور أو الانتظار (ترجع جديدة) */
  dequeue(dir: string, taskId: string): boolean {
    const key = projectKey(dir);
    this.queue = this.queue.filter((q) => !(q.taskId === taskId && projectKey(q.dir) === key));
    const t = readBoard(dir).tasks.find((x) => x.id === taskId);
    if (!t || (t.status !== "queued" && t.status !== "blocked")) return false;
    transition(dir, taskId, "new");
    this.deps.changed(dir);
    return true;
  }

  /** اعتماد مهمة بانتظار المراجعة (من زر «اعتماد» أو من قرار المراجعة): مكتملة، وتفك انتظار المعتمدة عليها */
  approve(dir: string, taskId: string, sessionId?: string): Task {
    const t = approveTask(dir, taskId, sessionId);
    this.unblock(dir, taskId);
    this.deps.changed(dir);
    return t;
  }

  /**
   * «طلب تعديل» من المراجعة: بانتظار المراجعة → قيد التنفيذ بنفس الجلسة (ما تنتظر الطابور: المستخدم طلبها صراحة)،
   * ونهاية التشغيل ترجّعها للمراجعة (أو فشل/توقف) مثل أول تشغيل. لو تعذّر الإرسال ترجع بانتظار المراجعة والخطأ يرجع للطالب.
   */
  async resume(dir: string, taskId: string, sessionId: string, text: string): Promise<Task> {
    const t = readBoard(dir).tasks.find((x) => x.id === taskId);
    if (!t || t.status !== "review" || t.sessionId !== sessionId) throw new TaskError(`طلب التعديل للمهام اللي «${TASK_STATUS_LABEL.review}» بجلستها الأخيرة فقط.`);
    if (!this.deps.resume) throw new TaskError("استئناف الجلسة غير متاح.");
    const key = slotKey(dir, taskId);
    this.active.add(key);
    let ended = false;
    const running = transition(dir, taskId, "running", { sessionId })!;
    this.deps.changed(dir);
    try {
      await this.deps.resume(dir, running, sessionId, text, (end) => {
        if (ended) return;
        ended = true;
        this.finish(dir, taskId, sessionId, end);
      });
    } catch (err) {
      ended = true;
      this.active.delete(key);
      transition(dir, taskId, "review", { sessionId });
      this.deps.changed(dir);
      throw err;
    }
    return running;
  }

  /** «رفض» من المراجعة: بانتظار المراجعة → فشلت بسبب الرفض (نسخة الجلسة تبقى) */
  reject(dir: string, taskId: string, sessionId: string, reason: string): Task {
    const t = transition(dir, taskId, "failed", { sessionId, reason });
    if (!t) throw new TaskError(`ما يمدي ترفض المهمة إلا وهي «${TASK_STATUS_LABEL.review}».`);
    this.brokenDependency(dir, taskId);
    this.deps.changed(dir);
    return t;
  }

  /** المنتظرة اللي اكتملت كل اعتمادياتها تدخل الطابور */
  unblock(dir: string, by?: string) {
    const board = readBoard(dir);
    let n = 0;
    for (const t of board.tasks) {
      if (t.status !== "blocked" || unmetDeps(t, board.tasks).length) continue;
      if (!transition(dir, t.id, "queued")) continue;
      appendActivity({ type: "task-unblocked", project: projectKey(dir), taskId: t.id, title: t.title, ...(by ? { by } : {}) });
      this.queue.push({ dir, taskId: t.id });
      n++;
    }
    if (n) {
      log.info("انفك انتظار مهام", { data: { count: n } });
      this.deps.changed(dir);
      void this.pump();
    }
  }

  stop() {
    this.halted = true;
    this.queue = [];
  }

  /** يبدأ مهام من الطابور لحد السقف */
  async pump(): Promise<void> {
    if (this.pumping || this.halted) return;
    this.pumping = true;
    try {
      while (!this.halted && this.queue.length && this.active.size < this.deps.concurrency()) {
        const next = this.queue.shift()!;
        await this.startOne(next.dir, next.taskId);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async startOne(dir: string, taskId: string) {
    const task = readBoard(dir).tasks.find((t) => t.id === taskId);
    // انحذفت أو تغيّرت وهي في الطابور
    if (!task || task.status !== "queued") return;
    const key = slotKey(dir, taskId);
    this.active.add(key);
    const run: { ended: boolean; sessionId?: string; early?: TaskRunEnd } = { ended: false };
    const onEnd = (end: TaskRunEnd) => {
      if (run.ended) return;
      // انتهت قبل ما نسجّل الجلسة (نادرة): نطبّقها بعد التسجيل
      if (!run.sessionId) return void (run.early ??= end);
      run.ended = true;
      this.finish(dir, taskId, run.sessionId, end);
    };
    try {
      transition(dir, taskId, "running");
      this.deps.changed(dir);
      const r = await this.deps.start(dir, task, onEnd);
      run.sessionId = r.sessionId;
      recordRun(dir, taskId, r.sessionId);
      this.deps.changed(dir);
      if (run.early) onEnd(run.early);
    } catch (err) {
      run.ended = true;
      this.active.delete(key);
      const reason = `تعذّر تشغيل المهمة: ${(err as Error).message}`;
      log.warn("تعذّر تشغيل مهمة", { data: { reason: (err as Error).message } });
      transition(dir, taskId, "failed", { reason });
      this.brokenDependency(dir, taskId);
      this.deps.changed(dir);
    }
  }

  private finish(dir: string, taskId: string, sessionId: string, end: TaskRunEnd) {
    this.active.delete(slotKey(dir, taskId));
    const to: TaskStatus = end.result === "ok" ? "review" : end.result;
    const reason = end.result === "stopped" ? (end.reason ?? "أُوقفت المهمة.") : end.reason;
    const t = readBoard(dir).tasks.find((x) => x.id === taskId);
    if (t && t.status === "running" && t.sessionId === sessionId) {
      transition(dir, taskId, to, { sessionId, ...(to !== "review" && reason ? { reason } : {}), ...(to !== "review" && end.failedCommand ? { failedCommand: end.failedCommand } : {}) });
      if (to !== "review") this.brokenDependency(dir, taskId);
      this.deps.changed(dir);
    }
    void this.pump();
  }

  /** اعتمادية فشلت أو توقفت: المنتظرة عليها تبقى تنتظر، ونسجّل السبب في النشاط */
  private brokenDependency(dir: string, depId: string) {
    const board = readBoard(dir);
    const dep = board.tasks.find((x) => x.id === depId);
    if (!dep) return;
    for (const t of board.tasks) {
      if (t.status !== "blocked" || !t.dependsOn?.includes(depId)) continue;
      appendActivity({ type: "task-blocked", project: projectKey(dir), taskId: t.id, title: t.title, waitingOn: unmetDeps(t, board.tasks).map(depInfo), reason: `«${dep.title}» ${TASK_STATUS_LABEL[dep.status]}` });
    }
  }
}
