import { existsSync, mkdirSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { CLIENT_LOG_LIMIT_PER_MIN, ENGINES, ENGINE_SETUP_SCOPE, engineCaps, checkEngineSetupCommand, checkTerminalCommand, classifyEngineError, isApprovalMode, MAX_MESSAGE_BYTES, WS_PROTOCOL, createRateLimiter, type ClientCommand, type Engine, type EnginePlan, type EngineSetupAction, type EngineStatus, type GitStatus, type MemoryEntry, type ProjectTask, type ServerEvent, type TerminalCommand, type WorkspaceInfo } from "@kecode/shared";
import { generateToken, removeTokenFile, tokenFromProtocolHeader, tokensEqual, writeTokenFile } from "./auth.js";
import { checkCustomEngine as realCheckCustomEngine, checkEngines as realCheckEngines, checkGit as realCheckGit, gitProblem, setupCommand } from "./engines/check.js";
import { acpAgent } from "./engines/acp-agents.js";
import { CustomAcpAgents } from "./engines/acp-custom.js";
import { createAdapter as realCreateAdapter, type AdapterDeps, type EngineAdapter } from "./engines/index.js";
import { ClaudeAuth, NO_KEY_MESSAGE } from "./claudeAuth.js";
import { checkPickFolder, createNativePicker, type NativePick, type NativePicker } from "./nativeFolder.js";
import { CloneManager, GIT_MISSING } from "./clone.js";
import { listDir } from "./dirs.js";
import { scratchDir } from "./datadir.js";
import { clip, getLogger, scope } from "./log.js";
import { ProjectConfigError, describeCopy, readProjectConfig, writeMergeGuard, writeProjectConfig } from "./projects.js";
import { forgetTrust, inspectOpenCodeProject, inspectProject, listTrust, prepareProjectLaunch, readTrust, trustRoot, writeTrust } from "./projectTrust.js";
import { MemoryError, addMemory, deleteMemory, readMemory, updateMemory } from "./projectMemory.js";
import { ChecksError, writeChecks } from "./checks.js";
import { PrError, runGh, type GhRunner } from "./pr.js";
import { TasksError, addTasks, deleteTask, readTasks, splitPlan, taskPrompt, updateTask } from "./tasks.js";
import { memoryScope } from "./projectMemory.js";
import { isEngineFailure, markEngineFailure, normalizeModel, Session, type SessionOptions } from "./session.js";
import { locateRepo } from "./snapshot.js";
import { SessionStore } from "./store.js";
import { TerminalManager, setupShell, type SpawnPty } from "./terminal.js";
import { aggregateByProject, aggregateTurns } from "./usage.js";
import { UpdateChecker } from "./updates.js";
import { PreferencesStore } from "./preferences.js";
import { MergeNeedsReview, MergeRefused, createWorktree, inspectFolder, type MergeReviewReply } from "./workspace.js";

const log = scope("server");
const wsLog = scope("ws");
const uiLog = scope("ui");
const checkLog = scope("check");
const setupLog = scope("terminal");

/** حدود نص أخطاء الواجهة المكتوبة في السجل */
const UI_MAX_MESSAGE = 500;
const UI_MAX_STACK = 2000;

export interface ServerOptions {
  port: number;
  host: string;
  /** فاحص المحرّكات؛ يُستبدل في الاختبارات حتى لا تشتغل أدوات حقيقية */
  checkEngines?: () => Promise<EngineStatus[]>;
  /** يفحص وكيل ACP مضاف واحد بعد إضافته أو تعديله؛ يُستبدل في الاختبارات */
  checkCustomEngine?: (engine: Engine) => Promise<EngineStatus | null>;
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
  /** مجلد حفظ الجلسات؛ الافتراضي sessions داخل مجلد البيانات (KECODE_DATA_DIR) */
  sessionsDir?: string;
  /** يبني محوّل المحرّك؛ يُستبدل في الاختبارات بمحرّك وهمي */
  createAdapter?: (engine: Engine, deps: AdapterDeps) => EngineAdapter;
  /** يشغّل pty الطرفية؛ يُستبدل في الاختبارات */
  spawnPty?: SpawnPty;
  /** طريقة الاتصال بـ Claude ومفتاحه؛ تُستبدل في الاختبارات بمخزن في الذاكرة بدل مخزن كلمات المرور الحقيقي */
  claudeAuth?: ClaudeAuth;
  /** نافذة اختيار المجلد الأصلية؛ تُستبدل في الاختبارات حتى ما تنفتح نافذة حقيقية */
  nativePicker?: NativePicker;
  /** أداة gh لطلبات الدمج؛ تُستبدل في الاختبارات بـ gh وهمي */
  gh?: GhRunner;
  /** إصدار Kecode الشغّال (يقارن به فحص التحديثات)؛ Electron يمرّر app.getVersion() */
  appVersion?: string;
  /** فاحص التحديثات؛ يُستبدل في الاختبارات بفاحص بـ fetch وهمي */
  updates?: UpdateChecker;
  /** الإعدادات العامة (الاختبارات تمرر نسخة بملف مؤقت) */
  preferences?: PreferencesStore;
}

/** رسالة «يحتاج مفتاح API» في فحص المحرّكات */
const NEEDS_KEY_MESSAGE = "Kecode يتصل بـ Claude بمفتاح API. أدخل المفتاح من الإعدادات.";

/**
 * حالة Claude حسب طريقة الاتصال. بالمفتاح: SDK يشغّل نسخة Claude المرفقة معه، فتثبيت أداة Claude Code وتسجيل
 * دخولها ما يهمّون، والجاهزية = المفتاح محفوظ. بتسجيل الدخول: نفس الفحص الحالي للأداة.
 */
export function applyClaudeAuth(statuses: EngineStatus[], auth: Pick<ClaudeAuth, "info">): EngineStatus[] {
  const { mode, keySaved } = auth.info();
  return statuses.map((s) => {
    if (s.engine !== "claude-code") return s;
    if (mode === "claudeLogin") return { ...s, auth: mode };
    return keySaved ? { engine: s.engine, state: "ready", auth: mode } : { engine: s.engine, state: "needs-api-key", auth: mode, message: NEEDS_KEY_MESSAGE };
  });
}

export interface ServerHandle {
  /** المنفذ الفعلي (يفيد إذا طُلب المنفذ 0) */
  port: number;
  host: string;
  /** رمز الاتصال المطلوب من كل عميل؛ لا تطبعه في أي سجل */
  token: string;
  /** يقفل كل الجلسات والاتصالات والمنفذ؛ آمن الاستدعاء أكثر من مرة */
  stop(): Promise<void>;
}

const MAX_RETRIES = 20;

/** المهلة الإجمالية لخروج عمليات المحرّكات لحالها عند إطفاء الخادم قبل قتلها */
export const SHUTDOWN_GRACE_MS = 2000;

/** اسم مستخدم النظام (os.userInfo يرمي خطأ في بعض البيئات، فنتجاوزه) */
/** رد بطاقة مراجعة الدمج من الواجهة؛ أي شكل ثاني = بدون رد (الدمج يفحص من جديد) */
function reviewReply(v: unknown): MergeReviewReply | undefined {
  if (!v || typeof v !== "object") return undefined;
  const { action, fingerprint } = v as { action?: unknown; fingerprint?: unknown };
  if ((action !== "exclude" && action !== "asis") || typeof fingerprint !== "string" || !/^[0-9a-f]{1,64}$/.test(fingerprint)) return undefined;
  return { action, fingerprint };
}

function osUsername(): { username?: string } {
  try {
    const username = os.userInfo().username;
    return username ? { username } : {};
  } catch {
    return {};
  }
}

/**
 * يشغّل الخادم ويرجع عند بدء الاستماع. ما يلمس process (لا exit ولا signals)،
 * فيصلح للتشغيل داخل العملية الرئيسية في Electron؛ الأخطاء تُرمى للمستدعي.
 */
export async function startServer({
  port,
  host,
  checkEngines = realCheckEngines,
  checkCustomEngine = realCheckCustomEngine,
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
  nativePicker = createNativePicker(),
  gh = runGh,
  appVersion = "0.0.0",
  updates = new UpdateChecker({ currentVersion: appVersion }),
  preferences = new PreferencesStore(),
}: ServerOptions): Promise<ServerHandle> {
  // رمز الاتصال لا يُكتب في أي سجل: نسجّله كسر معروف فيُمسح حرفياً لو تسرب داخل أي نص
  getLogger().addSecret(token);
  const auth = claudeAuth ?? new ClaudeAuth();
  // الوكلاء المضافين قبل فحص المحرّكات واستعادة الجلسات: جلساتهم المحفوظة تحتاج تعريفهم
  const agents = customAgents ?? new CustomAcpAgents().load();
  /** كل محوّل يعرف طريقة الاتصال بـ Claude الحالية (المفتاح يوصل لعملية Claude بس، عبر env حق SDK) */
  const createAdapter = (engine: Engine) => buildAdapter(engine, { claudeAuth: () => auth.launch(), claudeEndpoint: (cwd) => auth.endpointProblem(cwd) });
  const sessions = new Map<string, Session>();
  /** آخر حدود خطة ناجحة لكل محرّك (تنعرض كقيم قديمة لو ما فيه جلسة حيّة أو فشل التحديث) */
  const planCache = new Map<Engine, EnginePlan>();
  /** حدود خطة محرّك من أحدث جلسة حيّة له؛ بدونها آخر قيم معروفة، وإلا سطر واحد يشرح */
  const enginePlan = async (engine: Engine): Promise<EnginePlan> => {
    const label = ENGINES.find((e) => e.id === engine)?.label ?? engine;
    const cached = planCache.get(engine);
    const live = [...sessions.values()].filter((s) => s.engine === engine && s.canReportPlan).sort((a, b) => b.info().lastActivity - a.info().lastActivity);
    if (!live.length) {
      return cached ? { ...cached, stale: true, message: `ما فيه جلسة ${label} مفتوحة الحين؛ هذي آخر قيم معروفة.` } : { engine, state: "unavailable", limits: [], message: `افتح جلسة ${label} لعرض حدود خطتها.` };
    }
    try {
      const plan = await live[0].planUsage();
      if (!plan) return { engine, state: "unavailable", limits: [], message: `${label} ما يبلّغ عن حدود خطة لطريقة الاتصال الحالية (مثل مفتاح API).` };
      const out: EnginePlan = { engine, state: "ok", subscription: plan.subscription, limits: plan.limits, at: Date.now() };
      planCache.set(engine, out);
      return out;
    } catch (err) {
      const why = clip((err as Error).message, 200);
      log.warn("تعذّر جلب حدود الخطة", { data: { engine, reason: why } });
      return cached ? { ...cached, stale: true, message: `تعذّر التحديث (${why})؛ هذي آخر قيم معروفة.` } : { engine, state: "error", limits: [], message: `تعذّر جلب حدود ${label}: ${why}` };
    }
  };
  /** الجلسات الثانية (يعرف منها كل جلسة مين يشاركها نفس النسخة بعد /clear) */
  const siblings = () => [...sessions.values()];
  /** OpenCode consent covers only workspace instructions. Claude uses its own filtered project settings. */
  const projectOpts = (engine: Engine): Pick<SessionOptions, "projectLaunch" | "projectTrusted" | "handoffEnabled"> => ({
    // نقل السياق عند تبديل المحرّك: الإعداد العام وقت التبديل نفسه
    handoffEnabled: () => preferences.get().handoff,
    ...(engine === "claude-code" ? { projectLaunch: prepareProjectLaunch } : engine === "opencode" ? { projectTrusted: (dir: string) => readTrust(trustRoot(dir), "opencode")?.decision === "trusted" } : {}),
  });
  const sameRoot = (a: string, b: string) => (process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
  /** تغيّر قرار الثقة لمجلد: الجلسات الحيّة عليه تكتب سطراً (ومعه زر إعادة التشغيل لو عمليتها شغّالة) */
  const notifyTrust = (root: string, engine: Engine) => {
    for (const s of sessions.values()) if (s.engine === engine && s.trustRoot && sameRoot(s.trustRoot, root)) s.trustChanged();
  };
  /** مجلد في قائمة قرارات الثقة، أو مجلد موجود: ما نكتب قرار لمسار عشوائي */
  const checkTrustRoot = (raw: unknown): string => {
    const root = path.resolve(String(raw ?? ""));
    if (listTrust().some((e) => sameRoot(e.root, root))) return root;
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`المجلد غير موجود: ${root}`);
    return trustRoot(root);
  };
  const mcpChoices = (raw: unknown): Record<string, boolean> => {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("قرارات خوادم MCP غير صالحة.");
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, v === true]));
  };
  /** نسخة تغيّر عدد اللي يشاركها (جلسة انضافت أو انحذفت): نحدّث معلومات الباقين */
  const refreshSharers = (worktreePath: string | undefined) => {
    if (!worktreePath) return;
    for (const o of sessions.values()) if (o.info().workspace.worktreePath === worktreePath) broadcast({ type: "session", session: o.info() });
  };
  const store = new SessionStore(sessionsDir);
  // الطرفيات تُبث لكل النوافذ مثل أحداث الجلسات؛ رمز الاتصال ما ينتقل لبيئة الصدفة
  const terminals = new TerminalManager({ emit: (e) => broadcast(e), spawn: spawnPty, secrets: [token] });
  /** يضيف الجلسة للقائمة؛ طرفياتها تنقفل معها (وقبل حذف نسختها أو دمجها) */
  const addSession = (s: Session) => {
    sessions.set(s.id, s);
    s.onRelease(() => terminals.closeSession(s.id));
  };
  let connSeq = 0;
  const clients = new Set<WebSocket>();
  /** الاستنساخات الشغّالة (كل واحد يخص الاتصال اللي طلبه) */
  const clones = new CloneManager();

  const broadcast = (event: ServerEvent) => {
    const data = JSON.stringify(event);
    for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(data);
  };
  // كل تغيير في حالة التحديثات (بداية تحقق ونهايته، تخطٍّ، تشغيل/إيقاف) يوصل لكل النوافذ
  const offUpdates = updates.onChange((info) => broadcast({ type: "updates", info }));
  const offPreferences = preferences.onChange((prefs) => broadcast({ type: "preferences", prefs }));
  /** آخر قائمة نماذج لكل محرّك (تنعرف بعد أول تشغيل)؛ تنرسل لكل اتصال جديد */
  const modelsEvents = new Map<string, Extract<ServerEvent, { type: "models" }>>();
  /** أحداث الجلسات: نفس البث، مع حفظ قائمة النماذج */
  const sessionEmit = (event: ServerEvent) => {
    if (event.type === "models") modelsEvents.set(event.engine, event);
    broadcast(event);
    // المحرّك رفض لأنه يحتاج تسجيل دخول (وكلاء ACP ما لهم فحص دخول قبل التشغيل): حالته تصير «يحتاج تسجيل دخول» لين إعادة الفحص
    if (event.type === "error" && event.engineFailure && event.sessionId && classifyEngineError(event.message) === "authentication_required") {
      const engine = sessions.get(event.sessionId)?.engine;
      if (engine && engine !== "claude-code") markNeedsLogin(engine, event.message);
    }
  };

  // نفحص المحرّكات مرة عند التشغيل ونحفظ النتيجة؛ أي طلب فحص أثناء فحص جارٍ يشارك نفس الوعد
  let enginesEvent: Extract<ServerEvent, { type: "engines-status" }> | null = null;
  let inflight: Promise<Extract<ServerEvent, { type: "engines-status" }>> | null = null;
  /** نتيجة الفحص الخام؛ حالة Claude تنحسب منها حسب طريقة الاتصال، وتتحدّث لما يتغيّر المفتاح أو الطريقة بدون فحص جديد */
  let rawStatuses: EngineStatus[] = [];
  /** محرّكات رفضت التشغيل لأنها تحتاج دخول بعد آخر فحص؛ إعادة الفحص تمسحها (المستخدم سجّل دخول وضغط إعادة الفحص) */
  const loginFailures = new Map<Engine, string>();
  const withLoginFailures = (statuses: EngineStatus[]) =>
    statuses.map((s) => (s.state === "ready" && loginFailures.has(s.engine) ? { ...s, state: "needs-login" as const, message: loginFailures.get(s.engine) } : s));
  const markNeedsLogin = (engine: Engine, message: string) => {
    if (loginFailures.get(engine) === message) return;
    loginFailures.set(engine, message);
    checkLog.warn("المحرّك يحتاج تسجيل دخول؛ حالته «يحتاج تسجيل دخول» لين إعادة الفحص", { engine });
    if (!enginesEvent) return;
    enginesEvent = { ...enginesEvent, statuses: withLoginFailures(applyClaudeAuth(rawStatuses, auth)) };
    broadcast(enginesEvent);
  };
  // git يُفحص مع المحرّكات: بدونه نسخ الجلسات تتعطل وتشتغل الجلسات مباشرة في المجلد
  const runEngineCheck = () =>
    (inflight ??= Promise.all([checkEngines(), checkGit()])
      .then(([statuses, git]) => {
        rawStatuses = statuses;
        loginFailures.clear();
        return (enginesEvent = { type: "engines-status", statuses: applyClaudeAuth(statuses, auth), checkedAt: Date.now(), git });
      })
      .finally(() => (inflight = null)));
  /** المفتاح أو الطريقة تغيّروا: نعيد حساب حالة Claude ونبثها */
  const refreshClaudeStatus = () => {
    broadcast({ type: "claude-auth", info: auth.info() });
    if (!enginesEvent) return;
    enginesEvent = { ...enginesEvent, statuses: withLoginFailures(applyClaudeAuth(rawStatuses, auth)) };
    broadcast(enginesEvent);
  };
  /** يشيل حالة محرّك من نتيجة الفحص (وكيل مضاف انحذف أو ينفحص من جديد) ويبثها */
  const dropStatus = (engine: Engine) => {
    rawStatuses = rawStatuses.filter((s) => s.engine !== engine);
    loginFailures.delete(engine);
    if (!enginesEvent) return;
    enginesEvent = { ...enginesEvent, statuses: withLoginFailures(applyClaudeAuth(rawStatuses, auth)) };
    broadcast(enginesEvent);
  };
  /** وكيل مضاف انضاف أو تعدّل: «جاري الفحص» له، ثم فحصه وحده (بدون إعادة فحص كل المحرّكات) */
  const recheckCustom = async (engine: Engine) => {
    dropStatus(engine);
    // فحص كامل شغّال بدأ قبل التعديل: ننتظره حتى ما تغطي نتيجته القديمة على هذا الفحص
    await (inflight ?? initialCheck).catch(() => null);
    const status = await checkCustomEngine(engine).catch((err: unknown) => ({ engine, state: "error" as const, message: (err as Error).message }));
    if (!status || !agents.list().some((a) => a.id === engine)) return;
    rawStatuses = [...rawStatuses.filter((s) => s.engine !== engine), status];
    if (!enginesEvent) return;
    enginesEvent = { ...enginesEvent, statuses: withLoginFailures(applyClaudeAuth(rawStatuses, auth)) };
    broadcast(enginesEvent);
  };
  const currentGitProblem = async () => {
    await initialCheck;
    return gitProblem(enginesEvent?.git) ?? (enginesEvent ? undefined : "تعذّر فحص git.");
  };
  const initialCheck = runEngineCheck().catch((err) => {
    checkLog.error("فشل فحص المحرّكات عند التشغيل", { err });
    return null;
  });

  // الجلسات المحفوظة: نقرأ البيانات الوصفية فقط هنا (ملفات صغيرة)، وسجل كل جلسة يُقرأ لما تنفتح.
  // الجلسة المستعادة حالتها idle، والمحرّك ما يشتغل إلا برسالة جديدة. ما نحذف أي جلسة تلقائياً.
  const saved = store.listMeta();
  for (const meta of saved) {
    try {
      const s = new Session(meta.cwd, sessionEmit, meta.engine, createAdapter(meta.engine), { store, restore: meta, siblings, ...projectOpts(meta.engine) });
      addSession(s);
    } catch (err) {
      log.warn("تعذّر استعادة جلسة محفوظة", { sessionId: meta.id, err });
    }
  }
  log.info("حُمّلت الجلسات المحفوظة", { data: { count: sessions.size, found: saved.length, dir: store.dir } });

  const http = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("kecode server ok");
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
      const given = tokenFromProtocolHeader(req.headers["sec-websocket-protocol"]);
      if (given === null) return reject("رمز ناقص");
      if (!tokensEqual(given, token)) return reject("رمز غلط");
      return true;
    },
  });
  // مكتبة ws تعيد بث أخطاء المنفذ هنا؛ نعالجها في listen فنتجاهلها هنا حتى ما تتحول لخطأ غير معالج
  wss.on("error", (err) => log.error("خطأ في خادم WebSocket", { err }));

  wss.on("connection", (ws) => {
    clients.add(ws);
    const conn = ++connSeq;
    wsLog.info("قُبل اتصال", { data: { conn, clients: clients.size } });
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
    terminals.replay((e) => ws.send(JSON.stringify(e)));
    ws.send(JSON.stringify({ type: "sync", sessionIds: [...sessions.keys()], terminalIds: terminals.ids(), ...osUsername() } satisfies ServerEvent));
    for (const e of modelsEvents.values()) ws.send(JSON.stringify(e));
    // إعداد Claude بدون المفتاح نفسه (آخر 4 أحرف بس)
    ws.send(JSON.stringify({ type: "claude-auth", info: auth.info() } satisfies ServerEvent));
    ws.send(JSON.stringify({ type: "updates", info: updates.info() } satisfies ServerEvent));
    ws.send(JSON.stringify({ type: "preferences", prefs: preferences.get() } satisfies ServerEvent));
    // قبل حالة المحرّكات: الواجهة تضيفهم لقائمة المحرّكات أولاً
    ws.send(JSON.stringify({ type: "acp-agents", agents: agents.list() } satisfies ServerEvent));
    if (enginesEvent) ws.send(JSON.stringify(enginesEvent));
    else void initialCheck.then((e) => e && ws.readyState === ws.OPEN && ws.send(JSON.stringify(e)));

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
        wsLog.warn("رسالة بدون أمر؛ تجاهلناها", { data: { conn, bytes: (raw as Buffer).length } });
        return;
      }
      if (cmd.type === "client-log") {
        if (uiLimit.allow()) writeClientLog(cmd);
        else if (uiDropped++ === 0) wsLog.warn("تجاوزت الواجهة حد سجلات الأخطاء في الدقيقة؛ نتجاهل الزائد", { data: { conn, limit: CLIENT_LOG_LIMIT_PER_MIN } });
        return;
      }
      const reply = (e: ServerEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(e));
      if (cmd.type.startsWith("terminal-")) {
        // محتوى الطرفية ما يُكتب في السجل: نوع الأمر والسبب فقط
        const t = cmd as TerminalCommand;
        handleTerminal(t).catch((err) => {
          log.warn("رُفض أمر طرفية", { data: { command: t.type, reason: clip((err as Error).message, 200) } });
          reply({ type: "terminal-error", message: (err as Error).message, ...("sessionId" in t && typeof t.sessionId === "string" ? { sessionId: t.sessionId } : {}), ...("terminalId" in t && typeof t.terminalId === "string" ? { terminalId: t.terminalId } : {}) });
        });
        return;
      }
      if (cmd.type === "set-claude-auth" || cmd.type === "save-claude-key" || cmd.type === "delete-claude-key" || cmd.type === "test-claude-key") {
        // المفتاح ما يُكتب في السجل ولا يرجع في أي رد؛ الرفض يرجع للطالب بالسبب
        handleClaudeAuth(cmd, reply).catch((err) => {
          log.warn("رُفض أمر إعداد Claude", { data: { command: cmd.type, reason: clip((err as Error).message, 200) } });
          reply({ type: "claude-auth", info: auth.info(), error: (err as Error).message });
        });
        return;
      }
      if (cmd.type === "engine-setup") {
        try {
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
      if (cmd.type === "clone-repo" || cmd.type === "cancel-clone") {
        const id = String(cmd.cloneId ?? "");
        if (cmd.type === "cancel-clone") {
          if (myClones.has(id)) clones.cancel(id);
          return;
        }
        const fail = (error: string) => reply({ type: "clone-failed", cloneId: id, error });
        void (async () => {
          const problem = await currentGitProblem();
          if (problem) return fail(enginesEvent?.git && !enginesEvent.git.installed ? GIT_MISSING : problem);
          clones.start(id, { url: String(cmd.url ?? ""), parent: String(cmd.parent ?? ""), name: String(cmd.name ?? ""), ...(typeof cmd.branch === "string" ? { branch: cmd.branch } : {}) }, (e) => {
            if (e.type === "progress") return reply({ type: "clone-progress", cloneId: id, percent: e.percent, phase: e.phase, line: e.line });
            myClones.delete(id);
            if (e.type === "done") return reply({ type: "clone-done", cloneId: id, path: e.path });
            reply({ type: "clone-failed", cloneId: id, error: e.error, ...(e.cancelled ? { cancelled: true as const } : {}) });
          });
          myClones.add(id);
        })().catch((err: unknown) => fail((err as Error).message));
        return;
      }
      const command = cmd as Exclude<ClientCommand, { type: "client-log" | "set-claude-auth" | "save-claude-key" | "delete-claude-key" | "test-claude-key" | "clone-repo" | "cancel-clone" | "engine-setup" } | TerminalCommand>;
      handle(command, reply).catch((err) => {
        const sessionId = "sessionId" in command ? command.sessionId : undefined;
        log.error("فشل تنفيذ أمر من الواجهة", { sessionId, err, data: { command: command.type } });
        const clientId = command.type === "prompt" && typeof command.clientId === "string" ? command.clientId : undefined;
        reply({ type: "error", sessionId, message: (err as Error).message, ...(clientId ? { clientId } : {}), ...(isEngineFailure(err) ? { engineFailure: true as const } : {}) });
      });
    });
    ws.on("close", (code) => {
      clients.delete(ws);
      clones.cancelAll(myClones);
      wsLog.info("انقطع اتصال", { data: { conn, code, clients: clients.size } });
    });
  });

  /** خطأ من الواجهة: نقصّ الرسالة والـ stack، والتنقية تتم داخل المسجّل */
  function writeClientLog(cmd: Extract<ClientCommand, { type: "client-log" }>) {
    if (typeof cmd.message !== "string") return;
    const level = cmd.level === "warn" ? "warn" : "error";
    const origin = typeof cmd.origin === "string" ? clip(cmd.origin, 40) : "unknown";
    const message = clip(cmd.message, UI_MAX_MESSAGE);
    const stack = typeof cmd.stack === "string" ? clip(cmd.stack, UI_MAX_STACK) : undefined;
    uiLog[level](message, { err: stack ? { name: "UIError", message, stack } : undefined, data: { origin } });
  }

  async function handleClaudeAuth(cmd: Extract<ClientCommand, { type: "set-claude-auth" | "save-claude-key" | "delete-claude-key" | "test-claude-key" }>, reply: (e: ServerEvent) => void) {
    switch (cmd.type) {
      case "set-claude-auth":
        auth.setMode(cmd.mode);
        return refreshClaudeStatus();
      case "save-claude-key":
        auth.saveKey(cmd.key);
        return refreshClaudeStatus();
      case "delete-claude-key":
        auth.deleteKey();
        return refreshClaudeStatus();
      case "test-claude-key": {
        const r = await auth.testKey();
        return reply({ type: "claude-key-test", ...r });
      }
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
        terminals.open(s.id, s.cwd, cmd.cols, cmd.rows);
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
    if (acpAgent(engine)?.custom || agents.list().some((a) => a.id === engine)) throw new Error("الوكلاء المضافين من الإعدادات ما لهم تثبيت ولا تسجيل دخول من Kecode.");
    if (!ENGINES.some((e) => e.id === engine)) throw new Error("محرّك غير معروف.");
    const command = setupCommand(engine, action);
    if (!command) throw new Error(action === "install" ? "ما فيه أمر تثبيت لهذا المحرّك." : action === "login" ? "ما فيه أمر تسجيل دخول لهذا المحرّك." : "ما فيه أمر تحديث لهذا المحرّك.");
    if (terminals.setupRunning(engine)) throw new Error("فيه أمر إعداد شغّال لهذا المحرّك؛ انتظره يخلص.");
    const startedAt = new Date().toISOString();
    let terminalId = "";
    const opened = terminals.open(ENGINE_SETUP_SCOPE, os.homedir(), 100, 30, {
      shell: setupShell(command),
      setup: { engine, action, command },
      onExit: (code) => {
        setupLog.info("انتهى أمر إعداد المحرّك", { engine, data: { action, startedAt, code } });
        // إيقاف الخادم يقتل الطرفية: ما نفحص وهو يطفي
        if (stopping) return;
        void (async () => {
          // فحص شغّال بدأ قبل الخروج نتيجته قديمة: ننتظره ثم نفحص من جديد
          await inflight?.catch(() => null);
          const ev = await runEngineCheck().catch((err: unknown) => {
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

  async function checkEngineReady(engine: Engine) {
    // نمنع البدء برسالة واضحة إذا ثبت أن المحرّك غير جاهز؛ غير معروف/خطأ في الفحص لا يمنع
    await initialCheck;
    const status = enginesEvent?.statuses.find((x) => x.engine === engine);
    // وكيل ACP مضاف ما له أمر تثبيت ولا دخول معروف: رسالة الفحص نفسها تشرح
    if (status?.state === "not-installed") throw markEngineFailure(new Error(status.installCommand ? `المحرّك غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: ${status.installCommand} ثم اضغط «إعادة الفحص».` : `${status.message ?? "أمر المحرّك غير موجود."} ثم اضغط «إعادة الفحص».`));
    if (status?.state === "needs-login") throw markEngineFailure(new Error(status.loginCommand ? `المحرّك يحتاج تسجيل دخول. شغّل في الطرفية: ${status.loginCommand} ثم اضغط «إعادة الفحص».` : "المحرّك يحتاج تسجيل دخول. سجّل الدخول بطريقة الوكيل نفسه من الطرفية ثم اضغط «إعادة الفحص»."));
    // Claude بطريقة المفتاح: الحالة محسوبة من المفتاح نفسه (ما تنتظر الفحص)
    if (engine === "claude-code" && auth.info().mode === "apiKey" && !auth.info().keySaved) throw markEngineFailure(new Error(NO_KEY_MESSAGE));
    if (status?.state === "unsupported") throw markEngineFailure(new Error(`${status.message ?? "إصدار المحرّك غير مدعوم."} حدّثه من الطرفية بالأمر: ${status.installCommand} ثم اضغط «إعادة الفحص».`));
    // محرّك بروتوكوله تجريبي (Codex): ما يبدأ إلا لما الفحص يقول جاهز
    const info = ENGINES.find((e) => e.id === engine);
    if (info?.requiresReady && status?.state !== "ready") throw markEngineFailure(new Error(`${info.label} غير جاهز بعد (${status?.message ?? "ما اكتمل فحصه"}). افتح قائمة المحرّك واضغط «إعادة الفحص».`));
    return info;
  }

  async function handle(cmd: Exclude<ClientCommand, { type: "client-log" | "set-claude-auth" | "save-claude-key" | "delete-claude-key" | "test-claude-key" | "clone-repo" | "cancel-clone" | "engine-setup" } | TerminalCommand>, reply: (e: ServerEvent) => void) {
    if (cmd.type === "list-dir") {
      // نرد على اللي طلب فقط، ما نبث لكل النوافذ
      const listing = await listDir(cmd.path);
      if (listing.error) log.warn("تعذّر سرد مجلد", { data: { path: listing.path, error: listing.error } });
      return reply(listing);
    }

    if (cmd.type === "pick-folder-native") {
      const problem = checkPickFolder(cmd as Record<string, unknown>);
      if (problem) throw new Error(problem);
      // نرد على الطالب فقط. الفشل (غير ويندوز، أو تعذّر النافذة) يرجع كـ error والواجهة تفتح متصفح المجلدات الداخلي
      const r = await nativePicker(cmd.initial).catch((e: unknown) => ({ path: null, error: (e as Error).message }) as NativePick);
      if (r.error) log.warn("تعذّرت نافذة اختيار المجلد الأصلية", { data: { reason: clip(r.error, 200) } });
      return reply({ type: "native-folder", path: r.path, ...(r.error ? { error: r.error } : {}) });
    }

    if (cmd.type === "check-engines") {
      return broadcast(await runEngineCheck());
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
          if (launchChanged) await recheckCustom(id);
        } else {
          id = cmd.id as Engine;
          if (!agents.remove(cmd.id)) throw new Error("الوكيل غير موجود (يمكن انحذف).");
          for (const s of sessions.values()) if (s.engine === id) s.agentChanged(true);
          broadcast({ type: "acp-agents", agents: agents.list() });
          dropStatus(id);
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
    if (cmd.type === "set-preference") return void preferences.set(cmd.key, cmd.value);

    if (cmd.type === "inspect-folder") {
      const dir = path.resolve(String(cmd.path ?? ""));
      if (!existsSync(dir) || !statSync(dir).isDirectory()) return reply({ type: "folder-info", info: { path: dir, git: false, reason: `المجلد غير موجود: ${dir}` } });
      return reply({ type: "folder-info", info: { ...(await inspectFolder(dir, await currentGitProblem())), trust: inspectProject(dir), openCodeTrust: inspectOpenCodeProject(dir) } });
    }

    if (cmd.type === "list-trust") return reply({ type: "trust-list", entries: listTrust() });

    if (cmd.type === "get-usage-page") {
      // النشاط من سجلات الجلسات الموجودة (فوري)، والحدود بعده لأن المحرّك قد يتأخر في ردها
      const all = [...sessions.values()];
      const logs = all.map((s) => ({ s, turns: s.turnLog() }));
      const { today, week } = aggregateTurns(logs.map((x) => x.turns));
      const projects = aggregateByProject(logs.map(({ s, turns }) => ({ dir: s.info().workspace.scratch ? "" : s.info().workspace.originalDir, turns })));
      const engines = ENGINES.filter((e) => e.available).map((e) => e.id);
      const base = { type: "usage-page" as const, today, week, projects };
      reply({ ...base, plans: engines.flatMap((e) => (planCache.has(e) ? [{ ...planCache.get(e)!, stale: true }] : [])), at: Date.now(), pending: true });
      const plans = await Promise.all(engines.map(enginePlan));
      return reply({ ...base, plans, at: Date.now() });
    }

    if (cmd.type === "set-trust" || cmd.type === "forget-trust") {
      const engine = cmd.engine ?? "claude-code";
      if (!engineCaps(engine).trust) throw new Error("المحرّك لا يدعم قرار الثقة.");
      const root = checkTrustRoot(cmd.root);
      if (cmd.type === "forget-trust") forgetTrust(root, engine);
      else {
        if (cmd.decision !== "trusted" && cmd.decision !== "untrusted") throw new Error("قرار الثقة غير معروف.");
        // البصمة من .mcp.json الحالي في المجلد الأصلي؛ الموافقات السابقة على خوادم ما انذكرت تبقى
        writeTrust(root, cmd.decision, engineCaps(engine).trust === "claude" ? mcpChoices(cmd.mcp) : {}, root, engine);
      }
      notifyTrust(root, engine);
      return reply({ type: "trust-list", entries: listTrust() });
    }

    if (cmd.type === "set-project-config") {
      const dir = path.resolve(String(cmd.path ?? ""));
      if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
      const loc = await locateRepo(dir).catch(() => null);
      if (!loc) throw new Error("المجلد مو مستودع git، فما له إعداد نسخ ملفات.");
      let error: string | undefined;
      let guardError: string | undefined;
      // النمط أو الحد المرفوض يرجع للمستخدم بسببه؛ غيره خطأ حقيقي
      const attempt = (fn: () => void): string | undefined => {
        try {
          fn();
        } catch (err) {
          if (!(err instanceof ProjectConfigError)) throw err;
          log.warn("رُفض إعداد المشروع", { data: { reason: err.message } });
          return err.message;
        }
      };
      if (cmd.copyFiles !== undefined) error = attempt(() => writeProjectConfig(loc.top, cmd.copyFiles));
      if (cmd.mergeGuard !== undefined) guardError = attempt(() => writeMergeGuard(loc.top, cmd.mergeGuard));
      const info = await inspectFolder(dir, await currentGitProblem());
      if (error && info.copy) info.copy.error = error;
      if (guardError && info.mergeGuard) info.mergeGuard.error = guardError;
      return reply({ type: "folder-info", info });
    }

    if (cmd.type === "start-session") {
      const engine = cmd.engine ?? "claude-code";
      const info = await checkEngineReady(engine);
      const scratch = cmd.scratch === true;
      // المحادثة السريعة: مجلد فاضي خاص بها داخل مجلد البيانات (ما نلمس أي مشروع)
      const scratchId = scratch ? randomUUID() : null;
      const dir = scratchId ? path.join(scratchDir(), scratchId.slice(0, 8)) : path.resolve(cmd.cwd);
      if (scratchId) mkdirSync(dir, { recursive: true });
      if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
      // المفتاح ما يروح إلا لـ api.anthropic.com: إعدادات مُدارة بعنوان ثاني (أو ما قدرنا نقرأها) = ما تبدأ الجلسة
      if (engine === "claude-code") {
        const endpoint = await auth.endpointProblem(dir);
        if (endpoint) throw markEngineFailure(new Error(endpoint));
      }
      if (cmd.isolation !== undefined && cmd.isolation !== "worktree" && cmd.isolation !== "direct") throw new Error("نوع العزل غير معروف.");
      // جلسة لمهمة من لوحة المشروع: المهمة لازم تكون موجودة في لوحة هذا المجلد
      const taskScope = !scratch && cmd.task ? memoryScope(dir) : null;
      const task = taskScope ? readTasks(taskScope).find((t) => t.id === cmd.task?.id) : undefined;
      if (cmd.task && !task) throw new Error("المهمة غير موجودة في لوحة هذا المشروع.");
      if (cmd.approvalMode !== undefined && !isApprovalMode(cmd.approvalMode)) throw new Error("وضع الموافقات غير معروف.");
      if (cmd.planMode !== undefined && typeof cmd.planMode !== "boolean") throw new Error("وضع التخطيط غير معروف.");
      // النموذج: نتحقق منه قبل النسخة، ومحرّك ما يدعم اختيار النموذج يتجاهله
      const model = info?.models ? normalizeModel(cmd.model) : undefined;
      // createAdapter يرمي خطأ عربي واضح إذا المحرّك غير معروف أو غير مدعوم؛ نبنيه قبل النسخة حتى ما تبقى نسخة يتيمة
      const adapter = createAdapter(engine);
      // قرار نافذة الثقة: ينحفظ قبل الجلسة (البصمات من .mcp.json في المجلد اللي اختاره المستخدم)
      const trustKind = engineCaps(engine).trust;
      if (!scratch && cmd.trust !== undefined && trustKind && (engine === "claude-code" || engine === "opencode")) {
        const decision = cmd.trust?.decision;
        if (decision !== "trusted" && decision !== "untrusted") throw new Error("قرار الثقة غير معروف.");
        const root = trustRoot(dir);
        if (trustKind === "project" && (typeof cmd.trust.root !== "string" || !sameRoot(root, cmd.trust.root)))
          throw new Error("قرار ثقة OpenCode لا يطابق مجلد المشروع. افتح نافذة بدء الجلسة من جديد.");
        const before = readTrust(root, engine)?.decision ?? null;
        writeTrust(root, decision, trustKind === "claude" ? mcpChoices(cmd.trust.mcp) : {}, dir, engine);
        if (before !== decision) notifyTrust(root, engine);
      }
      const problem = await currentGitProblem();
      const folder = await inspectFolder(dir, problem);
      // الافتراضي: نسخة مستقلة لو المجلد مستودع git
      const isolation = scratch ? "direct" : (cmd.isolation ?? (folder.git ? "worktree" : "direct"));
      if (isolation === "worktree" && !folder.git) throw new Error(`ما نقدر ننشئ نسخة مستقلة لهذا المجلد: ${folder.reason ?? "المجلد مو مستودع git."}`);
      const id = scratchId ?? randomUUID();
      let cwd = dir;
      let workspace: WorkspaceInfo;
      let notice: string | undefined;
      if (isolation === "worktree") {
        // وافق المستخدم في نافذة البدء على نسخ ملفات (مثل .env) وهذا المشروع ما له إعداد: نحفظها كإعداد قبل إنشاء النسخة.
        // الأنماط المرفوضة ترمي هنا قبل ما تنشأ أي نسخة. مشروع له إعداد قبل ما نغيّره من هنا (التعديل من set-project-config)
        if (Array.isArray(cmd.copyFiles) && cmd.copyFiles.length) {
          const loc = await locateRepo(dir);
          if (loc && !readProjectConfig(loc.top)) writeProjectConfig(loc.top, cmd.copyFiles);
        }
        const created = await createWorktree(dir, id.slice(0, 8));
        cwd = created.cwd;
        workspace = created.workspace;
        notice = describeCopy(created.copy) ?? undefined;
        log.info("أُنشئت نسخة للجلسة", { sessionId: id, data: { branch: workspace.branch, worktree: workspace.worktreePath, base: workspace.baseCommit?.slice(0, 12) } });
      } else {
        // العمل المباشر: لقطات الأوامر والتراجع تشتغل لو المجلد داخل مستودع git (حتى بدون commit)
        workspace = scratch
          ? { mode: "direct", originalDir: dir, git: false, scratch: true }
          : { mode: "direct", originalDir: dir, git: !problem && !!(await locateRepo(dir).catch(() => null)) };
      }
      const s = new Session(cwd, sessionEmit, engine, adapter, { store, id, workspace, notice, model, approvalMode: cmd.approvalMode, planMode: cmd.planMode, siblings, ...projectOpts(engine) });
      addSession(s);
      broadcast({ type: "session", session: s.info() });
      if (task && taskScope) {
        const tasks = updateTask(taskScope, dir, task.id, { sessionId: s.id });
        log.info("بدأت جلسة لمهمة من لوحة المشروع", { sessionId: s.id, data: { task: task.id.slice(0, 8) } });
        broadcast({ type: "tasks", sessionId: s.id, scope: taskScope, dir, tasks });
        await s.send(taskPrompt(task, cmd.task?.lang === "en" ? "en" : "ar"));
      }
      return;
    }

    const s = sessions.get(cmd.sessionId);
    if (!s) throw new Error("الجلسة غير موجودة");
    switch (cmd.type) {
      case "switch-engine": {
        if (cmd.engine === s.engine) return;
        const info = await checkEngineReady(cmd.engine);
        if (!info?.available) throw new Error("المحرّك غير متاح.");
        if (cmd.engine === "claude-code") {
          const endpoint = await auth.endpointProblem(s.cwd);
          if (endpoint) throw markEngineFailure(new Error(endpoint));
        }
        return s.switchEngine(cmd.engine, createAdapter(cmd.engine), cmd.model, projectOpts(cmd.engine));
      }
      case "prompt": {
        // steer: «وجّه الحين»؛ لو ما وصلت للدور ترجع للانتظار والتأكيد يقول queued
        const queued = cmd.steer === true && (await s.steer(cmd.text, cmd.attachments)) === "queued";
        if (cmd.steer !== true) await s.send(cmd.text, cmd.attachments);
        // للمرسل فقط: الواجهة ما تمسح النص إلا بعد هذا التأكيد
        if (typeof cmd.clientId === "string") reply({ type: "prompt-ack", sessionId: s.id, clientId: cmd.clientId, ...(queued ? { queued: true as const } : {}) });
        return;
      }
      case "approve":
        return s.approve(cmd.id);
      case "reject":
        return s.reject(cmd.id, cmd.reason);
      case "answer":
        return s.answer(cmd.id, cmd.answers, cmd.attachments);
      case "set-model":
        return s.setModel(cmd.model);
      case "get-models":
        return s.loadModels();
      case "get-effort-options":
        await s.loadEffortOptions();
        if (sessions.get(s.id) === s) reply({ type: "session", session: s.info() });
        return;
      case "set-effort":
        return s.setEffort(cmd.effort);
      case "set-approval-mode":
        return s.setApprovalMode(cmd.mode);
      case "set-plan-mode":
        return s.setPlanMode(cmd.enabled);
      case "edit-plan":
        return s.editPlan(cmd.planId, cmd.text);
      case "cancel-plan":
        return s.cancelPlan(cmd.planId);
      case "execute-plan":
        return s.executePlan(cmd.planId);
      case "get-commands":
        try {
          return reply({ type: "commands", sessionId: s.id, commands: await s.loadCommands() });
        } catch (err) {
          log.warn("تعذّر جلب أوامر المحرّك", { sessionId: s.id, err });
          return reply({ type: "commands", sessionId: s.id, commands: s.cachedCommands, error: (err as Error).message });
        }
      case "get-usage": {
        // اليوم والأسبوع من سجلات كل الجلسات الموجودة (فورية)، وحدود الخطة بعدها لأن المحرّك قد يتأخر في ردها
        const { today, week } = aggregateTurns([...sessions.values()].map((x) => x.turnLog()));
        reply({ type: "usage-report", sessionId: s.id, today, week });
        try {
          const plan = await s.planUsage();
          if (plan) reply({ type: "usage-report", sessionId: s.id, today, week, plan });
        } catch (err) {
          log.warn("تعذّر جلب حدود الخطة", { sessionId: s.id, err });
          reply({ type: "usage-report", sessionId: s.id, today, week, planError: (err as Error).message });
        }
        return;
      }
      case "clear-session": {
        // /clear: جلسة جديدة بنفس المجلد، وبنفس النسخة (worktree) لو الجلسة نسخة مستقلة؛ القديمة تبقى
        const workspace = s.workspaceForClear();
        const adapter = createAdapter(s.engine);
        const fresh = new Session(s.cwd, sessionEmit, s.engine, adapter, { store, workspace, model: s.currentModel, effort: s.currentEffort, approvalMode: s.currentApprovalMode, planMode: s.planMode, siblings, ...projectOpts(s.engine), notice: "جلسة جديدة بدأت بـ /clear في نفس المجلد" + (workspace.mode === "worktree" ? " ونفس النسخة (الجلسة القديمة باقية في القائمة)." : ".") });
        addSession(fresh);
        broadcast({ type: "session", session: fresh.info() });
        refreshSharers(workspace.worktreePath);
        return;
      }
      case "interrupt":
        return void s.interrupt();
      case "restart-engine":
        return s.restartEngine();
      case "load-history":
        // للطالب فقط: السجل ممكن يكون كبير وما يحتاجه إلا النافذة اللي فتحت الجلسة
        return reply({ type: "history", sessionId: s.id, events: s.history() });
      case "get-changes":
        try {
          return reply({ type: "workspace-changes", sessionId: s.id, files: await s.changes() });
        } catch (err) {
          log.warn("تعذّر حساب تغييرات النسخة", { sessionId: s.id, err });
          return reply({ type: "workspace-changes", sessionId: s.id, files: [], error: (err as Error).message });
        }
      case "merge-workspace":
        try {
          const r = await s.merge(String(cmd.message ?? ""), reviewReply(cmd.review));
          return reply({ type: "workspace-result", sessionId: s.id, action: "merge", ...r });
        } catch (err) {
          // الملفات اللي منعت الدمج تنعرض للمستخدم بأسمائها؛ المراجعة تنعرض كبطاقة
          const files = err instanceof MergeRefused && err.files.length ? err.files : undefined;
          const review = err instanceof MergeNeedsReview ? err.review : undefined;
          return reply({ type: "workspace-result", sessionId: s.id, action: "merge", ok: false, message: (err as Error).message, ...(files ? { files } : {}), ...(review ? { review } : {}) });
        }
      case "undo-shell": {
        const id = String(cmd.id ?? "");
        // بدون acknowledged: نجهّز التأكيد فقط (فيه الملفات اللي تغيّرت بعد الأمر)؛ معها: نتراجع، أو نرجّع تأكيداً جديداً لو تغيّر شي ثاني
        const ack = Array.isArray(cmd.acknowledged) ? cmd.acknowledged.filter((x): x is string => typeof x === "string") : undefined;
        const preview = ack === undefined ? await s.undoPreview(id) : await s.undoShell(id, ack);
        if (preview) reply({ type: "shell-undo-confirm", sessionId: s.id, id, ...preview });
        return;
      }
      case "rewind-files": {
        const id = String(cmd.checkpoint ?? "");
        // بدون files: تأكيد فقط (الملفات اللي بتتغير)؛ معها: نرجّع، أو نرجّع تأكيداً جديداً لو تغيّر شي ثاني
        const ack = Array.isArray(cmd.files) ? cmd.files.filter((x): x is string => typeof x === "string") : undefined;
        const files = ack === undefined ? await s.rewindPreview(id) : await s.rewindFiles(id, ack);
        if (files) reply({ type: "rewind-confirm", sessionId: s.id, checkpoint: id, files });
        return;
      }
      case "get-tasks":
      case "plan-to-tasks":
      case "add-tasks":
      case "update-task":
      case "delete-task": {
        const { scope, dir } = s.memory;
        if (!dir) throw new Error("لوحة المهام للمشاريع، مو للمحادثات السريعة.");
        const send = (tasks: ProjectTask[]) => ({ type: "tasks" as const, sessionId: s.id, scope, dir, tasks });
        try {
          if (cmd.type === "get-tasks") return reply(send(readTasks(scope)));
          let tasks: ProjectTask[];
          if (cmd.type === "plan-to-tasks") {
            const plan = s.info().pendingPlan;
            if (!plan || plan.id !== cmd.planId) throw new TasksError("الخطة ما عادت موجودة.");
            const items = splitPlan(plan.text);
            if (!items.length) throw new TasksError("ما لقيت خطوات في الخطة.");
            tasks = addTasks(scope, dir, items, plan.text);
          } else if (cmd.type === "add-tasks") tasks = addTasks(scope, dir, cmd.tasks);
          else if (cmd.type === "update-task") tasks = updateTask(scope, dir, cmd.id, { title: cmd.title, detail: cmd.detail, done: cmd.done });
          else tasks = deleteTask(scope, dir, cmd.id);
          log.info("تغيّرت لوحة مهام المشروع", { sessionId: s.id, data: { action: cmd.type, tasks: tasks.length } });
          return broadcast(send(tasks));
        } catch (err) {
          if (!(err instanceof TasksError)) throw err;
          return reply({ ...send(readTasks(scope)), error: err.message });
        }
      }
      case "review-changes": {
        const engine = cmd.engine;
        if (!ENGINES.some((e) => e.id === engine && e.available)) throw new Error("المحرّك غير متاح.");
        if (engine === s.engine) throw new Error("المراجعة تكون بمحرّك غير محرّك الجلسة.");
        await checkEngineReady(engine);
        if (engine === "claude-code") {
          const endpoint = await auth.endpointProblem(s.cwd);
          if (endpoint) throw markEngineFailure(new Error(endpoint));
        }
        // ينتظر نهاية المراجعة؛ النتيجة تُبث كحدث review-result وتنحفظ في السجل، والرفض المبكر يرجع كخطأ
        return s.review(engine, createAdapter(engine), cmd.scope, cmd.lang);
      }
      case "cancel-review":
        return s.cancelReview();
      case "queue-add":
        return s.queueAdd(cmd.text, cmd.model);
      case "queue-update":
        return s.queueUpdate(cmd.id, { text: cmd.text, model: cmd.model });
      case "queue-remove":
        return s.queueRemove(cmd.id);
      case "queue-clear":
        return s.queueClear();
      case "queue-resume":
        return s.queueResume();
      case "prepare-pr":
      case "create-pr":
        // أي رفض (gh مو مثبّت، الجلسة شغّالة، فشل الرفع…) يرجع للنافذة نفسها كنتيجة، مو كخطأ عام
        try {
          if (cmd.type === "prepare-pr") return reply({ type: "pr-draft", sessionId: s.id, ...(await s.preparePr(gh)) });
          const r = await s.createPr(cmd.draftId, cmd.title, cmd.body, gh);
          return reply({ type: "pr-result", sessionId: s.id, ok: true, url: r.url, ...(r.existed ? { existed: true } : {}) });
        } catch (err) {
          if (!(err instanceof PrError)) log.warn("تعذّر طلب الدمج", { sessionId: s.id, err });
          return reply({ type: "pr-result", sessionId: s.id, ok: false, error: (err as Error).message });
        }
      case "get-checks":
        return reply({ type: "checks-config", sessionId: s.id, ...s.checksConfig() });
      case "set-checks":
        try {
          writeChecks(s.memory.scope, s.memory.dir ?? "", cmd.commands, cmd.auto);
          log.info("حُفظ إعداد الفحوص", { sessionId: s.id, data: { commands: Array.isArray(cmd.commands) ? cmd.commands.length : 0, auto: cmd.auto } });
          return reply({ type: "checks-config", sessionId: s.id, ...s.checksConfig() });
        } catch (err) {
          if (!(err instanceof ChecksError)) throw err;
          return reply({ type: "checks-config", sessionId: s.id, ...s.checksConfig(), error: err.message });
        }
      case "run-checks":
        // ينتظر نهاية الفحوص؛ النتيجة تُبث كحدث checks-result وتنحفظ في السجل، والرفض المبكر يرجع كخطأ
        return s.runChecks();
      case "stop-checks":
        return s.stopChecks();
      case "get-memory":
      case "add-memory":
      case "update-memory":
      case "delete-memory":
      case "save-summary": {
        const { scope, dir } = s.memory;
        const send = (entries: MemoryEntry[]) => ({ type: "memory" as const, sessionId: s.id, scope, dir, entries });
        try {
          if (cmd.type === "get-memory") return reply(send(readMemory(scope)));
          if (cmd.type === "save-summary") {
            s.saveSummary(true);
            return reply(send(readMemory(scope)));
          }
          const entries =
            cmd.type === "add-memory" ? addMemory(scope, dir ?? "", cmd.kind, cmd.text, s.id)
            : cmd.type === "update-memory" ? updateMemory(scope, dir ?? "", cmd.id, { text: cmd.text, kind: cmd.kind })
            : deleteMemory(scope, dir ?? "", cmd.id);
          log.info("تغيّرت ذاكرة المشروع", { sessionId: s.id, data: { action: cmd.type, entries: entries.length } });
          // كل النوافذ اللي فاتحة نفس المشروع تتحدّث
          return broadcast(send(entries));
        } catch (err) {
          if (!(err instanceof MemoryError)) throw err;
          return reply({ ...send(readMemory(scope)), error: err.message });
        }
      }
      case "install-packages":
        // ينتظر نهاية التثبيت؛ النتيجة تُبث كحدث install-result وتنحفظ في السجل، والفشل المبكر يرجع كخطأ
        return s.installPackages();
      case "stop-install":
        return s.stopInstall();
      case "delete-session": {
        // يوقف الوكيل ويحذف النسخة وفرعها وملفات الجلسة؛ لو فيه ملفات ما اندمجت يطلب تأكيداً بعددها أولاً
        const r = await s.delete(cmd.confirmFiles);
        if ("needConfirm" in r) return reply({ type: "workspace-confirm", sessionId: s.id, action: "delete", files: r.needConfirm });
        sessions.delete(s.id);
        broadcast({ type: "session-deleted", sessionId: s.id });
        refreshSharers(s.info().workspace.worktreePath);
        return;
      }
    }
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
  log.info("الخادم يعمل", { data: { host, port: actualPort, pid: process.pid, version: appVersion } });
  // KECODE_UPDATE_CHECK=0 يوقف الجدولة كلها (الاختبارات)؛ «تحقق الآن» يبقى يشتغل
  if (process.env.KECODE_UPDATE_CHECK !== "0") updates.start();

  let stopping: Promise<void> | null = null;
  const stop = () =>
    (stopping ??= new Promise<void>((resolve) => {
      log.info("إيقاف الخادم", { data: { sessions: sessions.size, clients: clients.size } });
      if (tokenFile) removeTokenFile(tokenFile, token);
      updates.stop();
      offUpdates();
      offPreferences();
      // مهلة الإغلاق الهادئ مشتركة بين كل الجلسات (تشتغل بالتوازي)، مو مهلة لكل جلسة
      const deadline = Date.now() + SHUTDOWN_GRACE_MS;
      const closing = Promise.all([...sessions.values()].map((s) => s.close({ deadline })).concat(terminals.closeAll()));
      sessions.clear();
      clones.cancelAll();
      for (const ws of clients) ws.terminate();
      clients.clear();
      wss.close();
      const httpClosed = new Promise<void>((r) => http.close(() => r()));
      // اتصالات HTTP الخاملة (keep-alive) تمنع الإغلاق، فنقطعها
      http.closeAllConnections();
      void Promise.all([closing, httpClosed]).then(() => resolve());
    }));

  return { port: actualPort, host, token, stop };
}

/** نفتح المنفذ مع إعادة محاولة إذا كان محجوز مؤقتاً (مثلاً أثناء إعادة التشغيل التلقائي) */
function listen(http: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const onError = (err: NodeJS.ErrnoException) => {
      // النسخة السابقة من الخادم ممكن لسا ماسكة المنفذ لثواني بعد إعادة التشغيل، فننتظر بدل ما نطيح
      if (err.code === "EADDRINUSE" && attempt < MAX_RETRIES) {
        attempt++;
        if (attempt === 1) log.warn("المنفذ مشغول، أعيد المحاولة", { data: { port } });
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
