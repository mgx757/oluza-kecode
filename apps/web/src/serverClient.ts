import type { ArchState } from "./seework/ArchMapView";
import type { SafetyInfo } from "./seework/SafetyView";
import type { LinksInfo } from "./seework/ProjectLinks";
import type { AutomationsInfo } from "./seework/AutomationsPanel";
import type { ProvidersState } from "./Providers";
import type { TeamPlanState } from "./seework/TeamDialog";
import { type AppConnectorState, GENERAL_BOARD, GENERAL_MEMORY, type PrFailure, type ReportKind, type ReportLang, type ToolkitFile, type ToolkitItem, type TaskSchedule, type Preferences, DEV_TOKEN_PATH, setCustomEngines, type CustomAcpAgentInfo, type EngineCommand, type ModelChoice, WS_PROTOCOL, WS_RESUME_PROTOCOL, WS_TOKEN_PREFIX, REMOTE_CLOSE, type Attachment, type ChangedFile, type ClaudeAuthInfo, type ClaudeKeyTest, type ClientCommand, type Engine, EngineStatus, type FolderInfo, type GitStatus, type MemoryEntry, type ProjectTask, type TrustEntry, type UpdateInfo, ServerEvent } from "@seework/shared";
import { setClientLogSink, reportClientError } from "./clientLog";
import { voiceRecorder } from "./voiceRecorder";
import { deviceProtocols, forgetDevice, isRemoteMode, remoteWsUrl } from "./deviceAuth";
import { pageTestStore } from "./PageTests";
import { runErrorStore } from "./RunErrorCard";
import { browserStore } from "./browserStore";
import { terminalStore } from "./terminals";
import { importStore } from "./seework/importStore";
import { issuesStore } from "./seework/issuesStore";
import { gitStore } from "./seework/gitStore";
import { filesStore } from "./sidePanelStore";
import { summaryStore } from "./summaryStore";
import { taskQueueStore } from "./taskQueueStore";
import { instructionsStore } from "./instructionsStore";
import { engineSetupStore } from "./engineSetupStore";
import { liveReplies } from "./liveReply";
import { emitAppControl } from "./appControl";
import type { CodexAuthState } from "./CodexAccount";
import type { PrCommentResult } from "./PrReview";
import type { SessionReport } from "./ExportDialog";
import { mediaStore } from "./media";
import { remoteStore } from "./remoteStore";
import { pushStore } from "./pushClient";
import { NOT_SENT_MESSAGE, NOT_SENT_MESSAGE_EN, PromptTracker, sendIfOpen } from "./promptAck";
import { composerText as tx } from "./composerLocale";
import { showNotification } from "./alerts";
import { openTasks } from "./settingsNav";
import { AuthFailures, Liveness, backoffDelay, isAuthFailure, type ConnectionState } from "./reconnect";
import { SeqTracker } from "./seq";
import { installDevConnectionTools } from "./devConnection";
import { Outbox, newMsgId, type OutboxItem } from "./outbox";
import { type State, emptyState, type Action, DELETE_UNCONFIRMED_MESSAGE, settleDeletes, without, reducer } from "./feedState";

export interface EnginesInfo {
  statuses: EngineStatus[];
  checkedAt: number;
  git?: GitStatus;
}

/** آخر رد على get-changes لكل جلسة */
export interface ChangesInfo {
  files: ChangedFile[];
  error?: string;
  at: number;
}

export type WorkspaceConfirm = Extract<ServerEvent, { type: "workspace-confirm" }>;
export type WorkspaceResult = Extract<ServerEvent, { type: "workspace-result" }>;
export type UndoConfirm = Extract<ServerEvent, { type: "shell-undo-confirm" }>;
export type RewindConfirm = Extract<ServerEvent, { type: "rewind-confirm" }>;
/** إعداد فحوص مشروع الجلسة (آخر رد)؛ at يميّز الردود */
export type ChecksConfigInfo = Omit<Extract<ServerEvent, { type: "checks-config" }>, "type" | "sessionId"> & { at: number };
/** ذاكرة مشروع (آخر رد أو بث لنطاقه)؛ error = سبب رفض آخر أمر من هذي النافذة */
export interface MemoryInfo {
  dir: string | null;
  entries: MemoryEntry[];
  error?: string;
  at: number;
}
/** المهام المجدولة لمشروع (آخر رد أو بث لنطاقه) */
export interface SchedulesInfo {
  dir: string;
  schedules: TaskSchedule[];
  error?: string;
}
/** لوحة مهام مشروع (آخر رد أو بث لنطاقه)؛ error = سبب رفض آخر أمر من هذي النافذة */
export interface TasksInfo {
  dir: string;
  tasks: ProjectTask[];
  error?: string;
  at: number;
}
/** تجهيز «افتح طلب دمج» (آخر رد للجلسة) */
export type PrDraft = Omit<Extract<ServerEvent, { type: "pr-draft" }>, "type"> & { at: number };
/** نتيجة تجهيز أو فتح طلب الدمج (آخر رد للجلسة)؛ at يميّز الردود */
export type PrResult = Omit<Extract<ServerEvent, { type: "pr-result" }>, "type"> & { at: number };
/** رد /usage: اليوم والأسبوع (كل الجلسات) وحدود الخطة لو متوفرة */
export type UsageReport = Extract<ServerEvent, { type: "usage-report" }>;
/** رد صفحة الاستهلاك: النشاط وحدود كل محرّك */
export type EngineStatsData = Extract<ServerEvent, { type: "engine-stats" }>;
/** سؤال الحَكَم عن محاولات مهمة: شغّال، أو آخر خطأ */
export type JudgeState = { running: boolean; error?: string };
export type AuditLogData = Extract<ServerEvent, { type: "audit-log" }>;
export type UsagePageData = Extract<ServerEvent, { type: "usage-page" }>;
/** حالة استنساخ واحد (بمعرّف النافذة) */
export type CloneState =
  | { state: "running"; percent: number | null; phase: string; line: string }
  /** نزل وينتظر المستخدم يختار مكانه؛ error = ما انتقل للمكان المختار */
  | { state: "staged"; error?: string }
  | { state: "placing" }
  | { state: "done"; path: string }
  | { state: "failed"; error: string; cancelled?: boolean };

export type DirListing = Extract<ServerEvent, { type: "dir-listing" }>;

