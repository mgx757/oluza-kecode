import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ASK_TOOL,
  DEFAULT_MODEL,
  EDIT_TOOLS,
  ENGINES,
  MODEL_ID,
  MAX_ATTACHMENT_BYTES,
  MAX_PLAN_CHARS,
  PLAN_READ_ONLY,
  SHELL_TOOLS,
  emptyUsage,
  isApprovalMode,
  isReasoningEffort,
  isReadOnlyCommand,
  type ApprovalMode,
  type AutoApprovalRequest,
  type AskQuestion,
  type Attachment,
  type ChangedFile,
  type Engine,
  type EngineCommand,
  type HistoryEvent,
  type InstallInfo,
  type PlanLimit,
  type ReasoningEffort,
  type PendingPlan,
  type ServerEvent,
  type SessionInfo,
  type WorkspaceOp,
  type SessionStatus,
  type UsageTotals,
  type WorkspaceInfo,
} from "@kecode/shared";
import { isScratchPath, userDataDir } from "./datadir.js";
import { buildEdit, buildEditFromProposals } from "./edit.js";
import { detectInstall, runProcess, type RunningProc } from "./install.js";
import { createAdapter } from "./engines/index.js";
import { PLAN_TOOLS } from "./engines/planning.js";
import { isClaudeDelegationTool, SUBAGENT_POLICY_DENIED } from "./engines/subagent-policy.js";
import { clip, engineSource, scope, type ScopedLogger } from "./log.js";
import { checkAnswers, parseQuestions } from "./questions.js";
import { describeChanges, diffTrees, locateRepo, restoreChanges, SnapshotTimeout, takeSnapshot, type RepoLocation } from "./snapshot.js";
import type { SessionMeta, SessionStore, SessionWriter, TurnRecord } from "./store.js";
import { discardWorktree, mergeWorktree, removeMergedWorktree, unmergedCount, workspaceChanges, worktreeMissing } from "./workspace.js";
import type { ApprovalDecision, CloseOptions, EngineAdapter, EngineHost, EngineUsage, ProjectLaunch, SavedAttachment } from "./engines/types.js";
import { cleanConfigDir, trustRoot } from "./projectTrust.js";
import { canAutoApprove } from "./approvalScope.js";
import { settleReaps } from "./procs.js";

type Emit = (event: ServerEvent) => void;
type EngineState = NonNullable<SessionMeta["otherEngines"]>[Engine];
const undoInProgress = new Set<string>();
const engineFailures = new WeakSet<Error>();

/** Tag errors for the UI while preserving the original error and rejection. */
export function markEngineFailure<T>(error: T): T {
  if (error instanceof Error) engineFailures.add(error);
  return error;
}

export function isEngineFailure(error: unknown): boolean {
  return error instanceof Error && engineFailures.has(error);
}

interface Waiter {
  resolve: (decision: ApprovalDecision) => void;
  input: Record<string, unknown>;
  /** للسجل فقط: اسم الأداة والملف، بدون أي مدخلات أخرى (قد تحوي أوامر أو محتوى) */
  tool: string;
  file?: string;
  /** معرّف استدعاء الأداة عند المحرّك (يرجع في onToolDone) */
  callId?: string;
  /** طلب AskUserQuestion: ما ينحل إلا بجواب (answer)، مو بموافقة */
  questions?: AskQuestion[];
  signal: AbortSignal;
  auto?: AutoApprovalRequest;
}

/** أمر shell وافق عليه المستخدم وننتظر نهايته: لقطة ما قبله، أو سبب عدم المقارنة */
interface ShellRun {
  /** معرّف طلب الموافقة (يصير معرّف بطاقة التغييرات) */
  id: string;
  command: string;
  before?: string;
  skip?: { note: "slow" | "not-git" | "failed"; message?: string };
}

const isShell = (tool: string) => (SHELL_TOOLS as readonly string[]).includes(tool);

/** يظهر لما الجلسة ما تقدر تشتغل لأن نسختها انتهت أو انحذفت */
export const WORKSPACE_MISSING_MESSAGE = "نسخة هذه الجلسة (worktree) انحذفت من برا Kecode، فالجلسة ما تقدر تشتغل. تقدر تحذفها من القائمة.";
const WORKSPACE_ENDED_MESSAGE = "انتهت هذه الجلسة (حُفظت ودُمجت). افتح جلسة جديدة للمتابعة.";
/** نسخة انتهت بغير الدمج: جلسات انحفظت قبل توحيد الحذف بحالة discarded («حذف النسخة» القديم) */
export const WORKSPACE_GONE_MESSAGE = "انتهت نسخة هذه الجلسة (worktree)، فالجلسة ما تقدر تشتغل. افتح جلسة جديدة للمتابعة، أو احذفها من القائمة.";
const DELETE_FAILED_MESSAGE = "تعذّر حذف هذه الجلسة وتوقّف وكيلها؛ أعد محاولة الحذف من القائمة.";

/** الملف المستهدف إن وُجد في مدخلات الأداة (نصّ فقط) */
function targetFile(input: Record<string, unknown>): string | undefined {
  const f = input.file_path ?? input.notebook_path ?? input.path;
  return typeof f === "string" ? f : undefined;
}

/** ينتظر الوعد حتى مهلة؛ بعدها يرمي رسالة عربية (الوعد الأصلي يكمل وحده) */
function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}

/** يظهر في سجل جلسة كان فيها دور شغّال لما توقف الخادم */
export const INTERRUPTED_NOTICE = "انقطع الدور بسبب إعادة تشغيل الخادم.";
/** يظهر لما المحرّك ما لقى جلسته السابقة وبدأ جلسة جديدة */
export const RESUME_FAILED_NOTICE =
  "ذاكرة المحادثة السابقة ما انحفظت عند المحرّك، فبدأت جلسة جديدة في نفس المجلد. السجل المعروض هنا باقي، لكن المحرّك ما يتذكّر ما قبل هذا السطر.";

export interface SessionOptions {
  /** مخزن الحفظ على القرص؛ بدونه الجلسة في الذاكرة فقط */
  store?: SessionStore;
  /** جلسة محفوظة نستعيدها: نفس المعرّف والتكلفة ومعرّف جلسة المحرّك، وحالتها idle */
  restore?: SessionMeta;
  /** معرّف الجلسة الجديدة (لو انحجز قبلها، مثلاً لتسمية فرع النسخة) */
  id?: string;
  /** أين تشتغل الجلسة الجديدة؛ بدونه: مباشرة في cwd بدون لقطات git */
  workspace?: WorkspaceInfo;
  /** سطر توضيحي يُكتب في سجل الجلسة الجديدة عند إنشائها (مثل: الملفات اللي نُسخت للنسخة) */
  notice?: string;
  /** نموذج الجلسة الجديدة (بدونه أو default = الافتراضي) */
  model?: string;
  effort?: ReasoningEffort | null;
  /** وضع الموافقات للجلسة الجديدة (بدونه = ask) */
  approvalMode?: ApprovalMode;
  planMode?: boolean;
  /** الجلسات الثانية الموجودة (الخادم يعطينا قائمتها): نعرف منها مين يشاركنا نفس النسخة بعد /clear */
  siblings?: (self: Session) => Session[];
  /**
   * يجهّز إعدادات المشروع عند كل تشغيل لعملية المحرّك (prepareProjectLaunch في projectTrust.ts، لـ Claude بس).
   * بدونه ما ينحمّل شي من المشروع
   */
  projectLaunch?: ProjectLaunchFn;
  /** المجلد الأصلي موثوق؟ (OpenCode: بدونها يشتغل بدون إعدادات المشروع وإضافاته وخوادم MCP) */
  projectTrusted?: (originalDir: string) => boolean;
}

export type ProjectLaunchFn = (opts: { sessionId: string; cwd: string; originalDir: string; log: ScopedLogger }) => { launch: ProjectLaunch | null; notices: string[] };

/** تغيّرت الثقة وعملية المحرّك شغّالة بالإعدادات القديمة (يجي معه زر «إعادة التشغيل الآن») */
export const TRUST_CHANGED_RUNNING_NOTICE = "تغيّرت إعدادات الثقة بهذا المجلد. تنطبق من التشغيل الجاي لـ Claude، أو أعد تشغيله الآن (المحادثة تكمل بنفس الذاكرة).";
export const TRUST_CHANGED_IDLE_NOTICE = "تغيّرت إعدادات الثقة بهذا المجلد، وتنطبق من رسالتك الجاية.";
export const ENGINE_RESTARTED_NOTICE = "أُعيد تشغيل Claude. الرسالة الجاية تشتغل بإعدادات المشروع الجديدة وبنفس المحادثة.";
/** نفس سطور الثقة باسم محرّك الجلسة (النص الأصلي مكتوب لـ Claude) */
const forEngine = (text: string, engine: Engine) => (engine === "claude-code" ? text : text.replace("Claude", ENGINES.find((e) => e.id === engine)?.label ?? engine));

/** default أو فاضي = بدون نموذج محدد؛ غير كذا لازم يكون بشكل معرّف نموذج */
export function normalizeModel(model: unknown): string | undefined {
  if (model === undefined || model === null || model === "" || model === DEFAULT_MODEL) return undefined;
  if (typeof model !== "string" || !MODEL_ID.test(model)) throw new Error("اسم النموذج غير صالح.");
  return model;
}

/** تأكيد التراجع عن أمر shell: ملفات البطاقة، واللي تغيّر منها بعد الأمر */
export interface UndoPreview {
  files: string[];
  changed: string[];
}

/**
 * جلسة عامة لأي محرّك: تملك المحوّل وتدير الحالة والموافقات المعلّقة،
 * وتحتفظ بالمنطق المشترك (حماية المسارات، بناء الـ diff، حفظ المرفقات، حساب التكلفة، الحفظ على القرص).
 */
