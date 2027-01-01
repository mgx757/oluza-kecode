import { createServer, type IncomingMessage, type Server } from "node:http";
import { CommandDedupe, validMsgId } from "./commandDedupe.js";
import { DEFAULT_HEARTBEAT, Heartbeat, type HeartbeatOptions } from "./wsHeartbeat.js";
import { randomUUID } from "node:crypto";
import { DEFAULT_WS_LIMITS, WsClient, type WsLimits } from "./wsClient.js";
import { ReplayPool, type ReplayLimits } from "./replay.js";
import { DelegationLock, folderKey } from "./delegationLock.js";
import { DelegateEndpoint } from "./delegateEndpoint.js";
import { McpGate } from "./mcpGate.js";
import { launchMcp } from "./mcpServers.js";
import type { DelegationDeps } from "./delegation.js";
import type { AddressInfo } from "node:net";
import os from "node:os";
import { WebSocketServer, type WebSocket } from "ws";
import { PushNotifier } from "./remote/push.js";
import { deletePageTest, PageTestError, readPageTests, runningPageTest, runPageTests, savePageTest, stopAllPageTests, stopPageTests } from "./pageTests.js";
import { RunErrors } from "./runErrors.js";
import { boardOf } from "./taskBoards.js";
import { type PageTestDraft, cleanVisualEdit, VISUAL_PROPS, type Reminder, APP_CONNECTORS, isPushCommand, CLIENT_LOG_LIMIT_PER_MIN, ENGINES, ENGINE_SETUP_SCOPE, engineCaps, checkBrowserCommand, checkEngineSetupCommand, checkTerminalCommand, classifyEngineError, MAX_MESSAGE_BYTES, WS_PROTOCOL, createRateLimiter, isRemoteCommand, LOCAL_ONLY_ERROR, offersResume, REMOTE_CLOSE, remoteAllowed, type ClaudeAccount, type ClaudeAuthInfo, type ClientCommand, type Engine, type EnginePlan, type EngineSetupAction, type EngineStatus, type GitStatus, type LoginEngine, type ServerEvent, type BrowserCommand, type TerminalCommand } from "@seework/shared";
import { generateToken, removeTokenFile, tokenFromProtocolHeader, tokensEqual, writeTokenFile } from "./auth.js";
import { checkCustomEngine as realCheckCustomEngine, checkEngines as realCheckEngines, checkGit as realCheckGit, recheckEngine as realRecheckEngine, setupCommand } from "./engines/check.js";
import { acpAgent } from "./engines/acp-agents.js";
import { CustomAcpAgents } from "./engines/acp-custom.js";
import { createAdapter as realCreateAdapter, type AdapterDeps, type EngineAdapter } from "./engines/index.js";
import { codexAuthInfo, deleteCodexKey, saveCodexKey, setCodexAuthMode } from "./codexAuth.js";
import { deleteOpenCodeKey, openCodeKey, saveOpenCodeKey } from "./openCodeKey.js";
import { huomChoices, huomStatus } from "./engines/huom.js";
import { LOCAL_PROVIDERS, checkProviders, deleteProvider, freshProviders, hasSavedProviders, listProviders, saveProvider } from "./providers.js";
import { ClaudeAuth } from "./claudeAuth.js";
import { engineProvider, SIGN_IN_ENGINES } from "./engines/providers.js";
import { Connectors } from "./connectors.js";
import { Voice } from "./voice.js";
import { setConnectedApps } from "./mcpServers.js";
import { EngineWatch, signInStamp, verdictOf, type Verdict } from "./engineWatch.js";
import { claudeAccount as readClaudeAccount, claudeLogout, EngineLogin, type SpawnCli } from "./engineLogin.js";
import { createNativePicker, type NativePicker } from "./nativeFolder.js";
import { CloneManager, GIT_MISSING, type CloneEvent } from "./clone.js";
import { clip, getLogger, scope } from "./log.js";
import { trustOptions } from "./projectTrust.js";
import { runGh, type GhRunner } from "./pr.js";
import { isEngineFailure, Session, type SessionOptions } from "./session.js";
import { SessionStore, type SessionMeta } from "./store.js";
import { adoptCliRuns } from "./cliRuns.js";
import { chainHooks, taskFinished, TaskOutcomes } from "./taskChain.js";
import { TaskQueue } from "./taskQueue.js";
import { BrowserManager } from "./sessionBrowser.js";
import { findSource, openSource, saveSource } from "./browserSource.js";
import { saveVisual, splitVisual, undoVisual, visualTargets, type VisualUndo } from "./browserVisual.js";
import { previewUrlProblem } from "./agentPreview.js";
import { countUnmerged } from "./sessionUnmerged.js";
import { TerminalManager, setupShell, type SpawnPty } from "./terminal.js";
import { aggregateByProject, aggregateTurns, readTurnLogs } from "./usage.js";
import { engineStats, pruneStats } from "./engineStats.js";
import { auditLog, pruneAudit } from "./auditLog.js";
import { publicSchedules } from "./schedules.js";
import { readTasks } from "./tasks.js";
import { TaskScheduler } from "./taskScheduler.js";
import { AutomationWatcher } from "./automationWatch.js";
import { PrWatcher } from "./prWatch.js";
import { UpdateChecker } from "./updates.js";
import { PreferencesStore } from "./preferences.js";
import { outputStylePrompt } from "./outputStyle.js";
import { EngineChecks, requireSafeEndpoint } from "./serverEngineChecks.js";
import type { ServerCtx } from "./serverContext.js";
import { handleProjectCommand, isProjectCommand } from "./serverProject.js";
import { handleSessionCommand, handleStartSession, removeSession } from "./serverSession.js";
import { listImportable } from "./chatImport.js";
import { importChats, knownChats } from "./importChats.js";
import { probePlan } from "./planProbe.js";
import { RemoteAccess, remoteAttachmentProblem, type ClientOrigin, type RemoteOptions } from "./remote/index.js";

const log = scope("server");
const wsLog = scope("ws");
const uiLog = scope("ui");
const checkLog = scope("check");
const setupLog = scope("terminal");
const remoteLog = scope("remote");

/** حدود نص أخطاء الواجهة المكتوبة في السجل */
const UI_MAX_MESSAGE = 500;
const UI_MAX_STACK = 2000;

const CLAUDE_AUTH_COMMANDS = new Set<string>(["set-claude-auth", "save-claude-key", "delete-claude-key", "test-claude-key", "engine-login-start", "engine-login-code", "engine-login-cancel", "claude-logout"] satisfies ClaudeAuthCommand["type"][]);
type ClaudeAuthCommand = Extract<ClientCommand, { type: "set-claude-auth" | "save-claude-key" | "delete-claude-key" | "test-claude-key" | "engine-login-start" | "engine-login-code" | "engine-login-cancel" | "claude-logout" }>;

export interface ServerOptions {
  port: number;
  host: string;
  /** يعرض التذكير إشعار نظام (تطبيق سطح المكتب)؛ بدونه تعرضه الواجهة */
  onReminder?: (r: Reminder) => void;
  /** فاحص المحرّكات؛ يُستبدل في الاختبارات حتى لا تشتغل أدوات حقيقية */
  checkEngines?: () => Promise<EngineStatus[]>;
  /** كل كم نمر على المهام المجدولة (للاختبارات) */
  scheduleTickMs?: number;
  /** كل كم نمر على قواعد الأحداث (الاختبارات) */
  automationTickMs?: number;
  /** يفحص وكيل ACP مضاف واحد بعد إضافته أو تعديله؛ يُستبدل في الاختبارات */
  checkCustomEngine?: (engine: Engine) => Promise<EngineStatus | null>;
  /** إعادة فحص محرّك ما رد في وقته؛ الافتراضي الحقيقي بس لما فحص المحرّكات نفسه حقيقي */
  recheckEngine?: (engine: Engine) => Promise<EngineStatus | null>;
  /** وكلاء ACP المضافين من الإعدادات؛ الافتراضي acp-agents.json في مجلد البيانات */
  customAgents?: CustomAcpAgents;
  /** فاحص git (مثبّت والإصدار)؛ يُستبدل في الاختبارات */
  checkGit?: () => Promise<GitStatus>;
  /** رمز الاتصال؛ إذا ما انمرر يُولَّد رمز عشوائي جديد (في Electron تمرره العملية الرئيسية للواجهة عبر preload) */
  token?: string;
  /** إذا انمرر يُكتب الرمز في هذا الملف (لوضع التطوير) ويُحذف عند stop() */
  tokenFile?: string;
  /** أصل واجهة سطح المكتب الموثوق، إن وُجد. */
  desktopOrigin?: string;
  /** حد الرسالة الواحدة بالبايت؛ الافتراضي يناسب حد المرفقات، ويُغيَّر في الاختبارات فقط */
  maxPayload?: number;
  /** مجلد حفظ الجلسات؛ الافتراضي sessions داخل مجلد البيانات (SEEWORK_DATA_DIR) */
  sessionsDir?: string;
  /** يبني محوّل المحرّك؛ يُستبدل في الاختبارات بمحرّك وهمي */
  createAdapter?: (engine: Engine, deps: AdapterDeps) => EngineAdapter;
  /** يشغّل pty الطرفية؛ يُستبدل في الاختبارات */
  spawnPty?: SpawnPty;
  /** طريقة الاتصال بـ Claude ومفتاحه؛ تُستبدل في الاختبارات بمخزن في الذاكرة بدل مخزن كلمات المرور الحقيقي */
  claudeAuth?: ClaudeAuth;
  /** يشغّل أوامر تسجيل دخول المحرّكات وحالتها؛ يُستبدل في الاختبارات */
  engineCli?: SpawnCli;
  /** نافذة اختيار المجلد الأصلية؛ تُستبدل في الاختبارات حتى ما تنفتح نافذة حقيقية */
  nativePicker?: NativePicker;
  /** أداة gh لطلبات الدمج؛ تُستبدل في الاختبارات بـ gh وهمي */
  gh?: GhRunner;
  /** إصدار SeeWork الشغّال (يقارن به فحص التحديثات)؛ Electron يمرّر app.getVersion() */
  appVersion?: string;
  /** فاحص التحديثات؛ يُستبدل في الاختبارات بفاحص بـ fetch وهمي */
  updates?: UpdateChecker;
  /** الإعدادات العامة (الاختبارات تمرر نسخة بملف مؤقت) */
  preferences?: PreferencesStore;
  /** حدود مخزن الإعادة في الذاكرة؛ الاختبارات تصغّرها */
  replayLimits?: ReplayLimits;
  /** حدود الضغط لكل اتصال (الاختبارات تصغّرها) */
  wsLimits?: Partial<WsLimits>;
  /** النبض (الاختبارات تصغّره) */
  heartbeat?: HeartbeatOptions;
  /** الوصول البعيد (الاختبارات تمرر Tailscale وهمي وعنوان ربط ومجلد بيانات) */
  remote?: RemoteOptions;
  /** للاختبارات: ينادى عند مدخل كل معالج أوامر (بعد البوابة)، فالاختبار يتأكد إن الأمر المرفوض ما وصل لمعالج أصلاً */
  handlerSpy?: (handler: string, cmd: ClientCommand, origin: ClientOrigin) => void;
}

export { applyClaudeAuth } from "./serverEngineChecks.js";
/** تطبيق سطح المكتب يكتب انهياره في نفس السجل (apps/desktop/crash.cjs) */
export { getLogger } from "./log.js";

