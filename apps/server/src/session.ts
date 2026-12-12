import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import {
  ASK_TOOL,
  DEFAULT_MODEL,
  EDIT_TOOLS,
  ENGINES,
  MAX_PLAN_CHARS,
  MAX_QUEUE,
  MAX_QUEUED_CHARS,
  PLAN_READ_ONLY,
  emptyUsage,
  isApprovalMode,
  isReasoningEffort,
  isReadOnlyCommand,
  type ApprovalMode,
  type AutoApprovalRequest,
  type AskQuestion,
  type Attachment,
  type CheckRun,
  type ReviewScope,
  type ChangedFile,
  type Engine,
  type EngineCommand,
  type HistoryEvent,
  type InstallInfo,
  type PlanLimit,
  type ReasoningEffort,
  type PendingPlan,
  type QueuedPrompt,
  type QueuedFile,
  engineCaps,
  isKnownEngine,
  type ServerEvent,
  type SessionInfo,
  type WorkspaceOp,
  type SessionStatus,
  type UsageTotals,
  type WorkspaceInfo,
} from "@kecode/shared";
import { isScratchPath } from "./datadir.js";
import { buildEdit, buildEditFromProposals } from "./edit.js";
import { detectInstall, INSTALL_TIMEOUT_MS, runProcess, type RunningProc } from "./install.js";
import { buildDiff, changesFromHistory, changesFromWorkspace, reviewPrompt, runReview, ReviewCancelled } from "./review.js";
import { CHECK_ARG, ChecksError, parseCheck, readChecks, suggestChecks, turnChangedFiles } from "./checks.js";
import { createAdapter } from "./engines/index.js";
import { PLAN_TOOLS } from "./engines/planning.js";
import { isClaudeDelegationTool, SUBAGENT_POLICY_DENIED } from "./engines/subagent-policy.js";
import { clip, engineSource, scope, type ScopedLogger } from "./log.js";
import { checkAnswerAttachments, checkAnswers, parseQuestions } from "./questions.js";
import { SessionFiles, UNDO_RUNNING_MESSAGE, undoRunning, type UndoPreview } from "./sessionFiles.js";
import type { SessionMeta, SessionStore, SessionWriter, TurnRecord } from "./store.js";
import { PrError, cleanPrText, openPr, prTarget, suggestBody, suggestTitle, type GhRunner, type PrTarget } from "./pr.js";
import { discardWorktree, mergeWorktree, removeMergedWorktree, unmergedCount, workspaceChanges, worktreeMissing, type MergeReviewReply } from "./workspace.js";
import type { ApprovalDecision, CloseOptions, EngineAdapter, EngineHost, EngineUsage, ProjectLaunch, SavedAttachment } from "./engines/types.js";
import { cleanConfigDir, trustRoot } from "./projectTrust.js";
import { buildHandoff, EXECUTE_PLAN_PREFIX } from "./handoff.js";
import { memoryPrompt, memoryScope, readMemory, saveSummary, summarizeHistory } from "./projectMemory.js";
import { canAutoApprove } from "./approvalScope.js";
import { settleReaps } from "./procs.js";
import {
  markEngineFailure,
  isEngineFailure,
  isShell,
  WORKSPACE_MISSING_MESSAGE,
  WORKSPACE_ENDED_MESSAGE,
  WORKSPACE_GONE_MESSAGE,
  DELETE_FAILED_MESSAGE,
  targetFile,
  withTimeout,
  INTERRUPTED_NOTICE,
  RESUME_FAILED_NOTICE,
  TRUST_CHANGED_RUNNING_NOTICE,
  TRUST_CHANGED_IDLE_NOTICE,
  ENGINE_RESTARTED_NOTICE,
  forEngine,
  normalizeModel,
  uploadsDirFor,
  saveAttachments,
  markMissingFiles,
  addUsage,
  definedOnly,
} from "./sessionSupport.js";

export {
  markEngineFailure,
  isEngineFailure,
  WORKSPACE_MISSING_MESSAGE,
  WORKSPACE_GONE_MESSAGE,
  INTERRUPTED_NOTICE,
  RESUME_FAILED_NOTICE,
  TRUST_CHANGED_RUNNING_NOTICE,
  TRUST_CHANGED_IDLE_NOTICE,
  ENGINE_RESTARTED_NOTICE,
  normalizeModel,
  uploadsDirFor,
} from "./sessionSupport.js";

type Emit = (event: ServerEvent) => void;
type EngineState = NonNullable<SessionMeta["otherEngines"]>[Engine];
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
  /** جواب فيه مرفقات يُحفظ الحين: يمنع جواباً ثانياً على نفس السؤال */
  saving?: boolean;
  signal: AbortSignal;
  auto?: AutoApprovalRequest;
}

/** رسالة انتظار محفوظة سليمة (الملف ممكن ينعدّل يدوياً) */
const isQueuedPrompt = (x: unknown): x is QueuedPrompt => {
  const q = x as QueuedPrompt;
  return !!q && typeof q.id === "string" && typeof q.text === "string" && !!q.text.trim() && typeof q.createdAt === "number" && (q.model === undefined || typeof q.model === "string")
    && (q.files === undefined || (Array.isArray(q.files) && q.files.every(isQueuedFile)));
};
const isQueuedFile = (x: unknown): x is QueuedFile => {
  const f = x as QueuedFile;
  return !!f && typeof f.name === "string" && typeof f.mime === "string" && typeof f.path === "string";
};