export class Session {
  readonly id: string;
  private status: SessionStatus = "idle";
  private usage: UsageTotals;
  /** ما انحفظ من استخدام قبل إعادة تشغيل الخادم؛ المحوّل الجديد يبلّغ من الصفر فوقه */
  private usageBase: UsageTotals;
  private engineUsage: EngineUsage = {};
  private readonly createdAt: number;
  private lastActivity: number;
  private engineSessionId: string | undefined;
  private otherEngines: NonNullable<SessionMeta["otherEngines"]> = {};
  private switchingEngine = false;
  private currentEngine: Engine;
  /** النموذج للرسائل الجاية (undefined = الافتراضي) */
  private model: string | undefined;
  private effort: ReasoningEffort | null | undefined;
  /** وضع الموافقات: الخادم يطبّقه حتى والواجهة مقفلة */
  private approvalMode: ApprovalMode = "ask";
  private interruptRevision = 0;
  private planning: boolean;
  private pendingPlan?: PendingPlan;
  private changingMode = false;
  private inFlight = 0;
  private planInterrupted = false;
  /** بداية الدور الشغّال (null = ما فيه دور) */
  private turnStartedAt: number | null = null;
  private waiters = new Map<string, Waiter>();
  private adapter: EngineAdapter;
  private log: ScopedLogger;
  private engineLog: ScopedLogger;
  private readonly store: SessionStore | null;
  /** null = بدون حفظ (ما في مخزن، أو بعد الإغلاق) */
  private writer: SessionWriter | null;
  /** فشلت آخر كتابة على القرص */
  private unsaved = false;
  private closed = false;
  /** أُعيد بناؤها من سجلها بعد تلف ملفها الوصفي */
  private restored: boolean;
  private workspace: WorkspaceInfo;
  /** أوامر shell موافَق عليها تنتظر نهايتها، بمعرّف الاستدعاء */
  private shellRuns = new Map<string, ShellRun>();
  /** لقطات بطاقات التغييرات في هذا التشغيل (بمعرّف البطاقة)؛ بعد إعادة التشغيل نقرأها من السجل */
  private shellTrees = new Map<string, { before: string; after: string }>();
  private undone = new Set<string>();
  /** نقاط الرجوع لكل رسالة (معرّف ← tree)؛ بعد إعادة التشغيل تنقرأ من السجل */
  private checkpoints = new Map<string, string>();
  private repo: Promise<RepoLocation | null> | null = null;
  /** عملية على النسخة (دمج أو حذف) شغّالة؛ تنبث للواجهة في SessionInfo حتى تقفل الإرسال والموافقات */
  private workspaceOp: WorkspaceOp | null = null;
  /** آخر قائمة أوامر جابها المحرّك لهذي الجلسة */
  private commandsCache: EngineCommand[] = [];
  private readonly siblings: (self: Session) => Session[];
  /** الحذف بدأ وتوقف الوكيل لكن النسخة ما انحذفت: الجلسة مقفلة لين يتكرر الحذف */
  private deleteFailed = false;
  /** «تثبيت الحزم» شغّال (بضغطة المستخدم فقط) */
  private installProc: RunningProc | null = null;
  /** عمليات ثانية ماسكة مجلد الجلسة (الطرفيات): تنقفل مع الجلسة وقبل حذف نسختها أو دمجها */
  private releasers: (() => Promise<void>)[] = [];
  private projectLaunchFn: ProjectLaunchFn | undefined;
  private projectTrustedFn: ((originalDir: string) => boolean) | undefined;
  /** أسطر إعدادات المشروع اللي انعرضت في هذا التشغيل (ما نكررها مع كل تشغيل لعملية المحرّك) */
  private projectNotices = new Set<string>();
  /** «إعادة التشغيل الآن» شغّالة: الرسائل تنتظر */
  private restarting = false;

  /**
   * المرفقات تُحفظ خارج المشروع حتى ما تتلخبط ملفاته، ونعطي المحرّك صلاحية قراءتها.
   * مكانها مجلد خاص بالجلسة داخل مجلد البيانات (مو %TEMP% اللي ممكن ينظّفه النظام)، وينحذف مع حذف الجلسة.
   */
  readonly uploadsDir: string;

  constructor(
    readonly cwd: string,
    private emit: Emit,
    engine: Engine = "claude-code",
    // يرمي createAdapter خطأ عربي إذا كان المحرّك غير مدعوم، قبل ما تُسجَّل الجلسة؛ والمحوّل يُحقن للاختبارات
    adapter: EngineAdapter = createAdapter(engine),
    options: SessionOptions = {},
  ) {
    const saved = options.restore;
    this.id = saved?.id ?? options.id ?? randomUUID();
    // جلسات محفوظة قبل ميزة النسخ ما فيها workspace: كانت تشتغل مباشرة في cwd
    this.workspace = { ...(saved?.workspace ?? options.workspace ?? { mode: "direct", originalDir: cwd, git: false }) };
    delete this.workspace.missing;
    this.uploadsDir = uploadsDirFor(this.id);
    this.adapter = adapter;
    this.currentEngine = engine;
    this.siblings = options.siblings ?? (() => []);
    this.projectLaunchFn = options.projectLaunch;
    this.projectTrustedFn = options.projectTrusted;
    this.log = scope("session", { sessionId: this.id, engine });
    this.engineLog = scope(engineSource(engine), { sessionId: this.id, engine });
    this.store = options.store ?? null;
    this.writer = this.store?.writer(this.id) ?? null;
    const now = Date.now();
    this.createdAt = saved?.createdAt ?? now;
    this.lastActivity = saved?.lastActivity ?? now;
    this.engineSessionId = saved?.engineSessionId;
    this.otherEngines = saved?.otherEngines ?? {};
    this.restored = !!saved?.restored;
    this.model = saved ? saved.model : normalizeModel(options.model);
    const effort = saved ? saved.effort : options.effort;
    if (adapter.setEffort && (effort === null || isReasoningEffort(effort))) this.effort = effort;
    const mode = saved ? saved.approvalMode : options.approvalMode;
    if (isApprovalMode(mode)) this.approvalMode = mode;
    this.planning = (saved ? saved.planMode : options.planMode) === true;
    if (this.planning && !adapter.setPlanMode) throw new Error("المحرّك ما يدعم التخطيط الآمن.");
    const plan = saved?.pendingPlan;
    if (this.planning && plan && typeof plan.id === "string" && typeof plan.text === "string" && plan.text.trim() && plan.text.length <= MAX_PLAN_CHARS) this.pendingPlan = plan;
    // محرّك يبلّغ عن التكلفة يبدأ من 0، وغيره يبقى غير متوفر
    const zero = adapter.reportsCost ? { ...emptyUsage(), costUsd: 0 } : emptyUsage();
    this.usageBase = saved ? { ...zero, ...saved.usage } : zero;
    this.usage = { ...this.usageBase };

    if (worktreeMissing(this.workspace)) {
      this.workspace.missing = true;
      this.log.warn("نسخة الجلسة مفقودة (انحذفت من برا)؛ الجلسة تنعرض وما تشتغل", { data: { worktree: this.workspace.worktreePath } });
    }
    if (saved) {
      this.log.info("استُعيدت جلسة محفوظة", { data: { cwd, resumable: !!saved.engineSessionId, mode: this.workspace.mode } });
      // الخادم توقف والدور شغّال: نكتب إنه انقطع، والجلسة ترجع idle وما يشتغل المحرّك إلا برسالة جديدة
      if (saved.status === "running" || saved.status === "awaiting-approval" || saved.status === "awaiting-answer") {
        this.log.info("كان فيها دور شغّال وقت توقف الخادم؛ انعرض إنه انقطع");
        this.persist({ type: "notice", sessionId: this.id, text: INTERRUPTED_NOTICE });
      }
    } else this.log.info("بدأت الجلسة", { data: { cwd, mode: this.workspace.mode, branch: this.workspace.branch, git: this.workspace.git } });
    this.saveMeta();
    if (!saved && this.store && !this.unsaved) this.log.info("حُفظت الجلسة على القرص", { data: { dir: this.store.dir } });
    if (!saved && options.notice) this.persist({ type: "notice", sessionId: this.id, text: options.notice });

    this.startAdapter(this.adapter, this.engineLog, { engineSessionId: this.engineSessionId, model: this.model, effort: this.effort }, options);
  }

  get engine() {
    return this.currentEngine;
  }

  private startAdapter(adapter: EngineAdapter, log: ScopedLogger, state: NonNullable<EngineState>, project: Pick<SessionOptions, "projectLaunch" | "projectTrusted">) {
    adapter.start({
      cwd: this.cwd, uploadsDir: this.uploadsDir, log, resumeId: state.engineSessionId,
      planMode: this.planning, effort: state.effort, ...(state.model ? { model: state.model } : {}),
      ...(project.projectLaunch ? { project: () => this.adapter === adapter ? this.projectLaunch() : null } : {}),
      ...(project.projectTrusted ? { projectTrusted: () => this.adapter === adapter && this.projectTrusted() } : {}),
    }, this.engineHost(adapter));
  }

  async switchEngine(engine: Engine, adapter: EngineAdapter, model: unknown, project: Pick<SessionOptions, "projectLaunch" | "projectTrusted">) {
    if (engine === this.engine) return;
    const blocked = this.unusable ?? this.workspaceOpBlock;
    if (blocked) throw new Error(blocked);
    if (this.closed || this.restarting || this.busy || this.inFlight || this.waiters.size || this.installProc) {
      throw new Error("انتظر انتهاء العملية الحالية أو أوقفها قبل تبديل المحرّك.");
    }
    if (this.planning && !adapter.setPlanMode) throw new Error("المحرّك لا يدعم وضع التخطيط.");
    const incoming = this.otherEngines[engine] ?? { model: normalizeModel(model) };
    const next = adapter.setEffort ? incoming : { ...incoming, effort: undefined };
    const engineLog = scope(engineSource(engine), { sessionId: this.id, engine });
    const outgoing = this.engine;
    this.switchingEngine = true;
    this.emitLive({ type: "session", session: this.info() });
    try {
      // Adapters receive their parameters here. Native processes start lazily.
      this.startAdapter(adapter, engineLog, next, project);
      await this.adapter.close();
      if (this.closed) {
        await adapter.close();
        return;
      }
      this.otherEngines[outgoing] = { engineSessionId: this.engineSessionId, model: this.model, effort: this.effort };
      delete this.otherEngines[engine];
      this.currentEngine = engine;
      this.adapter = adapter;
      this.engineLog = engineLog;
      this.log = scope("session", { sessionId: this.id, engine });
      this.projectLaunchFn = project.projectLaunch;
      this.projectTrustedFn = project.projectTrusted;
      this.projectNotices.clear();
      this.commandsCache = [];
      this.shellRuns.clear();
      this.turnStartedAt = null;
      this.engineSessionId = next.engineSessionId;
      this.model = next.model;
      this.effort = next.effort;
      this.usageBase = { ...this.usage, ...(adapter.reportsCost && this.usage.costUsd === undefined ? { costUsd: 0 } : {}) };
      this.usage = { ...this.usageBase };
      this.engineUsage = {};
      this.status = "idle";
      this.saveMeta();
      this.emitLive({ type: "commands", sessionId: this.id, commands: [] });
      const label = ENGINES.find((entry) => entry.id === engine)?.label ?? engine;
      this.publish({ type: "notice", sessionId: this.id, text: next.engineSessionId
        ? `تم تبديل المحرّك إلى ${label}. سيستأنف المحرّك سياقه السابق مع بقاء سجل المحادثة.`
        : `تم تبديل المحرّك إلى ${label}. سجل المحادثة محفوظ، وسيبدأ المحرّك بسياقه الخاص.` });
    } catch (err) {
      if (this.adapter !== adapter) {
        try { await adapter.close(); } catch (closeError) { engineLog.warn("تعذّر إغلاق المحرّك", { err: closeError }); }
      }
      throw markEngineFailure(err);
    } finally {
      this.switchingEngine = false;
      this.emitLive({ type: "session", session: this.info() });
    }
  }