export interface ServerHandle {
  /** المنفذ الفعلي (يفيد إذا طُلب المنفذ 0) */
  port: number;
  host: string;
  /** رمز الاتصال المطلوب من كل عميل؛ لا تطبعه في أي سجل */
  token: string;
  /** الوصول البعيد (للاختبارات والتشخيص) */
  remote: RemoteAccess;
  /** يقفل كل الجلسات والاتصالات والمنفذ؛ آمن الاستدعاء أكثر من مرة */
  stop(): Promise<void>;
}

const MAX_RETRIES = 20;

/** قرار وصل بعد ما انحل طلبه */
export const STALE_DECISION = "انتهت الموافقة قبل وصول قرارك.";

/** مهلة حجز أحداث الجلسات لاتصال جديد ما أرسل أي أمر */
const CLIENT_READY_MS = 1000;

/** المهلة الإجمالية لخروج عمليات المحرّكات لحالها عند إطفاء الخادم قبل قتلها */
export const SHUTDOWN_GRACE_MS = 2000;

/** اسم مستخدم النظام (os.userInfo يرمي خطأ في بعض البيئات، فنتجاوزه) */
function osUsername(): { username?: string } {
  try {
    const username = os.userInfo().username;
    return username ? { username } : {};
  } catch {
    return {};
  }
}

const reqOf = (cmd: { req?: unknown }) => (typeof cmd.req === "number" ? { req: cmd.req } : {});

/**
 * يشغّل الخادم ويرجع عند بدء الاستماع. ما يلمس process (لا exit ولا signals)،
 * فيصلح للتشغيل داخل العملية الرئيسية في Electron؛ الأخطاء تُرمى للمستدعي.
 */