export interface SessionOptions {
  /** نقل سياق المحادثة لما يتبدّل المحرّك (الإعداد العام)؛ بدونه = مفعّل */
  handoffEnabled?: () => boolean;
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

/**
 * جلسة عامة لأي محرّك: تملك المحوّل وتدير الحالة والموافقات المعلّقة،
 * وتحتفظ بالمنطق المشترك (حماية المسارات، بناء الـ diff، حفظ المرفقات، حساب التكلفة، الحفظ على القرص).
 */
export type { UndoPreview };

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
  /** نقل سياق ينتظر أول رسالة للمحرّك الجديد: until = عدد أحداث السجل لحظة التبديل، since = بداية الفرق (رجوع لمحرّك سابق) */
  private handoffPending: { from: Engine; to: Engine; until: number; since?: number } | null = null;
  /** آخر نقل انرسل وما خلص بعده دور: لو فشل استئناف المحرّك نرجع ننقل السياق كامل */
  private handoffSent: { from: Engine; to: Engine; until: number; since?: number } | null = null;
  /** فشل الاستئناف بعد ما انرسل سطر «الفرق»: سطر النقل الكامل الجاي يعلّم إنه حلّ محله */
  private handoffReplacesSent = false;
  private handoffEnabledFn: () => boolean = () => true;
  /** جلسة بدون مخزن (اختبارات): أحداثها في الذاكرة عشان نقل السياق */
  private memEvents: HistoryEvent[] = [];
  /** معرّف استدعاء أمر shell عند المحرّك ← معرّف موافقته (حالة الخروج في command-exit) */
  private commandCalls = new Map<string, string>();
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
  /** لقطات الملفات: تغييرات أوامر shell والتراجع عنها، ونقاط الرجوع لكل رسالة */
  private readonly files: SessionFiles;
  /** عملية على النسخة (دمج أو حذف) شغّالة؛ تنبث للواجهة في SessionInfo حتى تقفل الإرسال والموافقات */
  private workspaceOp: WorkspaceOp | null = null;
  /** رسائل تنتظر دورها، وهل الانتظار موقوف، وهل فيه إرسال من القائمة شغّال */
  private queue: QueuedPrompt[] = [];
  private queuePaused = false;
  private draining = false;
  /** آخر تجهيز لـ«افتح طلب دمج»: التأكيد لازم يحمل معرّفه، والمستودع والفروع منه (مو من الواجهة) */
  private prDraft: { id: string; target: PrTarget } | null = null;
  /** آخر قائمة أوامر جابها المحرّك لهذي الجلسة */
  private commandsCache: EngineCommand[] = [];
  private readonly siblings: (self: Session) => Session[];
  /** الحذف بدأ وتوقف الوكيل لكن النسخة ما انحذفت: الجلسة مقفلة لين يتكرر الحذف */
  private deleteFailed = false;
  /** «تثبيت الحزم» شغّال (بضغطة المستخدم فقط) */
  private installProc: RunningProc | null = null;
  /** فحوص المشروع شغّالة: الأمر الحالي، وطلب إيقاف */
  private checksRun: { proc: RunningProc | null; current: string; index: number; total: number; stopped: boolean } | null = null;
  /** مراجعة بمحرّك ثاني شغّالة */
  private reviewRun: { engine: Engine; scope: ReviewScope; startedAt: number; abort: AbortController } | null = null;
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
    this.files = new SessionFiles({
      id: this.id,
      cwd,
      log: () => this.log,
      workspace: () => this.workspace,
      planning: () => this.planning,
      planLocked: () => this.planning || this.changingMode,
      unusable: () => this.unusable,
      workspaceOpBlock: () => this.workspaceOpBlock,
      turnActive: () => this.busy || !!this.inFlight || !!this.waiters.size,
      savedEvents: () => this.store?.readEvents(this.id) ?? [],
      publish: (event) => this.publish(event),
      track: (operation) => this.track(operation),
    });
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
    if (options.handoffEnabled) this.handoffEnabledFn = options.handoffEnabled;
    const hp = saved?.handoffPending;
    if (hp && hp.to === saved?.engine && isKnownEngine(hp.from) && typeof hp.until === "number" && (hp.since === undefined || typeof hp.since === "number")) this.handoffPending = hp;
    this.restored = !!saved?.restored;
    this.model = saved ? saved.model : normalizeModel(options.model);
    const effort = saved ? saved.effort : options.effort;
    if (adapter.setEffort && (effort === null || isReasoningEffort(effort))) this.effort = effort;
    const mode = saved ? saved.approvalMode : options.approvalMode;
    if (isApprovalMode(mode)) this.approvalMode = mode;
    this.planning = (saved ? saved.planMode : options.planMode) === true;
    if (this.planning && !adapter.setPlanMode) throw new Error("المحرّك ما يدعم التخطيط الآمن.");
    if (Array.isArray(saved?.queue)) this.queue = saved.queue.filter(isQueuedPrompt).slice(0, MAX_QUEUE);
    // بعد إعادة تشغيل الخادم ما نرسل تلقائياً: المستخدم يشوف القائمة ويضغط «كمّل»
    this.queuePaused = this.queue.length > 0;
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
      memory: () => (this.adapter === adapter ? this.memoryText() : ""),
      handoff: () => (this.adapter === adapter ? this.takeHandoff() : ""),
    }, this.engineHost(adapter));
  }

  /** أحداث السجل كلها بالترتيب (من القرص، أو من الذاكرة لجلسة بدون مخزن) */
  private allEvents(): HistoryEvent[] {
    return this.store ? this.store.readEvents(this.id) : [...this.memEvents];
  }

  /**
   * نص نقل السياق للمحرّك الجديد، مرة وحدة: المحوّل يناديها وهو يبني أول رسالة (بعد ما يعرف هل انستأنفت جلسته).
   * ينكتب سطر handoff في السجل بالنص نفسه اللي انرسل. "" = ما فيه نقل (معطّل، أو ما فيه شي ينتقل)
   */
  private takeHandoff(): string {
    const p = this.handoffPending;
    if (!p) return "";
    this.handoffPending = null;
    const replaces = this.handoffReplacesSent;
    this.handoffReplacesSent = false;
    this.saveMeta();
    if (!this.handoffEnabledFn()) return "";
    let events: HistoryEvent[];
    try {
      events = this.allEvents().slice(p.since ?? 0, p.until);
    } catch (err) {
      this.log.warn("تعذّرت قراءة السجل لنقل السياق؛ المحرّك يبدأ بدونه", { err });
      return "";
    }
    const h = buildHandoff({ events, pendingPlan: this.pendingPlan?.text }, { from: p.from, to: p.to, since: p.since !== undefined });
    if (!h) return "";
    this.handoffSent = p;
    this.log.info("انتقل سياق المحادثة للمحرّك الجديد", { data: { from: p.from, to: p.to, messages: h.messages, chars: h.chars, since: p.since !== undefined } });
    this.publish({ type: "handoff", sessionId: this.id, from: p.from, to: p.to, messages: h.messages, chars: h.chars, text: h.text, ...(p.since !== undefined ? { since: true as const } : {}), ...(replaces ? { replaces: true as const } : {}) });
    return h.text;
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
      // leftAt: مكان المحادثة لما ترك المحرّك؛ لو رجعنا له وانستأنفت جلسته ننقل له اللي صار بعده بس
      const leftAt = this.allEvents().length;
      this.otherEngines[outgoing] = { engineSessionId: this.engineSessionId, model: this.model, effort: this.effort, leftAt };
      delete this.otherEngines[engine];
      const back = next.engineSessionId && typeof next.leftAt === "number" && next.leftAt <= leftAt ? next.leftAt : undefined;
      // تبديل ثاني قبل أي رسالة: النقل يبقى من المحرّك اللي اشتغل فعلاً
      const from = this.handoffPending && this.handoffPending.since === undefined ? this.handoffPending.from : outgoing;
      this.handoffPending = from === engine ? null : { from, to: engine, until: leftAt, ...(back !== undefined && from === outgoing ? { since: back } : {}) };
      this.handoffSent = null;
      this.currentEngine = engine;
      this.adapter = adapter;
      this.engineLog = engineLog;
      this.log = scope("session", { sessionId: this.id, engine });
      this.projectLaunchFn = project.projectLaunch;
      this.projectTrustedFn = project.projectTrusted;
      this.projectNotices.clear();
      this.commandsCache = [];
      this.files.clearShellRuns();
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
      const handoff = !!this.handoffPending && this.handoffEnabledFn();
      this.publish({ type: "notice", sessionId: this.id, text: next.engineSessionId
        ? handoff
          ? `تم تبديل المحرّك إلى ${label}. سيستأنف سياقه السابق، وينتقل له اللي صار بعده مع أول رسالة.`
          : `تم تبديل المحرّك إلى ${label}. سيستأنف المحرّك سياقه السابق مع بقاء سجل المحادثة.`
        : handoff
          ? `تم تبديل المحرّك إلى ${label}. ينتقل له سياق المحادثة مع أول رسالة.`
          : `تم تبديل المحرّك إلى ${label}. سجل المحادثة محفوظ، وسيبدأ المحرّك بسياقه الخاص.` });
    } catch (err) {
      if (this.adapter !== adapter) {
        try { await adapter.close(); } catch (closeError) { engineLog.warn("تعذّر إغلاق المحرّك", { err: closeError }); }
      }
      throw markEngineFailure(err);
    } finally {
      this.switchingEngine = false;
      this.emitLive({ type: "session", session: this.info() });
      this.drainQueue();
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

  /**
   * وكيل ACP مضاف تعدّل أمره أو انحذف من الإعدادات: العملية الشغّالة (لو فيه) لسا بالأمر القديم،
   * فنكتب سطراً بزر إعادة التشغيل بدل ما نقطع دوراً شغّالاً. الرسالة الجاية بعد إعادة التشغيل تستخدم التعريف الجديد.
   */
  agentChanged(removed: boolean) {
    if (this.closed || this.unusable || !this.adapter.engineRunning?.()) return;
    const text = removed
      ? "انحذف هذا الوكيل من إدارة المحرّكات، والعملية الشغّالة لسا بأمره القديم. أعد التشغيل لإيقافها."
      : "تغيّر أمر تشغيل هذا الوكيل، والعملية الشغّالة لسا بالأمر القديم. أعد التشغيل لتطبيق الجديد.";
    this.publish({ type: "notice", sessionId: this.id, text, action: "restart-engine" });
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
    this.drainQueue();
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
      ...(this.checksRun ? { checks: { current: this.checksRun.current, index: this.checksRun.index, total: this.checksRun.total } } : {}),
      ...(this.reviewRun ? { review: { engine: this.reviewRun.engine, scope: this.reviewRun.scope, startedAt: this.reviewRun.startedAt } } : {}),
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
      ...(this.queue.length ? { queue: this.queue, ...(this.queuePaused ? { queuePaused: true } : {}) } : {}),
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
    if (undoRunning(this.cwd)) return UNDO_RUNNING_MESSAGE;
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
      ...(this.handoffPending ? { handoffPending: this.handoffPending } : {}),
      ...(this.model ? { model: this.model } : {}),
      ...(this.effort !== undefined ? { effort: this.effort } : {}),
      status: this.status,
      workspace: (({ missing: _m, ...ws }) => ws)(this.workspace),
      ...(this.restored ? { restored: true } : {}),
      ...(this.approvalMode !== "ask" ? { approvalMode: this.approvalMode, approvalModeSelected: true as const } : {}),
      ...(this.planning ? { planMode: true, pendingPlan: this.pendingPlan } : {}),
      ...(this.queue.length ? { queue: this.queue, ...(this.queuePaused ? { queuePaused: true } : {}) } : {}),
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
    if (!this.store && !this.closed) this.memEvents.push(event);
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

  /**
   * «وجّه الحين»: الرسالة تدخل الدور الشغّال (caps.steer). تنكتب في السجل لحظة ما يأكّد المحرّك استلامها، بعلامة steered.
   * المحرّك رفضها أو الدور خلص أو ضغط المستخدم إيقاف قبل ما توصل: ترجع أول قائمة الانتظار بمرفقاتها (ما تضيع ولا تتكرر).
   * الجلسة مو شغّالة: إرسال عادي. ما تلغي موافقة معلّقة، ومسموحة في وضع التخطيط (بنفس قيود رسائله)
   */
  async steer(text: string, attachments: Attachment[] = []): Promise<"steered" | "queued" | "sent"> {
    if (!this.busy && !this.inFlight) {
      // الدور خلص قبل ما يوصل الطلب: تنرسل على طول، ولو فيه انتظار تروح أوله (تحت) وتنرسل قبله
      if (!this.queue.length) return this.send(text, attachments).then(() => "sent" as const);
    }
    if (this.planning && /^\s*[!/]/.test(text)) throw new Error(PLAN_READ_ONLY);
    if (!text.trim() && !attachments.length) throw new Error("الرسالة فاضية.");
    if (text.length > MAX_QUEUED_CHARS) throw new Error("الرسالة أطول من الحد.");
    const blocked = this.unusable ?? this.workspaceOpBlock ?? this.adapter.rejectInput?.(text, attachments.length) ?? null;
    if (blocked) throw new Error(blocked);
    const revision = this.interruptRevision;
    const result = await this.track(async (): Promise<"steered" | "queued"> => {
      const saved = await saveAttachments(this.uploadsDir, attachments, () => this.planning && this.engine === "codex");
      if (this.closed) throw new Error("انتهت الجلسة.");
      const steer = this.adapter.steer;
      let delivered = false;
      if (steer && engineCaps(this.engine).steer && this.busy && !this.restarting && revision === this.interruptRevision) {
        try {
          delivered = await steer.call(this.adapter, text, saved);
        } catch (err) {
          this.log.warn("تعذّر توجيه الدور؛ الرسالة ترجع للانتظار", { err });
        }
      }
      if (this.closed) throw new Error("انتهت الجلسة.");
      if (delivered) {
        this.log.info("وُجّهت رسالة للدور الشغّال", { data: { chars: text.length, attachments: saved.length } });
        this.log.content("نص رسالة التوجيه", text);
        const files = saved.map(({ name, path }) => ({ name, path }));
        this.publish({ type: "user-text", sessionId: this.id, text, ...(files.length ? { files } : {}), steered: true });
        return "steered";
      }
      this.requeue(text, saved, revision !== this.interruptRevision);
      return "queued";
    });
    this.drainQueue();
    return result;
  }

  /** رسالة توجيه ما وصلت: أول القائمة (كانت تبي تنرسل قبل اللي ينتظرون). بعد إيقاف القائمة توقف مثل الإيقاف العادي */
  private requeue(text: string, saved: SavedAttachment[], stopped: boolean) {
    const item: QueuedPrompt = { id: randomUUID(), text: text.trim() || "شوف الملفات المرفقة.", createdAt: Date.now() };
    if (saved.length) item.files = saved.map(({ name, mime, path }) => ({ name, mime, path }));
    this.queue.unshift(item);
    if (stopped) this.queuePaused = true;
    this.log.info("رسالة التوجيه رجعت لقائمة الانتظار", { data: { chars: item.text.length, queued: this.queue.length, stopped } });
    this.queueChanged();
  }

  private async submit(text: string, attachments: Attachment[], execute = false, preSaved?: SavedAttachment[]) {
    // المحرّك نفسه ما يقدر يشتغل (مثل Claude بدون مفتاح API): نرفض قبل ما تنكتب الرسالة في السجل
    const localBlock =
      this.unusable ?? (execute ? null : this.workspaceOpBlock) ?? (this.restarting ? "جاري إعادة تشغيل Claude؛ ثواني وترسل." : null);
    const engineBlock = localBlock == null ? this.adapter.blocked?.() : null;
    const blocked = localBlock ?? engineBlock ?? this.adapter.rejectInput?.(text, preSaved?.length ?? attachments.length) ?? null;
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
    this.log.info("رسالة من المستخدم", { data: { chars: text.length, attachments: preSaved?.length ?? attachments.length } });
    this.log.content("نص رسالة المستخدم", text);
    const saved = preSaved ?? await saveAttachments(this.uploadsDir, attachments, () => this.planning && this.engine === "codex");
    // نقطة رجوع لملفات المجلد قبل ما يبدأ دور هذي الرسالة (زر «رجّع الملفات» في الواجهة)
    const checkpoint = await this.files.takeCheckpoint();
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
    this.drainQueue();
  }

  async executePlan(id: unknown) {
    const plan = this.requirePlan(id);
    if (!this.adapter.setPlanMode) throw new Error("المحرّك ما يدعم تنفيذ الخطة.");
    this.changingMode = true;
    try {
      await this.adapter.setPlanMode(false);
      await this.submit(`${EXECUTE_PLAN_PREFIX}\n\n${plan.text}`, [], true);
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
    if (confirmFiles === undefined) this.autoSummary();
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
    if (w.callId && isShell(w.tool) && !isReadOnlyCommand(String(w.input.command ?? ""))) await this.files.snapshotBefore(id, w.callId, String(w.input.command ?? ""));
    if (this.closed || w.signal.aborted || interruptRevision !== this.interruptRevision || this.changingMode || (this.planning && !PLAN_TOOLS.includes(w.tool))) {
      if (w.callId) this.files.dropShellRun(w.callId);
      w.resolve({ approved: false, reason: PLAN_READ_ONLY });
      if (!this.closed) this.publish({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true });
      return;
    }
    if (w.callId && isShell(w.tool)) this.commandCalls.set(w.callId, id);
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
    this.afterDecision(id, false, undefined, false, note || undefined);
  }

  /**
   * جواب المستخدم على AskUserQuestion: يرجع للمحرّك كمدخلات الأداة نفسها مع answers
   * (صيغة SDK: updatedInput.answers = نص السؤال ← الجواب). جواب ناقص يرمي ويبقى السؤال معلّقاً.
   */
  answer(id: string, answers: unknown, attachments?: unknown): void | Promise<void> {
    const w = this.waiters.get(id);
    if (!w?.questions) return;
    const clean = checkAnswers(w.questions, answers);
    const files = checkAnswerAttachments(w.questions, attachments);
    if (w.saving) throw new Error("جاري حفظ مرفقات الجواب.");
    if (!files.length) return this.finishAnswer(id, w, clean);
    w.saving = true;
    return (async () => {
      let text = clean;
      try {
        // المرفقات للقراءة بس، فمسموحة في وضع التخطيط؛ ما نحتاج نص الملف مضمّناً (planText = false)
        const saved = await saveAttachments(this.uploadsDir, files.map((f) => f.attachment), () => false);
        text = { ...clean };
        files.forEach((f, i) => {
          text[f.question] += `
[مرفق: ${f.attachment.name} — ${saved[i].path}]`;
        });
      } finally {
        w.saving = false;
      }
      // انلغى السؤال أو انقفلت الجلسة وإحنا نحفظ: ما فيه شي نرجّعه للمحرّك
      if (this.closed || this.waiters.get(id) !== w) return;
      this.finishAnswer(id, w, text, files.map((f) => ({ name: f.attachment.name, size: f.size })));
    })();
  }

  private finishAnswer(id: string, w: Waiter, answers: Record<string, string>, files?: { name: string; size: number }[]) {
    this.waiters.delete(id);
    w.resolve({ approved: true, input: { ...w.input, answers } });
    // الجواب نفسه ما يُكتب في السجل (ممكن يكون نصاً حراً من المستخدم)، ولا محتوى المرفقات: أسماء الملفات وأحجامها بس
    this.logDecision(w, "answered", files);
    this.afterDecision(id, true, answers);
  }

  private logDecision(w: Pick<Waiter, "tool" | "file">, decision: "approved" | "auto-approved" | "rejected" | "cancelled" | "answered", files?: { name: string; size: number }[]) {
    this.log.info("قرار الموافقة", { data: { tool: w.tool, file: w.file, decision, ...(files?.length ? { files: files.map((f) => `${f.name} (${f.size} B)`).join(", ") } : {}) } });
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
    // الإيقاف ما يمسح القائمة، بس يوقفها: المستخدم يقرر يكمّل أو يمسح
    if (this.queue.length && !this.queuePaused) {
      this.queuePaused = true;
      this.queueChanged();
    }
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
    this.stopChecks();
    this.reviewRun?.abort.abort();
    const closing = this.adapter.close(opts);
    this.cancelAll("انتهت الجلسة.");
    // الوعد ينتهي لما تخرج عملية المحرّك أو تنقتل (والطرفيات)؛ فشله ما يفشل الإغلاق
    // بعده ننتظر تنظيف أي أبناء يتامى للمحرّك (ويندوز): لو بقوا يمسكون مجلد النسخة يفشل حذفها بـ EBUSY
    const engine = Promise.resolve(closing).catch((err) => this.log.warn("تعذّر إغلاق المحرّك بشكل نظيف", { err })).then(() => settleReaps());
    return Promise.all([engine, this.releaseWorkspace()]).then(() => {});
  }

  private afterDecision(id: string, approved: boolean, answers?: Record<string, string>, auto = false, reason?: string) {
    this.publish({ type: "approval-resolved", sessionId: this.id, id, approved, ...(answers ? { answers } : {}), ...(auto ? { auto: true as const } : {}), ...(reason ? { reason: clip(reason, 2000) } : {}) });
    this.setStatus(this.waitingStatus());
  }

  // ---------------------------------------------------------------- لقطات أوامر shell

  /** مكان المستودع (يُحسب مرة لكل جلسة) */
  // ---------------------------------------------------------------- لقطات الملفات (sessionFiles.ts)

  /** يجهّز تأكيد «تراجع» للواجهة بدون ما يغيّر شي */
  undoPreview(id: string): Promise<UndoPreview> {
    return this.files.undoPreview(id);
  }

  /** «تراجع» عن تغييرات أمر shell (التفاصيل في SessionFiles.undoShell) */
  undoShell(id: string, acknowledged: string[] = []): Promise<UndoPreview | null> {
    return this.files.undoShell(id, acknowledged);
  }

  /** يجهّز تأكيد «رجّع الملفات» بدون ما يغيّر شي */
  rewindPreview(id: string): Promise<string[]> {
    return this.files.rewindPreview(id);
  }

  /** يرجّع ملفات مجلد الجلسة لحالتها لحظة إرسال الرسالة (التفاصيل في SessionFiles.rewindFiles) */
  rewindFiles(id: string, acknowledged: string[]): Promise<string[] | null> {
    return this.files.rewindFiles(id, acknowledged);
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

  // ---------------------------------------------------------------- فحوص المشروع

  /** إعداد فحوص مشروع الجلسة: المحفوظ، أو المقترح من ملفات المشروع لو ما فيه إعداد */
  checksConfig(): { commands: string[]; auto: boolean; configured: boolean; suggested: string[] } {
    const saved = readChecks(this.memory.scope);
    return { commands: saved?.commands ?? [], auto: saved?.auto ?? false, configured: !!saved, suggested: suggestChecks(this.cwd) };
  }

  /**
   * «شغّل الفحوص»: أوامر المشروع بالترتيب في مجلد الجلسة، كل أمر بدون shell وبمهلة. النتيجة بطاقة في السجل
   * (نجاح/فشل كل أمر وآخر جزء من مخرجاته). ما فيه إعداد = الأوامر المقترحة اللي يشوفها المستخدم جنب الزر.
   * auto = بعد دور غيّر ملفات والمستخدم مفعّل التشغيل التلقائي.
   */
  async runChecks(opts: { auto?: boolean } = {}): Promise<void> {
    if (this.checksRun) throw new Error("الفحوص شغّالة الحين.");
    if (this.workspace.scratch) throw new Error("الفحوص للمشاريع، مو للمحادثات السريعة.");
    if (this.planning || this.changingMode) throw new Error(PLAN_READ_ONLY);
    if (this.busy) throw new Error("الجلسة تعمل الحين. انتظر نهاية الدور أو أوقفه، وبعدها شغّل الفحوص.");
    if (this.workspaceOp) throw new Error("فيه عملية على النسخة شغّالة؛ انتظر تخلص.");
    if (this.installProc) throw new Error("تثبيت الحزم شغّال الحين؛ انتظره أو أوقفه.");
    const blocked = this.unusable;
    if (blocked) throw new Error(blocked);
    const config = this.checksConfig();
    const commands = config.configured ? config.commands : config.suggested;
    if (!commands.length) throw new Error("ما فيه أوامر فحص لهذا المشروع. أضفها من «إعداد الفحوص» (مثل pnpm test).");
    let argvs: string[][];
    try {
      argvs = commands.map(parseCheck);
    } catch (err) {
      if (err instanceof ChecksError) throw new Error(err.message);
      throw err;
    }
    const started = Date.now();
    const run = { proc: null as RunningProc | null, current: commands[0]!, index: 0, total: commands.length, stopped: false };
    this.checksRun = run;
    this.log.info(opts.auto ? "بدأت الفحوص تلقائياً بعد الدور" : "بدأت الفحوص بطلب المستخدم", { data: { commands: commands.length } });
    this.emitLive({ type: "session", session: this.info() });
    const results: CheckRun[] = [];
    try {
      for (const [i, argv] of argvs.entries()) {
        const command = commands[i]!;
        if (run.stopped || this.closed) {
          results.push({ command, ok: false, output: "", message: "ما انشغّل: أُوقفت الفحوص." });
          continue;
        }
        Object.assign(run, { current: command, index: i });
        this.emitLive({ type: "session", session: this.info() });
        const proc = runProcess(argv[0]!, argv.slice(1), this.cwd, INSTALL_TIMEOUT_MS, CHECK_ARG);
        run.proc = proc;
        const r = await proc.done;
        run.proc = null;
        const ok = r.kind === "done" && r.code === 0;
        const message =
          ok ? undefined
          : r.kind === "timeout" ? "تجاوز المهلة (10 دقائق) فأوقفته."
          : r.kind === "stopped" ? "أُوقف."
          : r.kind === "done" ? undefined
          : (r.message ?? "تعذّر التشغيل.");
        results.push({ command, ok, ...(r.code !== undefined && r.kind === "done" ? { code: r.code } : {}), output: r.output, ...(message ? { message } : {}) });
      }
    } finally {
      this.checksRun = null;
    }
    const ok = results.every((r) => r.ok);
    this.log[ok ? "info" : "warn"]("انتهت الفحوص", { data: { ok, failed: results.filter((r) => !r.ok).length, ms: Date.now() - started } });
    if (this.closed) return;
    this.publish({ type: "checks-result", sessionId: this.id, id: randomUUID(), ok, results, ...(opts.auto ? { auto: true as const } : {}), durationMs: Date.now() - started });
    this.emitLive({ type: "session", session: this.info() });
  }

  // ---------------------------------------------------------------- مراجعة بمحرّك ثاني

  /**
   * «راجع بمحرّك ثاني»: محرّك غير محرّك الجلسة يقرأ تغييراتها (آخر دور أو كل الجلسة) بوضع قراءة فقط ويكتب ملاحظاته.
   * adapter = محوّل جديد للمحرّك المراجِع (الخادم يبنيه بعد ما يتأكد إنه جاهز). النتيجة بطاقة review-result في السجل.
   */
  async review(engine: Engine, adapter: EngineAdapter, range: unknown, lang: unknown = "ar"): Promise<void> {
    if (range !== "turn" && range !== "session") throw new Error("نطاق المراجعة غير معروف.");
    if (engine === this.engine) throw new Error("المراجعة تكون بمحرّك غير محرّك الجلسة.");
    if (this.reviewRun) throw new Error("فيه مراجعة شغّالة الحين.");
    if (this.busy) throw new Error("الجلسة تعمل الحين. انتظر نهاية الدور، وبعدها راجع التغييرات.");
    const blocked = this.unusable;
    if (blocked) throw new Error(blocked);
    const events = this.store?.readEvents(this.id) ?? [];
    const files =
      range === "session" && this.hasActiveWorktree ? changesFromWorkspace((await workspaceChanges(this.workspace, this.cwd)).files)
      : changesFromHistory(events, range);
    if (!files.length) throw new Error(range === "turn" ? "ما لقيت تغييرات في آخر دور تنراجع." : "ما فيه تغييرات في الجلسة تنراجع.");
    const { diff, omitted } = buildDiff(files);
    const goal = [...events].reverse().find((e): e is Extract<HistoryEvent, { type: "user-text" }> => e.type === "user-text")?.text;
    const author = ENGINES.find((e) => e.id === this.engine)?.label ?? this.engine;
    const prompt = reviewPrompt({ diff, omitted, scope: range, ...(goal ? { goal: goal.slice(0, 2000) } : {}), author, lang: lang === "en" ? "en" : "ar" });
    const run = { engine, scope: range as ReviewScope, startedAt: Date.now(), abort: new AbortController() };
    this.reviewRun = run;
    const log = scope(engineSource(engine), { sessionId: this.id, engine });
    this.log.info("بدأت مراجعة بمحرّك ثاني", { data: { engine, scope: range, files: files.length, diffChars: diff.length, omitted: omitted.length } });
    this.emitLive({ type: "session", session: this.info() });
    let text = "";
    let error: string | undefined;
    let cancelled = false;
    try {
      text = await runReview(adapter, { cwd: this.cwd, uploadsDir: this.uploadsDir, prompt, log, signal: run.abort.signal });
      if (!text) error = "المراجِع ما رجّع رد.";
    } catch (err) {
      cancelled = err instanceof ReviewCancelled;
      error = (err as Error).message;
    } finally {
      this.reviewRun = null;
    }
    this.log[error ? "warn" : "info"]("انتهت المراجعة", { data: { engine, ok: !error, cancelled, chars: text.length, ms: Date.now() - run.startedAt } });
    if (this.closed) return;
    this.publish({
      type: "review-result", sessionId: this.id, id: randomUUID(), engine, scope: run.scope, ok: !error, text, files: files.length,
      ...(error ? { error } : {}), ...(cancelled ? { cancelled: true as const } : {}), durationMs: Date.now() - run.startedAt,
    });
    this.emitLive({ type: "session", session: this.info() });
  }

  /** يلغي المراجعة الشغّالة (المحرّك المراجِع ينقفل) */
  cancelReview() {
    this.reviewRun?.abort.abort();
  }

  /** يوقف الفحوص: الأمر الحالي (وأبناءه) والباقي ما ينشغّل */
  stopChecks() {
    if (!this.checksRun) return;
    this.checksRun.stopped = true;
    this.checksRun.proc?.stop();
  }

  /** بعد دور ناجح: لو المستخدم مفعّل التشغيل التلقائي والدور غيّر ملفات، نشغّل الفحوص */
  private autoChecks() {
    if (this.workspace.scratch || this.planning || !this.store) return;
    const saved = readChecks(this.memory.scope);
    if (!saved?.auto || !saved.commands.length) return;
    if (!turnChangedFiles(this.store.readEvents(this.id))) return;
    this.runChecks({ auto: true }).catch((err) => this.log.warn("تعذّر تشغيل الفحوص التلقائية", { err }));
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
    if (!op) this.drainQueue();
  }

  // ---------------------------------------------------------------- قائمة الانتظار

  private queueChanged() {
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
  }

  private queuedText(text: unknown): string {
    const t = String(text ?? "").trim();
    if (!t) throw new Error("الرسالة فاضية.");
    if (t.length > MAX_QUEUED_CHARS) throw new Error("الرسالة أطول من الحد.");
    if (this.planning && /^\s*[!/]/.test(t)) throw new Error(PLAN_READ_ONLY);
    return t;
  }

  /** يضيف رسالة لآخر القائمة؛ لو الجلسة فاضية تنرسل على طول */
  queueAdd(text: unknown, model?: unknown) {
    if (this.queue.length >= MAX_QUEUE) throw new Error(`أقصى عدد ${MAX_QUEUE} رسالة في الانتظار.`);
    const item: QueuedPrompt = { id: randomUUID(), text: this.queuedText(text), createdAt: Date.now() };
    const m = normalizeModel(model);
    if (m) item.model = m;
    this.queue.push(item);
    this.log.info("أُضيفت رسالة لقائمة الانتظار", { data: { chars: item.text.length, queued: this.queue.length } });
    this.queueChanged();
    this.drainQueue();
  }

  queueUpdate(id: unknown, patch: { text?: unknown; model?: unknown }) {
    const item = this.queue.find((q) => q.id === id);
    if (!item) throw new Error("الرسالة ما عادت في الانتظار (يمكن انرسلت).");
    if (patch.text !== undefined) item.text = this.queuedText(patch.text);
    if (patch.model !== undefined) {
      const m = normalizeModel(patch.model);
      if (m) item.model = m;
      else delete item.model;
    }
    this.queueChanged();
  }

  queueRemove(id: unknown) {
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => q.id !== id);
    if (this.queue.length !== before) {
      if (!this.queue.length) this.queuePaused = false;
      this.queueChanged();
    }
  }

  queueClear() {
    if (!this.queue.length && !this.queuePaused) return;
    this.log.info("مسح المستخدم قائمة الانتظار", { data: { queued: this.queue.length } });
    this.queue = [];
    this.queuePaused = false;
    this.queueChanged();
  }

  queueResume() {
    if (!this.queuePaused) return;
    this.queuePaused = false;
    this.queueChanged();
    this.drainQueue();
  }

  /** سبب ما ننتظر عشانه قبل الرسالة الجاية (null = نقدر نرسل) */
  private get queueBlocked(): boolean {
    return this.closed || this.busy || this.inFlight > 0 || this.draining || !!this.workspaceOp || this.switchingEngine || this.changingMode || this.restarting || !!this.unusable || !!this.pendingPlan || this.status === "error";
  }

  /** يرسل أول رسالة في القائمة لو الجلسة جاهزة؛ فشل الإرسال يرجعها مكانها ويوقف القائمة */
  private drainQueue() {
    if (!this.queue.length || this.queuePaused || this.queueBlocked) return;
    const next = this.queue.shift()!;
    this.draining = true;
    this.queueChanged();
    this.log.info("انرسلت رسالة من قائمة الانتظار", { data: { chars: next.text.length, left: this.queue.length } });
    void (async () => {
      try {
        if (next.model && next.model !== this.model && this.adapter.setModel) this.setModel(next.model);
        if (next.files?.length) {
          // رسالة توجيه رجعت للانتظار: مرفقاتها محفوظة من قبل
          const files: SavedAttachment[] = next.files;
          if (this.planning && /^\s*[!/]/.test(next.text)) throw new Error(PLAN_READ_ONLY);
          await this.track(() => this.submit(next.text, [], false, files));
        } else await this.send(next.text);
      } catch (err) {
        this.log.warn("تعذّر إرسال رسالة من قائمة الانتظار", { err });
        if (!this.closed) {
          this.queue.unshift(next);
          this.queuePaused = true;
          this.publish({ type: "error", sessionId: this.id, message: `ما انرسلت الرسالة اللي في الانتظار، ووقّفنا القائمة: ${(err as Error).message}` });
        }
      } finally {
        this.draining = false;
        if (!this.closed) this.queueChanged();
      }
    })();
  }

  async merge(message: string, review?: MergeReviewReply): Promise<{ ok: boolean; message: string }> {
    this.guardWorkspaceOp();
    const others = this.sharers().length;
    if (others) throw new Error(`هذي النسخة يشتغل عليها ${others === 1 ? "جلسة ثانية" : `${others} جلسات ثانية`} (بعد /clear). احذف الجلسات الثانية أولاً، وبعدها ادمج.`);
    this.autoSummary();
    this.setWorkspaceOp("merging");
    try {
      // الطرفيات تنقفل قبل الـ commit: أمر شغّال فيها ممكن يعدّل ملفات النسخة وسط الحفظ والدمج
      // (فتح طرفية جديدة ممنوع وworkspaceOp = merging)
      await this.releaseWorkspace();
      const r = await mergeWorktree(this.workspace, message, review);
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

  /** «افتح طلب دمج»: يتأكد من gh والمستودع ويقترح عنواناً ووصفاً، بدون أي تغيير */
  async preparePr(gh: GhRunner) {
    this.guardWorkspaceOp();
    const target = await prTarget(this.workspace, gh);
    const branch = this.workspace.branch!;
    const { files } = await workspaceChanges(this.workspace, this.workspace.worktreePath!);
    const first = this.store?.readEvents(this.id).find((e): e is Extract<HistoryEvent, { type: "user-text" }> => e.type === "user-text")?.text;
    const draftId = randomUUID();
    this.prDraft = { id: draftId, target };
    this.log.info("جُهّز طلب دمج بانتظار تأكيد المستخدم", { data: { files: files.length, base: target.base } });
    return { draftId, ...target, branch, title: suggestTitle(first, branch), body: suggestBody(files), files: files.length };
  }

  /** يفتح الطلب بعد تأكيد المستخدم: commit لغير المحفوظ، push لفرع الجلسة، وgh pr create */
  async createPr(draftId: unknown, title: unknown, body: unknown, gh: GhRunner): Promise<{ url: string; existed: boolean }> {
    this.guardWorkspaceOp();
    const draft = this.prDraft;
    if (!draft || draft.id !== draftId) throw new PrError("انتهى هذا التأكيد؛ افتح نافذة طلب الدمج مرة ثانية.");
    const text = cleanPrText(title, body);
    // التجهيز يبقى صالحاً لو فشل الفتح (مثلاً الرفع)، فإعادة المحاولة من نفس النافذة تكفي
    this.setWorkspaceOp("opening-pr");
    try {
      const r = await openPr(this.workspace, draft.target, text, gh);
      this.log.info(r.existed ? "طلب الدمج مفتوح من قبل لفرع الجلسة" : "فُتح طلب دمج لفرع الجلسة", { data: { commits: r.commits, base: draft.target.base } });
      this.prDraft = null;
      this.workspace.pr = { url: r.url };
      this.saveMeta();
      this.publish({ type: "notice", sessionId: this.id, text: r.existed ? `طلب الدمج مفتوح من قبل لهذا الفرع: ${r.url}` : `فُتح طلب الدمج (PR): ${r.url}` });
      return { url: r.url, existed: r.existed };
    } catch (err) {
      this.log.warn("تعذّر فتح طلب الدمج", { err });
      throw err;
    } finally {
      this.setWorkspaceOp(null);
    }
  }

  /** ذاكرة المشروع: مفتاحها المجلد الأصلي (النسخ وجلسات /clear تشترك فيه)، والمحادثات السريعة لها ذاكرة وحدة */
  get memory(): { scope: string; dir: string | null } {
    const dir = this.workspace.scratch ? null : this.workspace.originalDir;
    return { scope: memoryScope(dir), dir };
  }

  /** نص الذاكرة لتعليمات المحرّك عند تشغيله؛ ملخص الجلسة نفسها ما ينضاف (عندها سياقها) */
  private memoryText(): string {
    try {
      const text = memoryPrompt(readMemory(this.memory.scope), { exclude: this.id });
      if (text) this.log.info("أُضيفت ذاكرة المشروع لتعليمات المحرّك", { data: { chars: text.length } });
      return text;
    } catch (err) {
      this.log.warn("تعذّر قراءة ذاكرة المشروع", { err });
      return "";
    }
  }

  /**
   * يحدّث ملخص الجلسة في ذاكرة المشروع من سجلها (بعد كل دور، وقبل الدمج والحذف، ومن زر «احفظ الملخص»).
   * force = المستخدم طلبه: يكتب حتى فوق ملخص عدّله بيده. يرجع المدخلات الجديدة لو تغيّرت
   */
  saveSummary(force = false) {
    if (!this.store) return null;
    const summary = summarizeHistory(this.store.readEvents(this.id), {
      engine: this.engine,
      ...(this.workspace.branch ? { branch: this.workspace.branch } : {}),
    });
    if (!summary) return null;
    const { scope, dir } = this.memory;
    const entries = saveSummary(scope, dir ?? "", this.id, summary, { force });
    if (entries) {
      this.log.info("تحدّث ملخص الجلسة في ذاكرة المشروع", { data: { chars: summary.length } });
      this.emitLive({ type: "memory", sessionId: this.id, scope, dir, entries });
    }
    return entries;
  }

  private autoSummary() {
    try {
      this.saveSummary();
    } catch (err) {
      this.log.warn("تعذّر حفظ ملخص الجلسة", { err });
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

      onToolDone: (callId, result) => {
        if (!active()) return;
        const commandId = this.commandCalls.get(callId);
        if (commandId) {
          this.commandCalls.delete(callId);
          this.publish({ type: "command-exit", sessionId: this.id, id: commandId,
            ...(typeof result?.exitCode === "number" ? { exitCode: result.exitCode } : {}), ...(result?.failed ? { failed: true } : {}) });
        }
        if (!this.files.hasShellRun(callId)) return;
        void this.files.snapshotAfter(callId);
      },

      onTurnDone: ({ usage, isError, errorMessage, errorCode, models, plan }) => {
        if (!active()) return;
        if (!isError) this.handoffSent = null;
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
        if (isError && this.queue.length) this.queuePaused = true;
        this.setStatus("idle");
        this.autoSummary();
        if (!isError) this.autoChecks();
        this.drainQueue();
      },

      onError: (message) => {
        if (!active()) return;
        this.log.error("خطأ من المحوّل", { data: { message } });
        this.turnStartedAt = null;
        this.publish({ type: "error", sessionId: this.id, message, engineFailure: true });
        if (this.queue.length) this.queuePaused = true;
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

      onNotice: (text) => {
        if (!active() || this.projectNotices.has(text)) return;
        this.projectNotices.add(text);
        this.publish({ type: "notice", sessionId: this.id, text });
      },

      onResumeFailed: (reason) => {
        if (!active()) return;
        this.log.warn("تعذّر استئناف جلسة المحرّك؛ بدأت جلسة جديدة في نفس المجلد", { data: { reason: clip(reason, 200) } });
        this.engineSessionId = undefined;
        this.saveMeta();
        this.publish({ type: "notice", sessionId: this.id, text: RESUME_FAILED_NOTICE });
        // كنا بننقل الفرق بس لأن الجلسة تُستأنف: فشل الاستئناف، فننقل السياق كامل لأول رسالة (أو لإعادة إرسالها)
        const armed = this.handoffPending ?? this.handoffSent;
        if (armed?.since !== undefined) {
          // سطر الفرق انرسل فعلاً للسجل (ما نقدر نسحبه) لكنه ما وصل: النقل الكامل يعلّم إنه حلّ محله
          if (!this.handoffPending) this.handoffReplacesSent = true;
          this.handoffPending = { from: armed.from, to: armed.to, until: armed.until };
          this.handoffSent = null;
        }
      },
    };
  }
}

/** مجلد مرفقات الجلسة داخل مجلد البيانات */