  /** إعدادات المشروع لتشغيل جديد لعملية المحرّك؛ أي فشل = بدونها (أأمن من إننا نوقف الجلسة) */
  private projectLaunch(): ProjectLaunch | null {
    if (!this.projectLaunchFn) return null;
    try {
      const r = this.projectLaunchFn({ sessionId: this.id, cwd: this.cwd, originalDir: this.workspace.originalDir, log: this.log });
      for (const text of r.notices) {
        if (this.projectNotices.has(text)) continue;
        this.projectNotices.add(text);
        this.publish({ type: "notice", sessionId: this.id, text });
      }
      return r.launch;
    } catch (err) {
      this.log.warn("تعذّر تجهيز إعدادات المشروع؛ Claude يشتغل بدونها", { err });
      this.publish({ type: "notice", sessionId: this.id, text: `تعذّر تجهيز إعدادات المشروع، فـ Claude يشتغل بدونها: ${(err as Error).message}` });
      return null;
    }
  }

  /** المجلد اللي ينحفظ له قرار الثقة لهذي الجلسة (null = المحرّك ما يدعم إعدادات المشروع) */
  get trustRoot(): string | null {
    return this.projectLaunchFn || this.projectTrustedFn ? trustRoot(this.workspace.originalDir) : null;
  }

  /** قرار الثقة الحالي للمجلد الأصلي؛ أي خطأ = غير موثوق */
  private projectTrusted(): boolean {
    try {
      return this.projectTrustedFn?.(this.workspace.originalDir) === true;
    } catch (err) {
      this.log.warn("تعذّرت قراءة قرار الثقة؛ نعتبر المجلد غير موثوق", { err });
      return false;
    }
  }

  /** تغيّر قرار الثقة لمجلد الجلسة: سطر في السجل، ومعه زر إعادة التشغيل لو العملية شغّالة بالإعدادات القديمة */
  trustChanged() {
    if (this.closed || !(this.projectLaunchFn || this.projectTrustedFn) || this.unusable) return;
    if (this.adapter.engineRunning?.()) this.publish({ type: "notice", sessionId: this.id, text: forEngine(TRUST_CHANGED_RUNNING_NOTICE, this.engine), action: "restart-engine" });
    else this.publish({ type: "notice", sessionId: this.id, text: TRUST_CHANGED_IDLE_NOTICE });
  }

  /** «إعادة التشغيل الآن»: تقفل عملية المحرّك، والرسالة الجاية تشغّل عملية جديدة وتستأنف نفس المحادثة */
  async restartEngine() {
    if (this.closed) throw new Error("انتهت الجلسة.");
    const blocked = this.unusable ?? this.workspaceOpBlock;
    if (blocked) throw new Error(blocked);
    if (this.busy) throw new Error("انتظر لين يخلص الدور الحالي (أو أوقفه)، وبعدها أعد التشغيل.");
    if (!this.adapter.restart) throw new Error("المحرّك ما يدعم إعادة التشغيل.");
    if (this.restarting) return;
    this.restarting = true;
    try {
      await this.adapter.restart();
    } finally {
      this.restarting = false;
    }
    this.log.info("أعاد المستخدم تشغيل المحرّك");
    this.publish({ type: "notice", sessionId: this.id, text: forEngine(ENGINE_RESTARTED_NOTICE, this.engine) });
  }

  /** زر «تثبيت الحزم»: لنسخة شغّالة فيها ملف lock فقط (نفحص القرص كل مرة: الوكيل ممكن يضيف الملف أو يحذفه) */
  private installInfo(): InstallInfo | undefined {
    if (!this.hasActiveWorktree || !this.workspace.worktreePath) return undefined;
    const plan = detectInstall(this.workspace.worktreePath, this.cwd);
    if (!plan) return undefined;
    return { manager: plan.manager, command: plan.command, dir: plan.dir, ...(this.installProc ? { running: true } : {}) };
  }

  info(): SessionInfo {
    const install = this.installInfo();
    return {
      id: this.id,
      cwd: this.cwd,
      workspace: { ...this.workspace, ...(this.sharers().length ? { sharedBy: this.sharers().length } : {}) },
      ...(install ? { install } : {}),
      engine: this.engine,
      ...(this.model ? { model: this.model } : {}),
      effort: this.effort,
      effortOptions: this.adapter.effortOptions?.(),
      status: this.status,
      usage: this.usage,
      createdAt: this.createdAt,
      lastActivity: this.lastActivity,
      ...(this.unsaved ? { unsaved: true } : {}),
      ...(this.workspaceOp ? { workspaceOp: this.workspaceOp } : {}),
      ...(this.restored ? { restored: true } : {}),
      ...(this.switchingEngine ? { switchingEngine: true } : {}),
      approvalMode: this.approvalMode,
      planMode: this.planning,
      pendingPlan: this.pendingPlan,
      ...(this.turnStartedAt !== null ? { turnStartedAt: this.turnStartedAt } : {}),
    };
  }

  /** نسخة الجلسة موجودة وشغّالة (مو مدموجة ولا محذوفة ولا مفقودة) */
  get hasActiveWorktree() {
    return this.workspace.mode === "worktree" && this.workspace.state === "active" && !this.workspace.missing;
  }

  /** الجلسة ما تقبل رسائل: نسختها انتهت أو انحذفت من برا */
  private get unusable(): string | null {
    if (this.workspace.missing) return WORKSPACE_MISSING_MESSAGE;
    if (this.workspace.mode === "worktree" && this.workspace.state === "merged") return WORKSPACE_ENDED_MESSAGE;
    if (this.workspace.mode === "worktree" && this.workspace.state !== "active") return WORKSPACE_GONE_MESSAGE;
    return null;
  }

  /** رسالة الرفض والنسخة تُدمج أو تُحذف: المحرّك لو اشتغل الحين يكتب في مجلد ينحذف بعد لحظات */
  private get workspaceOpBlock(): string | null {
    if (this.switchingEngine) return "جاري تبديل المحرّك.";
    if (this.changingMode) return "جاري تبديل وضع التخطيط.";
    if (undoInProgress.size && undoInProgress.has(trustRoot(this.cwd))) return "جاري التراجع عن تغييرات أمر في هذا المجلد.";
    if (this.workspaceOp === "merging") return "جاري حفظ ودمج النسخة؛ ما تقدر ترسل رسالة حتى يخلص.";
    if (this.workspaceOp === "deleting") return "جاري حذف الجلسة؛ ما تقدر ترسل رسالة.";
    if (this.deleteFailed) return DELETE_FAILED_MESSAGE;
    return null;
  }

  /** جلسات ثانية نشطة على نفس النسخة (بعد /clear): النسخة ما تنحذف ولا تندمج وهي مستخدمة */
  private sharers(): Session[] {
    const wt = this.workspace.worktreePath;
    if (!wt || !this.hasActiveWorktree) return [];
    return this.siblings(this).filter((o) => o !== this && !o.closed && o.hasActiveWorktree && o.workspace.worktreePath === wt);
  }

  /** يسجّل عملية تنقفل مع الجلسة، وقبل حذف نسختها أو حذفها بعد الدمج */
  onRelease(fn: () => Promise<void>) {
    this.releasers.push(fn);
  }

  private async releaseWorkspace() {
    await Promise.all(this.releasers.map((fn) => fn().catch((err) => this.log.warn("تعذّر إنهاء عملية ماسكة مجلد الجلسة", { err }))));
  }

  /** سبب منع فتح طرفية لهذي الجلسة (null = مسموح) */
  get terminalBlock(): string | null {
    if (this.closed) return "انتهت الجلسة.";
    if (this.planning) return PLAN_READ_ONLY;
    return this.unusable ?? this.workspaceOpBlock;
  }

  /** نسخة من معلومات مكان الجلسة (بدون الحقول اللي نحسبها)، لجلسة /clear الجديدة اللي تشاركها */
  workspaceForClear(): WorkspaceInfo {
    if (this.switchingEngine) throw new Error("جاري تبديل المحرّك.");
    if (this.changingMode) throw new Error("جاري تبديل وضع التخطيط.");
    // الدمج والحذف يحسبون اللي يشاركون النسخة مرة وحدة في البداية: جلسة جديدة بعدها تنحذف نسختها من تحتها
    if (this.workspaceOp === "merging") throw new Error("جاري حفظ ودمج النسخة؛ ما يمدي تبدأ جلسة جديدة عليها (/clear) لين يخلص.");
    if (this.workspaceOp === "deleting" || this.deleteFailed) throw new Error("الجلسة تنحذف؛ ما يمدي تبدأ جلسة جديدة عليها (/clear).");
    if (this.workspace.mode === "worktree" && !this.hasActiveWorktree) throw new Error(this.unusable ?? "نسخة الجلسة ما عادت شغّالة.");
    const { missing: _m, sharedBy: _s, ...ws } = this.workspace;
    return ws;
  }

  /** النموذج المختار للرسائل الجاية (undefined = الافتراضي) */
  get currentModel(): string | undefined {
    return this.model;
  }

  get currentEffort() {
    return this.effort;
  }

  /** الجلسة تعمل أو تنتظر موافقة أو جواباً: ما تنحذف حتى تتوقف */
  get busy() {
    return this.status === "running" || this.status === "awaiting-approval" || this.status === "awaiting-answer";
  }

  /** الحالة وقت الدور الشغّال حسب المعلّق: سؤال يتقدّم على الموافقة لأنه يحتاج كتابة من المستخدم */
  private waitingStatus(): SessionStatus {
    const all = [...this.waiters.values()];
    if (all.some((w) => w.questions)) return "awaiting-answer";
    return all.length ? "awaiting-approval" : "running";
  }

  private meta(): SessionMeta {
    return {
      v: 1,
      id: this.id,
      engine: this.engine,
      cwd: this.cwd,
      createdAt: this.createdAt,
      lastActivity: this.lastActivity,
      usage: this.usage,
      engineSessionId: this.engineSessionId,
      ...(Object.keys(this.otherEngines).length ? { otherEngines: this.otherEngines } : {}),
      ...(this.model ? { model: this.model } : {}),
      ...(this.effort !== undefined ? { effort: this.effort } : {}),
      status: this.status,
      workspace: (({ missing: _m, ...ws }) => ws)(this.workspace),
      ...(this.restored ? { restored: true } : {}),
      ...(this.approvalMode !== "ask" ? { approvalMode: this.approvalMode, approvalModeSelected: true as const } : {}),
      ...(this.planning ? { planMode: true, pendingPlan: this.pendingPlan } : {}),
    };
  }

