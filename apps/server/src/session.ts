import type { McpGate } from "./mcpGate.js";
import { randomUUID } from "node:crypto";
import { ReplayPool } from "./replay.js";
import {
  MAX_PLAN_CHARS,
  MAX_QUEUE,
  PLAN_READ_ONLY,
  emptyUsage,
  toApprovalMode,
  isReasoningEffort,
  type ApprovalMode,
  type Attachment,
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
  isKnownEngine,
  isLastChecks,
  TASK_KINDS,
  type TaskKind,
  type AgentSender,
  type LastChecks,
  type ServerEvent,
  type SessionInfo, type SessionProblem,
  type WorkspaceOp,
  type SessionStatus,
  type UsageTotals,
  type WorkspaceInfo,
} from "@seework/shared";
import { type InstallPlan, type RunningProc } from "./install.js";
import type { SharedInstall } from "./packages.js";
import { AgentProcs } from "./agentProcs.js";
import { createAdapter } from "./engines/index.js";
import { engineSource, scope, type ScopedLogger } from "./log.js";
import type { FixState } from "./sessionFix.js";
import type { PrFixRun } from "./prAutoFix.js";
import type { SeenChecks } from "./checkGuard.js";
import { trackWork, type WorkRun } from "./sessionLimit.js";
import { trackTurnTime, type TurnClock } from "./engineStats.js";
import { watchQuiet } from "./sessionQuiet.js";
import { SessionFiles, UNDO_RUNNING_MESSAGE, undoRunning, type UndoPreview } from "./sessionFiles.js";
import type { SessionMeta, SessionSchedule, SessionStore, SessionWriter, TurnRecord } from "./store.js";
import { type GhRunner, type PrTarget } from "./pr.js";
import { worktreeMissing, type MergeReviewReply } from "./workspace.js";
import type { CloseOptions, EngineAdapter, EngineHost, EngineUsage, ProjectLaunch, SavedAttachment } from "./engines/types.js";
import { trustRoot } from "./projectTrust.js";
import type { Emit, EngineState, ProjectLaunchFn, SessionOptions, Waiter } from "./sessionTypes.js";
export type { ProjectLaunchFn, SessionOptions } from "./sessionTypes.js";
import { chatMemoryScope, memoryScope } from "./projectMemory.js";
import {
  WORKSPACE_MISSING_MESSAGE,
  WORKSPACE_ENDED_MESSAGE,
  WORKSPACE_GONE_MESSAGE,
  DELETE_FAILED_MESSAGE,
  INTERRUPTED_NOTICE,
  normalizeModel,
  uploadsDirFor,
} from "./sessionSupport.js";
import * as host from "./sessionHost.js";
import * as sw from "./sessionEngineSwitch.js";
import * as turns from "./sessionTurns.js";
import * as appr from "./sessionApprovals.js";
import * as plan from "./sessionPlan.js";
import * as queue from "./sessionQueue.js";
import * as checks from "./sessionChecks.js";
import * as ws from "./sessionWorkspace.js";
import * as update from "./sessionUpdate.js";
import type { BrowserManager } from "./sessionBrowser.js";
import * as st from "./sessionState.js";
import { countSettled } from "./sessionUnmerged.js";
import { secretEnv } from "./projectSecrets.js";
import * as dlg from "./delegation.js";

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

/** رسالة انتظار محفوظة سليمة (الملف ممكن ينعدّل يدوياً) */
const isQueuedPrompt = (x: unknown): x is QueuedPrompt => {
  const q = x as QueuedPrompt;
  return !!q && typeof q.id === "string" && typeof q.text === "string" && !!q.text.trim() && typeof q.createdAt === "number" && (q.model === undefined || typeof q.model === "string")
    && (q.files === undefined || (Array.isArray(q.files) && q.files.every(isQueuedFile)))
    && (q.from === undefined || (typeof q.from?.id === "string" && typeof q.from.title === "string" && typeof q.from.hops === "number"));
};
const isQueuedFile = (x: unknown): x is QueuedFile => {
  const f = x as QueuedFile;
  return !!f && typeof f.name === "string" && typeof f.mime === "string" && typeof f.path === "string";
};


/**
 * جلسة عامة لأي محرّك: تملك المحوّل وتدير الحالة والموافقات المعلّقة،
 * وتحتفظ بالمنطق المشترك (حماية المسارات، بناء الـ diff، حفظ المرفقات، حساب التكلفة، الحفظ على القرص).
 */
export type { UndoPreview };

