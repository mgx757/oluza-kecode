import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import {
  CHECK_OUTPUT_TAIL_BYTES,
  CHECK_TIMEOUT_MS,
  REVIEW_DECISIONS,
  REVIEW_MAX_NOTE,
  checkCheckCommands,
  isTestCommand,
  reviewStatus,
  type CheckCommand,
  type CheckRun,
  type ReviewDecision,
  type ReviewDecisionKind,
  type ReviewHistoryItem,
  type ReviewPeer,
  type ServerEvent,
} from "@kecode/shared";
import { appendActivity } from "./activity.js";
import { atomicWriteFileSync } from "./atomic.js";
import { projectKey } from "./brain.js";
import { userDataDir } from "./datadir.js";
import { killTree } from "./engines/check.js";
import { cleanOutput, installEnv } from "./install.js";
import { scope } from "./log.js";
import { trackProcess } from "./procs.js";
import type { Session } from "./session.js";
import { workspacePatch, workspacePaths, workspaceReview } from "./workspace.js";

/**
 * المراجعة: لكل مشروع ملف في مجلد البيانات:
 *   <مجلد البيانات>/review/<مفتاح المشروع>.json   أوامر الفحص (إعداد المشروع)، ولكل جلسة: آخر قرار ونتائج الفحوص
 * القرار مربوط ببصمة الـ diff اللي انراجع؛ أي تغيير بعده يرجّع المراجعة «بانتظار المراجعة» (ويُسجّل في النشاط).
 * الفحوص ما تشتغل إلا بضغطة المستخدم («تشغيل الفحوص»)، في مجلد الجلسة داخل نسختها.
 */

const log = scope("review");

export class ReviewError extends Error {}

export type ReviewEvent = Extract<ServerEvent, { type: "review" }>;

/** أقصى عدد نتائج فحوص محفوظة لكل جلسة (الأقدم ينشال) */
export const MAX_RUNS_PER_SESSION = 50;
/** أقصى عدد أسطر في سجل أدوات الجلسة المعروض */
export const MAX_HISTORY_ITEMS = 300;

interface SessionRecord {
  decision?: ReviewDecision;
  runs: CheckRun[];
}

export interface ReviewFile {
  dir: string;
  checks: CheckCommand[];
  sessions: Record<string, SessionRecord>;
}

const reviewDir = () => path.join(userDataDir(), "review");
const fileOf = (dir: string) => path.join(reviewDir(), `${projectKey(dir)}.json`);

export function readReview(dir: string): ReviewFile {
  const file = fileOf(dir);
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<ReviewFile> | null;
    const checks = checkCheckCommands(raw?.checks ?? []);
    const sessions: Record<string, SessionRecord> = {};
    for (const [id, r] of Object.entries(raw?.sessions && typeof raw.sessions === "object" ? raw.sessions : {})) {
      const d = r?.decision;
      const decision = d && (REVIEW_DECISIONS as readonly unknown[]).includes(d.kind) && typeof d.diffHash === "string" ? { kind: d.kind, note: typeof d.note === "string" ? d.note : "", diffHash: d.diffHash, at: typeof d.at === "number" ? d.at : 0 } : undefined;
      sessions[id] = { ...(decision ? { decision } : {}), runs: Array.isArray(r?.runs) ? r.runs.filter((x) => x && typeof x.checkId === "string" && typeof x.command === "string") : [] };
    }
    return { dir, checks: checks.ok ? checks.checks : [], sessions };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      log.warn("ملف المراجعة تالف؛ حفظته جنبه وبدأت من جديد", { data: { reason: (err as Error).message } });
      try {
        renameSync(file, `${file}.corrupt`);
      } catch {
        /* يبقى مكانه */
      }
    }
    return { dir, checks: [], sessions: {} };
  }
}

function writeReview(r: ReviewFile) {
  mkdirSync(reviewDir(), { recursive: true });
  atomicWriteFileSync(fileOf(r.dir), JSON.stringify({ v: 1, dir: path.resolve(r.dir), checks: r.checks, sessions: r.sessions }, null, 2));
}

function updateSession(dir: string, sessionId: string, fn: (rec: SessionRecord) => void) {
  const r = readReview(dir);
  const rec = (r.sessions[sessionId] ??= { runs: [] });
  fn(rec);
  writeReview(r);
}

/** يحفظ فحوص المشروع (تستبدل القديمة)؛ يرمي ReviewError برسالة عربية لو القائمة غير صالحة */
export function saveChecks(dir: string, input: unknown): CheckCommand[] {
  const c = checkCheckCommands(input);
  if (!c.ok) throw new ReviewError(c.error);
  const r = readReview(dir);
  r.checks = c.checks;
  writeReview(r);
  return c.checks;
}