/** الواجهة من المستمع البعيد (الجوال): الاتصال بتوقيع مفتاح الجهاز بدل الرمز */
const REMOTE_MODE = typeof window !== "undefined" && isRemoteMode();
const WS_URL = REMOTE_MODE ? remoteWsUrl() : ((typeof window !== "undefined" ? (window as { seework?: { wsUrl?: string } }).seework?.wsUrl : undefined) ?? import.meta.env.VITE_SEEWORK_WS ?? "ws://127.0.0.1:4317");

/**
 * رمز الاتصال: في Electron تمرره العملية الرئيسية عبر preload (window.seework.token)،
 * وفي وضع التطوير نجيبه من middleware حق Vite. نجيبه من جديد مع كل محاولة اتصال
 * لأن إعادة تشغيل الخادم تغيّر الرمز.
 */
async function fetchToken(): Promise<string> {
  const injected = (window as { seework?: { token?: string } }).seework?.token;
  if (injected) return injected;
  const res = await fetch(DEV_TOKEN_PATH, { cache: "no-store" });
  if (!res.ok) throw new Error(tx(`تعذّر جلب رمز الاتصال (${res.status})`, `Couldn't fetch the connection token (${res.status})`));
  return ((await res.json()) as { token: string }).token;
}

/** كل اللي يعرفه الاتصال غير المحادثات نفسها (feedState) */
export interface ServerView {
  connected: boolean;
  connection: ConnectionState;
  lastError: { message: string; engineFailure?: true } | null;
  dirListing: DirListing | null;
  engines: EnginesInfo | null;
  checking: boolean;
  folderInfo: FolderInfo | null;
  /** آخر رد على نافذة اختيار المجلد الأصلية (at يميّز الردود المتتالية) */
  nativeFolder: { path: string | null; error?: string; at: number } | null;
  /** قرارات الثقة المحفوظة (قسم «المجلدات الموثوقة» في الإعدادات)؛ null = ما وصلت بعد */
  trustList: { entries: TrustEntry[]; error?: string } | null;
  changes: Record<string, ChangesInfo>;
  /** جلسات طلبنا حذفها وننتظر الخادم: تختفي من القائمة فوراً وترجع لو فشل الحذف أو طلب تأكيداً */
  deleting: Record<string, true>;
  /** آخر طلب تأكيد ثاني من الخادم (حذف جلسة نسختها فيها تغييرات ما اندمجت) */
  confirm: WorkspaceConfirm | null;
  /** آخر نتيجة «حفظ ودمج» */
  result: WorkspaceResult | null;
  /** تأكيد التراجع عن أمر shell (فيه الملفات اللي تغيّرت بعد الأمر) */
  undoConfirm: UndoConfirm | null;
  rewindConfirm: RewindConfirm | null;
  /** ذاكرة كل مشروع (بمفتاحه)، ومفتاح مشروع كل جلسة */
  memory: Record<string, MemoryInfo>;
  memoryScopes: Record<string, string>;
  /** لكل مراجعة طلب دمج: نتيجة آخر تعليق أرسلناه */
  prComments: Record<string, PrCommentResult>;
  toolkitFile: { file: string; content?: ToolkitFile; error?: string } | null;
  apps: AppConnectorState[] | null;
  toolkitSaved: { file?: string; error?: string; at: number } | null;
  toolkit: { dir?: string; items: ToolkitItem[] } | null;
  prFailures: Record<string, PrFailure[]>;
  checksConfig: Record<string, ChecksConfigInfo>;
  /** لوحة مهام كل مشروع (بمفتاحه)، ومفتاح مشروع كل جلسة طلبتها */
  tasks: Record<string, TasksInfo>;
  schedules: Record<string, SchedulesInfo>;
  automations: Record<string, AutomationsInfo>;
  links: Record<string, LinksInfo>;
  /** خريطة كل مشروع بمحادثته اللي طلبتها */
  arch: Record<string, ArchState>;
  /** صفحة الأمان لكل مشروع (scope) */
  safety: Record<string, SafetyInfo>;
  taskScopes: Record<string, string>;
  prDrafts: Record<string, PrDraft>;
  prResults: Record<string, PrResult>;
  /** أوامر المحرّك وSkills حقته لكل جلسة (تتجدد كل ما انفتحت القائمة، ويدفعها المحرّك لو تغيّرت) */
  commands: Record<string, EngineCommand[]>;
  /** آخر تقرير /usage لكل جلسة */
  usage: Record<string, UsageReport>;
  /** آخر رد لصفحة الاستهلاك؛ pending = طلبنا تحديثاً ولسا ما وصل الرد الكامل */
  engineStats: EngineStatsData | null;
  /** آخر 30 يوم دائماً (للاختيار التلقائي): engineStats يتغيّر مع مدة صفحة الوكلاء */
  monthStats: EngineStatsData | null;
  judging: Record<string, JudgeState>;
  /** خطة الفريق لكل مشروع بمفتاح لوحته */
  teamPlans: Record<string, TeamPlanState>;
  auditLog: AuditLogData | null;
  usagePage: UsagePageData | null;
  /** الاستنساخات اللي طلبناها (بمعرّف كل نافذة) */
  clones: Record<string, CloneState>;
  /** حالة التحقق من التحديثات (يرسلها الخادم عند الاتصال وبعد كل تغيير) */
  updates: UpdateInfo | null;
  preferences: Preferences | null;
  codexAuth: CodexAuthState;
  openCodeKey: { saved: boolean; error?: string } | null;
  providers: ProvidersState | null;
  claudeAuth: { info: ClaudeAuthInfo; error?: string; at: number } | null;
  /** وكلاء ACP المضافين من الإعدادات، وسبب رفض آخر طلب أو معرّف آخر حفظ (للطالب بس) */
  acpAgents: { agents: CustomAcpAgentInfo[]; error?: string; savedId?: string; at: number } | null;
  /** نتيجة آخر «اختبار المفتاح» */
  keyTest: { result: ClaudeKeyTest; message: string } | null;
  /** قائمة نماذج Claude من المحرّك؛ قبل ما تنعرف: القائمة الاحتياطية */
  modelsByEngine: Partial<Record<Engine, ModelChoice[]>>;
  /**
   * صندوق الصادر: رسائل وقرارات تنتظر الاتصال أو تأكيد الخادم. قرار واحد لكل بطاقة (يمنع الضغطة الثانية
   * حتى قبل ما يرسم React البطاقة مقفلة)
   */
  outbox: readonly OutboxItem[];
}

export type ServerSnapshot = State & ServerView;
export type ServerClient = ReturnType<typeof createServerClient>;

