import { mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  APPROVAL_MODES,
  TASK_CONCURRENCY,
  TASK_ENGINES,
  TASK_MAX_LISTS,
  TASK_MAX_TASKS,
  TASK_MAX_TEXT,
  TASK_MAX_TITLE,
  TASK_STATUSES,
  TASK_STATUS_LABEL,
  canTransition,
  type ApprovalMode,
  type Task,
  type TaskEngine,
  type TaskList,
  type TaskStatus,
} from "@kecode/shared";
import { appendActivity } from "./activity.js";
import { atomicWriteFileSync } from "./atomic.js";
import { projectKey } from "./brain.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * المهام: لكل مشروع ملف في مجلد البيانات (نفس مفتاح عقل المشروع):
 *   <مجلد البيانات>/tasks/<مفتاح المشروع>.json   القوائم والمهام، ومسار المشروع (لاستئناف الطابور بعد إعادة التشغيل)
 *   <مجلد البيانات>/tasks/settings.json          سقف المهام المتزامنة
 * كل تغيّر حالة ينكتب في سجل النشاط.
 */

const log = scope("tasks");

export class TaskError extends Error {}

export const tasksDir = () => path.join(userDataDir(), "tasks");
const projectFile = (dir: string) => path.join(tasksDir(), `${projectKey(dir)}.json`);
const settingsFile = () => path.join(tasksDir(), "settings.json");

export interface TaskBoard {
  /** آخر مسار معروف للمشروع */
  dir: string;
  lists: TaskList[];
  tasks: Task[];
}

const DEFAULT_LIST_NAME = "المهام";

const str = (v: unknown) => (typeof v === "string" ? v : "");

function cleanTask(t: unknown): Task | null {
  const x = t as Partial<Task> | null;
  if (!x || typeof x !== "object" || typeof x.id !== "string" || typeof x.listId !== "string" || typeof x.title !== "string") return null;
  return {
    id: x.id,
    listId: x.listId,
    title: x.title,
    description: str(x.description),
    ...(x.acceptance ? { acceptance: str(x.acceptance) } : {}),
    engine: (TASK_ENGINES as readonly string[]).includes(x.engine as string) ? (x.engine as TaskEngine) : "claude-code",
    approvalMode: x.approvalMode === "manual" ? "manual" : "protected",
    status: (TASK_STATUSES as readonly string[]).includes(x.status as string) ? (x.status as TaskStatus) : "new",
    ...(x.queued && x.status === "new" ? { queued: true } : {}),
    ...(typeof x.sessionId === "string" ? { sessionId: x.sessionId } : {}),
    ...(typeof x.error === "string" ? { error: x.error } : {}),
    createdAt: typeof x.createdAt === "number" ? x.createdAt : Date.now(),
    updatedAt: typeof x.updatedAt === "number" ? x.updatedAt : Date.now(),
  };
}

function parseBoard(raw: unknown, dir: string): TaskBoard {
  const r = raw as { lists?: unknown; tasks?: unknown } | null;
  const lists = (Array.isArray(r?.lists) ? r.lists : []).filter((l): l is TaskList => !!l && typeof l.id === "string" && typeof l.name === "string").map((l) => ({ id: l.id, name: l.name, createdAt: typeof l.createdAt === "number" ? l.createdAt : 0 }));
  const tasks = (Array.isArray(r?.tasks) ? r.tasks : []).map(cleanTask).filter((t): t is Task => !!t);
  return { dir, lists, tasks };
}