export async function startServer({
  port,
  host,
  handlerSpy,
  scheduleTickMs,
  automationTickMs,
  onReminder,
  checkEngines = realCheckEngines,
  checkCustomEngine = realCheckCustomEngine,
  recheckEngine = checkEngines === realCheckEngines ? realRecheckEngine : undefined,
  customAgents,
  checkGit = realCheckGit,
  token = generateToken(),
  tokenFile,
  desktopOrigin,
  maxPayload = MAX_MESSAGE_BYTES,
  sessionsDir,
  createAdapter: buildAdapter = realCreateAdapter,
  spawnPty,
  claudeAuth,
  engineCli,
  nativePicker = createNativePicker(),
  gh = runGh,
  appVersion = "0.0.0",
  updates = new UpdateChecker({ currentVersion: appVersion }),
  preferences = new PreferencesStore(),
  replayLimits,
  wsLimits,
  heartbeat: heartbeatOpts = DEFAULT_HEARTBEAT,
  remote: remoteOpts,
}: ServerOptions): Promise<ServerHandle> {
  // الخادم المحلي HTTP عادي: على loopback بس. الوصول من جهاز ثاني عبر «الوصول البعيد» (HTTPS ومفتاح جهاز)
  if (!isLoopback(host)) throw new Error(`الخادم المحلي يستمع على localhost فقط (${host} مرفوض). للوصول من جهاز آخر فعّل «الوصول البعيد» من الإعدادات.`);
  /** معرّفات الأوامر اللي تنفّذت (لكل الاتصالات): الإعادة بعد الانقطاع ما تنفّذ مرتين */
  const dedupe = new CommandDedupe();
  const limits: WsLimits = { ...DEFAULT_WS_LIMITS, ...wsLimits };
  /** معرّف هذا التشغيل: الواجهة تكمّل بـ resume لو ما تغيّر، وتطلب السجل كامل لو تغيّر */
  const epoch = randomUUID();
  /** آخر أحداث الجلسات في الذاكرة للإعادة بعد الانقطاع، بحد إجمالي مشترك */
  const replay = new ReplayPool(replayLimits);
  // رمز الاتصال لا يُكتب في أي سجل: نسجّله كسر معروف فيُمسح حرفياً لو تسرب داخل أي نص
  getLogger().addSecret(token);
  const auth = claudeAuth ?? new ClaudeAuth();
  // الوكلاء المضافين قبل فحص المحرّكات واستعادة الجلسات: جلساتهم المحفوظة تحتاج تعريفهم
  const agents = customAgents ?? new CustomAcpAgents().load();
  /** كل محوّل يعرف طريقة الاتصال بـ Claude الحالية (المفتاح يوصل لعملية Claude بس، عبر env حق SDK) */
  const createAdapter = (engine: Engine) => buildAdapter(engine, { claudeAuth: () => auth.launch(), claudeEndpoint: (cwd) => auth.endpointProblem(cwd), claudeShareExtras: () => preferences.get().shareClaudeExtras });
  const sessions = new Map<string, Session>();
  /** حدود بدون جلسة: تشغيل محرّك كامل عشان رقم، فما نعيده إلا كل 5 دقايق */
  const PLAN_FRESH_MS = 5 * 60_000;
  const PLAN_RETRY_MS = 2 * 60_000;
  /** آخر حدود خطة ناجحة لكل محرّك (تنعرض كقيم قديمة لو ما فيه جلسة حيّة أو فشل التحديث) */
  const planCache = new Map<Engine, EnginePlan>();
  /** حدود خطة محرّك من أحدث جلسة حيّة له؛ بدونها آخر قيم معروفة، وإلا سطر واحد يشرح */
  /** بدون جلسة نسأل المحرّك مباشرة. سؤال واحد لكل محرّك في نفس الوقت، والفاشل ما ينعاد إلا بعد دقيقتين */
  const probes = new Map<Engine, { at: number; result: ReturnType<typeof probePlan> }>();
  const probe = (engine: Engine) => {
    const last = probes.get(engine);
    if (last && Date.now() - last.at < PLAN_RETRY_MS) return last.result;
    const result = probePlan(engine, { createAdapter });
    result.catch(() => {});
    probes.set(engine, { at: Date.now(), result });
    return result;
  };
  const enginePlan = async (engine: Engine): Promise<EnginePlan> => {
    const label = ENGINES.find((e) => e.id === engine)?.label ?? engine;
    const cached = planCache.get(engine);
    const live = [...sessions.values()].filter((s) => s.engine === engine && s.canReportPlan).sort((a, b) => b.info().lastActivity - a.info().lastActivity);
    if (!live.length) {
      if (cached?.at && Date.now() - cached.at < PLAN_FRESH_MS) return cached;
      if (!engines.enginesEvent?.statuses.some((x) => x.engine === engine && x.state === "ready"))
        return cached ? { ...cached, stale: true, message: `${label} غير جاهز الآن؛ هذه آخر قيم معروفة.` } : { engine, state: "unavailable", limits: [], message: `${label} غير جاهز. جهّزه من إعدادات المحرّكات لكي تظهر حدوده.` };
    }
    try {
      const plan = live.length ? await live[0].planUsage() : await probe(engine);
      if (plan === "unsupported") return { engine, state: "unavailable", limits: [], message: `${label} لا يعطي SeeWork حدود خطته.` };
      if (!plan) return { engine, state: "unavailable", limits: [], message: `${label} لا يبلّغ عن حدود خطة لطريقة الاتصال الحالية (مثل مفتاح API).` };
      const out: EnginePlan = { engine, state: "ok", subscription: plan.subscription, limits: plan.limits, at: Date.now() };
      planCache.set(engine, out);
      return out;
    } catch (err) {
      const why = clip((err as Error).message, 200);
      log.warn("تعذّر جلب حدود الخطة", { data: { engine, reason: why } });
      return cached ? { ...cached, stale: true, message: `تعذّر التحديث (${why})؛ هذه آخر قيم معروفة.` } : { engine, state: "error", limits: [], message: `تعذّر جلب حدود ${label}: ${why}` };
    }
  };
  /** الجلسات الثانية (يعرف منها كل جلسة مين يشاركها نفس النسخة بعد /clear) */
  const siblings = () => [...sessions.values()];
  /** OpenCode consent covers only workspace instructions. Claude uses its own filtered project settings. */
  const projectOpts = (engine: Engine): Pick<SessionOptions, "projectLaunch" | "projectTrusted" | "handoffEnabled" | "warnLargeReads" | "autoCompact" | "contextLimit" | "outputStyle" | "delegation" | "replay"> => ({
    replay,
    // نقل السياق عند تبديل المحرّك: الإعداد العام وقت التبديل نفسه
    handoffEnabled: () => preferences.get().handoff,
    warnLargeReads: () => preferences.get().warnLargeReads,
    autoCompact: () => {
      const p = preferences.get();
      return p.autoCompact ? p.autoCompactAt : 0;
    },
    contextLimit: () => preferences.get().contextLimit,
    outputStyle: () => outputStylePrompt(preferences.get()),
    delegation,
    ...trustOptions(engine),
  });
  /** نسخة تغيّر عدد اللي يشاركها (جلسة انضافت أو انحذفت): نحدّث معلومات الباقين */
  const refreshSharers = (worktreePath: string | undefined) => {
    if (!worktreePath) return;
    for (const o of sessions.values()) if (o.info().workspace.worktreePath === worktreePath) broadcast({ type: "session", session: o.info() });
  };
  const store = new SessionStore(sessionsDir);
  // الطرفيات تُبث لكل النوافذ مثل أحداث الجلسات؛ رمز الاتصال ما ينتقل لبيئة الصدفة
  const browsers = new BrowserManager({ emit: (e) => broadcastLocal(e) });
  /** خوادم MCP والتطبيقات المربوطة لوكلاء ACP وOpenCode */
  const mcpGate = new McpGate();
  /** أخطاء البرامج الشغّالة لكل محادثة */
  const runErrors = new Map<string, RunErrors>();
  const errorsOf = (id: string) => {
    let r = runErrors.get(id);
    if (!r) runErrors.set(id, (r = new RunErrors((errors) => broadcast({ type: "run-errors", sessionId: id, errors }))));
    return r;
  };
  /** طرفية ← محادثتها */
  const watched = new Map<string, string>();
  const terminals = new TerminalManager({ emit: (e) => {
    broadcast(e);
    // طرفيات التثبيت وتسجيل الدخول مو برامج المشروع
    if (e.type === "terminal-opened" && !e.setup) watched.set(e.terminalId, e.sessionId);
    else if (e.type === "terminal-exit") {
      const id = watched.get(e.terminalId);
      if (id) runErrors.get(id)?.closed(`t:${e.terminalId}`);
      watched.delete(e.terminalId);
    }
    else if (e.type === "terminal-output") {
      const id = watched.get(e.terminalId);
      if (id) errorsOf(id).feed(`t:${e.terminalId}`, e.data);
    }
  }, spawn: spawnPty, secrets: [token] });
  /** يضيف الجلسة للقائمة؛ طرفياتها تنقفل معها (وقبل حذف نسختها أو دمجها) */
  const addSession = (s: Session) => {
    sessions.set(s.id, s);
    s.browser = browsers;
    s.agentProcs.watch = {
      output: (id, command, text) => errorsOf(s.id).feed(id, text, command),
      failed: (id, command, code, tail) => errorsOf(s.id).ended(id, code, tail, command),
    };
    s.onRelease(async () => {
      runErrors.get(s.id)?.stop();
      // الطرفية تقفل بنفس الوقت وممكن ترسل آخر مخرجاتها: نحذفه بعدها، فما ينبني واحد جديد
      setTimeout(() => !sessions.has(s.id) && runErrors.delete(s.id), 10_000).unref();
    });
    s.onRelease(() => terminals.closeSession(s.id));
    s.onRelease(() => browsers.close(s.id));
    s.onRelease(async () => {
      sourceFiles.delete(s.id);
      sourceSearch.delete(s.id);
      visualUndo.delete(s.id);
    });
    s.mcpGate = mcpGate;
    s.onRelease(() => mcpGate.closeSession(s.id));
  };
  let connSeq = 0;
  const clients = new Map<WebSocket, WsClient>();
  // الجلسات اللي لها نافذة مفتوحة تبقى أحداثها في مخزن الإعادة قبل غيرها
  replay.setWatched((id) => [...clients.values()].some((c) => c.watched.has(id)));
  /** الاستنساخات الشغّالة (كل واحد يخص الاتصال اللي طلبه) */
  const clones = new CloneManager();

  /** هوية كل اتصال: محلي أو جهاز بعيد */
  const origins = new Map<WebSocket, ClientOrigin>();
  const isRemoteWs = (ws: WebSocket) => origins.get(ws)?.kind === "remote";
  const broadcast = (event: ServerEvent) => {
    push.onEvent(event);
    const data = JSON.stringify(event);
    for (const [ws, c] of clients) if (!(isRemoteWs(ws) && localOnlyEvent(event))) c.deliver(event, data);
  };
  const connectors = new Connectors({ changed: () => broadcastLocal({ type: "apps", apps: connectors.list() }) });
  setConnectedApps(() => connectors.launch());
  const voice = new Voice({ changed: (v) => broadcastLocal({ type: "voice-state", voice: v }) });
  /** أحداث للاتصالات المحلية بس (إدارة الوصول البعيد) */
  const broadcastLocal = (event: ServerEvent) => {
    const data = JSON.stringify(event);
    for (const [ws, c] of clients) if (!isRemoteWs(ws)) c.deliver(event, data);
  };
  const remote: RemoteAccess = new RemoteAccess({ onConnection: (ws, origin, resumes) => onConnection(ws, origin, resumes), broadcastLocal, onPushAction: (token, approve) => push.act(token, approve), onRevoked: (id) => push.forget(id) }, remoteOpts);
  /** إشعارات الجوالات المربوطة (تتابع نفس الأحداث اللي تنبث للنوافذ) */
  const push: PushNotifier = new PushNotifier({ authorized: (id) => remote.isAuthorized(id), session: (id) => sessions.get(id), send: remoteOpts?.pushSend, dir: remoteOpts?.dir });
  // كل تغيير في حالة التحديثات (بداية تحقق ونهايته، تخطٍّ، تشغيل/إيقاف) يوصل لكل النوافذ
  const offUpdates = updates.onChange((info) => broadcast({ type: "updates", info }));
  /** يتعرّف تحت مع ctx، والأحداث ممكن توصل قبله */
  let taskQueue: TaskQueue | undefined;
  const offPreferences = preferences.onChange((prefs) => {
    broadcast({ type: "preferences", prefs });
    taskQueue?.wake();
  });
  /** آخر قائمة نماذج لكل محرّك (تنعرف بعد أول تشغيل)؛ تنرسل لكل اتصال جديد */
  const modelsEvents = new Map<string, Extract<ServerEvent, { type: "models" }>>();
  /** أحداث الجلسات: نفس البث، مع حفظ قائمة النماذج */
  let outcomes: TaskOutcomes;
  const failedNow = new Set<string>();
  const sessionEmit = (event: ServerEvent) => {
    if (event.type === "models") modelsEvents.set(event.engine, event);
    broadcast(event);
    // دور خلص، أو محادثة صارت تنتظر المستخدم: ممكن وصل دور مهمة
    if (event.type === "session" || event.type === "turn-done" || event.type === "error") taskQueue?.wake();
    if ((event.type === "turn-done" || event.type === "checks-result" || event.type === "error") && event.sessionId) outcomes.watch(event.sessionId);
    // تشخيص فوري: خطأ المحرّك في أي محادثة يحدّث حالته للكل، والدور الناجح يمسحها
    const engine = event.type === "error" || event.type === "turn-done" ? sessions.get(event.sessionId ?? "")?.engine : undefined;
    if (engine && event.type === "error" && event.engineFailure) {
      failedNow.add(event.sessionId!);
      engines.noteFailure(engine, classifyEngineError(event.message, event.errorCode));
    } else if (engine && event.type === "turn-done") {
      // خطأ الدور ينرسل بعد نهايته مباشرة، فننتظر نشوف هل جا
      const id = event.sessionId;
      failedNow.delete(id);
      setImmediate(() => void (failedNow.delete(id) || engines.noteSuccess(engine)));
    }
  };

  /** حساب Claude المسجّل (للعرض في الإعدادات) */
  let claudeAccount: ClaudeAccount | undefined;
  const authInfo = (): ClaudeAuthInfo => ({ ...auth.info(), ...(claudeAccount ? { account: claudeAccount } : {}) });
  /**
   * تسجيل دخول Claude وCodex بدون طرفية (claude auth login / codex login في الخادم): رابط ورمز يلصقه المستخدم.
   * يبدأ من تأكيد «تسجيل الدخول» في إدارة المحرّكات بس؛ حالته (فيها رابط الدخول) للكمبيوتر بس (localOnlyEvent)
   */
  const logins = new Map<LoginEngine, EngineLogin>(
    SIGN_IN_ENGINES.map((engine) => [engine, new EngineLogin(engine, (login) => broadcast({ type: "engine-login", engine, login }), ...(engineCli ? [engineCli] : []))]),
  );
  const loginFor = (engine: unknown) => {
    const l = logins.get(engine as LoginEngine);
    if (!l) throw new Error("لا يمكن تسجيل دخول هذا المحرّك من SeeWork.");
    return l;
  };
  const refreshClaudeAccount = async () => {
    const a = await readClaudeAccount(...(engineCli ? [engineCli] : []));
    if (a) claudeAccount = a;
    broadcast({ type: "claude-auth", info: authInfo() });
  };
  void refreshClaudeAccount();
  /** سؤال فعلي بدون رسالة ولا استهلاك: حدود الخطة تفشل بخطأ دخول لو الحساب انلغى */
  const verifyEngine = async (engine: Engine): Promise<Verdict> => {
    try {
      probes.delete(engine);
      const plan = await probe(engine);
      if (!plan || plan === "unsupported") return "unknown";
      planCache.set(engine, { engine, state: "ok", subscription: plan.subscription, limits: plan.limits, at: Date.now() });
      return "ok";
    } catch (err) {
      return verdictOf(err);
    }
  };
  const watching = checkEngines === realCheckEngines;
  const engines = new EngineChecks({ checkEngines, checkGit, checkCustomEngine, recheckEngine, auth, authInfo: () => authInfo(), agents, ownEngine: huomStatus, broadcast, ...(watching ? { verify: verifyEngine } : {}) });
  const engineWatch = new EngineWatch({
    engines: () => ENGINES.filter((e) => e.available && !e.builtIn).map((e) => e.id),
    ready: (engine) => !!engines.enginesEvent?.statuses.some((s) => s.engine === engine && s.state === "ready"),
    provenRecently: (engine) => engines.provenRecently(engine),
    stamp: signInStamp,
    changed: (engine) => {
      engines.signedIn(engine);
      return engines.recheckOne(engine);
    },
    verify: (engine) => engines.verifyOne(engine),
  });
  let listeningPort: number | null = null;
  const loopbackHost = isLoopback(host);
  const delegateEndpoint = new DelegateEndpoint({ port: () => listeningPort, timeoutMin: () => preferences.get().delegationTimeoutMin, gate: mcpGate, gates: () => launchMcp().map((l) => l.name) });

  /** التفويض لمحرّك ثاني: قفل المجلد على مستوى الخادم، وبناء محوّل المحرّك الفرعي بعد التأكد إنه جاهز */
  const delegation: DelegationDeps = {
    lock: new DelegationLock(),
    prepare: async (engine, cwd) => {
      const info = await engines.checkEngineReady(engine);
      if (!info?.available) throw new Error("المحرّك غير متاح.");
      await requireSafeEndpoint(auth, engine, cwd);
      return createAdapter(engine);
    },
    prefs: () => {
      const p = preferences.get();
      return { allow: p.allowAgentDelegation, timeoutMin: p.delegationTimeoutMin, listProjects: p.agentListsProjects, chats: p.agentChats, app: p.agentApp };
    },
    tasksChanged: ({ scope, dir }, s) => {
      broadcast({ type: "tasks", sessionId: s.id, scope, dir, tasks: readTasks(scope) });
      broadcast({ type: "schedules", sessionId: s.id, scope, dir, schedules: publicSchedules(scope) });
    },
    app: {
      window: (action) => {
        broadcast({ type: "app-control", action });
        return clients.size > 0;
      },
      startTask: (board, id, o) => ctx.taskQueue.run({ type: "start-session", cwd: board.dir, engine: o.engine, approvalMode: o.approvalMode, task: { id, lang: o.lang } }),
      startChat: (o) => handleStartSession(ctx, { type: "start-session", cwd: o.dir ?? "", ...(o.dir ? {} : { scratch: true }), engine: o.engine, approvalMode: o.approvalMode, ...(o.text ? { prompt: { text: o.text } } : {}) }),
      removeChat: (target, files) => removeSession(ctx, target, files),
      taskDone: (board, id) => void taskFinished(ctx, board.scope, board.dir, id).catch((err) => log.error("تعذّر بدء المهام المربوطة", { err })),
      setPreference: (key, value) => void preferences.set(key, value),
    },
    busyElsewhere: (s) => [...sessions.values()].find((o) => o !== s && !o.closed && folderKey(o.cwd) === folderKey(s.cwd) && (o.busy || !!o.delegationRun)),
    readyEngines: () => (engines.enginesEvent?.statuses ?? []).filter((x) => x.state === "ready").map((x) => x.engine),
    // خادم MCP المحلي (Codex ووكلاء ACP) يوصل لنا على 127.0.0.1 بس: خادم مربوط بعنوان ثاني ما يعطيه
    stdio: (s) => (loopbackHost ? delegateEndpoint.stdio(s) : null),
  };

  // الجلسات المحفوظة: نقرأ البيانات الوصفية فقط هنا (ملفات صغيرة)، وسجل كل جلسة يُقرأ لما تنفتح.
  // الجلسة المستعادة حالتها idle، والمحرّك ما يشتغل إلا برسالة جديدة. ما نحذف أي جلسة تلقائياً.
  adoptCliRuns(store.dir);
  const saved = store.listMeta();
  const restore = (meta: SessionMeta) => {
    try {
      const s = new Session(meta.cwd, sessionEmit, meta.engine, createAdapter(meta.engine), { store, restore: meta, siblings, ...projectOpts(meta.engine) });
      addSession(s);
      return s;
    } catch (err) {
      log.warn("تعذّر استعادة جلسة محفوظة", { sessionId: meta.id, err });
    }
  };
  saved.forEach(restore);
  /** محادثات `seework run` اللي خلصت والتطبيق مفتوح */
  const adoptRuns = () => {
    const ids = adoptCliRuns(store.dir);
    if (!ids.length) return;
    for (const meta of store.listMeta().filter((m) => ids.includes(m.id) && !sessions.has(m.id))) {
      const s = restore(meta);
      if (s) broadcast({ type: "session", session: s.info() });
    }
  };
  const adoptTimer = setInterval(adoptRuns, 5000).unref();
  log.info("حُمّلت الجلسات المحفوظة", { data: { count: sessions.size, found: saved.length, dir: store.dir } });

  const prWatch = new PrWatcher({ sessions, gh, onOutcome: (s, outcome) => push.prChecks(s, outcome) });
  const remind = (r: Reminder) => {
    try {
      onReminder?.(r);
    } catch (err) {
      log.error("تعذّر عرض التذكير", { err });
    }
    push.reminder(r);
    broadcast({ type: "reminder", ...r, native: !!onReminder });
  };
  const ctx: ServerCtx = { prWatch, sessions, broadcast, store, auth, agents, createAdapter, sessionEmit, addSession, restore, refreshSharers, siblings, projectOpts, gh, nativePicker, engines, terminals, updates, preferences, planCache, enginePlan, remind, runSchedule: (scope, dir, id) => scheduler.runNow(scope, dir, id), taskLinked: (scope, id) => outcomes.linked(scope, id), taskQueue: null as never , automations: null as never};
  outcomes = new TaskOutcomes(ctx);
  ctx.taskQueue = taskQueue = new TaskQueue(ctx, () => preferences.get().maxParallelTasks);
  const scheduler = new TaskScheduler(ctx);
  const automations = (ctx.automations = new AutomationWatcher(ctx));
  // قبل أول موعد أو حدث: الجدولة اللي مهمتها تنتظر ما تبدأ مرة ثانية
  taskQueue.restore((o) => (o.kind === "chain" ? chainHooks(ctx, o) : o.kind === "schedule" ? scheduler.resume(o) : automations.resume(o)));

  const http = createServer((req, res) => {
    // أداة التفويض من خادم MCP المحلي (seework-mcp.mjs)
    if (delegateEndpoint.handle(req, res)) return;
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("seework server ok");
  });

  const wss = new WebSocketServer({
    server: http,
    // المرفقات تمر عبر هذا الاتصال كـ base64؛ الحد يغطي أقصى عدد وحجم مسموح للمرفقات وما فوقه يُقطع الاتصال
    maxPayload,
    // الرمز يُرسل كبروتوكول فرعي؛ نختار الثابت فقط، فما يرجع الرمز في ردّ الخادم
    handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
    // الرفض يتم في المصافحة (قبل أي اتصال)، فلا يوصل العميل أي حدث ولا يُنفَّذ له أي أمر
    verifyClient: ({ origin, req }: { origin?: string; req: IncomingMessage }) => {
      // طبقة إضافية: نرفض الاتصالات من مواقع غريبة؛ أي صفحة في متصفحك تقدر تحاول تتصل بـ localhost
      // السبب فقط يُسجَّل؛ لا الرمز ولا ترويسة البروتوكول
      const reject = (reason: string, extra?: { origin?: string }) => {
        wsLog.warn("رُفض اتصال", { data: { reason, origin: extra?.origin, remote: req.socket.remoteAddress } });
        return false;
      };
      if (origin && origin !== desktopOrigin && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return reject("Origin مرفوض", { origin: clip(origin, 100) });
      // DNS rebinding: اسم غريب يشير لـ 127.0.0.1
      if (!LOCAL_HOST_HEADER.test(req.headers.host ?? "")) return reject("Host مرفوض");
      // متصفح أداة preview_screenshot (headless): صفحة التطوير تعطي الرمز لأي صفحة محلية، فالوكيل لو فتحها يقدر يوافق على طلباته بنفسه
      if (/\bHeadless/i.test(req.headers["user-agent"] ?? "")) return reject("متصفح المعاينة");
      const given = tokenFromProtocolHeader(req.headers["sec-websocket-protocol"]);
      if (given === null) return reject("رمز ناقص");
      if (!tokensEqual(given, token)) return reject("رمز خاطئ");
      return true;
    },
  });
  // مكتبة ws تعيد بث أخطاء المنفذ هنا؛ نعالجها في listen فنتجاهلها هنا حتى ما تتحول لخطأ غير معالج
  wss.on("error", (err) => log.error("خطأ في خادم WebSocket", { err }));

  wss.on("connection", (ws, req) => onConnection(ws, { kind: "local" }, offersResume(req.headers["sec-websocket-protocol"])));

  /** اتصال مقبول (محلي بالرمز، أو جهاز بعيد بالتوقيع): نفس المعالجة، والبعيد يمر على البوابة قبل كل أمر */
  /** resumes = العميل عرض WS_RESUME_PROTOCOL: أول رسالة منه resume، فما فيه مهلة تبدأ البث الحي قبلها */
  function onConnection(ws: WebSocket, origin: ClientOrigin, resumes = false) {
    const conn = ++connSeq;
    const deviceId = origin.kind === "remote" ? origin.deviceId : undefined;
    origins.set(ws, origin);
    const client = new WsClient(ws, conn, limits, (id, seq) => {
      const s = sessions.get(id);
      return s ? { events: s.eventsSince(seq), lastSeq: s.lastSeq } : null;
    }, wsLog);
    clients.set(ws, client);
    // الجلسات الحالية: الاتصال الجديد ياخذ أحداثها من الحين، واللي قبل يجيه بالسجل أو resume
    for (const s of sessions.values()) client.baseline(s.id, s.lastSeq);
    // عميل قديم ما يرسل resume: البث الحي يبدأ بعد ثانية من الاتصال. العميل اللي تعهّد بـ resume ما ياخذ مهلة:
    // لو انتهت قبل ما يوصل resume (جوال بطيء، جهاز مضغوط) انبثّت الأحداث من نقطة الاتصال، والإعادة بعدها تكررها وتخربط ترتيبها
    const readyTimer = resumes ? undefined : setTimeout(() => client.markReady(), CLIENT_READY_MS);
    // النبض: ping كل 20 ثانية، وقطع الاتصال لو ما وصل منه شي 40 ثانية (تبويب مجمّد أو اتصال نصف مفتوح)
    const heartbeat = new Heartbeat(
      () => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: "ping", t: Date.now() } satisfies ServerEvent)),
      (silentMs) => {
        wsLog.warn("اتصال صامت تجاوز مهلة النبض؛ تم قطعه", { data: { conn, silentMs } });
        ws.terminate();
      },
      heartbeatOpts,
    );
    heartbeat.start();
    wsLog.info("قُبل اتصال", { data: { conn, clients: clients.size, ...(deviceId ? { deviceId } : {}) } });
    // حد رسائل client-log لكل اتصال، حتى لا تغرق الواجهة المعطوبة السجل
    const uiLimit = createRateLimiter(CLIENT_LOG_LIMIT_PER_MIN, 60_000);
    /** استنساخات هذا الاتصال: تنلغى لو انقطع (ما فيه أحد يستلم نتيجتها) */
    const myClones = new Set<string>();
    let uiDropped = 0;
    // أخطاء البروتوكول (مثل تجاوز maxPayload) تقطع الاتصال داخل ws؛ بدون مستمع تتحول لاستثناء غير معالج
    ws.on("error", (err) => {
      if ((err as NodeJS.ErrnoException).code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH") {
        wsLog.warn("اتصال مقطوع: رسالة أكبر من الحد المسموح", { data: { conn, reason: "رسالة كبيرة", limitBytes: maxPayload } });
      } else wsLog.error("خطأ في الاتصال", { err, data: { conn } });
    });
    for (const s of sessions.values()) ws.send(JSON.stringify({ type: "session", session: s.info() } satisfies ServerEvent));
    // الواجهة تقارن به الجلسات اللي تعرفها: أي جلسة غائبة هنا ضاعت بإعادة تشغيل الخادم
    // الطرفيات الحيّة ومخرجاتها المحفوظة قبل sync، فالواجهة تعرف بعده أي طرفية عندها انتهت
    // الطرفيات للكمبيوتر بس: الجهاز البعيد ما يفتحها ولا يشوف مخرجاتها
    if (!deviceId) terminals.replay((e) => ws.send(JSON.stringify(e)));
    ws.send(JSON.stringify({ type: "sync", sessionIds: [...sessions.keys()], terminalIds: deviceId ? [] : terminals.ids(), epoch, ...osUsername() } satisfies ServerEvent));
    // sync يفضّي اللي كانت تعرفه الواجهة: الملخص اللي لسا ينكتب ينرسل من جديد
    for (const s of sessions.values()) if (s.summaryRun) ws.send(JSON.stringify({ type: "summary-run", sessionId: s.id, running: true } satisfies ServerEvent));
    if (ctx.taskQueue.list().length) ws.send(JSON.stringify({ type: "task-queue", waiting: ctx.taskQueue.list() } satisfies ServerEvent));
    for (const e of modelsEvents.values()) ws.send(JSON.stringify(e));
    ctx.taskQueue.release();
    // إعداد Claude بدون المفتاح نفسه (آخر 4 أحرف بس)
    ws.send(JSON.stringify({ type: "claude-auth", info: authInfo() } satisfies ServerEvent));
    ws.send(JSON.stringify({ type: "opencode-key", saved: !!openCodeKey() } satisfies ServerEvent));
    if (!deviceId) ws.send(JSON.stringify({ type: "providers", providers: listProviders() } satisfies ServerEvent));
    ws.send(JSON.stringify({ type: "codex-auth", info: codexAuthInfo() } satisfies ServerEvent));
    ws.send(JSON.stringify({ type: "updates", info: updates.info() } satisfies ServerEvent));
    ws.send(JSON.stringify({ type: "preferences", prefs: preferences.get() } satisfies ServerEvent));
    // قبل حالة المحرّكات: الواجهة تضيفهم لقائمة المحرّكات أولاً
    ws.send(JSON.stringify({ type: "acp-agents", agents: agents.list() } satisfies ServerEvent));
    if (engines.enginesEvent) ws.send(JSON.stringify(engines.enginesEvent));
    else void engines.initialCheck.then((e) => e && ws.readyState === ws.OPEN && ws.send(JSON.stringify(e)));
    if (!deviceId) {
      ws.send(JSON.stringify({ type: "remote-status", status: remote.status() } satisfies ServerEvent));
      const pairing = remote.pairing.info();
      if (pairing) ws.send(JSON.stringify({ type: "remote-pairing", pairing } satisfies ServerEvent));
      for (const l of logins.values()) if (l.current().state !== "idle") ws.send(JSON.stringify({ type: "engine-login", engine: l.engine, login: l.current() } satisfies ServerEvent));
    }

    ws.on("message", (raw) => {
      let cmd: ClientCommand;
      try {
        cmd = JSON.parse(raw.toString());
      } catch {
        wsLog.warn("رسالة JSON غير صالحة", { data: { conn, bytes: (raw as Buffer).length } });
        return;
      }
      // JSON سليم بس مو أمر (null أو رقم أو نص أو بدون type): ما له معالج، فنتجاهله بتحذير بدل ما يرمي داخل المستمع
      if (!cmd || typeof cmd !== "object" || typeof (cmd as { type?: unknown }).type !== "string") {
        wsLog.warn("رسالة بدون أمر؛ تم تجاهلها", { data: { conn, bytes: (raw as Buffer).length } });
        return;
      }
      // أي رسالة من العميل = الاتصال حي
      heartbeat.alive();
      // جهاز بعيد: البوابة قبل أي معالجة (بما فيها pong وclient-log وresume)
      // الرفض رد من العميل برضو: يبدأ البث الحي (بدل المهلة)، فـ resume انرفض بالمعدل ما يوقف الأحداث للأبد
      if (deviceId && !remoteGate(ws, deviceId, cmd, conn)) return client.markReady();
      if (cmd.type === "pong") return;
      if (cmd.type === "client-log") {
        handlerSpy?.("client-log", cmd, origin);
        if (uiLimit.allow()) writeClientLog(cmd);
        else if (uiDropped++ === 0) wsLog.warn("تجاوزت الواجهة حد سجلات الأخطاء في الدقيقة؛ يُتجاهل الزائد", { data: { conn, limit: CLIENT_LOG_LIMIT_PER_MIN } });
        return;
      }
      // أمر وصل قبل كذا (إعادة إرسال بعد انقطاع): ما يتنفّذ مرة ثانية، وياخذ ردود الأصل
      const msgId = validMsgId(cmd.clientMsgId);
      // معرّفات الجهاز البعيد في نطاقه: ما تتقاطع مع أوامر الكمبيوتر ولا تاخذ ردودها
      const dedupeKey = msgId && deviceId ? `${deviceId}:${msgId}` : msgId;
      if (msgId && dedupeKey && dedupe.begin(dedupeKey, (replies) => replies.forEach((r) => client.sendNow(r))) === "duplicate") {
        wsLog.info("أمر مكرر تم تجاهله", { data: { conn, command: cmd.type } });
        client.markReady();
        return;
      }
      const reply = (e: ServerEvent) => {
        // السجل الكامل يغطي الجلسة لين lastSeq: الأحداث بعده بس
        if (e.type === "history") client.loaded(e.sessionId, e.lastSeq ?? 0);
        if (dedupeKey) dedupe.record(dedupeKey, e);
        client.sendNow(e);
      };
      /** خلص الأمر: ack للي أرسله (والنسخ المكررة تاخذ نفس الردود) */
      const done = (ok: boolean, error?: string, code?: "stale") => {
        if (!msgId) return;
        reply({ type: "ack", clientMsgId: msgId, ok, ...(error ? { error } : {}), ...(code ? { code } : {}) });
        dedupe.finish(dedupeKey!);
      };
      if (cmd.type === "resume") {
        handlerSpy?.("resume", cmd, origin);
        resumeSessions(client, (cmd as { sessions?: unknown }).sessions);
        client.markReady();
        return;
      }
      client.markReady();
      // الأوامر اللي ردها أحداثها الخاصة (طرفيات، إعداد Claude والمحرّكات، الاستنساخ): ack عند الاستلام
      if (cmd.type.startsWith("terminal-") || cmd.type.startsWith("browser-") || cmd.type === "set-claude-auth" || cmd.type === "save-claude-key" || cmd.type === "delete-claude-key" || cmd.type === "test-claude-key" || cmd.type === "engine-setup" || cmd.type === "clone-repo" || cmd.type === "cancel-clone") done(true);
      if (cmd.type === "run-errors" || cmd.type === "run-error-drop") {
        done(true);
        if (!sessions.has(cmd.sessionId)) return;
        if (cmd.type === "run-errors") return reply({ type: "run-errors", sessionId: cmd.sessionId, errors: runErrors.get(cmd.sessionId)?.errors ?? [] });
        return errorsOf(cmd.sessionId).drop(cmd.id, cmd.mute === true);
      }
      if (cmd.type.startsWith("page-test")) {
        done(true);
        void handlePageTests(cmd as Extract<ClientCommand, { type: `page-test${string}` }>, reply);
        return;
      }
      if (cmd.type.startsWith("terminal-")) {
        // محتوى الطرفية ما يُكتب في السجل: نوع الأمر والسبب فقط
        const t = cmd as TerminalCommand;
        handlerSpy?.("terminal", cmd, origin);
        handleTerminal(t).catch((err) => {
          log.warn("رُفض أمر طرفية", { data: { command: t.type, reason: clip((err as Error).message, 200) } });
          reply({ type: "terminal-error", message: (err as Error).message, ...("sessionId" in t && typeof t.sessionId === "string" ? { sessionId: t.sessionId } : {}), ...("terminalId" in t && typeof t.terminalId === "string" ? { terminalId: t.terminalId } : {}) });
        });
        return;
      }
      if (cmd.type.startsWith("browser-")) {
        // اللي ينكتب في الصفحة ما يدخل السجل
        const b = cmd as BrowserCommand;
        handleBrowser(b, reply).catch((err) => {
          log.warn("رُفض أمر متصفح", { data: { command: b.type, reason: clip((err as Error).message, 200) } });
          const error = (err as Error).message;
          reply(b.type === "browser-visual" ? { type: "browser-visual", sessionId: String(b.sessionId), error, ...reqOf(b) } : b.type === "browser-source" || b.type === "browser-source-save" ? { type: "browser-source", sessionId: String(b.sessionId), error, ...reqOf(b) } : { type: "browser-state", sessionId: String(b.sessionId), error });
        });
        return;
      }
      if (CLAUDE_AUTH_COMMANDS.has(cmd.type)) {
        // المفتاح ما يُكتب في السجل ولا يرجع في أي رد؛ الرفض يرجع للطالب بالسبب
        handlerSpy?.("claude-auth", cmd, origin);
        handleClaudeAuth(cmd as ClaudeAuthCommand, reply).catch((err) => {
          log.warn("رُفض أمر إعداد Claude", { data: { command: cmd.type, reason: clip((err as Error).message, 200) } });
          reply({ type: "claude-auth", info: authInfo(), error: (err as Error).message });
        });
        return;
      }
      if (cmd.type === "save-opencode-key" || cmd.type === "delete-opencode-key") {
        // المفتاح ما يُكتب في السجل ولا يرجع في أي رد
        done(true);
        try {
          if (cmd.type === "save-opencode-key") saveOpenCodeKey(cmd.key);
          else deleteOpenCodeKey();
          log.info("تغيّر مفتاح OpenCode Go", { data: { command: cmd.type } });
          broadcast({ type: "opencode-key", saved: !!openCodeKey() });
          for (const s of sessions.values()) if (engineCaps(s.engine).subscriptionKey) s.credentialsChanged();
        } catch (err) {
          reply({ type: "opencode-key", saved: !!openCodeKey(), error: clip((err as Error).message, 200) });
        }
        return;
      }
      if (cmd.type === "providers-check" || cmd.type === "provider-save" || cmd.type === "provider-delete") {
        // المفتاح ما يُكتب في السجل ولا يرجع في أي رد
        done(true);
        void providerCommand(cmd, reply).catch((err) => {
          log.warn("رُفض أمر مزوّد نماذج", { data: { command: cmd.type, reason: clip((err as Error).message, 200) } });
          reply({ type: "providers", providers: listProviders(), error: clip((err as Error).message, 200) });
        });
        return;
      }
      if (cmd.type === "set-codex-auth" || cmd.type === "save-codex-key" || cmd.type === "delete-codex-key") {
        // المفتاح ما يُكتب في السجل ولا يرجع في أي رد
        done(true);
        try {
          if (cmd.type === "set-codex-auth") setCodexAuthMode(cmd.mode);
          else if (cmd.type === "save-codex-key") saveCodexKey(cmd.key);
          else deleteCodexKey();
          log.info("تغيّر إعداد Codex", { data: { command: cmd.type } });
          broadcast({ type: "codex-auth", info: codexAuthInfo() });
          engines.signedIn("codex");
          void engines.recheckOne("codex");
          for (const s of sessions.values()) if (s.engine === "codex") s.credentialsChanged();
        } catch (err) {
          reply({ type: "codex-auth", info: codexAuthInfo(), error: clip((err as Error).message, 200) });
        }
        return;
      }
      if (cmd.type === "engine-setup") {
        try {
          handlerSpy?.("engine-setup", cmd, origin);
          startEngineSetup(cmd as unknown as Record<string, unknown>);
        } catch (err) {
          // سبب الرفض للطالب بس؛ ما فيه أي نص من الواجهة غير المحرّك والإجراء (مقصوصين)
          const c = cmd as unknown as Record<string, unknown>;
          const engine = typeof c.engine === "string" ? clip(c.engine, 100) : undefined;
          const action = typeof c.action === "string" ? clip(c.action, 20) : undefined;
          setupLog.warn("رُفض طلب إعداد محرّك", { data: { engine, action, reason: clip((err as Error).message, 200) } });
          reply({ type: "engine-setup-error", ...(engine ? { engine } : {}), ...(action ? { action } : {}), message: (err as Error).message });
        }
        return;
      }
      if (cmd.type === "clone-repo" || cmd.type === "cancel-clone" || cmd.type === "place-clone") {
        handlerSpy?.("clone", cmd, origin);
        const id = String(cmd.cloneId ?? "");
        if (cmd.type === "cancel-clone") {
          if (myClones.has(id)) clones.cancel(id);
          return;
        }
        if (cmd.type === "place-clone") {
          const kept = (error: string) => reply({ type: "clone-staged", cloneId: id, error });
          if (!myClones.has(id)) return kept("التنزيل لم يعد موجوداً. نزّله من جديد.");
          void clones.place(id, String(cmd.parent ?? "")).then((dir) => {
            myClones.delete(id);
            reply({ type: "clone-done", cloneId: id, path: dir });
          }, (err: unknown) => kept((err as Error).message));
          return;
        }
        const stage = cmd.stage === true;
        const fail = (error: string) => reply({ type: "clone-failed", cloneId: id, error });
        void (async () => {
          const problem = await engines.currentGitProblem();
          if (problem) return fail(engines.enginesEvent?.git && !engines.enginesEvent.git.installed ? GIT_MISSING : problem);
          const req = { url: String(cmd.url ?? ""), name: String(cmd.name ?? ""), ...(typeof cmd.branch === "string" ? { branch: cmd.branch } : {}) };
          const emit = (e: CloneEvent) => {
            if (e.type === "progress") return reply({ type: "clone-progress", cloneId: id, percent: e.percent, phase: e.phase, line: e.line });
            if (e.type === "done" && stage) return reply({ type: "clone-staged", cloneId: id });
            myClones.delete(id);
            if (e.type === "done") return reply({ type: "clone-done", cloneId: id, path: e.path });
            reply({ type: "clone-failed", cloneId: id, error: e.error, ...(e.cancelled ? { cancelled: true as const } : {}) });
          };
          if (stage) clones.startStaged(id, req, emit);
          else clones.start(id, { ...req, parent: String(cmd.parent ?? "") }, emit);
          myClones.add(id);
        })().catch((err: unknown) => fail((err as Error).message));
        return;
      }
      const command = cmd as Exclude<ClientCommand, { type: "client-log" | "set-codex-auth" | "save-codex-key" | "delete-codex-key" | "save-opencode-key" | "delete-opencode-key" | "providers-check" | "provider-save" | "provider-delete" | ClaudeAuthCommand["type"] | "clone-repo" | "cancel-clone" | "place-clone" | "engine-setup" } | TerminalCommand>;
      // قرار موافقة أو جواب من الصندوق وصل بعد ما انحل الطلب (تبويب ثاني، انتهى الدور، إيقاف): خطأ واضح للطالب بس
      if (msgId && (command.type === "approve" || command.type === "reject" || command.type === "answer")) {
        const s = sessions.get(command.sessionId);
        if (s && !s.waiters.has(command.id)) {
          wsLog.info("قرار وصل بعد انتهاء الطلب", { sessionId: s.id, data: { conn, command: command.type } });
          return done(false, STALE_DECISION, "stale");
        }
      }
      handlerSpy?.("handle", command, origin);
      handle(command, reply, origin).then(() => done(true), (err) => {
        done(false, (err as Error).message);
        const sessionId = "sessionId" in command ? command.sessionId : undefined;
        log.error("فشل تنفيذ أمر من الواجهة", { sessionId, err, data: { command: command.type } });
        // رسالة تنتظر تأكيدها: prompt، أو start-session برسالة أولى (فشل البدء أو الإرسال يرجع النص للمربع)
        const clientId = (command.type === "prompt" || command.type === "start-session") && typeof command.clientId === "string" ? command.clientId : undefined;
        reply({ type: "error", sessionId, message: (err as Error).message, ...(clientId ? { clientId } : {}), ...(isEngineFailure(err) ? { engineFailure: true as const } : {}) });
      });
    });
    ws.on("close", (code) => {
      clearTimeout(readyTimer);
      heartbeat.stop();
      client.close();
      clients.delete(ws);
      origins.delete(ws);
      clones.cancelAll(myClones);
      wsLog.info("انقطع اتصال", { data: { conn, code, clients: clients.size } });
    });
  }

  /**
   * بوابة الجهاز البعيد: لسا مقترن؟ معدل الأوامر، والتصنيف الإلزامي (remoteAllowed: الممنوع هو الافتراضي)، وحجم المرفقات.
   * الرفض يرد ack فاشل (لو فيه clientMsgId) وخطأ واضح، ويتسجّل بالنوع ومعرّف الجهاز بس. false = لا تكمل
   */
  function remoteGate(ws: WebSocket, deviceId: string, cmd: ClientCommand, conn: number): boolean {
    const msgId = validMsgId(cmd.clientMsgId);
    const sessionId = typeof (cmd as { sessionId?: unknown }).sessionId === "string" ? (cmd as { sessionId: string }).sessionId : undefined;
    const send = (e: ServerEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(e));
    const refuse = (message: string) => {
      if (msgId) send({ type: "ack", clientMsgId: msgId, ok: false, error: message });
      send({ type: "error", ...(sessionId ? { sessionId } : {}), message });
      return false;
    };
    if (!remote.isAuthorized(deviceId)) {
      remoteLog.warn("أمر من جهاز غير مصرّح؛ قُطع الاتصال", { data: { deviceId, conn } });
      ws.close(REMOTE_CLOSE.revoked);
      setTimeout(() => ws.terminate(), 250).unref();
      return false;
    }
    const rate = remote.allowCommand(deviceId);
    if (rate === "flood") {
      remoteLog.warn("سيل أوامر من جهاز بعيد؛ قُطع الاتصال", { data: { deviceId, conn } });
      ws.close(REMOTE_CLOSE.flood);
      setTimeout(() => ws.terminate(), 250).unref();
      return false;
    }
    if (rate === "limited") return cmd.type === "pong" ? true : refuse("أوامر كثيرة من هذا الجهاز؛ انتظر قليلاً.");
    if (!remoteAllowed(cmd)) {
      remoteLog.warn("رُفض أمر محلي فقط من جهاز بعيد", { sessionId, data: { deviceId, command: clip(String(cmd.type), 60) } });
      return refuse(LOCAL_ONLY_ERROR);
    }
    const big = remoteAttachmentProblem(cmd as unknown as Record<string, unknown>, remote.limits);
    if (big) {
      remoteLog.warn("مرفقات تتجاوز حد الجهاز البعيد", { sessionId, data: { deviceId, command: cmd.type } });
      return refuse(big);
    }
    // سجل القرارات من البعيد: النوع والجلسة والجهاز بس، بدون المحتوى
    if (cmd.type === "approve" || cmd.type === "reject" || cmd.type === "answer") remoteLog.info("قرار من جهاز بعيد", { sessionId, data: { deviceId, command: cmd.type } });
    return true;
  }

  /** resume من الواجهة: لكل جلسة، أحداثها بعد lastSeq؛ الأرقام بس في السجل */
  function resumeSessions(client: WsClient, list: unknown) {
    if (!Array.isArray(list)) return;
    let ok = 0;
    let resync = 0;
    for (const item of list.slice(0, 500)) {
      const { sessionId, lastSeq } = (item ?? {}) as { sessionId?: unknown; lastSeq?: unknown };
      if (typeof sessionId !== "string" || !sessions.has(sessionId)) continue;
      const s = sessions.get(sessionId)!;
      if (typeof lastSeq !== "number" || !Number.isSafeInteger(lastSeq) || lastSeq < 0 || lastSeq > s.lastSeq) {
        client.watched.add(sessionId);
        client.sendNow({ type: "resync", sessionId });
        resync++;
        continue;
      }
      if (client.resume(sessionId, lastSeq)) ok++;
      else resync++;
    }
    wsLog.info("أكملت الواجهة بعد إعادة الاتصال", { data: { conn: client.conn, sessions: ok, resync } });
  }

  /** خطأ من الواجهة: نقصّ الرسالة والـ stack، والتنقية تتم داخل المسجّل */
  function writeClientLog(cmd: Extract<ClientCommand, { type: "client-log" }>) {
    if (typeof cmd.message !== "string") return;
    const level = cmd.level === "warn" ? "warn" : "error";
    const origin = typeof cmd.origin === "string" ? clip(cmd.origin, 40) : "unknown";
    const message = clip(cmd.message, UI_MAX_MESSAGE);
    const stack = typeof cmd.stack === "string" ? clip(cmd.stack, UI_MAX_STACK) : undefined;
    uiLog[level](message, { err: stack ? { name: "UIError", message, stack } : undefined, data: { origin } });
  }

  /** قائمة نماذج OpenCode بعد تغيّر المزوّدين، بدون انتظار أول محادثة. طلب وسط التشغيل ينعاد بعده مرة */
  const modelsAbort = new AbortController();
  let modelsRun: Promise<void> | null = null;
  let modelsAgain = false;
  let modelsOf = "";
  let modelsShown = false;
  function refreshOpenCodeModels(): Promise<void> {
    if (modelsRun) {
      modelsAgain = true;
      return modelsRun;
    }
    return (modelsRun = (async () => {
      await engines.initialCheck.catch(() => null);
      if (!engines.enginesEvent?.statuses.some((s) => s.engine === "opencode" && s.state === "ready")) return void (modelsOf = "");
      do {
        modelsAgain = false;
        const models = await createAdapter("opencode").probeModels?.(scope("engine:opencode"), modelsAbort.signal);
        if (models && !modelsAbort.signal.aborted) sessionEmit({ type: "models", engine: "opencode", models });
        // ما وصلت القائمة: «إعادة الفحص» تجرّب من جديد
        else modelsOf = "";
      } while (modelsAgain && !modelsAbort.signal.aborted);
    })().catch((err) => {
      modelsOf = "";
      log.warn("تعذّر تحديث قائمة نماذج OpenCode", { err });
    }).finally(() => {
      modelsRun = null;
    }));
  }
  /** نماذج محرّك HUOM (المساعد): من آخر فحص للمزوّدين، بدون تشغيل أي برنامج */
  let huomModelsOf = "[]";
  const sendHuomModels = () => {
    const models = huomChoices();
    const seen = JSON.stringify(models);
    if (seen === huomModelsOf || modelsAbort.signal.aborted) return;
    huomModelsOf = seen;
    sessionEmit({ type: "models", engine: "huom", models });
    engines.ownChanged();
  };
  void freshProviders().then(sendHuomModels, (err: unknown) => log.warn("تعذّر تجهيز نماذج المساعد", { err }));
  // خادم نماذج شغّال على الجهاز له شعاره في القوائم من أول محادثة، حتى بدون مزوّد محفوظ
  if (hasSavedProviders()) void refreshOpenCodeModels();
  else void checkProviders(LOCAL_PROVIDERS).then((list) => {
    if (list.some((p) => LOCAL_PROVIDERS.includes(p.id) && p.models.length) && !modelsAbort.signal.aborted) void refreshOpenCodeModels();
  }, (err: unknown) => log.warn("تعذّر البحث عن نماذج على الجهاز", { err }));

  async function providerCommand(cmd: Extract<ClientCommand, { type: "providers-check" | "provider-save" | "provider-delete" }>, reply: (e: ServerEvent) => void) {
    if (cmd.type === "providers-check") {
      const providers = await checkProviders();
      broadcastLocal({ type: "providers", providers });
      sendHuomModels();
      // نشغّل OpenCode لحظات بس لو تغيّر اللي نعرفه عن النماذج
      const seen = JSON.stringify(providers.map((p) => [p.id, p.models]));
      if (seen === modelsOf) return;
      modelsOf = seen;
      const any = providers.some((p) => p.models.length);
      // اختفى آخر نموذج (خادم على الجهاز توقف): القائمة تتحدّث بدونه
      if (any || modelsShown) void refreshOpenCodeModels();
      modelsShown = any;
      return;
    }
    let savedId: string | undefined;
    if (cmd.type === "provider-save") savedId = saveProvider(cmd);
    else deleteProvider(cmd.id);
    log.info("تغيّر مزوّد نماذج", { data: { command: cmd.type, provider: savedId ?? cmd.id } });
    const providers = await checkProviders([savedId ?? cmd.id!]);
    broadcastLocal({ type: "providers", providers });
    sendHuomModels();
    if (savedId) reply({ type: "providers", providers, savedId });
    for (const s of sessions.values()) if (s.engine === "opencode") s.credentialsChanged();
    void refreshOpenCodeModels();
  }

  async function handleClaudeAuth(cmd: ClaudeAuthCommand, reply: (e: ServerEvent) => void) {
    switch (cmd.type) {
      case "engine-login-start": {
        const login = loginFor(cmd.engine);
        // نجح: الجلسات الجاية تستخدم الحساب الجديد؛ نحدّث الحساب المعروض وفحص المحرّكات
        return login.start(() => {
          engines.signedIn(login.engine);
          if (login.engine === "claude-code") void refreshClaudeAccount();
          void engines.runEngineCheck().then(broadcast, (err: unknown) => log.warn("تعذّر إعادة فحص المحرّكات بعد تسجيل الدخول", { err }));
        });
      }
      case "engine-login-code":
        return loginFor(cmd.engine).submitCode(cmd.code);
      case "engine-login-cancel":
        return loginFor(cmd.engine).cancel();
      case "claude-logout":
        await claudeLogout(...(engineCli ? [engineCli] : []));
        engines.signedOutByUser("claude-code");
        await refreshClaudeAccount();
        return void engines.runEngineCheck().then(broadcast, (err: unknown) => log.warn("تعذّر إعادة فحص المحرّكات بعد تسجيل الخروج", { err }));
      case "set-claude-auth":
        auth.setMode(cmd.mode);
        return engines.refreshClaudeStatus();
      case "save-claude-key":
        auth.saveKey(cmd.key);
        return engines.refreshClaudeStatus();
      case "delete-claude-key":
        auth.deleteKey();
        return engines.refreshClaudeStatus();
      case "test-claude-key": {
        const r = await auth.testKey();
        return reply({ type: "claude-key-test", ...r });
      }
    }
  }

  /** ملفات العنصر المختار لكل محادثة: ما ينفتح ولا ينحفظ غيرها */
  const sourceFiles = new Map<string, Set<string>>();
  /** آخر بحث عن ملف العنصر لكل محادثة */
  const sourceSearch = new Map<string, symbol>();
  /** آخر حفظ من المحرر البصري لكل جلسة */
  const visualUndo = new Map<string, VisualUndo[]>();

  async function handleBrowser(cmd: BrowserCommand, reply: (e: ServerEvent) => void) {
    const problem = checkBrowserCommand(cmd as BrowserCommand & Record<string, unknown>);
    if (problem) throw new Error(problem);
    if (cmd.type === "browser-close") return browsers.close(cmd.sessionId);
    const s = sessions.get(cmd.sessionId);
    if (!s) throw new Error("الجلسة غير موجودة");
    if (cmd.type === "browser-source" || cmd.type === "browser-source-save") {
      if (cmd.file !== undefined) {
        if (!sourceFiles.get(s.id)?.has(cmd.file)) throw new Error("لا يمكن فتح هذا الملف.");
        if (cmd.type === "browser-source") return reply({ type: "browser-source", sessionId: s.id, ...reqOf(cmd), open: { file: cmd.file, line: 1, ...(await openSource(s.cwd, cmd.file)) } });
        const hash = await saveSource(s.cwd, cmd.file, cmd.hash, cmd.text);
        void countUnmerged(s);
        return reply({ type: "browser-source", sessionId: s.id, ...reqOf(cmd), saved: { file: cmd.file, hash } });
      }
      const picked = browsers.picked(s.id);
      if (!picked) throw new Error("حدد العنصر من جديد.");
      // موقع على النت: كوده مو في هذا المشروع
      const search = Symbol();
      sourceSearch.set(s.id, search);
      const matches = previewUrlProblem(picked.url) ? [] : await findSource(s.cwd, picked.element, s.workspace.originalDir ?? undefined);
      if (sourceSearch.get(s.id) === search) sourceFiles.set(s.id, new Set(matches.map((m) => m.file)));
      return reply({ type: "browser-source", sessionId: s.id, ...reqOf(cmd), matches, ...(matches[0] ? { open: { ...matches[0], ...(await openSource(s.cwd, matches[0].file)) } } : {}) });
    }
    if (cmd.type === "browser-visual") {
      const answer = (extra: Partial<Extract<ServerEvent, { type: "browser-visual" }>>) => reply({ type: "browser-visual", sessionId: s.id, ...reqOf(cmd), ...extra });
      if (cmd.undo) {
        const undo = visualUndo.get(s.id);
        if (!undo) throw new Error("لا يوجد حفظ للتراجع عنه.");
        await undoVisual(s.cwd, undo);
        // حفظ جديد خلص وإحنا نرجّع: تراجعه يبقى
        if (visualUndo.get(s.id) === undo) visualUndo.delete(s.id);
        await browsers.settle(s.id, null);
        void countUnmerged(s);
        return answer({ undone: true });
      }
      const edit = cleanVisualEdit(cmd.edit);
      const picked = browsers.picked(s.id);
      if (!picked || !edit) throw new Error("حدد العنصر من جديد.");
      if (previewUrlProblem(picked.url)) throw new Error("الصفحة ليست من هذا الجهاز، فلا يمكن تعديل كودها من هنا.");
      const rules = await browsers.rules(s.id, VISUAL_PROPS.filter((p) => edit.styles[p] !== undefined));
      const original = s.workspace.originalDir ?? undefined;
      if (cmd.save === undefined) return answer({ targets: await visualTargets(s.cwd, picked.element, edit, rules, original) });
      const { targets, undo } = await saveVisual(s.cwd, picked.element, edit, rules, cmd.save, original);
      visualUndo.set(s.id, undo);
      void countUnmerged(s);
      // اختار عنصراً ثانياً وإحنا نكتب: الملف انحفظ، والمعاينة ما تنحط على العنصر الجديد
      if (browsers.picked(s.id) !== picked) return answer({ targets, saved: true });
      // المحفوظ يصير شكل العنصر الأصلي، واللي يحتاج الوكيل يبقى معاينة فوقه
      const [done, rest] = splitVisual(edit, targets);
      await browsers.act(s.id, { kind: "style", edit: done });
      await browsers.settle(s.id, done);
      if (rest.text !== undefined || Object.keys(rest.styles).length) await browsers.act(s.id, { kind: "style", edit: rest });
      log.info("حُفظ تعديل من المحرر البصري", { sessionId: s.id, data: { files: undo.length, changes: targets.filter((t) => t.file).length } });
      return answer({ targets, saved: true });
    }
    if (cmd.type === "browser-open") return browsers.open(cmd.sessionId, cmd);
    if (cmd.type === "browser-view") return browsers.view(cmd.sessionId, cmd.on);
    return browsers.act(cmd.sessionId, cmd.act);
  }

  /** آخر تسجيل خطوات لكل محادثة، لين ينحفظ أو ينرمى */
  const testDrafts = new Map<string, PageTestDraft>();
  async function handlePageTests(cmd: Extract<ClientCommand, { type: `page-test${string}` }>, reply: (e: ServerEvent) => void) {
    const s = sessions.get(cmd.sessionId);
    if (!s) return;
    const { scope: board, dir } = boardOf(s);
    const list = (extra: { done?: { id: string; image?: string }; error?: string } = {}): ServerEvent => {
      const running = runningPageTest(board);
      return { type: "page-tests", sessionId: s.id, scope: board, tests: readPageTests(board), ...(running ? { running } : {}), ...extra };
    };
    const draft = (d: PageTestDraft | null, error?: string): ServerEvent => ({ type: "page-test-draft", sessionId: s.id, draft: d, ...(error ? { error } : {}) });
    const recording = cmd.type === "page-test-record" || cmd.type === "page-test-drop";
    try {
      switch (cmd.type) {
        case "page-tests":
          reply(list());
          return reply(draft(browsers.recording(s.id) ?? testDrafts.get(s.id) ?? null));
        case "page-test-record": {
          if (cmd.on) {
            testDrafts.delete(s.id);
            return broadcast(draft(browsers.recordStart(s.id)));
          }
          const done = await browsers.recordStop(s.id);
          if (done) testDrafts.set(s.id, done);
          return broadcast(draft(done ?? testDrafts.get(s.id) ?? null));
        }
        case "page-test-drop":
          await browsers.recordStop(s.id);
          testDrafts.delete(s.id);
          return broadcast(draft(null));
        case "page-test-save":
          savePageTest(board, dir, cmd, cmd.id === undefined ? testDrafts.get(s.id) : undefined);
          if (cmd.id === undefined) {
            testDrafts.delete(s.id);
            broadcast(draft(null));
          }
          return broadcast(list());
        case "page-test-delete":
          deletePageTest(board, dir, cmd.id);
          return broadcast(list());
        case "page-test-stop":
          return stopPageTests(board);
        case "page-test-run":
          await runPageTests(board, dir, Array.isArray(cmd.ids) ? cmd.ids : undefined, (done) => broadcast(list(done ? { done } : {})));
      }
    } catch (err) {
      const message = (err as Error).message;
      if (!(err instanceof PageTestError) && !recording) log.warn("فشل أمر اختبارات المتصفح", { sessionId: s.id, err });
      reply(recording ? draft(null, message) : list({ error: message }));
    }
  }

  async function handleTerminal(cmd: TerminalCommand) {
    const problem = checkTerminalCommand(cmd as TerminalCommand & Record<string, unknown>);
    if (problem) throw new Error(problem);
    switch (cmd.type) {
      case "terminal-open": {
        const s = sessions.get(cmd.sessionId);
        if (!s) throw new Error("الجلسة غير موجودة");
        const blocked = s.terminalBlock;
        if (blocked) throw new Error(blocked);
        // المجلد من الجلسة نفسها: مسار النسخة (worktree) أو المجلد المباشر
        terminals.open(s.id, s.cwd, cmd.cols, cmd.rows, { vars: s.secrets("user") });
        return;
      }
      case "terminal-input":
        return terminals.input(cmd.terminalId, cmd.data);
      case "terminal-resize":
        return terminals.resize(cmd.terminalId, cmd.cols, cmd.rows);
      case "terminal-close":
        return terminals.close(cmd.terminalId);
    }
  }

  /**
   * «تثبيت» أو «تسجيل الدخول» أو «تحديث» من إدارة المحرّكات، بعد تأكيد المستخدم في الواجهة.
   * الأمر من مواصفات المحرّك في الخادم (setupCommand) وما يجي من الواجهة أبداً؛ الوكلاء المضافين ما لهم إعداد.
   * يشتغل في طرفية مستقلة (مو مربوطة بجلسة) في مجلد المستخدم، بنفس تنظيف بيئة الطرفيات.
   * السجل: سطر واحد بالمحرّك والإجراء ووقت البدء وكود الخروج، بدون المخرجات (ممكن تحوي بيانات حساب).
   * بعد الخروج: إعادة فحص المحرّكات وحدث engine-setup-done. ما يشتغل بعده أي شي تلقائياً.
   */
  function startEngineSetup(raw: Record<string, unknown>) {
    const problem = checkEngineSetupCommand(raw);
    if (problem) throw new Error(problem);
    const engine = raw.engine as Engine;
    const action = raw.action as EngineSetupAction;
    if (acpAgent(engine)?.custom || agents.list().some((a) => a.id === engine)) throw new Error("الوكلاء المضافون من الإعدادات ليس لهم تثبيت ولا تسجيل دخول من SeeWork.");
    if (!ENGINES.some((e) => e.id === engine)) throw new Error("محرّك غير معروف.");
    const command = setupCommand(engine, action);
    if (!command) throw new Error(action === "install" ? "لا يوجد أمر تثبيت لهذا المحرّك." : action === "login" ? "لا يوجد أمر تسجيل دخول لهذا المحرّك." : "لا يوجد أمر تحديث لهذا المحرّك.");
    if (terminals.setupRunning(engine)) throw new Error("يوجد أمر إعداد قيد التشغيل لهذا المحرّك؛ انتظر حتى ينتهي.");
    const startedAt = new Date().toISOString();
    let terminalId = "";
    const cliEnv = engineProvider(engine)?.cliEnv;
    const opened = terminals.open(ENGINE_SETUP_SCOPE, os.homedir(), 100, 30, {
      shell: setupShell(command),
      setup: { engine, action, command },
      // «claude auth login» في الطرفية يسجّل في مجلد SeeWork مثل الدخول بدون طرفية
      ...(action === "login" && cliEnv ? { env: cliEnv() } : {}),
      onExit: (code) => {
        setupLog.info("انتهى أمر إعداد المحرّك", { engine, data: { action, startedAt, code } });
        // إيقاف الخادم يقتل الطرفية: ما نفحص وهو يطفي
        if (stopping) return;
        void (async () => {
          // فحص شغّال بدأ قبل الخروج نتيجته قديمة: ننتظره ثم نفحص من جديد
          await engines.inflight?.catch(() => null);
          const ev = await engines.runEngineCheck().catch((err: unknown) => {
            checkLog.error("فشل إعادة الفحص بعد إعداد المحرّك", { engine, err });
            return null;
          });
          if (ev) broadcast(ev);
          const state = ev?.statuses.find((x) => x.engine === engine)?.state;
          broadcast({ type: "engine-setup-done", engine, action, terminalId, code, ...(state ? { state } : {}) });
        })();
      },
    });
    terminalId = opened.terminalId;
  }


  /** إدارة الوصول البعيد: من الكمبيوتر بس (البوابة تمنعها من البعيد، والفحص هنا طبقة ثانية) */
  async function handleRemoteCommand(cmd: Extract<ClientCommand, { type: `remote-${string}` }>, reply: (e: ServerEvent) => void, origin: ClientOrigin) {
    if (origin.kind !== "local") throw new Error(LOCAL_ONLY_ERROR);
    switch (cmd.type) {
      case "remote-get":
        reply({ type: "remote-status", status: remote.status() });
        return reply({ type: "remote-pairing", pairing: remote.pairing.info() });
      case "remote-enable":
        return void (await remote.enable());
      case "remote-disable":
        return void (await remote.disable());
      case "remote-pair-start":
        return void remote.startPairing();
      case "remote-pair-cancel":
        return remote.pairing.cancel();
      case "remote-pair-decide":
        return void remote.pairing.decide(String(cmd.requestId), cmd.approve === true);
      case "remote-device-revoke":
        return remote.revoke(String(cmd.deviceId));
      case "remote-device-rename":
        return remote.rename(String(cmd.deviceId), cmd.name);
    }
  }

  async function handle(cmd: Exclude<ClientCommand, { type: "client-log" | "set-codex-auth" | "save-codex-key" | "delete-codex-key" | "save-opencode-key" | "delete-opencode-key" | "providers-check" | "provider-save" | "provider-delete" | ClaudeAuthCommand["type"] | "clone-repo" | "cancel-clone" | "place-clone" | "engine-setup" } | TerminalCommand>, reply: (e: ServerEvent) => void, origin: ClientOrigin) {
    if (cmd.type === "voice-state") return reply({ type: "voice-state", voice: voice.state() });
    if (cmd.type === "voice-install") return void voice.install(cmd.model);
    if (cmd.type === "voice-remove") return voice.remove(cmd.model);
    if (cmd.type === "voice-transcribe-cancel") return voice.cancelTranscribe(cmd.id);
    if (cmd.type === "voice-install-cancel") return voice.cancel();
    if (cmd.type === "voice-transcribe") {
      const id = String(cmd.id ?? "").slice(0, 100);
      return void voice.transcribe(Buffer.from(String(cmd.wav ?? ""), "base64"), id).then((text) => reply({ type: "voice-text", id, text }), (err: unknown) => reply({ type: "voice-text", id, error: (err as Error).message }));
    }
    if (cmd.type === "list-apps") return reply({ type: "apps", apps: connectors.list() });
    if (cmd.type === "connect-app" || cmd.type === "disconnect-app") {
      if (!APP_CONNECTORS.some((a) => a.id === cmd.id)) throw new Error("التطبيق غير معروف.");
      const run = cmd.type === "disconnect-app" ? connectors.disconnect(cmd.id) : connectors.connect(cmd.id, { id: optionalText(cmd.clientId), secret: optionalText(cmd.clientSecret) });
      return void run.catch((err: unknown) => connectors.fail(cmd.id, (err as Error).message));
    }
    if (isProjectCommand(cmd)) return handleProjectCommand(ctx, cmd, reply);

    if (cmd.type === "check-engines") {
      // محرّك HUOM حالته من المزوّدين: خادم نماذج اشتغل بعد SeeWork ينكتشف هنا
      const [checked] = await Promise.all([engines.runEngineCheck(), checkProviders().then(sendHuomModels, (err: unknown) => log.warn("تعذّر فحص مزوّدي النماذج", { err }))]);
      return broadcast(engines.enginesEvent ?? checked);
    }

    if (cmd.type === "acp-agent-save" || cmd.type === "acp-agent-delete") {
      let id: Engine;
      try {
        if (cmd.type === "acp-agent-save") {
          const existed = agents.list().some((a) => a.id === cmd.id);
          const { agent: saved, launchChanged } = agents.save(cmd);
          id = saved.id;
          broadcast({ type: "acp-agents", agents: agents.list() });
          reply({ type: "acp-agents", agents: agents.list(), savedId: saved.id });
          if (existed && launchChanged) for (const s of sessions.values()) if (s.engine === id) s.agentChanged(false);
          if (launchChanged) await engines.recheckCustom(id);
        } else {
          id = cmd.id as Engine;
          if (!agents.remove(cmd.id)) throw new Error("الوكيل غير موجود (ربما حُذف).");
          for (const s of sessions.values()) if (s.engine === id) s.agentChanged(true);
          broadcast({ type: "acp-agents", agents: agents.list() });
          engines.dropStatus(id);
        }
      } catch (err) {
        // سبب الرفض للطالب بس، بدون قيم المتغيرات (ما تدخل في أي رسالة خطأ)
        log.warn("رُفض أمر وكيل ACP مضاف", { data: { command: cmd.type, reason: clip((err as Error).message, 200) } });
        return reply({ type: "acp-agents", agents: agents.list(), error: (err as Error).message });
      }
      return;
    }

    // التحديثات: الردود تنبث لكل النوافذ عبر onChange، وget-updates يرد على الطالب بس
    if (cmd.type === "get-updates") return reply({ type: "updates", info: updates.info() });
    if (cmd.type === "check-updates") return void (await updates.check());
    if (cmd.type === "skip-update") return void updates.skip(cmd.version);
    if (cmd.type === "set-update-auto") return void updates.setAuto(cmd.enabled === true);
    if (cmd.type === "set-update-options") return void updates.setOptions(cmd);
    if (cmd.type === "set-preference") return void preferences.set(cmd.key, cmd.value);

    if (cmd.type === "get-engine-stats") return reply({ type: "engine-stats", ...engineStats(cmd.days) });
    if (cmd.type === "get-audit-log") return reply({ type: "audit-log", ...auditLog(cmd.query, cmd.limit) });
    if (cmd.type === "list-import-chats") return reply({ type: "import-chats", chats: await listImportable(knownChats(ctx)) });
    if (cmd.type === "import-chats") return reply({ type: "import-chats", ...(await importChats(ctx, cmd)) });
    if (cmd.type === "get-usage-page") {
      // النشاط من سجلات الجلسات الموجودة (فوري)، والحدود بعده لأن المحرّك قد يتأخر في ردها
      const logs = await readTurnLogs([...sessions.values()]);
      const { today, week } = aggregateTurns(logs.map((x) => x.turns));
      const projects = aggregateByProject(logs.map(({ s, turns }) => ({ dir: s.info().workspace.scratch ? "" : s.info().workspace.originalDir, turns })));
      const engines = ENGINES.filter((e) => e.available).map((e) => e.id);
      const base = { type: "usage-page" as const, today, week, projects };
      const cached = engines.flatMap((e) => (planCache.has(e) ? [{ ...planCache.get(e)!, stale: true }] : []));
      if (cmd.plans === false) return reply({ ...base, plans: cached, at: Date.now() });
      reply({ ...base, plans: cached, at: Date.now(), pending: true });
      const plans = await Promise.all(engines.map(enginePlan));
      return reply({ ...base, plans, at: Date.now() });
    }

    if (isRemoteCommand(cmd)) return handleRemoteCommand(cmd, reply, origin);
    if (isPushCommand(cmd)) return reply(await push.command(cmd, origin.kind === "remote" ? origin.deviceId : undefined));
    if (cmd.type === "start-session") return cmd.task?.wait === true ? ctx.taskQueue.run(cmd) : handleStartSession(ctx, cmd, reply);
    if (cmd.type === "task-queue") return ctx.taskQueue.decide(cmd.scope, cmd.id, cmd.action);

    // resume وpong يتعالجون قبل هنا (يحتاجون حالة الاتصال)
    if (cmd.type === "resume" || cmd.type === "pong") return;
    return handleSessionCommand(ctx, cmd, reply);
  }

  // نكتب الملف قبل فتح المنفذ: العميل اللي يعيد الاتصال بعد إعادة التشغيل يلقى الرمز الجديد جاهزاً
  if (tokenFile) writeTokenFile(tokenFile, token);
  try {
    await listen(http, port, host);
  } catch (err) {
    log.error("تعذّر فتح المنفذ", { err, data: { host, port } });
    if (tokenFile) removeTokenFile(tokenFile, token);
    throw err;
  }

  const actualPort = (http.address() as AddressInfo).port;
  listeningPort = actualPort;
  log.info("الخادم يعمل", { data: { host, port: actualPort, pid: process.pid, version: appVersion } });
  // SEEWORK_UPDATE_CHECK=0 يوقف الجدولة كلها (الاختبارات)؛ «تحقق الآن» يبقى يشتغل
  if (process.env.SEEWORK_UPDATE_CHECK !== "0") updates.start();
  scheduler.start(scheduleTickMs);
  automations.start(automationTickMs);
  if (watching) engineWatch.start();
  void connectors.start().catch((err: unknown) => log.warn("تعذّر تشغيل التطبيقات المربوطة", { err }));
  prWatch.start();
  pruneStats();
  pruneAudit();
  // الوصول البعيد لو كان مفعّل قبل (الفشل يظهر في حالته، ما يوقف الخادم)
  void remote.restore().catch((err) => log.error("تعذّر استرجاع الوصول البعيد", { err }));

  let stopping: Promise<void> | null = null;
  const stop = () =>
    (stopping ??= new Promise<void>((resolve) => {
      log.info("إيقاف الخادم", { data: { sessions: sessions.size, clients: clients.size } });
      if (tokenFile) removeTokenFile(tokenFile, token);
      updates.stop();
      clearInterval(adoptTimer);
      ctx.taskQueue.stop();
      const checked = outcomes.stop();
      engineWatch.stop();
      modelsAbort.abort();
      connectors.stop();
      voice.stop();
      scheduler.stop();
      automations.stop();
      prWatch.stop();
      push.stop();
      for (const l of logins.values()) l.cancel();
      offUpdates();
      offPreferences();
      // مهلة الإغلاق الهادئ مشتركة بين كل الجلسات (تشتغل بالتوازي)، مو مهلة لكل جلسة
      const deadline = Date.now() + SHUTDOWN_GRACE_MS;
      const closing = Promise.all([...sessions.values()].map((s) => s.close({ deadline })).concat(checked, terminals.closeAll(), (stopAllPageTests(), browsers.closeAll()), mcpGate.closeAll(), remote.stop(), modelsRun ?? Promise.resolve()));
      sessions.clear();
      clones.cancelAll();
      for (const [ws, c] of clients) {
        c.close();
        ws.terminate();
      }
      clients.clear();
      wss.close();
      const httpClosed = new Promise<void>((r) => http.close(() => r()));
      // اتصالات HTTP الخاملة (keep-alive) تمنع الإغلاق، فنقطعها
      http.closeAllConnections();
      void Promise.all([closing, httpClosed]).then(() => resolve());
    }));

  return { port: actualPort, host, token, remote, stop };
}

