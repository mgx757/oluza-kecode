import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import {
  CHECK_OUTPUT_TAIL_BYTES,
  CHECK_TIMEOUT_MS,
  REVIEW_DECISIONS,
  REVIEW_MAX_NOTE,
  checkCheckCommands,
  completeGate,
  isTestCommand,
  mergeGate,
  prText,
  reviewStatus,
  canPushPermission,
  type CheckCommand,
  type CheckRun,
  type MergeDone,
  type MergePlan,
  type MergeProgress,
  type MergeWhere,
  type ReviewDecision,
  type ReviewDecisionKind,
  type ReviewHistoryItem,
  type ReviewBlocker,
  type ReviewPeer,
  type ServerEvent,
} from "@seework/shared";
import { appendActivity } from "./activity.js";
import { atomicWriteFileSync } from "./atomic.js";
import { projectKey } from "./brain.js";
import { userDataDir } from "./datadir.js";
import { killTree } from "./engines/check.js";
import { cleanOutput, installEnv } from "./install.js";
import { scope } from "./log.js";
import { isManagedDir } from "./managedRepos.js";
import { trackProcess } from "./procs.js";
import type { Session } from "./session.js";
import { githubSlug, type GhStatus } from "./github.js";
import { abortMerge, completeMerge, conflictedFiles, isTempMergeDir, MergeError, planMerge, projectTop, resolveConflict, resultHashOf, startMerge, stillPending } from "./merge.js";
import { webUrl } from "./projectGit.js";
import { openPullRequest, runGh, type GhRunner } from "./pullRequest.js";
import { git } from "./git.js";
import { WorkspaceError, cleanupProblem, workspacePatch, workspacePaths, workspaceReview } from "./workspace.js";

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

/** دمج معلّق بتعارضات كما ينحفظ */
export interface StoredMerge {
  target: string;
  where: MergeWhere;
  dir: string;
  top: string;
  targetHead: string;
  branchHead: string;
  /** بصمة diff الجلسة اللي انعتمد ودخل الدمج */
  diffHash: string;
  startedAt: number;
  files: string[];
  runs: CheckRun[];
  approval?: { hash: string; at: number };
}

interface SessionRecord {
  decision?: ReviewDecision;
  runs: CheckRun[];
  merge?: StoredMerge;
  merged?: MergeDone;
  pr?: { url: string; base: string; at: number };
}

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const validRuns = (v: unknown): CheckRun[] => (Array.isArray(v) ? v.filter((x) => x && typeof x.checkId === "string" && typeof x.command === "string") : []);

function readMerge(m: Partial<StoredMerge> | undefined): StoredMerge | undefined {
  if (!m || !str(m.target) || (m.where !== "project" && m.where !== "temp") || !str(m.dir) || !str(m.top) || !str(m.targetHead) || !str(m.branchHead) || !str(m.diffHash)) return undefined;
  const approval = m.approval && str(m.approval.hash) ? { hash: m.approval.hash, at: Number(m.approval.at) || 0 } : undefined;
  return { target: m.target, where: m.where, dir: m.dir, top: m.top, targetHead: m.targetHead, branchHead: m.branchHead, diffHash: m.diffHash, startedAt: Number(m.startedAt) || 0, files: Array.isArray(m.files) ? m.files.filter(str) : [], runs: validRuns(m.runs), ...(approval ? { approval } : {}) };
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
      const merge = readMerge(r?.merge);
      const md = r?.merged;
      const merged = md && str(md.target) && str(md.commit) && (md.where === "project" || md.where === "temp") ? { target: md.target, commit: md.commit, where: md.where, at: Number(md.at) || 0 } : undefined;
      const pr = r?.pr && str(r.pr.url) && str(r.pr.base) ? { url: r.pr.url, base: r.pr.base, at: Number(r.pr.at) || 0 } : undefined;
      sessions[id] = { ...(decision ? { decision } : {}), runs: validRuns(r?.runs), ...(merge ? { merge } : {}), ...(merged ? { merged } : {}), ...(pr ? { pr } : {}) };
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
  /** عنوان المهمة ووصفها (لنص الـ PR) */
  info?(dir: string, taskId: string): { title: string; description: string } | undefined;
}