/**
 * الاتصال بالخادم وحالته، بدون React: يستقبل الأحداث ويحدّث الحالة ويرسل الأوامر.
 * useServer يوصله بالشاشات. ما يتصل لين ينادى start.
 */
export function createServerClient() {
  let feed: State = emptyState();
  let view: ServerView = {
    connected: false,
    connection: { state: "reconnecting", retryAt: Date.now(), attempt: 0 },
    lastError: null,
    dirListing: null,
    engines: null,
    checking: false,
    folderInfo: null,
    nativeFolder: null,
    trustList: null,
    changes: {},
    deleting: {},
    confirm: null,
    result: null,
    undoConfirm: null,
    rewindConfirm: null,
    memory: {},
    memoryScopes: {},
    prComments: {},
    toolkitFile: null,
    apps: null,
    toolkitSaved: null,
    toolkit: null,
    prFailures: {},
    checksConfig: {},
    tasks: {},
    schedules: {},
    automations: {},
    links: {},
    arch: {},
    safety: {},
    taskScopes: {},
    prDrafts: {},
    prResults: {},
    commands: {},
    usage: {},
    engineStats: null,
    monthStats: null,
    judging: {},
    teamPlans: {},
    auditLog: null,
    usagePage: null,
    clones: {},
    updates: null,
    preferences: null,
    codexAuth: null,
    openCodeKey: null,
    providers: null,
    claudeAuth: null,
    acpAgents: null,
    keyTest: null,
    modelsByEngine: {},
    outbox: [],
  };
  let snapshot: ServerSnapshot = { ...feed, ...view };
  const listeners = new Set<() => void>();
  const changed = () => {
    snapshot = { ...feed, ...view };
    for (const listener of listeners) listener();
  };
  const dispatch = (action: Action) => {
    const next = reducer(feed, action);
    if (next === feed) return;
    feed = next;
    changed();
  };
  const setter = <K extends keyof ServerView>(key: K) => (value: ServerView[K] | ((prev: ServerView[K]) => ServerView[K])) => {
    const next = typeof value === "function" ? (value as (prev: ServerView[K]) => ServerView[K])(view[key]) : value;
    if (Object.is(next, view[key])) return;
    view = { ...view, [key]: next };
    changed();
  };
  const setConnected = setter("connected");
  const setConnection = setter("connection");
  const setLastError = setter("lastError");
  const setDirListing = setter("dirListing");
  const setEngines = setter("engines");
  const setChecking = setter("checking");
  const setFolderInfo = setter("folderInfo");
  const setNativeFolder = setter("nativeFolder");
  const setTrustList = setter("trustList");
  const setChanges = setter("changes");
  const setDeleting = setter("deleting");
  const setConfirm = setter("confirm");
  const setResult = setter("result");
  const setUndoConfirm = setter("undoConfirm");
  const setRewindConfirm = setter("rewindConfirm");
  const setMemory = setter("memory");
  const setMemoryScopes = setter("memoryScopes");
  const setPrComments = setter("prComments");
  const setToolkitFile = setter("toolkitFile");
  const setApps = setter("apps");
  const setToolkitSaved = setter("toolkitSaved");
  const setToolkit = setter("toolkit");
  const setPrFailures = setter("prFailures");
  const setChecksConfig = setter("checksConfig");
  const setTasks = setter("tasks");
  const setSchedules = setter("schedules");
  const setAutomations = setter("automations");
  const setLinks = setter("links");
  const setArch = setter("arch");
  const setSafety = setter("safety");
  const setTaskScopes = setter("taskScopes");
  const setPrDrafts = setter("prDrafts");
  const setPrResults = setter("prResults");
  const setCommands = setter("commands");
  const setUsage = setter("usage");
  const setEngineStats = setter("engineStats");
  const setMonthStats = setter("monthStats");
  const setJudging = setter("judging");
  const setTeamPlans = setter("teamPlans");
  const setAuditLog = setter("auditLog");
  const setUsagePage = setter("usagePage");
  const setClones = setter("clones");
  const setUpdates = setter("updates");
  const setPreferences = setter("preferences");
  const setCodexAuth = setter("codexAuth");
  const setOpenCodeKey = setter("openCodeKey");
  const setProviders = setter("providers");
  const setClaudeAuth = setter("claudeAuth");
  const setAcpAgents = setter("acpAgents");
  const setKeyTest = setter("keyTest");
  const setModelsByEngine = setter("modelsByEngine");
  const setOutboxItems = setter("outbox");

  let socket: WebSocket | null = null;
  let retryNow = () => {};
  /** نقل محادثات وتقارير وأوامر تنتظر رد الخادم */
  const moveWaiters = new Map<string, (error: string | null) => void>();
  let reportWaiter: { key: string; done: (r: SessionReport) => void } | null = null;
  const commandWaiters = new Map<string, ((r: { commands: EngineCommand[]; error?: string }) => void)[]>();
  /**
   * صندوق الصادر: رسائل وقرارات تنتظر الاتصال أو تأكيد الخادم. قرار واحد لكل بطاقة (يمنع الضغطة الثانية
   * حتى قبل ما ترسم الواجهة البطاقة مقفلة)
   */
  const outbox = new Outbox((items) => setOutboxItems(items));
  /** حذف طلبناه وانقطع الاتصال قبل تأكيده: نحسمه بأول sync بعد الرجوع */
  let unconfirmedDeletes: Record<string, true> = {};
  /** جلسات طلبنا سجلها في هذا الاتصال، حتى ما نكرر الطلب قبل ما يوصل الرد */
  const requested = new Set<string>();
  /** رسائل المستخدم اللي تنتظر تأكيد الخادم؛ مربع الكتابة ما يمسح النص قبله */
  const prompts = new PromptTracker();
  /** بدء جلسات برسالتها الأولى ننتظر تأكيدها؛ منفصلة عن prompts لأنها ما تكمّل من صندوق الصادر لو انقطع الاتصال */
  const starts = new PromptTracker();
  /** آخر seq طبّقناه لكل جلسة محمّلة، ومعرّف تشغيل الخادم (epoch) في آخر اتصال */
  const seqs = new SeqTracker();
  let epoch: string | null = null;

  /** يبدأ الاتصال ويعيده لحاله؛ الراجع يوقفه */
  const start = (): (() => void) => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    let tokenFailing = false;
    let attempt = 0;
    let connecting = false;
    /** الجهاز البعيد فشل يتحقق 3 مرات ورا بعض: ما نعيد الاتصال لحالنا (بس بزر «أعد المحاولة») */
    let halted = false;
    const authFailures = new AuthFailures();
    /** المحاولة الجاية بتأخير يتضاعف (مع jitter)، وبدون شبكة نعرض «منقطع» */
    const schedule = () => {
      if (stopped || halted) return;
      clearTimeout(retry);
      const delay = backoffDelay(attempt++);
      setConnection(typeof navigator !== "undefined" && navigator.onLine === false ? { state: "offline" } : { state: "reconnecting", retryAt: Date.now() + delay, attempt });
      retry = setTimeout(() => void connect(), delay);
    };
    /** اتصال حالاً (online، رجوع الصفحة، «أعد المحاولة الحين») لو ما فيه اتصال شغّال */
    const now = () => {
      if (stopped || halted || connecting) return;
      const ws = socket;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
      clearTimeout(retry);
      void connect();
    };
    retryNow = () => {
      if (halted) {
        halted = false;
        authFailures.reset();
        attempt = 0;
      }
      now();
    };
    /** ما وصل شي 45 ثانية: الاتصال ميت؛ نتركه ونبدأ غيره بدون انتظار إغلاقه */
    const liveness = new Liveness(() => {
      const ws = socket;
      if (ws) drop(ws);
    });
    /** clean=false (أداة التطوير): بدون close، كأن الشبكة انقطعت؛ الخادم يكتشفه بالنبض */
    const drop = (ws: WebSocket, clean = true) => {
      const closed = ws.onclose;
      ws.onclose = null;
      ws.onmessage = null;
      ws.onopen = null;
      if (clean) {
        try {
          ws.close();
        } catch {
          // مقفل أصلاً
        }
      }
      closed?.call(ws, new Event("close") as CloseEvent);
    };
    /** أداة التطوير offline(seconds): ما فيه محاولة اتصال قبل هالوقت */
    let blockedUntil = 0;
    const devTools = import.meta.env.DEV
      ? installDevConnectionTools(window as unknown as Parameters<typeof installDevConnectionTools>[0], {
        drop: () => {
          const ws = socket;
          if (ws && ws.onclose) drop(ws, false);
        },
        block: (ms) => {
          blockedUntil = Date.now() + ms;
        },
      })
      : undefined;
    const wake = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const ws = socket;
      // راجعين من الخلفية والاتصال «مفتوح» بس ما وصل منه شي من زمان: ميت
      if (ws && ws.readyState === WebSocket.OPEN) {
        if (liveness.stale()) drop(ws);
        return;
      }
      attempt = 0;
      now();
    };
    const offline = () => {
      if (socket?.readyState !== WebSocket.OPEN) setConnection({ state: "offline" });
    };
    window.addEventListener("online", wake);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", wake);
    const connect = async () => {
      const blocked = blockedUntil - Date.now();
      if (blocked > 0) {
        clearTimeout(retry);
        setConnection({ state: "offline" });
        retry = setTimeout(() => {
          attempt = 0;
          void connect();
        }, blocked);
        return;
      }
      connecting = true;
      let protocols: string[];
      /** الخادم البعيد عطانا challenge: الانقفال قبل الفتح بعدها رفض مصادقة، مو شبكة */
      let challengeOk = false;
      try {
        // البعيد: challenge جديد موقّع بمفتاح الجهاز لكل اتصال. المحلي: الرمز
        // WS_RESUME_PROTOCOL: أول رسالة منّا resume (بعد sync)، فالخادم يحجز أحداث الجلسات لينها بدون مهلة
        protocols = REMOTE_MODE ? await deviceProtocols() : [WS_PROTOCOL, WS_TOKEN_PREFIX + (await fetchToken()), WS_RESUME_PROTOCOL];
        challengeOk = REMOTE_MODE;
      } catch (err) {
        // الخادم يعيد التشغيل أو لسا ما كتب الرمز؛ نحاول مرة ثانية. نبلّغ عن أول فشل في كل سلسلة فقط
        if (!tokenFailing) reportClientError("fetch-token", err, { level: "warn" });
        tokenFailing = true;
        connecting = false;
        schedule();
        return;
      }
      tokenFailing = false;
      connecting = false;
      if (stopped || halted) return;
      let opened = false;
      // الرمز في Sec-WebSocket-Protocol مو في الرابط، لأن الروابط تنحفظ في السجلات
      const ws = new WebSocket(WS_URL, protocols);
      socket = ws;
      ws.onopen = () => {
        opened = true;
        attempt = 0;
        liveness.touch();
        setConnection({ state: "connected" });
        setConnected(true);
        setClientLogSink((cmd) => ws.send(JSON.stringify(cmd)));
      };
      ws.onclose = (ev) => {
        liveness.stop();
        // الجهاز البعيد: رفض مصادقة (مسحوب أو توقيع غلط، ما نفرّق بينهم) 3 مرات ورا بعض = نوقف ونعرض «ربط من جديد».
        // المفتاح يبقى لين يضغط المستخدم الزر، فانقطاع شبكة غريب ما يمسح الربط
        if (REMOTE_MODE && isAuthFailure({ opened, challengeOk, code: ev?.code, online: typeof navigator === "undefined" || navigator.onLine !== false, revokedCode: REMOTE_CLOSE.revoked }) && authFailures.fail()) halted = true;
        setConnected(false);
        setClientLogSink(null);
        // رسائل انرسلت وما تأكدت: تكمّل من الصندوق (تنعاد بنفس المعرّف لما يرجع الاتصال)
        prompts.disconnected((cmd) => {
          const prompt = cmd as Extract<ClientCommand, { type: "prompt" }> & { clientId: string };
          outbox.adopt({ id: prompt.clientId, sessionId: prompt.sessionId, kind: "prompt", cmd: prompt, text: prompt.text, ...(prompt.attachments?.length ? { attachments: prompt.attachments } : {}) });
        });
        // بدء جلسة برسالة ما تأكد: يُرفض والنص يبقى في المربع (ما نعيد إنشاء جلسة تلقائياً)
        starts.disconnected();
        outbox.disconnected();
        // نقل ما وصل رده: الـ sync الجاي يبيّن وين صارت المحادثة
        for (const done of [...moveWaiters.values()]) done(tx("انقطع الاتصال قبل التأكد من النقل. تحقق من مكان المحادثة بعد عودة الاتصال.", "The connection dropped before the move was confirmed. Check where the chat is once it’s back."));
        // حذف ما وصل تأكيده: الجلسة ترجع للقائمة الحين، والـ sync الجاي يحسم هل انحذفت فعلاً
        if (Object.keys(view.deleting).length) {
          unconfirmedDeletes = { ...unconfirmedDeletes, ...view.deleting };
          setDeleting({});
          setLastError({ message: tx(DELETE_UNCONFIRMED_MESSAGE, "The connection dropped before the server confirmed deleting the session, so it was put back in the list. If it's still there once you're reconnected, delete it again.") });
        }
        if (halted) {
          clearTimeout(retry);
          return setConnection({ state: "unverified" });
        }
        schedule();
      };
      ws.onmessage = (m) => {
        liveness.touch();
        // أول رسالة من الخادم = الجهاز اتحقق منه
        authFailures.reset();
        const event = JSON.parse(m.data) as ServerEvent;
        if (event.type === "ping") return void sendIfOpen(ws, { type: "pong" });
        // أحداث الجلسات المرقّمة: بالترتيب بالضبط؛ المكرر ينرمى، وبعد فجوة نطلب resume
        const seq = (event as { seq?: unknown }).seq;
        const sid = (event as { sessionId?: unknown }).sessionId;
        if (typeof seq === "number" && typeof sid === "string") {
          const verdict = seqs.accept(sid, seq);
          if (verdict === "drop") return;
          if (verdict === "gap") {
            const lastSeq = seqs.lastOf(sid) ?? 0;
            if (seqs.requestResume(sid)) sendIfOpen(ws, { type: "resume", sessions: [{ sessionId: sid, lastSeq }] });
            return;
          }
        }
        if (event.type === "resumed") return seqs.set(event.sessionId, event.lastSeq);
        if (event.type === "resync") {
          seqs.forget(event.sessionId);
          requested.delete(event.sessionId);
          return dispatch({ type: "unload", sessionId: event.sessionId });
        }
        if (event.type === "history") seqs.set(event.sessionId, event.lastSeq ?? Math.max(0, ...event.events.map((e) => e.seq ?? 0)));
        // أحداث الطرفية (والمخرجات كثيرة) تروح لمخزنها مباشرة بدون الـ reducer
        // إعداد المحرّكات (تثبيت/دخول/تحديث) يتابع طرفيته قبل ما تروح لمخزن الطرفيات
        if (engineSetupStore.handle(event)) return;
        if (voiceRecorder.handle(event)) return;
        // الوصول البعيد (للاتصالات المحلية بس) في مخزنه
        if (remoteStore.handle(event)) return;
        if (pushStore.handle(event)) return;
        if (terminalStore.handle(event)) return;
        if (browserStore.handle(event) || pageTestStore.handle(event) || runErrorStore.handle(event)) return;
        if (issuesStore.handle(event)) return;
        if (gitStore.handle(event) || filesStore.handle(event)) return;
        if (summaryStore.handle(event)) return;
        if (taskQueueStore.handle(event)) return;
        if (instructionsStore.handle(event)) return;
        if (importStore.handle(event)) return;
        // الرد وهو ينكتب: مخزن مستقل، فما ينرسم إلا سطره بدل المحادثة كاملة مع كل جزء
        if (liveReplies.handle(event)) return;
        if (mediaStore.handle(event)) return;
        // ack أو تأكيد أو رفض لعنصر في الصندوق: الفقاعة (أو البطاقة) تتحدّث
        const fromOutbox = outbox.handle(event);
        if (fromOutbox) {
          const { item, done } = fromOutbox;
          // قرار ما تنفّذ (مو لأنه انحل قبله): البطاقة ترجع تقبل قرار
          if (!done && !item.stale && item.requestId && item.kind !== "answer") dispatch({ type: "approval-unsubmitted", sessionId: item.sessionId, id: item.requestId });
          return;
        }
        if (event.type === "ack") return;
        // تأكيد أو رفض رسالة ننتظرها: الرفض ينعرض في مربع الكتابة جنب النص، مو في المحادثة
        // بدء جلسة برسالة أولى له متتبّعه؛ باقي التأكيدات (ومنها المتأخرة) لمتتبّع الرسائل
        const startAck = (event.type === "prompt-ack" || event.type === "error") && !!event.clientId && starts.has(event.clientId);
        if (startAck ? starts.handle(event) : prompts.handle(event)) return;
        if (event.type === "error" && !event.sessionId) setLastError(event);
        // الحذف ما تم (خطأ أو طلب تأكيد): ترجع الجلسة للقائمة. وبعد الحذف ما عاد فيه شي ننتظره
        if ((event.type === "error" || event.type === "workspace-confirm" || event.type === "session-deleted") && event.sessionId) {
          const id = event.sessionId;
          // خطأ الحذف يظهر في الشريط العلوي (خطأ رسالة عادية يظهر في المحادثة بس)
          if (event.type === "error" && view.deleting[id]) setLastError(event);
          setDeleting((d) => (d[id] ? without(d, id) : d));
        }
        if (event.type === "dir-listing") return setDirListing(event);
        if (event.type === "acp-agents") {
          // قائمة المحرّكات المشتركة (ENGINES) تتحدّث قبل الحالة، فكل مكان يقرأها يشوف الوكلاء المضافين
          setCustomEngines(event.agents);
          return setAcpAgents({ agents: event.agents, ...(event.error ? { error: event.error } : {}), ...(event.savedId ? { savedId: event.savedId } : {}), at: Date.now() });
        }
        if (event.type === "engines-status") {
          setChecking(false);
          return setEngines({ statuses: event.statuses, checkedAt: event.checkedAt, git: event.git });
        }
        if (event.type === "folder-info") return setFolderInfo(event.info);
        if (event.type === "native-folder") return setNativeFolder({ path: event.path, ...(event.error ? { error: event.error } : {}), at: Date.now() });
        if (event.type === "toolkit-file") return setToolkitFile({ file: event.file, ...(event.content ? { content: event.content } : {}), ...(event.error ? { error: event.error } : {}) });
        if (event.type === "apps") return setApps(event.apps);
        if (event.type === "toolkit-saved") return setToolkitSaved({ at: Date.now(), ...(event.file ? { file: event.file } : {}), ...(event.error ? { error: event.error } : {}) });
        if (event.type === "toolkit") return setToolkit({ items: event.items, ...(event.dir !== undefined ? { dir: event.dir } : {}) });
        if (event.type === "trust-list") return setTrustList({ entries: event.entries, ...(event.error ? { error: event.error } : {}) });
        if (event.type === "workspace-changes") return setChanges((c) => ({ ...c, [event.sessionId]: { files: event.files, error: event.error, at: Date.now() } }));
        if (event.type === "move-result") {
          // تعديلات المجلد القديم ما تخص المكان الجديد
          if (event.ok) {
            setChanges((c) => (c[event.sessionId] ? without(c, event.sessionId) : c));
            setArch((m) => (m[event.sessionId] ? without(m, event.sessionId) : m));
          }
          moveWaiters.get(event.sessionId)?.(event.ok ? null : (event.message ?? tx("لم تنتقل المحادثة.", "The chat wasn’t moved.")));
          return;
        }
        if (event.type === "commands") {
          setCommands((c) => ({ ...c, [event.sessionId]: event.commands }));
          const waiting = commandWaiters.get(event.sessionId);
          commandWaiters.delete(event.sessionId);
          for (const w of waiting ?? []) w({ commands: event.commands, ...(event.error ? { error: event.error } : {}) });
          return;
        }
        if (event.type === "session-report") {
          if (reportWaiter?.key === `${event.sessionId}:${event.kind}:${event.lang}`) reportWaiter.done(event);
          return;
        }
        if (event.type === "usage-report") return setUsage((u) => ({ ...u, [event.sessionId]: event }));
        if (event.type === "usage-page") return setUsagePage(event);
        if (event.type === "engine-stats") {
          if (event.days === 30) setMonthStats(event);
          return setEngineStats(event);
        }
        if (event.type === "team-plan") {
          const { scope, running, plan, started, error } = event;
          return setTeamPlans((m) => ({ ...m, [scope]: { running, ...(plan ? { plan } : {}), ...(started ? { started } : {}), ...(error ? { error } : {}), at: Date.now() } }));
        }
        if (event.type === "judge") {
          return setJudging((m) => ({ ...m, [`${event.scope}:${event.taskId}`]: { running: event.running, ...(event.error ? { error: event.error } : {}) } }));
        }
        if (event.type === "audit-log") return setAuditLog(event);
        if (event.type === "clone-progress")
          return setClones((c) => {
            const prev = c[event.cloneId];
            // سطر بلا نسبة (تحذير مثلاً) يحدّث السطر ويخلي آخر نسبة ومرحلة
            const keep = prev?.state === "running" ? prev : { percent: null, phase: "" };
            return { ...c, [event.cloneId]: { state: "running", percent: event.percent ?? keep.percent, phase: event.phase || keep.phase, line: event.line } };
          });
        if (event.type === "clone-staged") return setClones((c) => ({ ...c, [event.cloneId]: { state: "staged", ...(event.error ? { error: event.error } : {}) } }));
        if (event.type === "clone-done") return setClones((c) => ({ ...c, [event.cloneId]: { state: "done", path: event.path } }));
        if (event.type === "clone-failed") return setClones((c) => ({ ...c, [event.cloneId]: { state: "failed", error: event.error, ...(event.cancelled ? { cancelled: true } : {}) } }));
        if (event.type === "claude-auth") return setClaudeAuth({ info: event.info, ...(event.error ? { error: event.error } : {}), at: Date.now() });
        if (event.type === "codex-auth") return setCodexAuth({ info: event.info, ...(event.error ? { error: event.error } : {}) });
        if (event.type === "opencode-key") return setOpenCodeKey({ saved: event.saved, ...(event.error ? { error: event.error } : {}) });
        if (event.type === "providers") return setProviders({ providers: event.providers, ...(event.error ? { error: event.error } : {}), ...(event.savedId ? { savedId: event.savedId } : {}), at: Date.now() });
        if (event.type === "updates") return setUpdates(event.info);
        if (event.type === "preferences") return setPreferences(event.prefs);
        if (event.type === "claude-key-test") return setKeyTest({ result: event.result, message: event.message });
        if (event.type === "workspace-confirm") return setConfirm(event);
        if (event.type === "workspace-result") return setResult(event);
        if (event.type === "shell-undo-confirm") return setUndoConfirm(event);
        if (event.type === "rewind-confirm") return setRewindConfirm(event);
        if (event.type === "pr-comment-result") {
          const { type: _t, sessionId: _s, id, ...result } = event;
          return setPrComments((m) => ({ ...m, [id]: { ...result, at: Date.now() } }));
        }
        if (event.type === "pr-failures") return setPrFailures((m) => ({ ...m, [event.sessionId]: event.failures }));
        if (event.type === "checks-config") {
          const { type: _t, sessionId, ...config } = event;
          return setChecksConfig((c) => ({ ...c, [sessionId]: { ...config, at: Date.now() } }));
        }
        if (event.type === "pr-draft") {
          const { type: _t, ...draft } = event;
          return setPrDrafts((m) => ({ ...m, [event.sessionId]: { ...draft, at: Date.now() } }));
        }
        if (event.type === "pr-result") {
          const { type: _t, ...result } = event;
          return setPrResults((m) => ({ ...m, [event.sessionId]: { ...result, at: Date.now() } }));
        }
        if (event.type === "app-control") return emitAppControl(event.action);
        if (event.type === "reminder") {
          // تطبيق سطح المكتب عرضه إشعار ويندوز، والجوال يوصله من الخادم
          if (!event.native && !isRemoteMode()) showNotification(event.title, event.detail ?? tx("تذكير", "Reminder"), `seework-reminder-${event.id}`, openTasks, false);
          return;
        }
        if (event.type === "arch-map") {
          // الفشل يبقي الخريطة السابقة معروضة
          return setArch((m) => ({ ...m, [event.sessionId]: event.map ? { map: event.map } : { ...(m[event.sessionId]?.map ? { map: m[event.sessionId]!.map! } : {}), error: event.error ?? "" } }));
        }
        if (event.type === "safety") {
          return setSafety((m) => ({ ...m, [event.scope]: { dir: event.dir, state: event.state, ...(event.error ? { error: event.error } : {}), ...(event.started ? { started: true as const } : {}) } }));
        }
        if (event.type === "links") {
          return setLinks((m) => ({ ...m, [event.scope]: { dir: event.dir, links: event.links, ...(event.error ? { error: event.error } : {}), at: Date.now() } }));
        }
        if (event.type === "automations") {
          return setAutomations((m) => ({ ...m, [event.scope]: { dir: event.dir, rules: event.rules, ...(event.error ? { error: event.error } : {}), at: Date.now() } }));
        }
        if (event.type === "schedules") {
          return setSchedules((m) => ({ ...m, [event.scope]: { dir: event.dir, schedules: event.schedules, ...(event.error ? { error: event.error } : {}) } }));
        }
        if (event.type === "tasks") {
          // لوحة «عام» تمر عبر أي جلسة، فما تصير لوحة مشروعها
          if (event.scope !== GENERAL_BOARD) setTaskScopes((m) => (m[event.sessionId] === event.scope ? m : { ...m, [event.sessionId]: event.scope }));
          return setTasks((m) => ({ ...m, [event.scope]: { dir: event.dir, tasks: event.tasks, ...(event.error ? { error: event.error } : {}), at: Date.now() } }));
        }
        if (event.type === "memory") {
          // العامة لكل المحادثات: ما تبدّل ذاكرة مشروع هذي المحادثة
          if (event.scope !== GENERAL_MEMORY) setMemoryScopes((m) => (m[event.sessionId] === event.scope ? m : { ...m, [event.sessionId]: event.scope }));
          return setMemory((m) => ({ ...m, [event.scope]: { dir: event.dir, entries: event.entries, ...(event.error ? { error: event.error } : {}), at: Date.now() } }));
        }
        if (event.type === "models") return event.models.length ? setModelsByEngine((m) => ({ ...m, [event.engine]: event.models })) : undefined;
        if (event.type === "sync") {
          requested.clear();
          const { deleted } = settleDeletes(unconfirmedDeletes, event.sessionIds);
          unconfirmedDeletes = {};
          // نفس تشغيل الخادم: الجلسات المحمّلة تكمّل من آخر seq بدل ما ينطلب سجلها كامل. تشغيل جديد: كله من جديد
          const same = !!event.epoch && event.epoch === epoch;
          epoch = event.epoch ?? null;
          const alive = new Set(event.sessionIds);
          if (!same) seqs.clear();
          const resume = same ? seqs.resumeList((id) => !!feed.loaded[id] && alive.has(id)) : [];
          dispatch({ type: "event", event });
          if (resume.length) dispatch({ type: "keep-loaded", ids: resume.map((r) => r.sessionId) });
          // resume حتى لو فاضي: الخادم يبدأ البث الحي لهالاتصال بعده
          sendIfOpen(ws, { type: "resume", sessions: resume });
          // الصندوق بعد resume: نفس الخادم ينعاد كل شي بنفس المعرّف، وتشغيل جديد ينرسل اللي ما انرسل أبداً
          outbox.flush(ws, same, (id) => alive.has(id));
          // انحذفت فعلاً قبل الانقطاع: تختفي بدون «ضاعت بإعادة تشغيل الخادم»
          for (const sessionId of deleted) dispatch({ type: "forget", sessionId });
          return;
        }
        dispatch({ type: "event", event });
      };
    };
    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      liveness.stop();
      devTools?.();
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", wake);
      socket?.close();
    };
  };

  /** false = ما انرسل (الجلسة منقطعة أو الاتصال مو مفتوح) */
  const send = (cmd: ClientCommand): boolean => {
    // الجلسة المنقطعة ما عاد لها وجود في الخادم؛ لا نرسل لها شي
    if ("sessionId" in cmd && feed.lost[cmd.sessionId]) return false;
    // قرار (موافقة، رفض، جواب): يمر بالصندوق حتى لو الاتصال مقطوع، وينعاد بنفس المعرّف لين يأكّده الخادم
    if (cmd.type === "approve" || cmd.type === "reject" || cmd.type === "answer") {
      if (outbox.hasDecision(cmd.sessionId, cmd.id)) return false;
      const clientMsgId = newMsgId();
      outbox.add(socket, { id: clientMsgId, sessionId: cmd.sessionId, kind: cmd.type, cmd: { ...cmd, clientMsgId }, requestId: cmd.id });
      if (cmd.type !== "answer") dispatch({ type: "approval-submitted", sessionId: cmd.sessionId, id: cmd.id });
      return true;
    }
    if (!sendIfOpen(socket, cmd)) return false;
    if (cmd.type === "start-session") setLastError(null);
    if (cmd.type === "check-engines") setChecking(true);
    if (cmd.type === "inspect-folder") setFolderInfo(null);
    if (cmd.type === "place-clone") setClones((c) => ({ ...c, [cmd.cloneId]: { state: "placing" } }));
    if (cmd.type === "clone-repo") setClones((c) => ({ ...c, [cmd.cloneId]: { state: "running", percent: null, phase: tx("يبدأ الاستنساخ", "Starting clone"), line: "" } }));
    if (cmd.type === "get-usage-page") setUsagePage((p) => (p ? { ...p, pending: true } : p));
    return true;
  };
  /**
   * رسالة المستخدم: ينحل بعد ما يأكّد الخادم استلامها، ويُرفض برسالة عربية غير كذا (والنص يبقى في المربع).
   * ما نضيفها للمحادثة محلياً: الخادم يرجّعها كحدث user-text بعد ما يحفظها
   */
  const sendPrompt = (sessionId: string, text: string, attachments: Attachment[]): Promise<void> => {
    if (feed.lost[sessionId]) return Promise.reject(new Error(tx(NOT_SENT_MESSAGE, NOT_SENT_MESSAGE_EN)));
    if (queueOffline({ type: "prompt", sessionId, text, attachments })) return Promise.resolve();
    return prompts.send(socket, { type: "prompt", sessionId, text, attachments }).then(() => undefined);
  };

  /** رسالة وقت الشغل ومعها مرفقات: مثل sendPrompt، بس تنتظر دورها */
  const queuePrompt = (sessionId: string, text: string, attachments: Attachment[]): Promise<void> => {
    if (feed.lost[sessionId]) return Promise.reject(new Error(tx(NOT_SENT_MESSAGE, NOT_SENT_MESSAGE_EN)));
    if (queueOffline({ type: "prompt", sessionId, text, attachments, later: true })) return Promise.resolve();
    return prompts.send(socket, { type: "prompt", sessionId, text, attachments, later: true }).then(() => undefined);
  };

  /**
   * يبدأ جلسة ويرسل لها أول رسالة بأمر واحد (start-session مع prompt). ينحل بمعرّف الجلسة بعد ما يأكّد الخادم إن الرسالة انرسلت،
   * ويُرفض برسالة الخطأ لو ما انرسل الأمر أو فشل البدء أو الإرسال أو انقطع الاتصال قبل التأكيد
   */
  const startWithPrompt = (cmd: Omit<Extract<ClientCommand, { type: "start-session" }>, "clientId"> & { prompt: { text: string } }): Promise<string | undefined> => {
    return starts.send(socket, cmd).then((ack) => ack.sessionId);
  };

  /** الاتصال مقطوع: الرسالة تنحفظ في الصندوق («تنتظر الاتصال») والمربع ينمسح. false = الاتصال مفتوح، أرسلها عادي */
  const queueOffline = (prompt: Omit<Extract<ClientCommand, { type: "prompt" }>, "clientId">): boolean => {
    if (socket?.readyState === WebSocket.OPEN) return false;
    const id = newMsgId();
    outbox.add(null, { id, sessionId: prompt.sessionId, kind: "prompt", cmd: { ...prompt, clientId: id, clientMsgId: id }, text: prompt.text, ...(prompt.attachments?.length ? { attachments: prompt.attachments } : {}) });
    return true;
  };

  /** يشيل عنصر من الصندوق («تراجع» لقرار ما انرسل، أو «رجّعها للمربع»/«إخفاء» لعنصر فشل) */
  const dropOutbox = (id: string): OutboxItem | undefined => {
    const item = outbox.remove(id);
    if (item?.requestId && item.kind !== "answer") dispatch({ type: "approval-unsubmitted", sessionId: item.sessionId, id: item.requestId });
    return item;
  };

  /** يطلب سجل الجلسة مرة واحدة لكل اتصال */
  const loadHistory = (sessionId: string) => {
    if (feed.lost[sessionId] || requested.has(sessionId)) return;
    requested.add(sessionId);
    send({ type: "load-history", sessionId });
  };

  /** يطلب تقرير المحادثة. الطلب الأحدث بس هو اللي ينتظر الرد */
  const fetchReport = (sessionId: string, kind: ReportKind, lang: ReportLang): Promise<SessionReport> =>
    new Promise((resolve, reject) => {
      if (feed.lost[sessionId] || !send({ type: "export-session", sessionId, kind, lang })) return reject(new Error(tx("غير متصل بالخادم.", "Not connected to the server.")));
      const mine = {
        key: `${sessionId}:${kind}:${lang}`,
        done: (r: SessionReport) => {
          clearTimeout(timer);
          if (reportWaiter === mine) reportWaiter = null;
          resolve(r);
        },
      };
      const timer = setTimeout(() => {
        if (reportWaiter === mine) reportWaiter = null;
        reject(new Error(tx("لم يردّ الخادم بالتقرير.", "The server didn't reply with the report.")));
      }, 30_000);
      reportWaiter = mine;
    });

  /**
   * يطلب أوامر المحرّك لهذي الجلسة (يشغّل المحرّك لو ما اشتغل بعد)؛ ينحل بالقائمة، ويُرفض لو ما ردّ الخادم أو فشل المحرّك وما عندنا قائمة.
   */
  const fetchCommands = (sessionId: string): Promise<EngineCommand[]> =>
    new Promise((resolve, reject) => {
      if (feed.lost[sessionId] || !send({ type: "get-commands", sessionId })) return reject(new Error(tx("غير متصل بالخادم.", "Not connected to the server.")));
      const timer = setTimeout(() => {
        const list = commandWaiters.get(sessionId)?.filter((w) => w !== waiter);
        if (list?.length) commandWaiters.set(sessionId, list);
        else commandWaiters.delete(sessionId);
        reject(new Error(tx("لم يردّ الخادم بقائمة الأوامر.", "The server didn't reply with the command list.")));
      }, 40_000);
      const waiter = (r: { commands: EngineCommand[]; error?: string }) => {
        clearTimeout(timer);
        if (r.error && !r.commands.length) reject(new Error(r.error));
        else resolve(r.commands);
      };
      commandWaiters.set(sessionId, [...(commandWaiters.get(sessionId) ?? []), waiter]);
    });

  /**
   * الجلسة المنقطعة تنشال من الواجهة فقط؛ غيرها يحذفها الخادم (الوكيل والنسخة والملفات).
   * تختفي من القائمة فوراً (deleting)، وترجع لو الخادم طلب تأكيداً أو فشل الحذف
   */
  const deleteSession = (sessionId: string, confirmFiles?: number) => {
    if (feed.lost[sessionId]) return dispatch({ type: "forget", sessionId });
    if (!send({ type: "delete-session", sessionId, ...(confirmFiles !== undefined ? { confirmFiles } : {}) }))
      return setLastError({ message: tx("غير متصل بالخادم؛ لم تُحذف الجلسة. حاول بعد عودة الاتصال.", "Not connected to the server; the session wasn't deleted. Try again once the connection is back.") });
    setDeleting((d) => ({ ...d, [sessionId]: true }));
  };

  /** ينقل محادثة لمشروع ثاني. يرجع null لو تم، وإلا سبب المنع. report = السبب يطلع في الشريط العلوي بعد */
  const moveSession = (sessionId: string, dir: string, report?: boolean) =>
    new Promise<string | null>((resolve) => {
      const done = (error: string | null) => {
        moveWaiters.delete(sessionId);
        if (error && report) setLastError({ message: error });
        resolve(error);
      };
      if (moveWaiters.has(sessionId)) return resolve(null);
      moveWaiters.set(sessionId, done);
      if (!send({ type: "move-session", sessionId, dir })) done(tx("غير متصل بالخادم؛ لم تنتقل المحادثة. حاول بعد عودة الاتصال.", "Not connected to the server; the chat wasn’t moved. Try again when the connection is back."));
    });

  return {
    start,
    snapshot: () => snapshot,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    actions: {
      retryNow: () => retryNow(),
      /** «ربط من جديد» (الجهاز البعيد): المفتاح يروح والصفحة ترجع لشاشة الربط */
      relink: () => void forgetDevice().finally(() => location.reload()),
      clearConfirm: () => setConfirm(null),
      clearResult: () => setResult(null),
      clearUndoConfirm: () => setUndoConfirm(null),
      clearRewindConfirm: () => setRewindConfirm(null),
      clearKeyTest: () => setKeyTest(null),
      send,
      sendPrompt,
      startWithPrompt,
      dropOutbox,
      queuePrompt,
      loadHistory,
      deleteSession,
      moveSession,
      fetchCommands,
      fetchReport,
    },
  };
}