/** سجل أدوات الجلسة وأوامرها من سجلها المحفوظ (الأحدث آخراً)، وأوامر الفحص معلّمة */
export function historyItems(events: ReturnType<Session["history"]>): ReviewHistoryItem[] {
  const out: ReviewHistoryItem[] = [];
  for (const e of events) {
    if (e.type === "tool-use") out.push({ kind: "tool", tool: e.tool, summary: e.summary });
    else if (e.type === "command-result")
      out.push({ kind: "command", tool: e.tool, command: e.command, exitCode: e.exitCode, ...(e.failed ? { failed: true } : {}), durationMs: e.durationMs, output: e.output, ...(e.truncated ? { truncated: true } : {}), test: isTestCommand(e.command) });
  }
  return out.slice(-MAX_HISTORY_ITEMS);
}

// ---------------------------------------------------------------- تشغيل الفحوص

export interface ShellResult {
  exitCode: number | null;
  durationMs: number;
  output: string;
  truncated: boolean;
  timedOut?: boolean;
  error?: string;
}

/** آخر max بايت تقريباً (بالأحرف) من المخرجات بعد التنظيف */
function tail(s: string, max = CHECK_OUTPUT_TAIL_BYTES): { text: string; truncated: boolean } {
  const c = cleanOutput(s).trim();
  return c.length <= max ? { text: c, truncated: false } : { text: c.slice(c.length - max), truncated: true };
}

/**
 * يشغّل أمر فحص من إعداد المشروع (كتبه المستخدم بنفسه) عبر shell النظام في مجلد الجلسة:
 * stdin مغلق، ومهلة، والقتل بمعرّف العملية وأبنائها. stop() يوقفه.
 */
export function runShell(command: string, cwd: string, timeoutMs = CHECK_TIMEOUT_MS): { done: Promise<ShellResult>; stop: () => void } {
  let stop = () => {};
  const done = new Promise<ShellResult>((resolve) => {
    const started = Date.now();
    const win = process.platform === "win32";
    const child = win
      ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${command}"`], { cwd, env: installEnv(), windowsVerbatimArguments: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
      : spawn("/bin/sh", ["-c", command], { cwd, env: installEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    trackProcess(child, win ? "cmd.exe" : "/bin/sh");
    let out = "";
    let settled = false;
    let reason: "timeout" | "stopped" | null = null;
    const append = (d: Buffer) => {
      out += d.toString("utf8");
      if (out.length > CHECK_OUTPUT_TAIL_BYTES * 16) out = out.slice(out.length - CHECK_OUTPUT_TAIL_BYTES * 8);
    };
    const finish = (r: Omit<ShellResult, "durationMs" | "output" | "truncated">) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const t = tail(out);
      resolve({ ...r, durationMs: Date.now() - started, output: t.text, truncated: t.truncated });
    };
    const kill = (why: "timeout" | "stopped") => {
      reason ??= why;
      if (child.pid) killTree(child.pid);
    };
    const timer = setTimeout(() => kill("timeout"), timeoutMs);
    stop = () => kill("stopped");
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (err) => finish({ exitCode: null, error: `تعذّر تشغيل الأمر: ${err.message}` }));
    child.on("close", (code) =>
      finish(reason === "timeout" ? { exitCode: code, timedOut: true, error: `تجاوز المهلة (${Math.round(timeoutMs / 60_000)} دقائق) فأوقفناه.` } : reason === "stopped" ? { exitCode: code, error: "أُوقف الفحص." } : { exitCode: code }),
    );
  });
  return { done, stop: () => stop() };
}

// ---------------------------------------------------------------- الخدمة

export interface ReviewTaskOps {
  /** اعتماد مهمة الجلسة (بانتظار المراجعة → مكتملة) */
  approve(dir: string, taskId: string, sessionId: string): void;
  /** «طلب تعديل»: المهمة قيد التنفيذ والملاحظة تروح لنفس الجلسة */
  requestChanges(dir: string, taskId: string, sessionId: string, text: string): Promise<void>;
  /** «رفض»: المهمة فشلت بسبب الرفض (النسخة تبقى) */
  reject(dir: string, taskId: string, sessionId: string): void;
  /** حالة المهمة الحالية */
  status(dir: string, taskId: string): string | undefined;
}

export interface ReviewDeps {
  sessions(): Iterable<Session>;
  broadcast(e: ServerEvent): void;
  tasks: ReviewTaskOps;
  titleOf?(s: Session): string | undefined;
}

/** نص «طلب تعديل» اللي يوصل للجلسة */
export const changesPrompt = (note: string) => `# Review: changes requested\n\n${note.trim()}\n\nApply these changes in this workspace, then summarize what you changed.`;