  /** كل كتابة على القرص تمر هنا: الفشل ما يطيّح الجلسة، يُسجَّل error مرة لكل سلسلة فشل وتنبَّه الواجهة */
  private write(op: (w: SessionWriter) => void) {
    if (!this.writer) return;
    try {
      op(this.writer);
      if (this.unsaved) {
        this.unsaved = false;
        this.log.info("رجع حفظ الجلسة على القرص يشتغل");
        this.emitLive({ type: "session", session: this.info() });
      }
    } catch (err) {
      if (this.unsaved) return;
      this.unsaved = true;
      this.log.error("تعذّر حفظ الجلسة على القرص؛ الجلسة تكمل بدون حفظ", { err });
      this.emitLive({ type: "session", session: this.info() });
    }
  }

  private saveMeta() {
    this.write((w) => w.writeMeta(this.meta()));
  }

  /** يكتب الحدث في سجل الجلسة؛ نكتب قبل البث حتى يكون أي سجل يُقرأ بعده شاملاً له */
  private persist(event: HistoryEvent) {
    this.lastActivity = Date.now();
    this.write((w) => {
      w.append(event);
      w.writeMeta(this.meta());
    });
  }

  private publish(event: HistoryEvent) {
    this.persist(event);
    this.emitLive(event);
  }

  /** بعد الإغلاق (إيقاف الخادم أو الحذف) ما نبث شي: ما نبي حدثاً متأخراً يرجّع جلسة محذوفة للواجهة */
  private emitLive(event: ServerEvent) {
    if (!this.closed) this.emit(event);
  }

  private setStatus(status: SessionStatus) {
    if (status !== this.status) {
      this.log.info("تغيّرت حالة الجلسة", { data: { from: this.status, to: status } });
      this.status = status;
      this.saveMeta();
    }
    this.emitLive({ type: "session", session: this.info() });
  }

  private async track<T>(operation: () => Promise<T>): Promise<T> {
    this.inFlight++;
    try {
      return await operation();
    } finally {
      this.inFlight--;
    }
  }

  async send(text: string, attachments: Attachment[] = []) {
    if (this.planning && (this.busy || this.inFlight)) throw new Error("انتظر انتهاء دور التخطيط.");
    if (this.planning && /^\s*[!/]/.test(text)) throw new Error(PLAN_READ_ONLY);
    return this.track(() => this.submit(text, attachments));
  }

  private async submit(text: string, attachments: Attachment[], execute = false) {
    // المحرّك نفسه ما يقدر يشتغل (مثل Claude بدون مفتاح API): نرفض قبل ما تنكتب الرسالة في السجل
    const localBlock =
      this.unusable ?? (execute ? null : this.workspaceOpBlock) ?? (this.restarting ? "جاري إعادة تشغيل Claude؛ ثواني وترسل." : null);
    const engineBlock = localBlock == null ? this.adapter.blocked?.() : null;
    const blocked = localBlock ?? engineBlock ?? this.adapter.rejectInput?.(text, attachments.length) ?? null;
    if (engineBlock) throw markEngineFailure(new Error(engineBlock));
    if (blocked) throw new Error(blocked);
    // فحوص المحرّك غير المتزامنة (Claude بطريقة المفتاح: عنوان API من الإعدادات المُدارة)
    try {
      const problem = await this.adapter.preflight?.();
      if (problem) throw new Error(problem);
    } catch (err) {
      throw markEngineFailure(err);
    }
    // الطول وعدد المرفقات فقط؛ النص نفسه يُكتب في debug (مقطوعاً) ولا يُكتب في info
    this.log.info("رسالة من المستخدم", { data: { chars: text.length, attachments: attachments.length } });
    this.log.content("نص رسالة المستخدم", text);
    const saved = await this.saveAttachments(attachments);
    // نقطة رجوع لملفات المجلد قبل ما يبدأ دور هذي الرسالة (زر «رجّع الملفات» في الواجهة)
    const checkpoint = await this.takeCheckpoint();
    // الدمج أو الحذف ممكن بدأ وإحنا نحفظ المرفقات
    const late = this.unusable ?? (execute ? null : this.workspaceOpBlock);
    if (this.closed) throw new Error("انتهت الجلسة.");
    if (late) throw new Error(late);
    if (execute) {
      this.planning = false;
      this.changingMode = false;
    }
    this.pendingPlan = undefined;
    this.planInterrupted = false;
    // المرفقات تبقى في مجلدها؛ السجل يحفظ الاسم والمسار فقط
    const files = saved.map(({ name, path }) => ({ name, path }));
    this.publish({ type: "user-text", sessionId: this.id, text, ...(files.length ? { files } : {}), ...(checkpoint ? { checkpoint } : {}) });
    // رسالة وسط دور شغّال تكمّله، فما تبدأ المؤقّت من جديد
    this.turnStartedAt ??= Date.now();
    this.setStatus("running");
    try {
      this.adapter.send(text, saved);
    } catch (err) {
      this.turnStartedAt = null;
      this.setStatus("error");
      throw markEngineFailure(err);
    }
  }

  /** يغيّر النموذج للرسائل الجاية بدون إعادة تشغيل الجلسة، وينحفظ معها */
  setModel(model: unknown) {
    if (this.switchingEngine) throw new Error("جاري تبديل المحرّك.");
    if (!this.adapter.setModel) throw new Error("تغيير النموذج غير مدعوم لهذا المحرّك بعد.");
    const next = normalizeModel(model);
    if (next === this.model) return;
    try {
      this.adapter.setModel(next);
    } catch (err) {
      throw markEngineFailure(err);
    }
    this.model = next;
    const levels = this.adapter.effortOptions?.();
    if (levels) this.resetUnsupportedEffort(levels);
    this.log.info("اختار المستخدم نموذجاً للرسائل الجاية", { data: { model: next ?? DEFAULT_MODEL } });
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
  }

  private resetUnsupportedEffort(levels: readonly ReasoningEffort[]) {
    if (!this.effort || levels.includes(this.effort)) return false;
    this.effort = null;
    this.adapter.setEffort?.(null);
    return true;
  }

  async loadEffortOptions() {
    if (!this.adapter.loadEffortOptions || this.closed || this.unusable || this.workspaceOpBlock || this.restarting) return;
    if (this.adapter.effortOptions?.() !== undefined) return;
    try {
      await withTimeout(this.track(() => this.adapter.loadEffortOptions!()), 30_000, "المحرّك ما رد بمستويات الاستدلال.");
    } catch (err) {
      throw markEngineFailure(err);
    }
  }

  async loadModels() {
    if (!this.adapter.loadModels || this.closed || this.unusable || this.workspaceOpBlock || this.restarting) return;
    const { adapter } = this;
    try {
      await withTimeout(this.track(() => adapter.loadModels!()), 30_000, "المحرّك ما رد بقائمة النماذج.");
    } catch (err) {
      throw markEngineFailure(err);
    }
  }

  setEffort(value: unknown) {
    if (!this.adapter.setEffort) throw new Error("تغيير مستوى الاستدلال غير مدعوم.");
    if (value !== null && !isReasoningEffort(value)) throw new Error("مستوى الاستدلال غير معروف.");
    if (this.closed || this.unusable || this.workspaceOpBlock || this.restarting || this.busy || this.inFlight)
      throw new Error("انتظر انتهاء العملية الحالية قبل تغيير مستوى الاستدلال.");
    if (value !== null && !this.adapter.effortOptions?.()?.includes(value)) throw new Error("مستوى الاستدلال غير متاح للنموذج الحالي.");
    if (value === this.effort) return;
    this.adapter.setEffort(value);
    this.effort = value;
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
  }

  /** وضع الموافقات الحالي */
  get currentApprovalMode(): ApprovalMode {
    return this.approvalMode;
  }

  get planMode() {
    return this.planning;
  }

  private checkModeChange() {
    if (this.closed || this.unusable || this.workspaceOpBlock || this.restarting || this.busy || this.waiters.size || this.inFlight || this.installProc)
      throw new Error("انتظر انتهاء العملية الحالية قبل تغيير الخطة.");
  }

  private publishMode() {
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
  }

  async setPlanMode(enabled: unknown) {
    if (typeof enabled !== "boolean" || !this.adapter.setPlanMode) throw new Error("وضع التخطيط غير مدعوم.");
    this.checkModeChange();
    if (enabled === this.planning) return;
    if (this.pendingPlan) throw new Error("نفّذ الخطة أو ألغها أولاً.");
    this.changingMode = true;
    try {
      if (enabled) await Promise.all(this.releasers.map((release) => release()));
      await this.adapter.setPlanMode(enabled);
      this.planning = enabled;
      this.commandsCache = [];
      this.publishMode();
    } finally {
      this.changingMode = false;
    }
  }

  private requirePlan(id: unknown) {
    this.checkModeChange();
    if (!this.planning || !this.pendingPlan || this.pendingPlan.id !== id) throw new Error("الخطة تغيّرت أو انتهت.");
    return this.pendingPlan;
  }

  editPlan(id: unknown, text: unknown) {
    this.requirePlan(id);
    if (typeof text !== "string" || !text.trim() || text.length > MAX_PLAN_CHARS) throw new Error("نص الخطة فارغ أو طويل جداً.");
    this.pendingPlan = { id: randomUUID(), text: text.trim() };
    this.publishMode();
  }

  cancelPlan(id: unknown) {
    this.requirePlan(id);
    this.pendingPlan = undefined;
    this.publishMode();
  }

  async executePlan(id: unknown) {
    const plan = this.requirePlan(id);
    if (!this.adapter.setPlanMode) throw new Error("المحرّك ما يدعم تنفيذ الخطة.");
    this.changingMode = true;
    try {
      await this.adapter.setPlanMode(false);
      await this.submit(`نفّذ الخطة التالية:\n\n${plan.text}`, [], true);
    } catch (err) {
      this.changingMode = true;
      this.planning = true;
      this.pendingPlan = plan;
      await this.adapter.setPlanMode(true);
      this.publishMode();
      throw err;
    } finally {
      this.changingMode = false;
    }
  }

  async setApprovalMode(mode: unknown) {
    if (!isApprovalMode(mode)) throw new Error("وضع الموافقات غير معروف.");
    if (this.closed || mode === this.approvalMode) return;
    this.approvalMode = mode;
    this.log.info("تغيّر وضع الموافقات", { data: { mode } });
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
    for (const [id, waiter] of [...this.waiters]) {
      if (this.canAutoApprove(waiter)) await this.approve(id, true);
    }
  }

  private canAutoApprove(w: Waiter): boolean {
    if (this.approvalMode === "ask" || !w.auto || w.questions || w.signal.aborted ||
        this.closed || this.planning || this.restarting || this.unusable || this.workspaceOpBlock) return false;
    // OpenCode handles ordinary reads in its native workspace policy. An explicit
    // approval request for a non-shell tool may cover multiple native resources.
    if (this.approvalMode !== "full" && this.engine === "opencode" && w.auto.kind === "tool" && !isShell(w.auto.tool)) return false;
    return canAutoApprove(this.approvalMode, w.auto, this.cwd);
  }