/** نفتح المنفذ مع إعادة محاولة إذا كان محجوز مؤقتاً (مثلاً أثناء إعادة التشغيل التلقائي) */
function listen(http: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const onError = (err: NodeJS.ErrnoException) => {
      // النسخة السابقة من الخادم ممكن لسا ماسكة المنفذ لثواني بعد إعادة التشغيل، فننتظر بدل ما نطيح
      if (err.code === "EADDRINUSE" && attempt < MAX_RETRIES) {
        attempt++;
        if (attempt === 1) log.warn("المنفذ مشغول، تُعاد المحاولة", { data: { port } });
        setTimeout(() => http.listen(port, host), 500);
        return;
      }
      http.off("error", onError);
      reject(err);
    };
    http.on("error", onError);
    http.once("listening", () => {
      http.off("error", onError);
      resolve();
    });
    http.listen(port, host);
  });
}

/** عناوين loopback: الخادم المحلي ما يسمع إلا عليها */
export const isLoopback = (h: string) => h === "127.0.0.1" || h === "localhost" || h === "::1";

/** Host المقبول على الخادم المحلي */
const LOCAL_HOST_HEADER = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** أحداث ما توصل لجهاز بعيد: الطرفيات وإعداد المحرّكات وإدارة الوصول البعيد */
const optionalText = (v: unknown) => (typeof v === "string" && v.length <= 1000 ? v : undefined);
const localOnlyEvent = (e: ServerEvent) => e.type === "run-errors" || e.type.startsWith("page-test") || e.type.startsWith("terminal-") || e.type.startsWith("browser-") || e.type.startsWith("engine-setup") || e.type === "engine-login" || e.type === "apps" || e.type.startsWith("voice-") || e.type.startsWith("remote-");