/** مهام المشروع؛ بدون ملف = قائمة افتراضية فاضية. الملف التالف ينحفظ جنبه (.corrupt) وما نمسحه */
export function readBoard(dir: string): TaskBoard {
  const file = projectFile(dir);
  let board: TaskBoard;
  try {
    board = parseBoard(JSON.parse(readFileSync(file, "utf8")), dir);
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
  atomicWriteFileSync(projectFile(board.dir), JSON.stringify({ v: 1, dir: path.resolve(board.dir), lists: board.lists, tasks: board.tasks }, null, 2));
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
      if (typeof raw.dir === "string" && raw.dir) out.push(parseBoard(raw, raw.dir));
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
  title: string;
  description: string;
  acceptance?: string;
  engine: TaskEngine;
  approvalMode: ApprovalMode;
}

// ---------------------------------------------------------------- العمليات

/** يغيّر حالة مهمة إذا الانتقال مسموح، ويكتب الحدث في سجل النشاط؛ يرجّع المهمة بعد التغيير أو null لو الانتقال مرفوض */
export function transition(dir: string, taskId: string, to: TaskStatus, extra: { sessionId?: string; reason?: string } = {}): Task | null {
  const board = readBoard(dir);
  const t = board.tasks.find((x) => x.id === taskId);
  if (!t || !canTransition(t.status, to)) return null;
  const from = t.status;
  t.status = to;
  t.updatedAt = Date.now();
  delete t.queued;
  if (extra.sessionId) t.sessionId = extra.sessionId;
  if (to === "failed") t.error = extra.reason ?? "فشلت المهمة.";
  else delete t.error;
  writeBoard(board);
  appendActivity({ type: "task-status", project: projectKey(dir), taskId, title: t.title, from, to, ...(t.sessionId ? { sessionId: t.sessionId } : {}), ...(extra.reason ? { reason: extra.reason } : {}) });
  log.info("تغيّرت حالة مهمة", { data: { from, to } });
  return t;
}

export function saveTask(dir: string, input: unknown): Task {
  const x = input as Partial<TaskInput> | null;
  if (!x || typeof x !== "object") throw new TaskError("صيغة المهمة غير صالحة.");
  const title = checkText(x.title, "العنوان", TASK_MAX_TITLE).trim();
  if (!title) throw new TaskError("عنوان المهمة مطلوب.");
  const description = checkText(x.description, "الوصف", TASK_MAX_TEXT);
  const acceptance = checkText(x.acceptance, "معايير القبول", TASK_MAX_TEXT).trim();
  if (!(TASK_ENGINES as readonly unknown[]).includes(x.engine)) throw new TaskError("محرّك المهمة غير معروف.");
  if (!(APPROVAL_MODES as readonly unknown[]).includes(x.approvalMode)) throw new TaskError("وضع الموافقة غير معروف.");
  const board = readBoard(dir);
  if (!board.lists.some((l) => l.id === x.listId)) throw new TaskError("القائمة غير موجودة.");
  const fields = { listId: x.listId as string, title, description, ...(acceptance ? { acceptance } : {}), engine: x.engine as TaskEngine, approvalMode: x.approvalMode as ApprovalMode };
  let task: Task;
  if (x.id) {
    const i = board.tasks.findIndex((t) => t.id === x.id);
    if (i < 0) throw new TaskError("المهمة غير موجودة.");
    const old = board.tasks[i];
    if (old.status === "running" || old.queued) throw new TaskError("المهمة شغّالة أو في الانتظار؛ ما تنعدّل الحين.");
    const { acceptance: _a, ...rest } = old;
    task = { ...rest, ...fields, updatedAt: Date.now() };
    board.tasks[i] = task;
  } else {
    if (board.tasks.length >= TASK_MAX_TASKS) throw new TaskError(`الحد الأقصى ${TASK_MAX_TASKS} مهمة للمشروع.`);
    const now = Date.now();
    task = { id: randomUUID(), ...fields, status: "new", createdAt: now, updatedAt: now };
    board.tasks.push(task);
    appendActivity({ type: "task-status", project: projectKey(dir), taskId: task.id, title, from: null, to: "new" });
  }
  writeBoard(board);
  return task;
}

export function deleteTask(dir: string, taskId: string) {
  const board = readBoard(dir);
  const t = board.tasks.find((x) => x.id === taskId);
  if (!t) throw new TaskError("المهمة غير موجودة.");
  if (t.status === "running") throw new TaskError("المهمة قيد التنفيذ؛ أوقف جلستها أولاً.");
  board.tasks = board.tasks.filter((x) => x.id !== taskId);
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
  if (board.tasks.some((t) => t.listId === listId && (t.status === "running" || t.queued))) throw new TaskError("فيها مهام شغّالة أو في الانتظار.");
  board.lists = board.lists.filter((l) => l.id !== listId);
  board.tasks = board.tasks.filter((t) => t.listId !== listId);
  writeBoard(board);
}

/** علامة «في الانتظار» على مهمة جديدة (بدون تغيير الحالة) */
function setQueued(dir: string, taskId: string, queued: boolean): boolean {
  const board = readBoard(dir);
  const t = board.tasks.find((x) => x.id === taskId);
  if (!t || t.status !== "new" || !!t.queued === queued) return false;
  if (queued) t.queued = true;
  else delete t.queued;
  t.updatedAt = Date.now();
  writeBoard(board);
  return true;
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

// ---------------------------------------------------------------- التشغيل والطابور

export type TaskRunEnd = { result: "ok" | "failed" | "stopped"; reason?: string };

export interface TaskRunnerDeps {
  /** يبدأ جلسة المهمة (نسخة مستقلة + العقل + الرسالة) ويرجّع معرّفها؛ onEnd ينادى مرة لما ينتهي تشغيلها. يرمي برسالة عربية لو تعذّر */
  start(dir: string, task: Task, onEnd: (end: TaskRunEnd) => void): Promise<{ sessionId: string }>;
  /** السقف الحالي */
  concurrency(): number;
  /** تغيّرت مهام المشروع (للبث) */
  changed(dir: string): void;
}

const slotKey = (dir: string, taskId: string) => `${projectKey(dir)}:${taskId}`;

/**
 * طابور المهام: «تشغيل» يدخل الطابور، والمهام تبدأ لحد السقف والباقي «في الانتظار».
 * أي مهمة تنتهي (نجحت أو فشلت) تفتح مكاناً للي بعدها.
 */
export class TaskRunner {
  private queue: { dir: string; taskId: string }[] = [];
  /** المهام اللي تشغل مكاناً (من لحظة البدء، قبل ما تجهز الجلسة) */
  private active = new Set<string>();
  private pumping = false;
  /** الخادم يتوقف: ما يبدأ شي جديد (علامات الانتظار تبقى في الملف وترجع بعد التشغيل) */
  private halted = false;

  constructor(private deps: TaskRunnerDeps) {}

  get runningCount() {
    return this.active.size;
  }

  get queued(): readonly { dir: string; taskId: string }[] {
    return this.queue;
  }

  /**
   * بعد إعادة تشغيل الخادم: «قيد التنفيذ» = انقطعت (فشلت)، و«في الانتظار» ترجع للطابور بترتيبها.
   */
  restore() {
    const waiting: { dir: string; task: Task }[] = [];
    for (const board of allBoards()) {
      for (const t of board.tasks) {
        if (t.status === "running") {
          transition(board.dir, t.id, "failed", { reason: "انقطعت المهمة بإعادة تشغيل الخادم." });
          this.deps.changed(board.dir);
        } else if (t.status === "new" && t.queued) waiting.push({ dir: board.dir, task: t });
      }
    }
    waiting.sort((a, b) => a.task.updatedAt - b.task.updatedAt);
    for (const w of waiting) this.queue.push({ dir: w.dir, taskId: w.task.id });
    if (waiting.length) log.info("رجعت مهام للطابور بعد إعادة التشغيل", { data: { count: waiting.length } });
    void this.pump();
  }

  /** يدخل مهام جديدة للطابور (غير الجديدة أو اللي في الطابور تُتجاهل)؛ يرجّع عدد اللي دخلت */
  enqueue(dir: string, taskIds: string[]): number {
    const board = readBoard(dir);
    let n = 0;
    for (const id of taskIds) {
      const t = board.tasks.find((x) => x.id === id);
      if (!t || t.status !== "new" || t.queued || this.active.has(slotKey(dir, id))) continue;
      setQueued(dir, id, true);
      this.queue.push({ dir, taskId: id });
      n++;
    }
    if (n) this.deps.changed(dir);
    void this.pump();
    return n;
  }

  /** يشيل مهمة من الطابور (ترجع جديدة بدون علامة الانتظار) */
  dequeue(dir: string, taskId: string): boolean {
    const key = projectKey(dir);
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => !(q.taskId === taskId && projectKey(q.dir) === key));
    const changed = setQueued(dir, taskId, false) || before !== this.queue.length;
    if (changed) this.deps.changed(dir);
    return changed;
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
    // انحذفت أو تغيّرت وهي تنتظر
    if (!task || task.status !== "new") return;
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
      const b = readBoard(dir);
      const t = b.tasks.find((x) => x.id === taskId);
      if (t) {
        t.sessionId = r.sessionId;
        writeBoard(b);
      }
      this.deps.changed(dir);
      if (run.early) onEnd(run.early);
    } catch (err) {
      run.ended = true;
      this.active.delete(key);
      const reason = `تعذّر تشغيل المهمة: ${(err as Error).message}`;
      log.warn("تعذّر تشغيل مهمة", { data: { reason: (err as Error).message } });
      transition(dir, taskId, "failed", { reason });
      this.deps.changed(dir);
    }
  }

  private finish(dir: string, taskId: string, sessionId: string, end: TaskRunEnd) {
    this.active.delete(slotKey(dir, taskId));
    const to: TaskStatus = end.result === "ok" ? "review" : "failed";
    const reason = end.result === "stopped" ? (end.reason ?? "أُوقفت المهمة.") : end.reason;
    const t = readBoard(dir).tasks.find((x) => x.id === taskId);
    if (t && t.status === "running" && t.sessionId === sessionId) {
      transition(dir, taskId, to, { sessionId, ...(to === "failed" && reason ? { reason } : {}) });
      this.deps.changed(dir);
    }
    void this.pump();
  }
}

/** «اعتماد» من المراجعة: بانتظار المراجعة → مكتملة */
export function approveTask(dir: string, taskId: string): Task {
  const t = transition(dir, taskId, "done");
  if (!t) throw new TaskError(`ما يمدي تعتمد المهمة إلا وهي «${TASK_STATUS_LABEL.review}».`);
  return t;
}

/** مهمة فاشلة ترجع جديدة */
export function resetTask(dir: string, taskId: string): Task {
  const t = transition(dir, taskId, "new");
  if (!t) throw new TaskError(`ما يرجع لـ«${TASK_STATUS_LABEL.new}» إلا المهام الفاشلة.`);
  return t;
}