  /** آخر قائمة أوامر عرفناها (بدون سؤال المحرّك) */
  get cachedCommands(): EngineCommand[] {
    return this.commandsCache;
  }

  /** أوامر المحرّك وسكلزه لهذي الجلسة (قد يشغّل عملية المحرّك الخاملة)؛ الجلسة المنتهية ترجع آخر قائمة */
  async loadCommands(): Promise<EngineCommand[]> {
    if (this.planning || this.changingMode || this.switchingEngine) return [];
    if (!this.adapter.commands || this.closed || this.unusable) return this.commandsCache;
    this.commandsCache = await withTimeout(this.track(() => this.adapter.commands!()), 30_000, "المحرّك ما رد بقائمة الأوامر");
    return this.commandsCache;
  }

  /** الجلسة تقدر تسأل محرّكها عن حدود الخطة (محرّك يدعمها، والجلسة حيّة وشغّالة) */
  get canReportPlan(): boolean {
    return !!this.adapter.planUsage && !this.closed && !this.unusable;
  }

  /** حدود خطة الاشتراك لو المحرّك يعطيها (null = ما تنطبق) */
  async planUsage(): Promise<{ subscription: string | null; limits: PlanLimit[] } | null> {
    if (this.changingMode || this.planning || this.switchingEngine) return null;
    if (!this.adapter.planUsage || this.closed || this.unusable) return null;
    return withTimeout(this.track(() => this.adapter.planUsage!()), 15_000, "المحرّك ما رد بحدود الخطة");
  }

  /** أدوار الجلسة المنتهية من سجلها على القرص (للاستهلاك اليوم والأسبوع) */
  turnLog(): TurnRecord[] {
    return this.store?.turnLog(this.id) ?? [];
  }