const projectDir = (s: Session) => s.info().workspace.originalDir;
const reviewable = (s: Session) => s.hasActiveWorktree;

export class ReviewService {
  /** الفحوص الشغّالة لكل جلسة: المعرّفات وإيقاف الحالي */
  private running = new Map<string, { ids: string[]; stop: () => void; stopped: boolean }>();

  constructor(private deps: ReviewDeps) {}

  isRunning(sessionId: string) {
    return this.running.has(sessionId);
  }

  /** يوقف فحوص جلسة (قبل حذفها) */
  stopFor(sessionId: string) {
    const r = this.running.get(sessionId);
    if (!r) return;
    r.stopped = true;
    r.stop();
  }

  stopAll() {
    for (const id of this.running.keys()) this.stopFor(id);
  }

  /** مراجعة الجلسة كما تنعرض. لو الـ diff تغيّر بعد القرار: القرار ينشال (بانتظار المراجعة) ويُسجّل في النشاط */
  async view(s: Session): Promise<ReviewEvent> {
    const dir = projectDir(s);
    let files: ReviewEvent["files"] = [];
    let hash: string | null = null;
    let error: string | undefined;
    if (reviewable(s)) {
      try {
        const r = await workspaceReview(s.info().workspace, s.cwd);
        files = r.files;
        hash = r.hash;
      } catch (err) {
        error = `تعذّر حساب التغييرات: ${(err as Error).message}`;
        log.warn("تعذّر حساب تغييرات المراجعة", { sessionId: s.id, err });
      }
    }
    let rec = readReview(dir);
    const old = rec.sessions[s.id]?.decision;
    if (old && hash !== null && reviewStatus(old, hash) === "pending") {
      updateSession(dir, s.id, (x) => delete x.decision);
      appendActivity({ type: "review-invalidated", project: projectKey(dir), sessionId: s.id, ...(s.task ? { taskId: s.task.id } : {}), decision: old.kind, reviewedHash: old.diffHash, diffHash: hash });
      log.info("تغيّر الـ diff بعد قرار المراجعة؛ رجعت بانتظار المراجعة", { sessionId: s.id, data: { decision: old.kind } });
      rec = readReview(dir);
    }
    const own = rec.sessions[s.id];
    const run = this.running.get(s.id);
    return {
      type: "review",
      sessionId: s.id,
      path: dir,
      diffHash: hash,
      status: reviewStatus(own?.decision, hash),
      ...(own?.decision ? { decision: own.decision } : {}),
      files,
      checks: rec.checks,
      runs: own?.runs ?? [],
      ...(run ? { running: run.ids } : {}),
      peers: await this.peers(s),
      history: historyItems(s.history()),
      ...(error ? { error } : {}),
    };
  }

  /** الجلسات الثانية النشطة (نسخ مستقلة مختلفة) في نفس المشروع وملفاتها */
  private async peers(s: Session): Promise<ReviewPeer[]> {
    const key = projectKey(projectDir(s));
    const wt = s.info().workspace.worktreePath;
    const others = [...this.deps.sessions()].filter((o) => o.id !== s.id && reviewable(o) && projectKey(projectDir(o)) === key && o.info().workspace.worktreePath !== wt);
    const out: ReviewPeer[] = [];
    for (const o of others) {
      try {
        const { paths } = await workspacePaths(o.info().workspace, o.cwd);
        const title = this.deps.titleOf?.(o);
        out.push({ sessionId: o.id, engine: o.engine, ...(title ? { title } : {}), files: paths });
      } catch (err) {
        log.debug("تعذّر حساب ملفات جلسة ثانية", { sessionId: o.id, data: { reason: (err as Error).message } });
      }
    }
    return out;
  }

  async broadcastView(s: Session) {
    this.deps.broadcast(await this.view(s));
  }