export interface ReviewDeps {
  sessions(): Iterable<Session>;
  broadcast(e: ServerEvent): void;
  tasks: ReviewTaskOps;
  titleOf?(s: Session): string | undefined;
  /** كشف gh وتسجيل الدخول (github.ts)؛ للاختبارات */
  ghStatus?(): Promise<GhStatus>;
  /** صلاحية الدفع على owner/repo (للاختبارات؛ الافتراضي من gh api) */
  repoCanPush?(slug: string): Promise<boolean | undefined>;
  /** تشغيل gh لفتح الـ PR؛ للاختبارات */
  ghRunner?: GhRunner;
}

/** تحويل رفض محرّك الدمج لرفض مراجعة (يرجع للطالب برسالته) */
async function asReview<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof MergeError) throw new ReviewError(err.message);
    throw err;
  }
}

const GH_CACHE_MS = 5 * 60_000;

/** نص «طلب تعديل» اللي يوصل للجلسة */
export const changesPrompt = (note: string) => `# Review: changes requested\n\n${note.trim()}\n\nApply these changes in this workspace, then summarize what you changed.`;

const projectDir = (s: Session) => s.info().workspace.originalDir;
const reviewable = (s: Session) => s.hasActiveWorktree;

export class ReviewService {
  /** الفحوص الشغّالة لكل جلسة: المعرّفات وإيقاف الحالي */
  private running = new Map<string, { ids: string[]; stop: () => void; stopped: boolean; scope: "session" | "merge" }>();
  private ghCache: { at: number; status: GhStatus } | null = null;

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
    const mergeState = own?.merge ? await this.progress(s, own.merge, run?.scope === "merge" ? run.ids : undefined) : undefined;
    const fresh = mergeState === undefined && own?.merge ? readReview(dir).sessions[s.id] : own;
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
      ...(run?.scope === "session" ? { running: run.ids } : {}),
      peers: await this.peers(s),
      ...(this.blockers(s).length ? { blockers: this.blockers(s) } : {}),
      history: historyItems(s.history()),
      ...(mergeState ? { mergeState } : {}),
      ...(fresh?.merged ? { merged: fresh.merged } : {}),
      ...(fresh?.pr ? { pr: fresh.pr } : {}),
      ...(error ? { error } : {}),
    };
  }

  /** حالة الدمج المعلّق كما تنعرض؛ لو انتهى من برا (ما عاد فيه MERGE_HEAD نفسه) ينشال ويُسجّل ويرجع undefined */
  private async progress(s: Session, m: StoredMerge, running?: string[]): Promise<MergeProgress | undefined> {
    const dir = projectDir(s);
    if (!(await stillPending(m).catch(() => false))) {
      updateSession(dir, s.id, (x) => delete x.merge);
      appendActivity({ type: "merge-aborted", project: projectKey(dir), sessionId: s.id, ...(s.task ? { taskId: s.task.id } : {}), target: m.target, where: m.where, by: "external" });
      log.info("الدمج المعلّق انتهى من برا SeeWork", { sessionId: s.id, data: { where: m.where } });
      return undefined;
    }
    let resultHash: string | null = null;
    try {
      resultHash = await resultHashOf(m.dir);
    } catch (err) {
      log.warn("تعذّر حساب نتيجة الدمج", { sessionId: s.id, err });
    }
    return { target: m.target, where: m.where, dir: m.dir, targetHead: m.targetHead, branchHead: m.branchHead, startedAt: m.startedAt, files: m.files, conflicted: await conflictedFiles(m.dir), resultHash, runs: m.runs, ...(running ? { running } : {}), ...(m.approval ? { approval: m.approval } : {}) };
  }

  /** الدمج المعلّق لجلسة (للمحرر: جذر الملفات)؛ المجلد لازم يكون مجلد المشروع أو نسخة دمج مؤقتة حقتنا */
  mergeDir(s: Session): string | null {
    const m = readReview(projectDir(s)).sessions[s.id]?.merge;
    if (!m || !existsSync(m.dir)) return null;
    return isTempMergeDir(m.dir) || path.relative(m.top, m.dir) === "" ? m.dir : null;
  }

  mergePending(s: Session): boolean {
    return !!readReview(projectDir(s)).sessions[s.id]?.merge;
  }

  /** عمليات الدمج والـ PR ما تبدأ والجلسة تعمل أو الفحوص شغّالة أو فيه عملية ثانية على النسخة */
  private guard(s: Session) {
    if (!reviewable(s)) throw new ReviewError("الدمج لجلسات النسخة المستقلة النشطة فقط.");
    if (this.running.has(s.id)) throw new ReviewError("الفحوص شغّالة الحين؛ انتظرها تخلص.");
    if (s.busy) throw new ReviewError("الجلسة تعمل الحين؛ انتظرها تخلص أو أوقفها.");
    const no = s.workspaceOpRefusal;
    if (no) throw new ReviewError(no);
    this.assertQuiet(s);
  }

  /** جلسات ثانية على نفس النسخة (بعد /clear) تعمل أو عندها أداة معلّقة */
  blockers(s: Session): ReviewBlocker[] {
    const wt = s.info().workspace.worktreePath;
    if (!wt) return [];
    const out: ReviewBlocker[] = [];
    for (const o of this.deps.sessions()) {
      if (o === s || o.id === s.id || !o.busy || o.info().workspace.worktreePath !== wt) continue;
      const title = this.deps.titleOf?.(o);
      out.push({ sessionId: o.id, ...(title ? { title } : {}), status: o.info().status as ReviewBlocker["status"] });
    }
    return out;
  }

  /** يرفض لو جلسة ثانية على نفس النسخة تعمل؛ يُستدعى عند البوابة وبعدها مباشرة قبل الـ commit */
  private assertQuiet(s: Session) {
    const b = this.blockers(s);
    if (!b.length) return;
    const what = (x: ReviewBlocker) => `${x.title ? `«${x.title}»` : x.sessionId.slice(0, 8)} (${x.status === "running" ? "تعمل" : x.status === "awaiting-approval" ? "ينتظر فيها إذن أداة" : "ينتظر فيها جواب"})`;
    throw new ReviewError(`جلسة ثانية تشتغل على نفس النسخة: ${b.map(what).join("، ")}. أوقفها أو انتظرها تخلص ثم ادمج.`);
  }

  private pendingMerge(s: Session): StoredMerge {
    const m = readReview(projectDir(s)).sessions[s.id]?.merge;
    if (!m) throw new ReviewError("ما فيه دمج معلّق لهذي الجلسة.");
    return m;
  }

  /** origin على GitHub: owner/repo وحالة gh (مخزّنة 5 دقائق) */
  private async github(top: string): Promise<MergePlan["github"]> {
    const r = await git(["remote", "get-url", "origin"], { cwd: top, allowFail: true, timeoutMs: 10_000 });
    const slug = r.code === 0 ? githubSlug(webUrl(r.stdout.toString("utf8").trim())) : null;
    if (!slug) return undefined;
    if (!this.ghCache || Date.now() - this.ghCache.at > GH_CACHE_MS) {
      const probe = this.deps.ghStatus ?? (async () => (await import("./github.js")).ghStatus());
      this.ghCache = { at: Date.now(), status: await probe().catch(() => ({ state: "missing" as const })) };
    }
    if (this.ghCache.status.state !== "ready") return { slug, gh: this.ghCache.status.state };
    const canPush = await this.pushCache(slug);
    return { slug, gh: "ready", ...(canPush !== undefined ? { canPush } : {}) };
  }

  private pushCacheMap = new Map<string, { at: number; canPush: boolean | undefined }>();
  /** صلاحية الدفع على owner/repo (مخزّنة 5 دقائق؛ undefined = ما نعرف) */
  private async pushCache(slug: string): Promise<boolean | undefined> {
    const hit = this.pushCacheMap.get(slug);
    if (hit && Date.now() - hit.at < GH_CACHE_MS) return hit.canPush;
    const canPush = await (this.deps.repoCanPush ?? (async (s: string) => canPushPermission(await (await import("./githubLink.js")).repoPermission(s))))(slug).catch(() => undefined);
    this.pushCacheMap.set(slug, { at: Date.now(), canPush });
    return canPush;
  }

  /** لوحة الدمج: خطة الهدف */
  async mergePlan(s: Session, target?: unknown): Promise<MergePlan> {
    if (!reviewable(s)) throw new ReviewError("الدمج لجلسات النسخة المستقلة النشطة فقط.");
    const ws = s.info().workspace;
    const plan = await asReview(planMerge(ws, typeof target === "string" && target ? target : undefined));
    const github = await this.github(await asReview(projectTop(ws.originalDir))).catch(() => undefined);
    return { ...plan, ...(github ? { github } : {}), ...(isManagedDir(ws.originalDir) ? { managed: true } : {}) };
  }

  /**
   * «دمج»: يعيد التحقق من كل الشروط على الخادم (اعتماد نفس الـ diff، الفحوص الإلزامية عليه، الهدف ما تغيّر ومكانه صالح)،
   * ثم يدمج. يرجع النتيجة (commit أو ملفات التعارض).
   */
  async mergeStart(s: Session, input: { target: unknown; targetHead: unknown; diffHash: unknown }): Promise<{ commit?: string; conflicts?: string[]; message: string }> {
    this.guard(s);
    if (typeof input.target !== "string" || typeof input.targetHead !== "string" || typeof input.diffHash !== "string") throw new ReviewError("طلب دمج ناقص.");
    const dir = projectDir(s);
    const ws = s.info().workspace;
    // النسخة المُدارة نسخة من GitHub: التغييرات ترجع بـ PR فقط، ما ندمج فيها محلياً
    if (isManagedDir(ws.originalDir)) throw new ReviewError("هذا مشروع GitHub بنسخة مُدارة: الدمج المحلي غير متاح؛ استخدم «رفع الفرع وفتح PR».");
    const rec = readReview(dir);
    const own = rec.sessions[s.id];
    if (own?.merge) throw new ReviewError("فيه دمج معلّق لهذي الجلسة؛ كمّله أو ألغه أولاً.");
    const { hash } = await workspacePaths(ws, s.cwd);
    if (input.diffHash !== hash) throw new ReviewError("الـ diff تغيّر من بعد ما فتحت المراجعة؛ راجعه ثم ادمج.");
    const plan = await asReview(planMerge(ws, input.target));
    const gate = mergeGate({ decision: own?.decision, diffHash: hash, checks: rec.checks, runs: own?.runs ?? [], plan, currentTargetHead: input.targetHead });
    if (!gate.ok) throw new ReviewError(gate.reasons.join(" "));
    const title = s.task?.title;
    const target = plan.target!;
    const r = await asReview(s.withWorkspaceOp("merging", () => {
      // إعادة فحص قبل الـ commit مباشرة: جلسة ثانية ممكن تكون بدأت بعد البوابة
      this.assertQuiet(s);
      return startMerge(ws, { target, targetHead: input.targetHead as string, sessionMessage: title ?? `SeeWork: ${ws.branch}`, ...(title ? { title } : {}) });
    }));
    const base = { project: projectKey(dir), sessionId: s.id, ...(s.task ? { taskId: s.task.id } : {}), target, where: r.where };
    if (r.kind === "merged") {
      updateSession(dir, s.id, (x) => (x.merged = { target, commit: r.commit, where: r.where, at: Date.now() }));
      appendActivity({ type: "merge-done", ...base, commit: r.commit, diffHash: hash });
      log.info("دمج من المراجعة", { sessionId: s.id, data: { where: r.where } });
      return { commit: r.commit, message: `دُمجت الجلسة في ${target} (${r.commit.slice(0, 8)}).` };
    }
    updateSession(dir, s.id, (x) => (x.merge = { target, where: r.where, dir: r.dir, top: r.top, targetHead: r.targetHead, branchHead: r.branchHead, diffHash: hash, startedAt: Date.now(), files: r.files, runs: [] }));
    appendActivity({ type: "merge-conflicts", ...base, files: r.files });
    log.info("الدمج وقف بتعارضات", { sessionId: s.id, data: { where: r.where, files: r.files.length } });
    return { conflicts: r.files, message: `فيه تعارض في ${r.files.length} ${r.files.length === 1 ? "ملف" : "ملفات"}. الدمج معلّق ${r.where === "project" ? "في مجلد المشروع" : "في نسخة مؤقتة"}: حلّها ثم شغّل الفحوص واعتمد النتيجة، أو ألغِ الدمج.` };
  }

  /** حل ملف متعارض */
  async mergeResolve(s: Session, file: unknown, side: unknown): Promise<string> {
    const m = this.pendingMerge(s);
    if (this.running.has(s.id)) throw new ReviewError("الفحوص شغّالة الحين؛ انتظرها تخلص.");
    if (typeof file !== "string" || (side !== "ours" && side !== "theirs" && side !== "manual")) throw new ReviewError("طلب حل غير صالح.");
    if (!(await stillPending(m))) throw new ReviewError("ما عاد فيه دمج معلّق في مجلده.");
    await asReview(resolveConflict(m.dir, file, side));
    return side === "ours" ? `اعتُمدت نسختك من ${file}.` : side === "theirs" ? `اعتُمدت نسخة الوكيل من ${file}.` : `تعلّم ${file} محلولاً.`;
  }

  /** اعتماد نتيجة الدمج الحالية (بعد حل كل الملفات) */
  async mergeApprove(s: Session, resultHash: unknown): Promise<void> {
    const m = this.pendingMerge(s);
    if (this.running.has(s.id)) throw new ReviewError("الفحوص شغّالة الحين؛ انتظرها تخلص.");
    if (!(await stillPending(m))) throw new ReviewError("ما عاد فيه دمج معلّق في مجلده.");
    if ((await conflictedFiles(m.dir)).length) throw new ReviewError("حل كل الملفات المتعارضة أولاً.");
    const now = await resultHashOf(m.dir);
    if (resultHash !== now) throw new ReviewError("نتيجة الدمج تغيّرت من بعد ما شفتها؛ راجعها ثم اعتمد.");
    updateSession(projectDir(s), s.id, (x) => x.merge && (x.merge.approval = { hash: now, at: Date.now() }));
  }

  /** «إكمال الدمج» */
  async mergeComplete(s: Session, resultHash: unknown): Promise<{ commit: string; message: string }> {
    const m = this.pendingMerge(s);
    if (this.running.has(s.id)) throw new ReviewError("الفحوص شغّالة الحين؛ انتظرها تخلص.");
    const dir = projectDir(s);
    if (!(await stillPending(m))) throw new ReviewError("ما عاد فيه دمج معلّق في مجلده.");
    const now = await resultHashOf(m.dir);
    if (resultHash !== now) throw new ReviewError("نتيجة الدمج تغيّرت من بعد ما شفتها؛ راجعها ثم كمّل.");
    const gate = completeGate({ conflicted: await conflictedFiles(m.dir), resultHash: now, runs: m.runs, approval: m.approval }, readReview(dir).checks);
    if (!gate.ok) throw new ReviewError(gate.reasons.join(" "));
    const commit = await asReview(completeMerge(m, now));
    updateSession(dir, s.id, (x) => {
      delete x.merge;
      x.merged = { target: m.target, commit, where: m.where, at: Date.now() };
    });
    appendActivity({ type: "merge-done", project: projectKey(dir), sessionId: s.id, ...(s.task ? { taskId: s.task.id } : {}), target: m.target, where: m.where, commit, diffHash: m.diffHash, afterConflicts: true });
    log.info("اكتمل الدمج بعد حل التعارض", { sessionId: s.id, data: { where: m.where } });
    return { commit, message: `اكتمل الدمج في ${m.target} (${commit.slice(0, 8)}).` };
  }

  /** «إلغاء الدمج» */
  async mergeAbort(s: Session): Promise<{ ok: boolean; message: string }> {
    const m = this.pendingMerge(s);
    if (this.running.has(s.id)) throw new ReviewError("الفحوص شغّالة الحين؛ انتظرها تخلص.");
    const dir = projectDir(s);
    const problem = await abortMerge(m);
    updateSession(dir, s.id, (x) => delete x.merge);
    appendActivity({ type: "merge-aborted", project: projectKey(dir), sessionId: s.id, ...(s.task ? { taskId: s.task.id } : {}), target: m.target, where: m.where, by: "user", ...(problem ? { problem } : {}) });
    log.info("انلغى الدمج", { sessionId: s.id, data: { where: m.where, problem: !!problem } });
    return problem ? { ok: false, message: problem } : { ok: true, message: m.where === "project" ? "انلغى الدمج ورجع مجلد المشروع زي ما كان." : "انلغى الدمج وانحذفت النسخة المؤقتة." };
  }

  /** «رفع الفرع وفتح PR»: نفس شروط المراجعة (اعتماد نفس الـ diff والفحوص الإلزامية عليه)، والعنوان والنص من المهمة والملاحظة */
  async openPr(s: Session, input: { base: unknown; diffHash: unknown }): Promise<{ ok: boolean; message: string; url?: string }> {
    this.guard(s);
    if (typeof input.base !== "string" || typeof input.diffHash !== "string") throw new ReviewError("طلب PR ناقص.");
    const dir = projectDir(s);
    const ws = s.info().workspace;
    const rec = readReview(dir);
    const own = rec.sessions[s.id];
    const { hash } = await workspacePaths(ws, s.cwd);
    if (input.diffHash !== hash) throw new ReviewError("الـ diff تغيّر من بعد ما فتحت المراجعة؛ راجعه أولاً.");
    const gate = mergeGate({ decision: own?.decision, diffHash: hash, checks: rec.checks, runs: own?.runs ?? [] });
    if (!gate.ok) throw new ReviewError(gate.reasons.join(" "));
    const info = s.task ? (this.deps.tasks.info?.(dir, s.task.id) ?? { title: s.task.title, description: "" }) : undefined;
    const text = prText({ title: info?.title, description: info?.description, note: own?.decision?.note, branch: ws.branch ?? "" });
    const base = input.base;
    const act = { project: projectKey(dir), sessionId: s.id, ...(s.task ? { taskId: s.task.id } : {}), base };
    try {
      const r = await s.withWorkspaceOp("pr", () => {
        this.assertQuiet(s);
        return openPullRequest(ws, { base, ...text }, this.deps.ghRunner ?? runGh);
      });
      if (r.ok && r.url) {
        const url = r.url;
        updateSession(dir, s.id, (x) => (x.pr = { url, base, at: Date.now() }));
        appendActivity({ type: "review-pr", ...act, result: "opened", url });
      } else appendActivity({ type: "review-pr", ...act, result: "failed", reason: r.message });
      return r;
    } catch (err) {
      appendActivity({ type: "review-pr", ...act, result: "failed", reason: (err as Error).message.slice(0, 300) });
      throw err;
    }
  }

  /**
   * «حذف النسخة والفرع» بعد دمج أو PR ناجح. ممنوع والدمج معلّق أو فيه شغل ما انحفظ/ما اندمج/ما اندفع بعد العملية.
   * بعد دمج ناجح تنتهي الجلسة كـ «اندمجت»، وبعد PR كـ «انتهت النسخة»؛ الجلسة تبقى للقراءة.
   */
  async cleanup(s: Session): Promise<{ ok: boolean; message: string }> {
    this.guard(s);
    const dir = projectDir(s);
    const own = readReview(dir).sessions[s.id];
    if (own?.merge) throw new ReviewError("فيه دمج معلّق لهذي الجلسة؛ كمّله أو ألغه أولاً.");
    if (!own?.merged && !own?.pr) throw new ReviewError("ما فيه دمج أو PR ناجح لهذي الجلسة؛ «حذف النسخة والفرع» بعد واحد منهم فقط.");
    const ws = s.info().workspace;
    const merged = own.merged;
    const check = () => cleanupProblem(ws, merged ? { merged: merged.target } : { pushed: true });
    const text = merged ? "انحذفت نسخة الجلسة وفرعها بعد الدمج." : "انحذفت نسخة الجلسة وفرعها المحلي؛ الفرع المدفوع باقي على origin للـ PR.";
    try {
      await s.cleanupWorkspace(merged ? "merged" : "cleaned", text, check);
    } catch (err) {
      // رفض صريح (شغل ما انحفظ، نسخة مشتركة...) يرجع للطالب برسالته؛ غير كذا خطأ حقيقي
      if (err instanceof WorkspaceError || (err instanceof Error && !(err as NodeJS.ErrnoException).code && err.constructor === Error)) throw new ReviewError(err.message);
      throw err;
    }
    appendActivity({ type: "review-cleanup", project: projectKey(dir), sessionId: s.id, ...(s.task ? { taskId: s.task.id } : {}), after: merged ? "merge" : "pr", branch: ws.branch ?? "" });
    log.info("حُذفت النسخة والفرع من المراجعة", { sessionId: s.id, data: { after: merged ? "merge" : "pr" } });
    return { ok: true, message: text };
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
    if (this.mergePending(s)) throw new ReviewError("فيه دمج معلّق؛ الفحوص الحين تشتغل على نتيجة الدمج.");
    const { hash } = await workspacePaths(s.info().workspace, s.cwd);
    return this.runList(s, "session", s.cwd, hash, (x, run) => (x.runs = [...x.runs, run].slice(-MAX_RUNS_PER_SESSION)));
  }

  /** «تشغيل الفحوص» على نتيجة الدمج المعلّق، في مجلد الدمج (نفس المجلد الفرعي اللي تشتغل فيه الجلسة) */
  async runMergeChecks(s: Session): Promise<void> {
    const m = this.pendingMerge(s);
    if (this.running.has(s.id)) throw new ReviewError("الفحوص شغّالة الحين.");
    if (!(await stillPending(m))) throw new ReviewError("ما عاد فيه دمج معلّق في مجلده.");
    if ((await conflictedFiles(m.dir)).length) throw new ReviewError("حل كل الملفات المتعارضة أولاً، ثم شغّل الفحوص.");
    const wt = s.info().workspace.worktreePath;
    const sub = wt ? path.relative(wt, s.cwd) : "";
    const cwd = sub && !sub.startsWith("..") && !path.isAbsolute(sub) && existsSync(path.join(m.dir, sub)) ? path.join(m.dir, sub) : m.dir;
    const hash = await resultHashOf(m.dir);
    return this.runList(s, "merge", cwd, hash, (x, run) => x.merge && (x.merge.runs = [...x.merge.runs, run].slice(-MAX_RUNS_PER_SESSION)));
  }

  private async runList(s: Session, scope: "session" | "merge", cwd: string, hash: string, save: (rec: SessionRecord, run: CheckRun) => void): Promise<void> {
    const dir = projectDir(s);
    const checks = readReview(dir).checks;
    if (!checks.length) throw new ReviewError("ما فيه فحوص لهذا المشروع؛ أضفها من «إعدادات الفحوص».");
    const state = { ids: checks.map((c) => c.id), stop: () => {}, stopped: false, scope };
    this.running.set(s.id, state);
    const results: CheckRun[] = [];
    try {
      await this.broadcastView(s);
      for (const c of checks) {
        if (state.stopped) break;
        const proc = runShell(c.command, cwd);
        state.stop = proc.stop;
        const r = await proc.done;
        const run: CheckRun = { checkId: c.id, command: c.command, required: c.required, exitCode: r.exitCode, durationMs: r.durationMs, output: r.output, ...(r.truncated ? { truncated: true } : {}), ...(r.timedOut ? { timedOut: true } : {}), ...(r.error ? { error: r.error } : {}), at: Date.now(), diffHash: hash };
        results.push(run);
        updateSession(dir, s.id, (x) => save(x, run));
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