  private async saveAttachments(attachments: Attachment[]): Promise<SavedAttachment[]> {
    if (!attachments.length) return [];
    mkdirSync(this.uploadsDir, { recursive: true });
    const saved: SavedAttachment[] = [];
    for (const a of attachments) {
      const data = Buffer.from(a.dataBase64, "base64");
      if (data.length > MAX_ATTACHMENT_BYTES) throw new Error(`الملف ${a.name} أكبر من الحد المسموح`);
      let text: string | undefined;
      if (this.planning && this.engine === "codex" && !a.mime.startsWith("image/")) {
        if (data.length > MAX_PLAN_CHARS || data.includes(0)) throw new Error("أرفق صورة أو ملفاً نصياً بحجم 64 كيلوبايت أو أقل للتخطيط.");
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); }
        catch { throw new Error("ملف التخطيط النصي يحتاج ترميز UTF-8."); }
      }
      // نأخذ اسم الملف فقط وننظفه، حتى ما يقدر اسم مثل ../../x يكتب خارج مجلد المرفقات
      const safe = path.basename(a.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") || "file";
      const target = path.join(this.uploadsDir, `${Date.now().toString(36)}-${safe}`);
      await writeFile(target, data);
      saved.push({ name: a.name, mime: a.mime, path: target, ...(text !== undefined ? { text } : {}) });
    }
    return saved;
  }

  /**
   * سجل الجلسة من القرص للواجهة. أي طلب موافقة ما انحل في السجل وما ينتظر الحين
   * كان معلّقاً لما توقف الخادم، فنرجعه "أُلغي بسبب إعادة التشغيل" بدل ما يبان كأنه لسا ينتظر.
   */
  history(): HistoryEvent[] {
    if (!this.store) return [];
    const events = this.store.readEvents(this.id).map(markMissingFiles);
    const open = new Set<string>();
    for (const e of events) {
      if (e.type === "edit-request") open.add(e.edit.id);
      else if (e.type === "tool-request") open.add(e.request.id);
      else if (e.type === "question-request") open.add(e.id);
      else if (e.type === "approval-resolved") open.delete(e.id);
    }
    for (const id of open) {
      if (!this.waiters.has(id)) events.push({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true, restart: true });
    }
    this.log.info("حُمّل سجل الجلسة", { data: { events: events.length } });
    return events;
  }

  /**
   * يحذف الجلسة كلها: يوقف الوكيل ويقتل عملياته، ويحذف النسخة (worktree) وفرعها لو موجودة، ثم ملفات الجلسة
   * (الوصف والسجل والمرفقات). لو في النسخة ملفات ما اندمجت لازم confirmFiles = عددها بالضبط (تأكيد صريح)،
   * وإلا يرجع needConfirm بالعدد بدون ما يلمس شي. لو تعذّر حذف النسخة تبقى ملفات الجلسة (حتى ما تضيع النسخة يتيمة)
   * وتُقفل الجلسة، وإعادة الحذف تكمّل.
   */
  async delete(confirmFiles?: number): Promise<{ needConfirm: number } | { ok: true }> {
    if (this.switchingEngine) throw new Error("جاري تبديل المحرّك.");
    if (this.changingMode) throw new Error("جاري تبديل وضع التخطيط.");
    if (this.workspaceOp) throw new Error("فيه عملية على النسخة شغّالة؛ انتظر تخلص.");
    const ws = this.workspace;
    const hasWorktree = ws.mode === "worktree" && ws.state === "active";
    let pending = 0;
    // نسخة يشاركنا فيها جلسة ثانية (بعد /clear): تبقى لها، وما فيه شي بيضيع بحذفنا
    const shared = hasWorktree && this.sharers().length > 0;
    // القفل من أول لحظة: رسالة تدخل أثناء عدّ الملفات كانت تشتغل في نسخة بتنحذف
    this.setWorkspaceOp("deleting");
    try {
      if (hasWorktree && !ws.missing && !shared) {
        pending = await unmergedCount(ws);
        if (pending > 0 && confirmFiles !== pending) {
          this.setWorkspaceOp(null);
          return { needConfirm: pending };
        }
      }
      // الوكيل وعملياته لازم تموت قبل حذف النسخة (عمليته ماسكة مجلدها)
      await this.close();
      if (hasWorktree && !shared) {
        try {
          await discardWorktree(ws);
        } catch (err) {
          // نسخة انحذفت من برا والمستودع الأصلي ما عاد يردّ: ما نمنع حذف الجلسة بسببها
          if (!ws.missing) throw err;
          this.log.warn("تعذّر تنظيف نسخة مفقودة؛ نكمل حذف الجلسة", { err });
        }
      }
    } catch (err) {
      // فشل قبل ما يتوقف الوكيل (مثل عدّ الملفات): الجلسة سليمة وتبقى تشتغل
      if (!this.closed) {
        this.setWorkspaceOp(null);
        throw err;
      }
      this.deleteFailed = true;
      this.workspaceOp = null;
      // الجلسة مقفلة (closed) فنبث حالتها بأنفسنا حتى ينفك قفل الواجهة
      this.emit({ type: "session", session: this.info() });
      this.log.warn("تعذّر حذف الجلسة", { err });
      throw err;
    }
    this.workspaceOp = null;
    this.store?.remove(this.id);
    rmSync(this.uploadsDir, { recursive: true, force: true });
    rmSync(cleanConfigDir(this.id), { recursive: true, force: true });
    // المحادثة السريعة: مجلدها المؤقت ينحذف معها، إلا لو جلسة ثانية (بعد /clear) لسا تستخدمه
    if (ws.scratch && isScratchPath(ws.originalDir)) {
      const same = (o: Session) => o !== this && !o.closed && path.resolve(o.workspace.originalDir) === path.resolve(ws.originalDir);
      if (!this.siblings(this).some(same)) rmSync(ws.originalDir, { recursive: true, force: true });
    }
    this.log.info("حُذفت الجلسة وملفاتها", { data: { worktree: hasWorktree, files: pending, ...(hasWorktree ? { branch: ws.branch } : {}) } });
    return { ok: true };
  }

  /**
   * الموافقة على أمر shell تأخذ لقطة الملفات أولاً (حد أقصى 5 ثواني) ثم تسمح للمحرّك ينفّذه.
   */
  async approve(id: string, auto = false) {
    const w = this.waiters.get(id);
    // السؤال ما يُوافق عليه بدون جواب (مثلاً «موافقة على الكل»)؛ ينحل بـ answer أو reject
    if (!w || w.questions) return;
    this.waiters.delete(id);
    const interruptRevision = this.interruptRevision;
    // أوامر القراءة (ls، Test-Path، git status…) ما تغيّر ملفات: لا لقطة ولا بطاقة «تغييرات غير معروفة»
    if (w.callId && isShell(w.tool) && !isReadOnlyCommand(String(w.input.command ?? ""))) await this.snapshotBefore(id, w);
    if (this.closed || w.signal.aborted || interruptRevision !== this.interruptRevision || this.changingMode || (this.planning && !PLAN_TOOLS.includes(w.tool))) {
      if (w.callId) this.shellRuns.delete(w.callId);
      w.resolve({ approved: false, reason: PLAN_READ_ONLY });
      if (!this.closed) this.publish({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true });
      return;
    }
    w.resolve({ approved: true, input: w.input });
    this.logDecision(w, auto ? "auto-approved" : "approved");
    this.afterDecision(id, true, undefined, auto);
  }

  reject(id: string, reason?: unknown) {
    const w = this.waiters.get(id);
    if (!w) return;
    const note = typeof reason === "string" ? reason.trim() : "";
    this.waiters.delete(id);
    w.resolve(note ? { approved: false, reason: note } : { approved: false });
    this.logDecision(w, "rejected");
    this.afterDecision(id, false);
  }

  /**
   * جواب المستخدم على AskUserQuestion: يرجع للمحرّك كمدخلات الأداة نفسها مع answers
   * (صيغة SDK: updatedInput.answers = نص السؤال ← الجواب). جواب ناقص يرمي ويبقى السؤال معلّقاً.
   */
  answer(id: string, answers: unknown) {
    const w = this.waiters.get(id);
    if (!w?.questions) return;
    const clean = checkAnswers(w.questions, answers);
    this.waiters.delete(id);
    w.resolve({ approved: true, input: { ...w.input, answers: clean } });
    // الجواب نفسه ما يُكتب في السجل (ممكن يكون نصاً حراً من المستخدم)
    this.logDecision(w, "answered");
    this.afterDecision(id, true, clean);
  }

  private logDecision(w: Pick<Waiter, "tool" | "file">, decision: "approved" | "auto-approved" | "rejected" | "cancelled" | "answered") {
    this.log.info("قرار الموافقة", { data: { tool: w.tool, file: w.file, decision } });
  }

  /** تنهي كل الموافقات المعلّقة كـ "أُلغي" بدون لمس حالة الجلسة (يقررها من استدعى) */
  private cancelAll(reason: string) {
    for (const [id, w] of [...this.waiters]) {
      this.waiters.delete(id);
      w.resolve({ approved: false, reason });
      this.logDecision(w, "cancelled");
      this.publish({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true });
    }
  }

  async interrupt() {
    if (this.planning) this.planInterrupted = true;
    this.interruptRevision++;
    this.cancelAll("أوقف المستخدم التنفيذ.");
    await this.adapter.interrupt();
  }

  /**
   * يقفل الجلسة (إيقاف الخادم أو الحذف). بعدها ما نكتب على القرص ولا نبث: الحالة والموافقات المعلّقة
   * تبقى في الملف كما هي، فعند التحميل التالي تنعرض "انقطع" و"أُلغي بسبب إعادة التشغيل".
   */
  close(opts?: CloseOptions): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.writer = null;
      this.log.info("انتهت الجلسة");
    }
    this.installProc?.stop();
    const closing = this.adapter.close(opts);
    this.cancelAll("انتهت الجلسة.");
    // الوعد ينتهي لما تخرج عملية المحرّك أو تنقتل (والطرفيات)؛ فشله ما يفشل الإغلاق
    // بعده ننتظر تنظيف أي أبناء يتامى للمحرّك (ويندوز): لو بقوا يمسكون مجلد النسخة يفشل حذفها بـ EBUSY
    const engine = Promise.resolve(closing).catch((err) => this.log.warn("تعذّر إغلاق المحرّك بشكل نظيف", { err })).then(() => settleReaps());
    return Promise.all([engine, this.releaseWorkspace()]).then(() => {});
  }

  private afterDecision(id: string, approved: boolean, answers?: Record<string, string>, auto = false) {
    this.publish({ type: "approval-resolved", sessionId: this.id, id, approved, ...(answers ? { answers } : {}), ...(auto ? { auto: true as const } : {}) });
    this.setStatus(this.waitingStatus());
  }

  // ---------------------------------------------------------------- لقطات أوامر shell

  /** مكان المستودع (يُحسب مرة لكل جلسة) */
  private repoLocation() {
    return (this.repo ??= locateRepo(this.cwd).catch(() => null));
  }

  /** لقطة قبل الأمر؛ أي مشكلة تُسجَّل وتتحول لسبب يظهر في البطاقة، وما توقف الأمر */
  private async snapshotBefore(id: string, w: Waiter) {
    const callId = w.callId!;
    // نفس الاستدعاء ممكن يطلب أكثر من موافقة (مثل أوامر فرعية في Codex): اللقطة الأولى هي الأساس
    if (this.shellRuns.has(callId)) return;
    const command = String(w.input.command ?? "");
    if (!this.workspace.git) return void this.shellRuns.set(callId, { id, command, skip: { note: "not-git" } });
    const started = Date.now();
    try {
      const before = await takeSnapshot(this.cwd);
      this.shellRuns.set(callId, { id, command, before });
      this.log.debug("لقطة قبل أمر shell", { data: { ms: Date.now() - started } });
    } catch (err) {
      const slow = err instanceof SnapshotTimeout;
      this.log.warn(slow ? "اللقطة تجاوزت 5 ثواني؛ تجاوزت مقارنة الملفات لهذا الأمر" : "تعذّرت اللقطة قبل أمر shell؛ تجاوزت المقارنة", { err: slow ? undefined : err, data: { ms: Date.now() - started } });
      this.shellRuns.set(callId, { id, command, skip: slow ? { note: "slow" } : { note: "failed", message: (err as Error).message } });
    }
  }

  /** الأمر انتهى: لقطة ثانية ومقارنة، وبطاقة لو فيه ملفات تغيّرت */
  private async snapshotAfter(callId: string) {
    const run = this.shellRuns.get(callId);
    if (!run) return;
    this.shellRuns.delete(callId);
    const base = { type: "shell-changes" as const, sessionId: this.id, id: run.id, command: clip(run.command, 2000) };
    if (run.skip) return this.publish({ ...base, note: run.skip.note, files: [], ...(run.skip.message ? { message: run.skip.message } : {}) });
    const started = Date.now();
    try {
      const after = await takeSnapshot(this.cwd);
      const loc = await this.repoLocation();
      if (!loc) throw new Error("المجلد ما عاد مستودع git");
      const changes = await diffTrees(loc, run.before!, after);
      this.log.info("مقارنة الملفات بعد أمر shell", { data: { files: changes.length, ms: Date.now() - started } });
      if (!changes.length) return;
      const files = await describeChanges(loc, changes);
      this.shellTrees.set(run.id, { before: run.before!, after });
      this.publish({ ...base, note: "changed", files, trees: { before: run.before!, after } });
    } catch (err) {
      const slow = err instanceof SnapshotTimeout;
      this.log.warn(slow ? "اللقطة بعد الأمر تجاوزت 5 ثواني؛ تجاوزت المقارنة" : "تعذّرت مقارنة الملفات بعد أمر shell", { err: slow ? undefined : err });
      this.publish({ ...base, note: slow ? "slow" : "failed", files: [], ...(slow ? {} : { message: (err as Error).message }) });
    }
  }

  /** لقطات بطاقة الأمر (من الذاكرة أو من السجل بعد إعادة التشغيل)؛ يرمي لو التراجع غير ممكن */
  private undoTrees(id: string): { before: string; after: string } {
    if (this.planning || this.changingMode) throw new Error(PLAN_READ_ONLY);
    const blocked = this.unusable;
    if (blocked) throw new Error(blocked);
    let trees = this.shellTrees.get(id);
    let done = this.undone.has(id);
    if (!trees || !done) {
      // بعد إعادة التشغيل: من السجل المحفوظ
      for (const e of this.store?.readEvents(this.id) ?? []) {
        if (e.type === "shell-changes" && e.id === id && e.trees) trees ??= e.trees;
        if (e.type === "shell-undone" && e.id === id && e.ok) done = true;
      }
    }
    if (!trees) throw new Error("ما لقيت لقطة هذا الأمر، فما أقدر أتراجع عنه.");
    if (done) throw new Error("تم التراجع عن هذا الأمر من قبل.");
    return trees;
  }

  /**
   * ملفات البطاقة، واللي منها تغيّر بعد الأمر (الوكيل أو المستخدم عدّلها): نأخذ لقطة الحين ونقارنها بلقطة «بعد الأمر».
   * التراجع يرجّع الملف لحالة «قبل الأمر»، فأي تعديل جديد عليه بيضيع؛ لهذا يُعرض للمستخدم قبل التراجع.
   */
  private async undoState(id: string): Promise<{ trees: { before: string; after: string }; loc: RepoLocation; preview: UndoPreview }> {
    const trees = this.undoTrees(id);
    const loc = await this.repoLocation();
    if (!loc) throw new Error("مجلد الجلسة ما عاد مستودع git.");
    let drift: Set<string>;
    let card: Awaited<ReturnType<typeof diffTrees>>;
    try {
      card = await diffTrees(loc, trees.before, trees.after);
      const now = await takeSnapshot(this.cwd, 30_000);
      drift = new Set((await diffTrees(loc, trees.after, now)).map((c) => c.repoPath));
    } catch (err) {
      // ما نتراجع بدون ما نتأكد إن ملفاتك ما تتمسح
      throw new Error(`تعذّر التحقق من حالة الملفات قبل التراجع: ${(err as Error).message}`);
    }
    return { trees, loc, preview: { files: card.map((c) => c.path), changed: card.filter((c) => drift.has(c.repoPath)).map((c) => c.path) } };
  }

  /** يجهّز تأكيد «تراجع» للواجهة بدون ما يغيّر شي */
  async undoPreview(id: string): Promise<UndoPreview> {
    return this.track(async () => (await this.undoState(id)).preview);
  }

  /**
   * «تراجع»: يرجّع ملفات البطاقة لحالة ما قبل الأمر، داخل مجلد الجلسة فقط (النسخة، أو المجلد الأصلي في العمل المباشر).
   * acknowledged = الملفات اللي تغيّرت بعد الأمر وشافها المستخدم في التأكيد؛ لو فيه ملف تغيّر وما هو فيها
   * ما نتراجع ونرجع التأكيد الجديد (null = تم التراجع، أو فشل ونُشر السبب).
   */
  async undoShell(id: string, acknowledged: string[] = []): Promise<UndoPreview | null> {
    if (this.planning || this.changingMode) throw new Error(PLAN_READ_ONLY);
    const root = trustRoot(this.cwd);
    if (undoInProgress.has(root)) throw new Error("جاري التراجع عن تغييرات أمر في هذا المجلد.");
    undoInProgress.add(root);
    try {
      return await this.track(() => this.performUndo(id, acknowledged));
    } finally {
      undoInProgress.delete(root);
    }
  }

  private async performUndo(id: string, acknowledged: string[]): Promise<UndoPreview | null> {
    const { trees, loc, preview } = await this.undoState(id);
    if (preview.changed.some((p) => !acknowledged.includes(p))) return preview;
    try {
      const n = await restoreChanges(loc, trees.before, trees.after);
      this.undone.add(id);
      this.log.info("تراجع عن تغييرات أمر shell", { data: { files: n, changedAfter: preview.changed.length } });
      this.publish({ type: "shell-undone", sessionId: this.id, id, ok: true, message: `رجّعت ${n} ${n === 1 ? "ملف" : "ملفات"} لحالة ما قبل الأمر.` });
    } catch (err) {
      this.log.warn("تعذّر التراجع عن تغييرات أمر shell", { err });
      this.publish({ type: "shell-undone", sessionId: this.id, id, ok: false, message: `تعذّر التراجع: ${(err as Error).message}` });
    }
    return null;
  }

  // ---------------------------------------------------------------- نقاط الرجوع (لكل رسالة)

  /** لقطة الملفات لحظة إرسال الرسالة؛ ما تمنع الإرسال: لو تعذّرت (أو بطيئة) ترسل الرسالة بدون نقطة رجوع */
  private async takeCheckpoint(): Promise<{ id: string; tree: string } | undefined> {
    // التخطيط للقراءة فقط، وما فيه شي يحتاج رجوع
    if (!this.workspace.git || this.planning || this.workspace.missing) return undefined;
    const started = Date.now();
    try {
      const tree = await takeSnapshot(this.cwd);
      const id = randomUUID();
      this.checkpoints.set(id, tree);
      this.log.debug("نقطة رجوع للرسالة", { data: { ms: Date.now() - started } });
      return { id, tree };
    } catch (err) {
      const slow = err instanceof SnapshotTimeout;
      this.log.warn(slow ? "لقطة نقطة الرجوع تجاوزت المهلة؛ الرسالة بدون نقطة رجوع" : "تعذّرت لقطة نقطة الرجوع؛ الرسالة بدون نقطة رجوع", { err: slow ? undefined : err, data: { ms: Date.now() - started } });
      return undefined;
    }
  }

  /** لقطة نقطة الرجوع (من الذاكرة أو من السجل بعد إعادة التشغيل) */
  private checkpointTree(id: string): string {
    let tree = this.checkpoints.get(id);
    if (!tree) {
      for (const e of this.store?.readEvents(this.id) ?? []) {
        if (e.type === "user-text" && e.checkpoint?.id === id) {
          tree = e.checkpoint.tree;
          break;
        }
      }
    }
    if (!tree) throw new Error("ما لقيت نقطة الرجوع لهذي الرسالة.");
    this.checkpoints.set(id, tree);
    return tree;
  }

  /** الرجوع يكتب في ملفات المجلد: ما يصير والوكيل شغّال أو المجلد مشغول بعملية ثانية */
  private guardRewind() {
    if (this.planning || this.changingMode) throw new Error(PLAN_READ_ONLY);
    const blocked = this.unusable ?? this.workspaceOpBlock;
    if (blocked) throw new Error(blocked);
    if (this.busy || this.inFlight || this.waiters.size) throw new Error("أوقف الدور الحالي أول، وبعدها رجّع الملفات.");
  }

  /** الملفات اللي تغيّرت بين نقطة الرجوع والحين (من مجلد الجلسة)، ومعها اللي يلزم للترجيع */
  private async rewindState(id: string) {
    const tree = this.checkpointTree(id);
    const loc = await this.repoLocation();
    if (!loc) throw new Error("مجلد الجلسة ما عاد مستودع git.");
    try {
      const now = await takeSnapshot(this.cwd, 30_000);
      const changes = await diffTrees(loc, tree, now);
      return { tree, now, loc, files: changes.map((c) => c.path) };
    } catch (err) {
      throw new Error(`تعذّر حساب الملفات اللي تغيّرت من بعد الرسالة: ${(err as Error).message}`);
    }
  }

  /** يجهّز تأكيد «رجّع الملفات» بدون ما يغيّر شي */
  async rewindPreview(id: string): Promise<string[]> {
    this.guardRewind();
    return this.track(async () => (await this.rewindState(id)).files);
  }

  /**
   * يرجّع ملفات مجلد الجلسة لحالتها لحظة إرسال الرسالة: المعدّل والمحذوف يرجع، والجديد ينحذف.
   * acknowledged = الملفات اللي شافها المستخدم في التأكيد؛ لو تغيّر ملف ثاني من بعدها ما نرجّع
   * ونرد قائمة جديدة (null = تم الترجيع). المحادثة نفسها ما ترجع: المحرّك يتذكر اللي صار.
   */
  async rewindFiles(id: string, acknowledged: string[]): Promise<string[] | null> {
    this.guardRewind();
    const root = trustRoot(this.cwd);
    if (undoInProgress.has(root)) throw new Error("جاري التراجع عن تغييرات أمر في هذا المجلد.");
    undoInProgress.add(root);
    try {
      return await this.track(async () => {
        const { tree, now, loc, files } = await this.rewindState(id);
        if (files.some((f) => !acknowledged.includes(f))) return files;
        const n = await restoreChanges(loc, tree, now);
        this.log.info("رجوع الملفات لما قبل رسالة", { data: { files: n } });
        this.publish({ type: "notice", sessionId: this.id, text: n
          ? `رجّعت ${n} ${n === 1 ? "ملف" : "ملفات"} لحالتها قبل الرسالة. المحادثة ما ترجع: الوكيل يتذكر اللي صار، فقل له لو تبيه يتجاهله.`
          : "الملفات أصلاً على حالتها قبل الرسالة؛ ما تغيّر شي." });
        return null;
      });
    } finally {
      undoInProgress.delete(root);
    }
  }

  // ---------------------------------------------------------------- تثبيت الحزم

  /** يثبّت الحزم داخل النسخة بالأمر اللي عرضناه للمستخدم؛ يرجع عند انتهاء التثبيت، والنتيجة تنحفظ في السجل */
  async installPackages(): Promise<void> {
    if (this.installProc) throw new Error("تثبيت الحزم شغّال الحين.");
    this.guardWorkspaceOp();
    const plan = this.workspace.worktreePath ? detectInstall(this.workspace.worktreePath, this.cwd) : null;
    if (!plan) throw new Error("ما لقيت ملف lock في النسخة (pnpm-lock.yaml أو package-lock.json أو yarn.lock أو bun.lockb).");
    this.log.info("بدأ تثبيت الحزم بطلب المستخدم", { data: { command: plan.command, dir: plan.dir } });
    const started = Date.now();
    const proc = runProcess(plan.manager, plan.args, plan.absDir);
    this.installProc = proc;
    this.emitLive({ type: "session", session: this.info() });
    const r = await proc.done;
    this.installProc = null;
    const ok = r.kind === "done" && r.code === 0;
    const message =
      ok ? "اكتمل التثبيت بنجاح."
      : r.kind === "timeout" ? "تجاوز التثبيت المهلة (10 دقائق) فأوقفته."
      : r.kind === "stopped" ? "أُوقف التثبيت."
      : r.kind === "done" ? `فشل التثبيت (الكود ${r.code}).`
      : (r.message ?? "تعذّر تشغيل التثبيت.");
    this.log[ok ? "info" : "warn"]("انتهى تثبيت الحزم", { data: { command: plan.command, result: r.kind, code: r.code, ms: Date.now() - started } });
    this.publish({ type: "install-result", sessionId: this.id, command: plan.command, ok, ...(r.code !== undefined ? { code: r.code } : {}), output: r.output, message });
    this.emitLive({ type: "session", session: this.info() });
  }

  /** يوقف التثبيت الشغّال (العملية وأبناءها) */
  stopInstall() {
    this.installProc?.stop();
  }

  // ---------------------------------------------------------------- نسخة الجلسة

  /** لوحة التغييرات: كل ما تغيّر في النسخة مقارنة بنقطة البداية */
  async changes(): Promise<ChangedFile[]> {
    if (this.workspace.mode !== "worktree") throw new Error("لوحة التغييرات متوفرة لجلسات النسخة المستقلة (worktree) فقط.");
    const blocked = this.unusable;
    if (blocked) throw new Error(blocked);
    return (await workspaceChanges(this.workspace, this.cwd)).files;
  }

  private guardWorkspaceOp() {
    if (this.planning || this.changingMode) throw new Error(PLAN_READ_ONLY);
    if (this.busy) throw new Error("الجلسة تعمل الحين. أوقفها أولاً.");
    if (this.workspaceOp) throw new Error("فيه عملية على النسخة شغّالة؛ انتظر تخلص.");
    if (this.installProc) throw new Error("تثبيت الحزم شغّال الحين؛ انتظره أو أوقفه.");
    if (!this.hasActiveWorktree) throw new Error(this.unusable ?? "الجلسة ما لها نسخة مستقلة.");
  }

  /** «حفظ ودمج»؛ يرجع رسالة النتيجة. الفشل يرمي برسالة عربية والنسخة تبقى */
  /** يعلّم بداية عملية على النسخة أو نهايتها ويبثها، فتقفل الواجهة الإرسال والموافقات طول العملية */
  private setWorkspaceOp(op: WorkspaceOp | null) {
    this.workspaceOp = op;
    this.emitLive({ type: "session", session: this.info() });
  }

  async merge(message: string): Promise<{ ok: boolean; message: string }> {
    this.guardWorkspaceOp();
    const others = this.sharers().length;
    if (others) throw new Error(`هذي النسخة يشتغل عليها ${others === 1 ? "جلسة ثانية" : `${others} جلسات ثانية`} (بعد /clear). احذف الجلسات الثانية أولاً، وبعدها ادمج.`);
    this.setWorkspaceOp("merging");
    try {
      // الطرفيات تنقفل قبل الـ commit: أمر شغّال فيها ممكن يعدّل ملفات النسخة وسط الحفظ والدمج
      // (فتح طرفية جديدة ممنوع وworkspaceOp = merging)
      await this.releaseWorkspace();
      const r = await mergeWorktree(this.workspace, message);
      this.log.info(r.merged ? "حُفظت النسخة ودُمجت" : "ما فيه شي يندمج", { data: { commits: r.commits, branch: this.workspace.branch, into: this.workspace.baseBranch } });
      if (!r.merged) return { ok: false, message: r.message };
      // الدمج تم: نوقف المحرّك وننتظر خروج عمليته (ماسكة مجلد النسخة) ثم نحذف النسخة وفرعها؛ فشل الحذف ما يلغي نجاح الدمج
      await this.adapter.close();
      const problem = await removeMergedWorktree(this.workspace);
      if (problem) this.log.warn("دُمجت النسخة لكن تعذّر حذفها", { data: { problem: clip(problem, 300) } });
      const text = problem ? `${r.message} لكن تعذّر حذف نسخة الجلسة: ${problem}. تقدر تحذف المجلد ${this.workspace.worktreePath} بنفسك.` : `${r.message} انحذفت نسخة الجلسة وفرعها.`;
      this.endWorkspace("merged", text);
      return { ok: true, message: text };
    } catch (err) {
      this.log.warn("تعذّر الحفظ والدمج", { err });
      throw err;
    } finally {
      this.setWorkspaceOp(null);
    }
  }

  /** النسخة اندمجت: المحرّك يتوقف، والجلسة تبقى في القائمة للقراءة فقط */
  private endWorkspace(state: "merged", message: string) {
    this.adapter.close();
    this.workspace.state = state;
    this.publish({ type: "notice", sessionId: this.id, text: message });
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
  }

  /** ما يراه المحوّل منّا: كل ما يطلقه يتحول هنا إلى ServerEvent */
  private engineHost(adapter: EngineAdapter): EngineHost {
    const active = () => !this.closed && !this.switchingEngine && this.adapter === adapter;
    return {
      onText: (text, errorCode) => {
        if (!active()) return;
        if (errorCode) this.engineLog.error("خطأ ضمن ردّ المحرّك", { err: text, data: { errorCode } });
        else this.engineLog.content("نص ردّ المحرّك", text);
        this.publish({ type: "assistant-text", sessionId: this.id, text, ...(errorCode ? { errorCode } : {}) });
      },

      onThinking: (text) => {
        if (!active() || !text.trim()) return;
        this.engineLog.content("تفكير المحرّك", text);
        this.publish({ type: "assistant-thinking", sessionId: this.id, text: text.trim() });
      },

      // الملخّص قد يحوي أمراً أو مساراً حساساً، فنسجّل اسم الأداة فقط
      onToolUse: (tool, summary) => {
        if (!active()) return;
        this.log.debug("استخدام أداة", { data: { tool } });
        this.publish({ type: "tool-use", sessionId: this.id, tool, summary });
      },

      /** كل طلب إذن يمر بقيود الجلسة قبل الموافقة التلقائية أو قرار المستخدم. */
      requestApproval: async (req) => {
        if (req.signal.aborted || !active()) return { approved: false, reason: "أُلغي الطلب." };
        if (this.changingMode || (this.planning && (req.kind !== "tool" || !PLAN_TOOLS.includes(req.tool)))) return { approved: false, reason: PLAN_READ_ONLY };
        const { origin } = req;
        const tool = req.kind === "tool" ? req.tool : "edit";
        if (origin?.subagentId !== undefined ||
            (origin?.sessionId !== undefined && origin.sessionId !== this.engineSessionId) ||
            (this.engine === "claude-code" && isClaudeDelegationTool(tool))) {
          this.log.warn("رُفض طلب موافقة من وكيل غير مخوّل", { data: { tool, sourceSessionId: origin?.sessionId, subagentId: origin?.subagentId } });
          return { approved: false, reason: SUBAGENT_POLICY_DENIED };
        }
        const id = randomUUID();
        const input = req.kind === "tool" ? req.input : {};
        // الطلب متعدد الملفات يُسجَّل بأول ملف وعددها
        const file = req.kind === "edit" ? req.files[0]?.filePath : targetFile(input);
        const files = req.kind === "edit" ? req.files.length : undefined;
        const callId = req.kind === "tool" ? req.callId : undefined;
        // سؤال للمستخدم: بطاقة سؤال بدل موافقة (لو شكل المدخلات غريب ينعرض كطلب موافقة عادي)
        const questions = req.kind === "tool" && req.tool === ASK_TOOL ? (parseQuestions(input) ?? undefined) : undefined;
        // الواجهة ما تعرف الطلب إلا بعد إرسال البطاقة؛ قبل كذا الإلغاء صامت
        let announced = false;
        const decision = new Promise<ApprovalDecision>((resolve) => {
          this.waiters.set(id, { resolve, input, tool, file, callId, questions, signal: req.signal });
          this.log.info("طلب موافقة", { data: { tool, file, files } });
          // المحرّك ألغى الطلب بنفسه: نقفل البطاقة في الواجهة كـ "أُلغي" بدل ما تبقى معلّقة
          req.signal.addEventListener("abort", () => {
            if (!this.waiters.delete(id)) return;
            resolve({ approved: false, reason: "أُلغي الطلب." });
            this.logDecision({ tool, file }, "cancelled");
            if (!announced) return;
            this.publish({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true });
            this.setStatus(this.waitingStatus());
          });
        });

        const isEdit = req.kind === "edit" || (EDIT_TOOLS as readonly string[]).includes(req.tool);
        if (isEdit) {
          try {
            const edit =
              req.kind === "edit"
                ? await buildEditFromProposals(this.cwd, id, req.files)
                : await buildEdit(this.cwd, id, req.tool as (typeof EDIT_TOOLS)[number], req.input);
            // انلغى الطلب أثناء تجهيز الـ diff: ما نعرض بطاقة ما لها قرار
            const waiter = this.waiters.get(id);
            if (!waiter) return decision;
            waiter.auto = { kind: "edit", files: [edit, ...(edit.more ?? [])].map((change) => ({
              filePath: change.filePath,
              movePath: change.movePath,
              raw: change.raw !== undefined,
              delete: change.tool === "Delete",
            })) };
            announced = true;
            this.publish({ type: "edit-request", sessionId: this.id, edit });
          } catch (err) {
            const waiter = this.waiters.get(id);
            // الوصول الكامل: تعديل ما نقدر نعرض له diff (مثل ملف برا المجلد) ينعرض كبطاقة أداة وينقبل مثل أي طلب
            if (waiter && this.approvalMode === "full" && !this.planning) {
              const shown = req.kind === "edit" ? { files: req.files.map((f) => f.filePath) } : input;
              waiter.auto = { kind: "tool", tool, input: shown };
              announced = true;
              this.publish({ type: "tool-request", sessionId: this.id, request: { id, tool, input: shown } });
            } else {
              this.waiters.delete(id);
              this.log.warn("تعذّر تجهيز التعديل للموافقة", { err, data: { tool, file } });
              return { approved: false, reason: `تعذّر تجهيز التعديل: ${(err as Error).message}` };
            }
          }
        } else if (questions) {
          announced = true;
          this.publish({ type: "question-request", sessionId: this.id, id, questions });
        } else if (req.kind === "tool") {
          const waiter = this.waiters.get(id);
          if (waiter) waiter.auto = { kind: "tool", tool, input };
          announced = true;
          this.publish({ type: "tool-request", sessionId: this.id, request: { id, tool: req.tool, input } });
        }
        const waiter = this.waiters.get(id);
        if (waiter && this.canAutoApprove(waiter)) {
          await this.approve(id, true);
          return decision;
        }
        this.setStatus(this.waitingStatus());
        return decision;
      },

      onToolDone: (callId) => {
        if (!active() || !this.shellRuns.has(callId)) return;
        void this.snapshotAfter(callId);
      },

      onTurnDone: ({ usage, isError, errorMessage, errorCode, models, plan }) => {
        if (!active()) return;
        if (this.planning && this.busy && !this.planInterrupted && !isError && plan?.trim()) {
          if (plan.length <= MAX_PLAN_CHARS) this.pendingPlan = { id: randomUUID(), text: plan.trim() };
          else this.publish({ type: "error", sessionId: this.id, message: "الخطة طويلة جداً. اطلب خطة أقصر." });
        }
        const prevCost = this.usage.costUsd ?? 0;
        // القيم تراكمية من المحوّل؛ أي حقل ما بلّغ عنه يبقى على آخر قيمة معروفة، ونضيفها فوق المحفوظ من قبل
        if (usage) this.engineUsage = { ...this.engineUsage, ...definedOnly(usage) };
        this.usage = addUsage(this.usageBase, this.engineUsage);
        const { costUsd } = this.usage;
        const started = this.turnStartedAt;
        this.turnStartedAt = null;
        this.publish({
          type: "turn-done",
          sessionId: this.id,
          usage: this.usage,
          // بدون تكلفة من المحرّك نترك الحقل غير معرّف، لا نخترع 0
          turnCostUsd: !adapter.reportsCost || costUsd === undefined ? undefined : Math.max(0, costUsd - prevCost),
          ...(models?.length ? { models } : {}),
          ...(started !== null ? { durationMs: Math.max(0, Date.now() - started) } : {}),
        });
        this.log.info("انتهى الدور", { data: { isError, inputTokens: this.usage.inputTokens, outputTokens: this.usage.outputTokens, costUsd: this.usage.costUsd, saved: !!this.writer && !this.unsaved } });
        if (isError) {
          this.log.error("فشل دور المحرّك", { err: errorMessage, data: { errorCode } });
          this.publish({ type: "error", sessionId: this.id, message: errorMessage ?? "انتهى الدور بخطأ.", engineFailure: true, ...(errorCode ? { errorCode } : {}) });
        }
        this.setStatus("idle");
      },

      onError: (message) => {
        if (!active()) return;
        this.log.error("خطأ من المحوّل", { data: { message } });
        this.turnStartedAt = null;
        this.publish({ type: "error", sessionId: this.id, message, engineFailure: true });
        this.setStatus("error");
      },

      onEnded: () => {
        if (!active()) return;
        // نلغي المعلّق بدون تغيير الحالة: إذا طاح المحرّك بخطأ تبقى error، وإلا نرجع idle
        this.log.info("انتهى تشغيل المحرّك");
        this.turnStartedAt = null;
        this.cancelAll("انتهت الجلسة.");
        if (this.status !== "error") this.setStatus("idle");
      },

      onEngineSessionId: (id) => {
        if (!active() || id === this.engineSessionId) return;
        if (this.engineSessionId !== undefined) {
          this.interruptRevision++;
          if (this.waiters.size) {
            this.cancelAll("تغيّرت جلسة المحرّك.");
            this.setStatus(this.waitingStatus());
          }
        }
        this.engineSessionId = id;
        // المعرّف UUID من المحرّك وليس سراً؛ يفيد لمتابعة الاستئناف في السجل
        this.log.info("حُفظ معرّف جلسة المحرّك للاستئناف", { data: { engineSessionId: id } });
        this.saveMeta();
      },

      onModels: (models) => {
        if (active()) this.emit({ type: "models", engine: this.engine, models });
      },

      onEffortOptionsChanged: () => {
        if (!active()) return;
        const levels = this.adapter.effortOptions?.();
        if (levels && this.resetUnsupportedEffort(levels)) this.saveMeta();
        this.emitLive({ type: "session", session: this.info() });
      },

      onCommands: (commands) => {
        if (!active()) return;
        this.commandsCache = commands;
        this.emitLive({ type: "commands", sessionId: this.id, commands });
      },

      onResumeFailed: (reason) => {
        if (!active()) return;
        this.log.warn("تعذّر استئناف جلسة المحرّك؛ بدأت جلسة جديدة في نفس المجلد", { data: { reason: clip(reason, 200) } });
        this.engineSessionId = undefined;
        this.saveMeta();
        this.publish({ type: "notice", sessionId: this.id, text: RESUME_FAILED_NOTICE });
      },
    };
  }
}