export class Session {
  readonly id: string;
  status: SessionStatus = "idle";
  usage: UsageTotals;
  /** ما انحفظ من استخدام قبل إعادة تشغيل الخادم؛ المحوّل الجديد يبلّغ من الصفر فوقه */
  usageBase: UsageTotals;
  engineUsage: EngineUsage = {};
  readonly createdAt: number;
  lastActivity: number;
  engineSessionId: string | undefined;
  /** معرّف المحادثة الأصلية لو انستوردت من Claude Code أو Codex (chatImport.ts) */
  importedFrom: string | undefined;
  otherEngines: NonNullable<SessionMeta["otherEngines"]> = {};
  /** نقل سياق ينتظر أول رسالة للمحرّك الجديد: until = عدد أحداث السجل لحظة التبديل، since = بداية الفرق (رجوع لمحرّك سابق) */
  handoffPending: { from: Engine; to: Engine; until: number; since?: number; required?: true } | null = null;
  /** آخر نقل انرسل وما خلص بعده دور: لو فشل استئناف المحرّك نرجع ننقل السياق كامل */
  handoffSent: { from: Engine; to: Engine; until: number; since?: number } | null = null;
  /** فشل الاستئناف بعد ما انرسل سطر «الفرق»: سطر النقل الكامل الجاي يعلّم إنه حلّ محله */
  handoffReplacesSent = false;
  handoffEnabledFn: () => boolean = () => true;
  /** تنبيه الملفات الكبيرة: الإعداد العام يفعّله (server.ts) */
  largeReadsFn: () => boolean = () => false;
  autoCompactFn: () => number = () => 0;
  /** أقصى سياق اختاره المستخدم بالتوكنز؛ 0 = حد النموذج */
  contextLimitFn: () => number = () => 0;
  /** حجم السياق عند المحرّك (sessionContext.ts) */
  context: SessionInfo["context"];
  /** دور الضغط التلقائي شغّال */
  compacting = false;
  /** خلص دور من بعد آخر ضغط تلقائي */
  compactReady = false;
  outputStyleFn: () => string = () => "";
  /** وسيط خوادم MCP (الخادم يعطيه للجلسة)؛ بدونه محرّك HUOM يشتغل بدونها */
  mcpGate?: McpGate;
  /** جلسة بدون مخزن (اختبارات): أحداثها في الذاكرة عشان نقل السياق */
  memEvents: HistoryEvent[] = [];
  /** آخر seq أُعطي لحدث في هذي الجلسة (الأحداث المحفوظة بس) */
  lastSeq = 0;
  /** آخر أحداث الجلسة في الذاكرة للإعادة بعد الانقطاع */
  readonly replay: ReplayPool;
  /** معرّف استدعاء أمر shell عند المحرّك ← معرّف موافقته (حالة الخروج في command-exit) */
  commandCalls = new Map<string, string>();
  switchingEngine = false;
  currentEngine: Engine;
  /** النموذج للرسائل الجاية (undefined = الافتراضي) */
  model: string | undefined;
  effort: ReasoningEffort | null | undefined;
  /** وضع الموافقات: الخادم يطبّقه حتى والواجهة مقفلة */
  approvalMode: ApprovalMode = "partial";
  /** المستخدم أذن بالتعديل في المجلد نفسه بدون سؤال (seework run: ما فيه أحد يجاوب) */
  folderEdits = false;
  interruptRevision = 0;
  planning: boolean;
  pendingPlan?: PendingPlan;
  /** خطة انفذت بنموذج ثاني: الرجوع لوضع التخطيط يرجّع نموذج التخطيط، إلا لو غيّره المستخدم بعدها */
  planModel?: { plan: string | undefined; run: string | undefined };
  changingMode = false;
  inFlight = 0;
  planInterrupted = false;
  /** بداية الدور الشغّال (null = ما فيه دور) */
  turnStartedAt: number | null = null;
  /** انقطاع الشبكة (sessionNetwork.ts): الحالة المعروضة، وموعد الإكمال، ومحاولات الانقطاع الحالي ورسالة المستخدم الحالية */
  networkWait = false;
  /** وقت الشغل الفعلي، وبداية الجزء اللي يمشي الحين (sessionLimit.ts) */
  workMs = 0;
  workSince: number | null = null;
  turnFailed = false;
  networkTimer: ReturnType<typeof setTimeout> | null = null;
  networkRetryAt: number | null = null;
  networkTries = 0;
  networkTotal = 0;
  /** المستخدم ضغط إيقاف في هذا الدور: فشله بعدها ما ينعاد */
  stopRequested = false;
  /** آخر رسالة: كم انتقلت بين الوكلاء (0 = من المستخدم)، وكم رسالة أرسل الوكيل لمحادثات ثانية بعدها (agentChats.ts) */
  agentHops = 0;
  agentSent = 0;
  /** سقف التكلفة والوقت للشغل الحالي (sessionLimit.ts) */
  work: WorkRun | null = null;
  /** سقف هذي الجلسة لحالها (`seework run`)، يغلب سقف المشروع */
  ownLimits?: WorkRun["limits"];
  /** وقت الدور وتكلفته للإحصائيات، وهل ننتظر أول فحص بعده (engineStats.ts) */
  turnClock: TurnClock | null = null;
  checksPending = false;
  /** نوع الدور الحالي، ونوع شغل الجلسة (لنتائج المحرّكات) */
  turnKind: TaskKind | undefined;
  workKind: TaskKind | undefined;
  /** حلقة الإصلاح التلقائية (sessionFix.ts)؛ null = مو شغّالة */
  fix: FixState | null = null;
  /** محاولة إصلاح تلقائي لطلب الدمج شغّالة (prAutoFix.ts) */
  prFix: PrFixRun | null = null;
  /** نص تذكير شروط المهمة (taskCheck.ts): يكمّل نفس الشغل، فما يصفّر سقفه */
  taskReminder: string | undefined;
  /** دور ساكت (sessionQuiet.ts) */
  quietTimer: ReturnType<typeof setTimeout> | null = null;
  quietSince: number | null = null;
  quietAfterTool = false;
  waiters = new Map<string, Waiter>();
  adapter: EngineAdapter;
  log: ScopedLogger;
  engineLog: ScopedLogger;
  readonly store: SessionStore | null;
  /** null = بدون حفظ (ما في مخزن، أو بعد الإغلاق) */
  writer: SessionWriter | null;
  /** فشلت آخر كتابة على القرص */
  unsaved = false;
  closed = false;
  /** أُعيد بناؤها من سجلها بعد تلف ملفها الوصفي */
  restored: boolean;
  workspace: WorkspaceInfo;
  /** لقطات الملفات: تغييرات أوامر shell والتراجع عنها، ونقاط الرجوع لكل رسالة */
  readonly files: SessionFiles;
  /** عملية على النسخة (دمج أو حذف) شغّالة؛ تنبث للواجهة في SessionInfo حتى تقفل الإرسال والموافقات */
  workspaceOp: WorkspaceOp | null = null;
  /** نقاط الرجوع قبل هذا العدد من الأحداث انتهت: انتقلت المحادثة من مجلد ثاني، أو تحدّثت النسخة من الفرع الأصلي */
  movedAt: number | undefined;
  /** رسائل تنتظر دورها، وهل الانتظار موقوف، وهل فيه إرسال من القائمة شغّال */
  queue: QueuedPrompt[] = [];
  queuePaused = false;
  draining = false;
  /** آخر تجهيز لـ«افتح طلب دمج»: التأكيد لازم يحمل معرّفه، والمستودع والفروع منه (مو من الواجهة) */
  prDraft: { id: string; target: PrTarget } | null = null;
  /** آخر قائمة أوامر جابها المحرّك لهذي الجلسة */
  commandsCache: EngineCommand[] = [];
  readonly siblings: (self: Session) => Session[];
  /** الحذف بدأ وتوقف الوكيل لكن النسخة ما انحذفت: الجلسة مقفلة لين يتكرر الحذف */
  deleteFailed = false;
  /** «تثبيت الحزم» شغّال (بضغطة المستخدم فقط) */
  installProc: RunningProc | null = null;
  /** خطأ معروف في آخر أمر فشل، واللي تجاهله المستخدم في هذي الجلسة */
  problem: SessionProblem | null = null;
  readonly problemsDismissed = new Set<string>();
  /** سطر للوكيل لو إصدار Node ما يناسب المشروع */
  nodeNote = "";
  /** فحوص المشروع شغّالة: الأمر الحالي، وطلب إيقاف */
  checksRun: { proc: RunningProc | null; current: string; index: number; total: number; stopped: boolean } | null = null;
  /** ملخص آخر فحوص (ينحفظ في الملف الوصفي) */
  lastChecks: LastChecks | undefined;
  /** حالة الملفات اللي تحدد وش تشغّل الفحوص، كما اعتمدها المستخدم (checkGuard.ts)؛ undefined = ما انرسلت أول رسالة */
  checksSeen: SeenChecks | undefined;
  /** نفسها لأدوات تشغّل جزءاً من الفحوص بس (لهذا التشغيل) */
  readonly checkToolsSeen = new Map<"tests" | "lint", string>();
  /** انفك ربط الحزم: قبل الرسالة الجاية ترجع المجلدات اللي ما تثبّت فيها شي (packages.ts) */
  packagesDropped = false;
  /** عدد ملفات النسخة اللي ما اندمجت (sessionUnmerged.ts)؛ undefined = ما انحسب بعد */
  unmerged: number | undefined;
  /** كم مرة انقرأ كل ملف كبير كامل، والقراءات اللي ما خلصت بعد (بمعرّف الأداة) */
  readonly largeReads = new Map<string, number>();
  readonly readCalls = new Map<string, string[]>();
  /** المهمة المجدولة اللي بدأتها */
  schedule: SessionSchedule | undefined;
  /** مراجعة بمحرّك ثاني شغّالة (المسار القديم؛ المراجعة الحين تفويض review) */
  /** تفويض لمحرّك ثاني شغّال (وكيل فرعي) */
  delegationRun: dlg.DelegationRun | null = null;
  /** نتيجة تفويض تنتظر أول رسالة للمحرّك الأصلي (تنضاف قبلها مرة وحدة) */
  delegationContext: string | null = null;
  /** من الخادم: القفل والتحقق من المحرّكات والإعدادات؛ بدونه (اختبارات) التفويض بدون قفل */
  delegationDeps: dlg.DelegationDeps | undefined;
  /** عمليات الوكيل في الخلفية (أدوات proc_*): تنوقف مع الجلسة وقبل حذف نسختها أو دمجها */
  readonly agentProcs: AgentProcs;
  /** أوامر diagnostics وaffected_tests الشغّالة الحين (seeworkCodeTools.ts) */
  readonly toolProcs = new Set<RunningProc>();
  /** عناوين محلية وافق المستخدم يتفاعل معها الوكيل في المعاينة (لهذا التشغيل بس، وفي «وصول جزئي» بس) */
  readonly previewOrigins = new Set<string>();
  /** المتصفح المدمج (يضبطه الخادم)، وعناوين وافق المستخدم على خطوات الوكيل فيها */
  browser: BrowserManager | null = null;
  readonly browserOrigins = new Set<string>();
  /** مواقع خارجية وافق المستخدم يقراها الوكيل في متصفح المحادثة */
  readonly browserSites = new Set<string>();
  /** اقتراحات الذاكرة بعد الدمج (mergeNotes.ts) وهي تشتغل */
  mergeNotesRun: { abort: AbortController; done: Promise<unknown> } | null = null;
  /** سؤال الحَكَم اللي انطلب من هذي الجلسة (judge.ts) وهو يشتغل */
  readonly judgeRuns = new Set<{ abort: AbortController; done: Promise<unknown> }>();
  /** الوكيل يكتب ملخص المحادثة (sessionSummary.ts) */
  summaryRun: { abort: AbortController; done: Promise<unknown> } | null = null;
  /** عمليات ثانية ماسكة مجلد الجلسة (الطرفيات): تنقفل مع الجلسة وقبل حذف نسختها أو دمجها */
  releasers: (() => Promise<void>)[] = [];
  projectLaunchFn: ProjectLaunchFn | undefined;
  projectTrustedFn: ((originalDir: string) => boolean) | undefined;
  /** أسطر إعدادات المشروع اللي انعرضت في هذا التشغيل (ما نكررها مع كل تشغيل لعملية المحرّك) */
  projectNotices = new Set<string>();
  /** «إعادة التشغيل الآن» شغّالة: الرسائل تنتظر */
  restarting = false;