  /**
   * قرار المراجعة: يتحقق إن الـ diff هو نفسه اللي شافه المستخدم، ثم ينفّذ أثره على المهمة والجلسة،
   * ثم يحفظ القرار ببصمة الـ diff ويكتبه في النشاط.
   */
  async decide(s: Session, input: { decision: unknown; note: unknown; diffHash: unknown }): Promise<void> {
    const kind = input.decision as ReviewDecisionKind;
    if (!(REVIEW_DECISIONS as readonly unknown[]).includes(kind)) throw new ReviewError("قرار غير معروف.");
    const note = typeof input.note === "string" ? input.note.trim() : "";
    if (note.length > REVIEW_MAX_NOTE) throw new ReviewError(`الملاحظة أطول من ${REVIEW_MAX_NOTE} حرف.`);
    if (kind === "changes-requested" && !note) throw new ReviewError("اكتب وش تبي يتعدّل في الملاحظة.");
    if (!reviewable(s)) throw new ReviewError("المراجعة لجلسات النسخة المستقلة النشطة فقط.");
    if (this.running.has(s.id)) throw new ReviewError("الفحوص شغّالة الحين؛ انتظرها تخلص.");
    if (s.busy) throw new ReviewError("الجلسة تعمل الحين؛ انتظرها تخلص أو أوقفها قبل القرار.");
    const { hash } = await workspacePaths(s.info().workspace, s.cwd);
    if (typeof input.diffHash !== "string" || input.diffHash !== hash) throw new ReviewError("الـ diff تغيّر من بعد ما فتحت المراجعة؛ راجع التغييرات الجديدة ثم قرّر.");
    const dir = projectDir(s);
    const task = s.task && this.deps.tasks.status(dir, s.task.id) === "review" ? s.task : undefined;
    if (kind === "approved") {
      if (task) this.deps.tasks.approve(dir, task.id, s.id);
    } else if (kind === "changes-requested") {
      const text = changesPrompt(note);
      if (task) await this.deps.tasks.requestChanges(dir, task.id, s.id, text);
      else await s.send(text);
    } else if (task) this.deps.tasks.reject(dir, task.id, s.id);
    const decision: ReviewDecision = { kind, note, diffHash: hash, at: Date.now() };
    updateSession(dir, s.id, (x) => (x.decision = decision));
    appendActivity({ type: "review-decision", project: projectKey(dir), sessionId: s.id, ...(s.task ? { taskId: s.task.id } : {}), decision: kind, note, diffHash: hash });
    log.info("قرار مراجعة", { sessionId: s.id, data: { decision: kind, task: !!task, noteChars: note.length } });
  }

  /** «تشغيل الفحوص»: أوامر المشروع بالترتيب في مجلد الجلسة؛ كل نتيجة تنحفظ وتُبث */
  async runChecks(s: Session): Promise<void> {
    if (!reviewable(s)) throw new ReviewError("الفحوص تشتغل في نسخة الجلسة المستقلة النشطة فقط.");
    if (this.running.has(s.id)) throw new ReviewError("الفحوص شغّالة الحين.");
    if (s.busy) throw new ReviewError("الجلسة تعمل الحين؛ انتظرها تخلص قبل تشغيل الفحوص.");
    const dir = projectDir(s);
    const checks = readReview(dir).checks;
    if (!checks.length) throw new ReviewError("ما فيه فحوص لهذا المشروع؛ أضفها من «إعدادات الفحوص».");
    const { hash } = await workspacePaths(s.info().workspace, s.cwd);
    const state = { ids: checks.map((c) => c.id), stop: () => {}, stopped: false };
    this.running.set(s.id, state);
    const results: CheckRun[] = [];
    try {
      await this.broadcastView(s);
      for (const c of checks) {
        if (state.stopped) break;
        const proc = runShell(c.command, s.cwd);
        state.stop = proc.stop;
        const r = await proc.done;
        const run: CheckRun = { checkId: c.id, command: c.command, required: c.required, exitCode: r.exitCode, durationMs: r.durationMs, output: r.output, ...(r.truncated ? { truncated: true } : {}), ...(r.timedOut ? { timedOut: true } : {}), ...(r.error ? { error: r.error } : {}), at: Date.now(), diffHash: hash };
        results.push(run);
        updateSession(dir, s.id, (x) => (x.runs = [...x.runs, run].slice(-MAX_RUNS_PER_SESSION)));
        state.ids = state.ids.filter((id) => id !== c.id);
        log.info("انتهى فحص", { sessionId: s.id, data: { exitCode: r.exitCode, ms: r.durationMs, required: c.required } });
        if (!state.stopped) await this.broadcastView(s);
      }
    } finally {
      this.running.delete(s.id);
      appendActivity({ type: "review-checks", project: projectKey(dir), sessionId: s.id, diffHash: hash, results: results.map((r) => ({ command: r.command, required: r.required, exitCode: r.exitCode, durationMs: r.durationMs })) });
    }
    if (!state.stopped) await this.broadcastView(s);
  }

  /** «تنزيل patch» */
  async patch(s: Session): Promise<{ fileName: string; patch: string }> {
    if (!reviewable(s)) throw new ReviewError("الـ patch لجلسات النسخة المستقلة النشطة فقط.");
    const branch = s.info().workspace.branch ?? s.id.slice(0, 8);
    return { fileName: `${branch.replace(/[^\w.-]+/g, "-")}.patch`, patch: await workspacePatch(s.info().workspace, s.cwd) };
  }
}