/** مجلد مرفقات الجلسة داخل مجلد البيانات */
export const uploadsDirFor = (sessionId: string) => path.join(userDataDir(), "uploads", sessionId);

/**
 * المرفق اللي ما عاد موجوداً على القرص (مثلاً مرفقات قديمة كانت في %TEMP% ونظّفها النظام)
 * نعلّمه missing حتى تعرض الواجهة "المرفق غير متوفر" بدل ما توحي إنه موجود.
 */
function markMissingFiles(e: HistoryEvent): HistoryEvent {
  if (e.type !== "user-text" || !e.files?.length) return e;
  return { ...e, files: e.files.map((f) => (existsSync(f.path) ? f : { ...f, missing: true })) };
}

/** يجمع الاستخدام المحفوظ مع ما بلّغ عنه المحوّل في هذا التشغيل؛ التكلفة تبقى غير معرّفة إذا ما عندنا ولا قيمة */
function addUsage(base: UsageTotals, e: EngineUsage): UsageTotals {
  return {
    inputTokens: base.inputTokens + (e.inputTokens ?? 0),
    outputTokens: base.outputTokens + (e.outputTokens ?? 0),
    cacheReadTokens: base.cacheReadTokens + (e.cacheReadTokens ?? 0),
    cacheCreationTokens: base.cacheCreationTokens + (e.cacheCreationTokens ?? 0),
    costUsd: base.costUsd === undefined && e.costUsd === undefined ? undefined : (base.costUsd ?? 0) + (e.costUsd ?? 0),
  };
}

/** نتجاهل الحقول غير المعرّفة حتى ما تمسح القيم السابقة عند الدمج */
function definedOnly<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