  /**
   * المرفقات تُحفظ خارج المشروع حتى ما تتلخبط ملفاته، ونعطي المحرّك صلاحية قراءتها.
   * مكانها مجلد خاص بالجلسة داخل مجلد البيانات (مو %TEMP% اللي ممكن ينظّفه النظام)، وينحذف مع حذف الجلسة.
   */
  readonly uploadsDir: string;

  constructor(
    readonly cwd: string,
    readonly emit: Emit,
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
      savedEvents: () => (this.store?.readEvents(this.id) ?? []).slice(this.movedAt ?? 0),
      publish: (event) => this.publish(event),
      track: (operation) => this.track(operation),
    });
    this.adapter = adapter;
    this.currentEngine = engine;
    this.siblings = options.siblings ?? (() => []);
    this.projectLaunchFn = options.projectLaunch;
    this.projectTrustedFn = options.projectTrusted;
    this.delegationDeps = options.delegation;
    this.log = scope("session", { sessionId: this.id, engine });
    this.agentProcs = new AgentProcs({ cwd: () => this.cwd, vars: () => this.secrets("agent"), closed: () => this.closed, log: this.log });
    this.onRelease(() => this.agentProcs.stopAll());
    this.onRelease(() => this.stopToolProcs());
    this.onRelease(async () => {
      this.mergeNotesRun?.abort.abort();
      for (const r of this.judgeRuns) r.abort.abort();
      this.summaryRun?.abort.abort();
      await this.mergeNotesRun?.done;
      await Promise.all([...this.judgeRuns, ...(this.summaryRun ? [this.summaryRun] : [])].map((r) => r.done));
    });
    this.engineLog = scope(engineSource(engine), { sessionId: this.id, engine });
    this.store = options.store ?? null;
    this.writer = this.store?.writer(this.id) ?? null;
    this.replay = options.replay ?? new ReplayPool();
    // الأكبر بين الملف الوصفي وآخر سطر في السجل: الخادم ممكن انطفى بعد كتابة السطر وقبل حفظ الملف الوصفي، وما نبي seq يتكرر
    if (saved) this.lastSeq = Math.max(typeof saved.lastSeq === "number" ? saved.lastSeq : 0, this.store?.lastSeqOnDisk(this.id) ?? 0);
    const now = Date.now();
    this.createdAt = saved?.createdAt ?? now;
    this.lastActivity = saved?.lastActivity ?? now;
    this.engineSessionId = saved?.engineSessionId;
    this.importedFrom = saved?.importedFrom;
    this.otherEngines = saved?.otherEngines ?? {};
    if (options.handoffEnabled) this.handoffEnabledFn = options.handoffEnabled;
    if (options.warnLargeReads) this.largeReadsFn = options.warnLargeReads;
    if (options.autoCompact) this.autoCompactFn = options.autoCompact;
    if (options.contextLimit) this.contextLimitFn = options.contextLimit;
    this.context = saved?.context;
    if (options.outputStyle) this.outputStyleFn = options.outputStyle;
    const hp = saved?.handoffPending;
    if (hp && hp.to === saved?.engine && isKnownEngine(hp.from) && typeof hp.until === "number" && (hp.since === undefined || typeof hp.since === "number")) this.handoffPending = hp;
    this.restored = !!saved?.restored;
    if (isLastChecks(saved?.lastChecks)) this.lastChecks = saved.lastChecks;
    if (saved) this.checksSeen = { digest: typeof saved.checksSeen === "string" ? saved.checksSeen : "" };
    this.workKind = TASK_KINDS.find((k) => k === saved?.workKind);
    this.turnFailed = saved?.turnFailed === true;
    if (typeof saved?.unmerged === "number") this.unmerged = saved.unmerged;
    if (typeof saved?.movedAt === "number") this.movedAt = saved.movedAt;
    if (typeof saved?.workMs === "number" && saved.workMs > 0) this.workMs = saved.workMs;
    const from = saved?.schedule;
    if (typeof from?.id === "string") this.schedule = { id: from.id, ...(from.kept ? { kept: true } : {}), ...(from.replied ? { replied: true } : {}) };
    this.model = saved ? saved.model : normalizeModel(options.model);
    const effort = saved ? saved.effort : options.effort;
    if (adapter.setEffort && (effort === null || isReasoningEffort(effort))) this.effort = effort;
    this.approvalMode = toApprovalMode(saved ? saved.approvalMode : options.approvalMode) ?? this.approvalMode;
    this.planning = (saved ? saved.planMode : options.planMode) === true;
    if (this.planning && !adapter.setPlanMode) throw new Error("المحرّك لا يدعم التخطيط الآمن.");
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
      this.log.warn("نسخة الجلسة مفقودة (حُذفت من الخارج)؛ تُعرض الجلسة ولا تعمل", { data: { worktree: this.workspace.worktreePath } });
    }
    if (saved) {
      this.log.info("استُعيدت جلسة محفوظة", { data: { cwd, resumable: !!saved.engineSessionId, mode: this.workspace.mode } });
      // الخادم توقف والدور شغّال: نكتب إنه انقطع، والجلسة ترجع idle وما يشتغل المحرّك إلا برسالة جديدة
      if (saved.status === "running" || saved.status === "awaiting-approval" || saved.status === "awaiting-answer") {
        this.log.info("كان فيها دور قيد التشغيل عند توقف الخادم؛ عُرض أنه انقطع");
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

  startAdapter(adapter: EngineAdapter, log: ScopedLogger, state: NonNullable<EngineState>, project: Pick<SessionOptions, "projectLaunch" | "projectTrusted">) { return sw.startAdapter(this, adapter, log, state, project); }

  /** أحداث السجل كلها بالترتيب (من القرص، أو من الذاكرة لجلسة بدون مخزن) */
  allEvents(): HistoryEvent[] { return st.allEvents(this); }

  /**
   * نص نقل السياق للمحرّك الجديد، مرة وحدة: المحوّل يناديها وهو يبني أول رسالة (بعد ما يعرف هل انستأنفت جلسته).
   * ينكتب سطر handoff في السجل بالنص نفسه اللي انرسل. "" = ما فيه نقل (معطّل، أو ما فيه شي ينتقل)
   */
  takeHandoff(): string { return sw.takeHandoff(this); }

  switchEngine(engine: Engine, adapter: EngineAdapter, model: unknown, project: Pick<SessionOptions, "projectLaunch" | "projectTrusted">, effort?: ReasoningEffort) { return sw.switchEngine(this, engine, adapter, model, project, effort); }

  /** إعدادات المشروع لتشغيل جديد لعملية المحرّك؛ أي فشل = بدونها (أأمن من إننا نوقف الجلسة) */
  projectLaunch(): ProjectLaunch | null { return sw.projectLaunch(this); }

  /** المجلد اللي ينحفظ له قرار الثقة لهذي الجلسة (null = المحرّك ما يدعم إعدادات المشروع) */
  get trustRoot(): string | null {
    return this.projectLaunchFn || this.projectTrustedFn ? trustRoot(this.workspace.originalDir) : null;
  }

  /** قرار الثقة الحالي للمجلد الأصلي؛ أي خطأ = غير موثوق */
  projectTrusted(): boolean { return sw.projectTrusted(this); }

  /** تغيّر قرار الثقة لمجلد الجلسة: سطر في السجل، ومعه زر إعادة التشغيل لو العملية شغّالة بالإعدادات القديمة */
  trustChanged() { return sw.trustChanged(this); }

  /**
   * وكيل ACP مضاف تعدّل أمره أو انحذف من الإعدادات: العملية الشغّالة (لو فيه) لسا بالأمر القديم،
   * فنكتب سطراً بزر إعادة التشغيل بدل ما نقطع دوراً شغّالاً. الرسالة الجاية بعد إعادة التشغيل تستخدم التعريف الجديد.
   */
  agentChanged(removed: boolean) { return sw.agentChanged(this, removed); }

  /** «إعادة التشغيل الآن»: تقفل عملية المحرّك، والرسالة الجاية تشغّل عملية جديدة وتستأنف نفس المحادثة */
  restartEngine() { return sw.restartEngine(this); }

  /** زر «تثبيت الحزم»: لنسخة شغّالة فيها ملف lock فقط (نفحص القرص كل مرة: الوكيل ممكن يضيف الملف أو يحذفه) */
  installInfo(): InstallInfo | undefined { return st.installInfo(this); }

  info(): SessionInfo { return st.info(this); }

  /** المجلد حق المحادثة نفسها، فالتعديل فيه ما يلمس مشروع المستخدم */
  get ownFolder() {
    return this.hasActiveWorktree || !!this.workspace.scratch || this.folderEdits;
  }

  /** نسخة الجلسة موجودة وشغّالة (مو محذوفة ولا مفقودة) */
  get hasActiveWorktree() {
    return this.workspace.mode === "worktree" && this.workspace.state === "active" && !this.workspace.missing;
  }

  /** الجلسة ما تقبل رسائل: نسختها انتهت أو انحذفت من برا */
  get unusable(): string | null {
    if (this.workspace.missing) return WORKSPACE_MISSING_MESSAGE;
    if (this.workspace.mode === "worktree" && this.workspace.state === "merged") return WORKSPACE_ENDED_MESSAGE;
    if (this.workspace.mode === "worktree" && this.workspace.state !== "active") return WORKSPACE_GONE_MESSAGE;
    return null;
  }

  /** رسالة الرفض والنسخة تُدمج أو تُحذف: المحرّك لو اشتغل الحين يكتب في مجلد ينحذف بعد لحظات */
  get workspaceOpBlock(): string | null {
    if (this.switchingEngine) return "جارٍ تبديل المحرّك.";
    if (this.changingMode) return "جارٍ تبديل وضع التخطيط.";
    if (undoRunning(this.cwd)) return UNDO_RUNNING_MESSAGE;
    if (this.workspaceOp === "merging") return "جارٍ حفظ النسخة ودمجها؛ لا يمكنك إرسال رسالة حتى ينتهي.";
    if (this.workspaceOp === "moving") return "جارٍ نقل المحادثة؛ لا يمكنك إرسال رسالة حتى ينتهي.";
    if (this.workspaceOp === "deleting") return "جارٍ حذف الجلسة؛ لا يمكنك إرسال رسالة.";
    if (this.deleteFailed) return DELETE_FAILED_MESSAGE;
    return null;
  }

  /** جلسات ثانية نشطة على نفس النسخة (بعد /clear): النسخة ما تنحذف ولا تندمج وهي مستخدمة */
  sharers(): Session[] {
    const wt = this.workspace.worktreePath;
    if (!wt || !this.hasActiveWorktree) return [];
    return this.siblings(this).filter((o) => o !== this && !o.closed && o.hasActiveWorktree && o.workspace.worktreePath === wt);
  }

  /** يسجّل عملية تنقفل مع الجلسة، وقبل دمج نسختها أو حذفها */
  onRelease(fn: () => Promise<void>) {
    this.releasers.push(fn);
  }

  async releaseWorkspace() {
    await Promise.all([countSettled(this), ...this.releasers.map((fn) => fn().catch((err) => this.log.warn("تعذّر إنهاء عملية تقفل مجلد الجلسة", { err })))]);
  }

  /** سبب منع فتح طرفية لهذي الجلسة (null = مسموح) */
  get terminalBlock(): string | null {
    if (this.closed) return "انتهت الجلسة.";
    if (this.planning) return PLAN_READ_ONLY;
    return this.unusable ?? this.workspaceOpBlock;
  }

  /** نسخة من معلومات مكان الجلسة (بدون الحقول اللي نحسبها)، لجلسة /clear الجديدة اللي تشاركها */
  workspaceForClear(): WorkspaceInfo { return st.workspaceForClear(this); }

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
  waitingStatus(): SessionStatus {
    const all = [...this.waiters.values()];
    if (all.some((w) => w.questions)) return "awaiting-answer";
    return all.length ? "awaiting-approval" : "running";
  }

  private meta(): SessionMeta { return st.meta(this); }

  /** كل كتابة على القرص تمر هنا: الفشل ما يطيّح الجلسة، يُسجَّل error مرة لكل سلسلة فشل وتنبَّه الواجهة */
  private write(op: (w: SessionWriter) => void) { return st.write(this, op); }

  saveMeta() {
    this.write((w) => w.writeMeta(this.meta()));
  }

  /** يكتب الحدث في سجل الجلسة؛ نكتب قبل البث حتى يكون أي سجل يُقرأ بعده شاملاً له */
  private persist(event: HistoryEvent): HistoryEvent {
    this.lastActivity = Date.now();
    const ev: HistoryEvent = { ...event, seq: ++this.lastSeq };
    if (!this.closed) {
      if (!this.store) this.memEvents.push(ev);
      this.replay.add(this.id, ev);
    }
    this.write((w) => {
      w.append(ev);
      w.writeMeta(this.meta());
    });
    return ev;
  }

  publish(event: HistoryEvent) {
    const ev = this.persist(event);
    const wasQuiet = watchQuiet(this, event.type);
    this.emitLive(ev);
    if (wasQuiet) this.emitLive({ type: "session", session: this.info() });
  }

  /**
   * أحداث الجلسة بعد seq (الإعادة بعد الانقطاع): من الذاكرة، وإلا من القرص.
   * null = ما نقدر نسد الفجوة كاملة (سطر ما انكتب أو تلف)، فالواجهة تطلب السجل كامل
   */
  eventsSince(seq: number): HistoryEvent[] | null {
    if (seq >= this.lastSeq) return [];
    const mem = this.replay.since(this.id, seq);
    if (mem) return mem;
    const disk = this.store ? this.store.eventsAfter(this.id, seq) : this.memEvents.filter((e) => (e.seq ?? 0) > seq);
    let expect = seq + 1;
    for (const e of disk) {
      if (e.seq !== expect) return null;
      expect++;
    }
    return expect - 1 === this.lastSeq ? disk : null;
  }

  /** بعد الإغلاق (إيقاف الخادم أو الحذف) ما نبث شي: ما نبي حدثاً متأخراً يرجّع جلسة محذوفة للواجهة */
  emitLive(event: ServerEvent) {
    if (!this.closed) this.emit(event);
  }

  setStatus(status: SessionStatus) {
    if (status !== this.status) {
      this.log.info("تغيّرت حالة الجلسة", { data: { from: this.status, to: status } });
      if (status === "running" && (this.status === "idle" || this.status === "error")) this.browser?.turnStart(this.id);
      this.status = status;
      this.saveMeta();
    }
    watchQuiet(this);
    trackWork(this);
    trackTurnTime(this);
    this.emitLive({ type: "session", session: this.info() });
  }

  async track<T>(operation: () => Promise<T>): Promise<T> {
    this.inFlight++;
    try {
      return await operation();
    } finally {
      this.inFlight--;
    }
  }

  send(text: string, attachments: Attachment[] = []) { return turns.send(this, text, attachments); }

  /**
   * «وجّه الحين»: الرسالة تدخل الدور الشغّال (caps.steer). تنكتب في السجل لحظة ما يأكّد المحرّك استلامها، بعلامة steered.
   * المحرّك رفضها أو الدور خلص أو ضغط المستخدم إيقاف قبل ما توصل: ترجع أول قائمة الانتظار بمرفقاتها (ما تضيع ولا تتكرر).
   * الجلسة مو شغّالة: إرسال عادي. ما تلغي موافقة معلّقة، ومسموحة في وضع التخطيط (بنفس قيود رسائله)
   */
  steer(text: string, attachments: Attachment[] = []): Promise<"steered" | "queued" | "sent"> { return turns.steer(this, text, attachments); }

  /** رسالة توجيه ما وصلت: أول القائمة (كانت تبي تنرسل قبل اللي ينتظرون). بعد إيقاف القائمة توقف مثل الإيقاف العادي */
  requeue(text: string, saved: SavedAttachment[], stopped: boolean) { return turns.requeue(this, text, saved, stopped); }

  submit(text: string, attachments: Attachment[], execute = false, preSaved?: SavedAttachment[], from?: AgentSender) { return turns.submit(this, text, attachments, execute, preSaved, from); }

  /** يغيّر النموذج للرسائل الجاية بدون إعادة تشغيل الجلسة، وينحفظ معها */
  setModel(model: unknown) { return turns.setModel(this, model); }

  resetUnsupportedEffort(levels: readonly ReasoningEffort[]) { return turns.resetUnsupportedEffort(this, levels); }

  loadEffortOptions() { return turns.loadEffortOptions(this); }

  loadModels() { return turns.loadModels(this); }

  credentialsChanged() {
    if (this.closed || this.busy || this.inFlight) return;
    void this.adapter.credentialsChanged?.().catch((err) => this.log.warn("تعذّر تشغيل المحرّك بالمفتاح الجديد", { err }));
  }

  setEffort(value: unknown) { return turns.setEffort(this, value); }

  /** وضع الموافقات الحالي */
  get currentApprovalMode(): ApprovalMode {
    return this.approvalMode;
  }

  get planMode() {
    return this.planning;
  }

  checkModeChange() { return plan.checkModeChange(this); }

  publishMode() { return plan.publishMode(this); }

  setPlanMode(enabled: unknown) { return plan.setPlanMode(this, enabled); }

  requirePlan(id: unknown) { return plan.requirePlan(this, id); }

  editPlan(id: unknown, text: unknown) { return plan.editPlan(this, id, text); }

  cancelPlan(id: unknown) { return plan.cancelPlan(this, id); }

  executePlan(id: unknown, model?: unknown) { return plan.executePlan(this, id, model); }

  setApprovalMode(mode: unknown) { return plan.setApprovalMode(this, mode); }

  canAutoApprove(w: Waiter): boolean { return plan.canAutoApproveWaiter(this, w); }

  /** آخر قائمة أوامر عرفناها (بدون سؤال المحرّك) */
  get cachedCommands(): EngineCommand[] {
    return this.commandsCache;
  }

  /** أوامر المحرّك وسكلزه لهذي الجلسة (قد يشغّل عملية المحرّك الخاملة)؛ الجلسة المنتهية ترجع آخر قائمة */
  loadCommands(): Promise<EngineCommand[]> { return st.loadCommands(this); }

  /** الجلسة تقدر تسأل محرّكها عن حدود الخطة (محرّك يدعمها، والجلسة حيّة وشغّالة) */
  get canReportPlan(): boolean {
    return !!this.adapter.planUsage && !this.closed && !this.unusable;
  }

  /** حدود خطة الاشتراك لو المحرّك يعطيها (null = ما تنطبق) */
  planUsage(): Promise<{ subscription: string | null; limits: PlanLimit[] } | null> { return st.planUsage(this); }

  /** أدوار الجلسة المنتهية من سجلها على القرص (للاستهلاك اليوم والأسبوع) */
  async turnLog(since?: number): Promise<TurnRecord[]> {
    return (await this.store?.turnLog(this.id, since)) ?? [];
  }

  /**
   * سجل الجلسة من القرص للواجهة. أي طلب موافقة ما انحل في السجل وما ينتظر الحين
   * كان معلّقاً لما توقف الخادم، فنرجعه "أُلغي بسبب إعادة التشغيل" بدل ما يبان كأنه لسا ينتظر.
   */
  history(): HistoryEvent[] { return st.history(this); }

  /**
   * يحذف الجلسة كلها: يوقف الوكيل ويقتل عملياته، ويحذف النسخة (worktree) وفرعها لو موجودة، ثم ملفات الجلسة
   * (الوصف والسجل والمرفقات). لو في النسخة ملفات ما اندمجت لازم confirmFiles = عددها بالضبط (تأكيد صريح)،
   * وإلا يرجع needConfirm بالعدد بدون ما يلمس شي. لو تعذّر حذف النسخة تبقى ملفات الجلسة (حتى ما تضيع النسخة يتيمة)
   * وتُقفل الجلسة، وإعادة الحذف تكمّل.
   */
  delete(confirmFiles?: number): Promise<{ needConfirm: number } | { ok: true }> { return ws.deleteSession(this, confirmFiles); }

  /**
   * الموافقة على أمر shell تأخذ لقطة الملفات أولاً (حد أقصى 5 ثواني) ثم تسمح للمحرّك ينفّذه.
   */
  approve(id: string, auto = false) { return appr.approve(this, id, auto); }

  reject(id: string, reason?: unknown) { return appr.reject(this, id, reason); }

  /**
   * جواب المستخدم على AskUserQuestion: يرجع للمحرّك كمدخلات الأداة نفسها مع answers
   * (صيغة SDK: updatedInput.answers = نص السؤال ← الجواب). جواب ناقص يرمي ويبقى السؤال معلّقاً.
   */
  answer(id: string, answers: unknown, attachments?: unknown): void | Promise<void> { return appr.answer(this, id, answers, attachments); }

  finishAnswer(id: string, w: Waiter, answers: Record<string, string>, files?: { name: string; size: number }[]) { return appr.finishAnswer(this, id, w, answers, files); }

  logDecision(w: Pick<Waiter, "tool" | "file">, decision: "approved" | "auto-approved" | "rejected" | "cancelled" | "answered", files?: { name: string; size: number }[]) { return appr.logDecision(this, w, decision, files); }

  /** تنهي كل الموافقات المعلّقة كـ "أُلغي" بدون لمس حالة الجلسة (يقررها من استدعى) */
  cancelAll(reason: string, only?: string) { return appr.cancelAll(this, reason, only); }

  interrupt() { return turns.interrupt(this); }

  /**
   * يقفل الجلسة (إيقاف الخادم أو الحذف). بعدها ما نكتب على القرص ولا نبث: الحالة والموافقات المعلّقة
   * تبقى في الملف كما هي، فعند التحميل التالي تنعرض "انقطع" و"أُلغي بسبب إعادة التشغيل".
   */
  close(opts?: CloseOptions): Promise<void> { return st.close(this, opts); }

  afterDecision(id: string, approved: boolean, answers?: Record<string, string>, auto = false, reason?: string, sub?: string) { return appr.afterDecision(this, id, approved, answers, auto, reason, sub); }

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
  installPackages(): Promise<void> { return checks.installPackages(this); }
  installShared(plan: InstallPlan, shared: SharedInstall): Promise<void> { return checks.installShared(this, plan, shared); }
  rebuildPackages(): Promise<void> { return checks.rebuildPackages(this); }

  /** يوقف التثبيت الشغّال (العملية وأبناءها) */
  stopInstall() { return checks.stopInstall(this); }

  // ---------------------------------------------------------------- فحوص المشروع

  /** إعداد فحوص مشروع الجلسة: المحفوظ، أو المقترح من ملفات المشروع لو ما فيه إعداد */
  checksConfig(): { commands: string[]; auto: boolean; fix?: boolean; configured: boolean; suggested: string[] } { return checks.checksConfig(this); }

  /**
   * «شغّل الفحوص»: أوامر المشروع بالترتيب في مجلد الجلسة، كل أمر بدون shell وبمهلة. النتيجة بطاقة في السجل
   * (نجاح/فشل كل أمر وآخر جزء من مخرجاته). ما فيه إعداد = الأوامر المقترحة اللي يشوفها المستخدم جنب الزر.
   * auto = بعد دور غيّر ملفات والمستخدم مفعّل التشغيل التلقائي.
   */
  runChecks(opts: Parameters<typeof checks.runChecks>[1] = {}) { return checks.runChecks(this, opts); }

  // ---------------------------------------------------------------- مراجعة بمحرّك ثاني

  /**
   * «راجع بمحرّك ثاني»: محرّك غير محرّك الجلسة يقرأ تغييراتها (آخر دور أو كل الجلسة) بوضع قراءة فقط ويكتب ملاحظاته.
   * adapter = محوّل جديد للمحرّك المراجِع (الخادم يبنيه بعد ما يتأكد إنه جاهز). النتيجة بطاقة review-result في السجل.
   */
  review(engine: Engine, adapter: EngineAdapter, range: unknown, lang: unknown = "ar"): Promise<void> { return checks.review(this, engine, adapter, range, lang); }

  /** يلغي المراجعة الشغّالة (المحرّك المراجِع ينقفل) */
  cancelReview() { return checks.cancelReview(this); }

  // ---------------------------------------------------------------- التفويض لمحرّك ثاني

  /**
   * تفويض من الواجهة: execute ينفّذ task (أو الخطة المعتمدة planId)، review يراجع التغييرات للقراءة فقط.
   * adapter = محوّل جديد للمحرّك (الخادم يبنيه بعد ما يتأكد إنه جاهز). يرجع لما يخلص التفويض
   */
  delegate(engine: Engine, adapter: EngineAdapter, opts: { mode: unknown; task?: unknown; planId?: unknown; scope?: unknown; model?: unknown; lang?: unknown; pr?: { url: string; gh: GhRunner } }) { return checks.delegate(this, engine, adapter, opts); }

  /** يلغي التفويض الشغّال */
  cancelDelegation() { return dlg.cancelDelegation(this); }

  /** أداة seework_delegate من وكيل الجلسة: النتيجة نص يرجع للوكيل */
  delegateTool(args: unknown, signal: AbortSignal) { return dlg.delegateFromTool(this, args, signal); }

  /** يوقف الفحوص: الأمر الحالي (وأبناءه) والباقي ما ينشغّل */
  stopChecks() { return checks.stopChecks(this); }
  async stopToolProcs() { await Promise.all([...this.toolProcs].map((p) => (p.stop(), p.done))); }

  /** بعد دور ناجح: لو المستخدم مفعّل التشغيل التلقائي والدور غيّر ملفات، نشغّل الفحوص */
  autoChecks() { return checks.autoChecks(this); }

  // ---------------------------------------------------------------- نسخة الجلسة

  /** لوحة التغييرات: كل ما تغيّر في النسخة مقارنة بنقطة البداية */
  changes(): Promise<ChangedFile[]> { return checks.changes(this); }

  guardWorkspaceOp(opts?: { whileBusy?: boolean }) { return ws.guardWorkspaceOp(this, opts); }

  /** «حفظ ودمج»؛ يرجع رسالة النتيجة. الفشل يرمي برسالة عربية والنسخة تبقى */
  /** يعلّم بداية عملية على النسخة أو نهايتها ويبثها، فتقفل الواجهة الإرسال والموافقات طول العملية */
  setWorkspaceOp(op: WorkspaceOp | null) { return ws.setWorkspaceOp(this, op); }

  // ---------------------------------------------------------------- قائمة الانتظار

  queueChanged() { return queue.queueChanged(this); }

  queuedText(text: unknown): string { return queue.queuedText(this, text); }

  /** يضيف رسالة لآخر القائمة؛ لو الجلسة فاضية تنرسل على طول */
  queueAdd(text: unknown, model?: unknown, from?: AgentSender, files?: SavedAttachment[]) { return queue.queueAdd(this, text, model, from, files); }
  /** رسالة وقت الشغل بمرفقاتها: تنتظر دورها */
  queueWithFiles(text: string, attachments: Attachment[] = []): Promise<void> { return turns.queueWithFiles(this, text, attachments); }

  queueUpdate(id: unknown, patch: { text?: unknown; model?: unknown }) { return queue.queueUpdate(this, id, patch); }

  queueRemove(id: unknown) { return queue.queueRemove(this, id); }

  queueClear() { return queue.queueClear(this); }

  queueResume() { return queue.queueResume(this); }

  /** سبب ما ننتظر عشانه قبل الرسالة الجاية (null = نقدر نرسل) */
  get queueBlocked(): boolean {
    return this.closed || this.busy || !!this.delegationRun || this.inFlight > 0 || this.draining || !!this.workspaceOp || !!this.installProc || this.switchingEngine || this.changingMode || this.restarting || !!this.unusable || !!this.pendingPlan || this.status === "error";
  }

  /** يرسل أول رسالة في القائمة لو الجلسة جاهزة؛ فشل الإرسال يرجعها مكانها ويوقف القائمة */
  drainQueue() { return queue.drainQueue(this); }

  merge(message: string, review?: MergeReviewReply): Promise<{ ok: boolean; message: string }> { return ws.merge(this, message, review); }

  /** «حدّث النسخة» من الفرع الأصلي، وحل التعارض داخلها (sessionUpdate.ts) */
  updateFromBase(opts?: { review?: MergeReviewReply | undefined; en?: boolean }) { return update.updateFromBase(this, opts); }
  markResolved() { return update.markResolved(this); }
  cancelUpdate() { return update.cancelUpdate(this); }

  /** «افتح طلب دمج»: يتأكد من gh والمستودع ويقترح عنواناً ووصفاً، بدون أي تغيير */
  preparePr(gh: GhRunner) { return ws.preparePr(this, gh); }

  /** يفتح الطلب بعد تأكيد المستخدم: commit لغير المحفوظ، push لفرع الجلسة، وgh pr create */
  createPr(draftId: unknown, title: unknown, body: unknown, gh: GhRunner, allow?: unknown): Promise<{ url: string; existed: boolean }> { return ws.createPr(this, draftId, title, body, gh, allow); }

  /** ذاكرة المشروع: مفتاحها المجلد الأصلي (النسخ وجلسات /clear تشترك فيه)، والمحادثة خارج المشاريع لها ذاكرتها */
  get memory(): { scope: string; dir: string | null } {
    const dir = this.workspace.scratch ? null : this.workspace.originalDir;
    return { scope: this.workspace.scratch ? chatMemoryScope(this.id) : memoryScope(dir), dir };
  }

  /** أسرار المشروع كمتغيّرات بيئة؛ المحادثة خارج المشاريع ما لها أسرار */
  secrets(who: "user" | "agent"): Record<string, string> {
    const { scope, dir } = this.memory;
    return dir ? secretEnv(scope, who) : {};
  }

  /** نص الذاكرة لتعليمات المحرّك عند تشغيله؛ ملخص الجلسة نفسها ما ينضاف (عندها سياقها) */
  memoryText(): string { return ws.memoryText(this); }

  /**
   * يحدّث ملخص الجلسة في ذاكرة المشروع من سجلها (بعد كل دور، وقبل الدمج والحذف، ومن زر «احفظ الملخص»).
   * force = المستخدم طلبه: يكتب حتى فوق ملخص عدّله بيده. يرجع المدخلات الجديدة لو تغيّرت
   */
  saveSummary(force = false) { return ws.saveSessionSummary(this, force); }

  autoSummary() { return ws.autoSummary(this); }

  /** النسخة اندمجت: المحرّك يتوقف، والجلسة تبقى في القائمة للقراءة فقط */

  /** ما يراه المحوّل منّا: كل ما يطلقه يتحول هنا إلى ServerEvent */
  engineHost(adapter: EngineAdapter): EngineHost { return host.engineHost(this, adapter); }
}
