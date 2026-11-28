import { ensureChatsDir, isChatsDir } from "./chats.js";
import { existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { PROJECT_TERMINAL_PREFIX, CLIENT_LOG_LIMIT_PER_MIN, ENGINES, PLAN_MAX_GOAL, REVIEW_REJECT_REASON, TASK_ENGINES, type PlanDraftTask, type PlanState, checkTerminalCommand, MAX_MESSAGE_BYTES, WS_PROTOCOL, createRateLimiter, type ApprovalMode, type ClientCommand, type ProjectEntry, type Engine, type EngineStatus, type GitStatus, type Isolation, type ServerEvent, type TerminalCommand, type WorkspaceInfo, type FsCommand, type FsEvent, type FsReadProblem, type FsRoot, type OnboardingCommand, type TeamCommand, type ActivityFilter, type ActivityRecord, ACTIVITY_CATEGORIES, ACTIVITY_GROUPS } from "@seework/shared";
import { generateToken, removeTokenFile, tokenFromProtocolHeader, tokensEqual, writeTokenFile } from "./auth.js";
import { CodexAdapter } from "./engines/codex.js";
import { checkEngines as realCheckEngines, checkGit as realCheckGit, gitProblem } from "./engines/check.js";
import { createAdapter as realCreateAdapter, type AdapterDeps, type EngineAdapter } from "./engines/index.js";
import { ClaudeAuth, NO_KEY_MESSAGE } from "./claudeAuth.js";
import { listDir } from "./dirs.js";
import { pickFolderNative } from "./nativeFolder.js";
import { clip, engineSource, getLogger, scope } from "./log.js";
import { BrainError, brainImports, brainPreview, buildBrainPrompt, moveDoc, projectKey, readDocs, saveDocs } from "./brain.js";
import { PlannerCancelled, runPlanner, type PlannerRun } from "./planner.js";
import { ProjectConfigError, describeCopy, readProjectConfig, writeProjectConfig } from "./projects.js";
import { normalizeModel, Session } from "./session.js";
import { CloneManager, GithubError, ghStatus, githubSlug, listRepos, markLocal, readCloneParent, readGithubSettings, writeCloneParent, writeGithubSettings } from "./github.js";
import { OnboardingError, completeOnboarding, onboardingEvent, readOnboarding, readProfile, saveOnboarding } from "./onboarding.js";
import { ProjectsService } from "./projectsService.js";
import { GithubCatalog } from "./githubRemote.js";
import { repoPermission, resolveRepo } from "./githubLink.js";
import { openInFileManager } from "./skills.js";
import { logsDir, userDataDir } from "./datadir.js";
import { SettingsError, SettingsStore, availableShells, chosenShell, diagnostics } from "./settings.js";
import { linkIdentity, readIdentityMap, remoteKey } from "./githubIdentity.js";
import { RemoteBrowser } from "./githubBrowse.js";
import { ManagedCloner, deleteManaged, freshenForSession, isManagedDir, moveManaged, sweepManaged, withManaged } from "./managedRepos.js";
import { locateRepo } from "./snapshot.js";
import { SessionStore } from "./store.js";
import { Scheduler, readSchedule, saveSchedule, scheduleView } from "./schedule.js";
import { TaskError, TaskRunner, approvePlan, deleteList, deleteTask, readBoard, readConcurrency, resetTask, saveList, saveTask, taskPrompt, writeConcurrency } from "./tasks.js";
import { TerminalManager, defaultShell, type SpawnPty } from "./terminal.js";
import { aggregateTurns, engineUsage } from "./usage.js";
import { PlanUsageCache } from "./planUsage.js";
import type { EngineHost } from "./engines/types.js";
import { WorkspaceError, createWorktree, inspectFolder } from "./workspace.js";
import { appendActivity, onActivity } from "./activity.js";
import { archiveFile, countActivity, exportActivity, isArchiveMonth, listArchives, readActivityPage, readKeepDays, rotateActivity, writeKeepDays } from "./activity-log.js";
import { listRegistry, removeProject } from "./projectRegistry.js";
import { ReviewError, ReviewService, readReview, saveChecks } from "./review.js";
import { FsError, gitStatusIn, listDirIn, readFileIn, realRoot, splitRel, writeFileIn } from "./fsApi.js";
import { buildOverview } from "./overview.js";
import { SkillsService } from "./skills.js";
import { TeamService, createTeamBackend, isTeamCommand } from "./team/service.js";
import type { TeamBackend } from "./team/backend.js";
import { CommandBar, outcomeRecord, type ModelRunner } from "./commandBar.js";

const log = scope("server");
const wsLog = scope("ws");
const uiLog = scope("ui");
const checkLog = scope("check");

/** حدود نص أخطاء الواجهة المكتوبة في السجل */
const UI_MAX_MESSAGE = 500;
const UI_MAX_STACK = 2000;
/** أقصى عدد مخطّطات «إنشاء خطة» شغّالة بنفس الوقت */
const MAX_PLANNERS = 3;

export interface ServerOptions {
  port: number;
  host: string;
  /** فاحص المحرّكات؛ يُستبدل في الاختبارات حتى لا تشتغل أدوات حقيقية */
  checkEngines?: () => Promise<EngineStatus[]>;
  /** فاحص git (مثبّت والإصدار)؛ يُستبدل في الاختبارات */
  checkGit?: () => Promise<GitStatus>;
  /** رمز الاتصال؛ إذا ما انمرر يُولَّد رمز عشوائي جديد (في Electron تمرره العملية الرئيسية للواجهة عبر preload) */
  token?: string;
  /** إذا انمرر يُكتب الرمز في هذا الملف (لوضع التطوير) ويُحذف عند stop() */
  tokenFile?: string;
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
  /** ساعة الجدولة وفاصل فحصها؛ تُستبدل في الاختبارات */
  schedule?: { now?: () => number; tickMs?: number };
  /** مشغّل نموذج شريط الأوامر ومهلته؛ يُستبدلان في الاختبارات بدل Claude الحقيقي */
  commandBar?: { runModel?: ModelRunner; timeoutMs?: number };
  /** مصدر بيانات «الفريق»؛ الافتراضي من SEEWORK_TEAM */
  teamBackend?: TeamBackend;
}

/** رسالة «يحتاج مفتاح API» في فحص المحرّكات */
const NEEDS_KEY_MESSAGE = "SeeWork يتصل بـ Claude بمفتاح API. أدخل المفتاح من الإعدادات.";

/**
 * حالة Claude حسب طريقة الاتصال. بالمفتاح: SDK يشغّل نسخة Claude المرفقة معه، فتثبيت أداة Claude Code وتسجيل
 * دخولها ما يهمّون، والجاهزية = المفتاح محفوظ. بتسجيل الدخول: نفس الفحص الحالي للأداة.
 */
export function applyClaudeAuth(statuses: EngineStatus[], auth: Pick<ClaudeAuth, "info">): EngineStatus[] {
  const { mode, keySaved } = auth.info();
  return statuses.map((s) => {
    if (s.engine !== "claude-code") return s;
    if (mode === "claudeLogin") return { ...s, auth: mode };
    // بالمفتاح: بريد حساب الأداة ما يخصّ هذا الاتصال؛ الإصدار يبقى للعرض
    const version = s.version ? { version: s.version } : {};
    return keySaved ? { engine: s.engine, state: "ready", auth: mode, ...version } : { engine: s.engine, state: "needs-api-key", auth: mode, message: NEEDS_KEY_MESSAGE, ...version };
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

/** مجلد الدردشات المنفصلة (ينتشأ عند الحاجة) */
function chatsInfo(): { chatsDir?: string } {
  const dir = ensureChatsDir();
  return dir ? { chatsDir: dir } : {};
}

/** اسم مستخدم النظام (os.userInfo يرمي خطأ في بعض البيئات، فنتجاوزه) */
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
  checkGit = realCheckGit,
  token = generateToken(),
  tokenFile,
  maxPayload = MAX_MESSAGE_BYTES,
  sessionsDir,
  createAdapter: buildAdapter = realCreateAdapter,
  spawnPty,
  claudeAuth,
  schedule,
  commandBar: commandBarOpts,
  teamBackend = createTeamBackend(),
}: ServerOptions): Promise<ServerHandle> {
  // رمز الاتصال لا يُكتب في أي سجل: نسجّله كسر معروف فيُمسح حرفياً لو تسرب داخل أي نص
  getLogger().addSecret(token);
  const auth = claudeAuth ?? new ClaudeAuth();
  /** كل محوّل يعرف طريقة الاتصال بـ Claude الحالية (المفتاح يوصل لعملية Claude بس، عبر env حق SDK) */
  const createAdapter = (engine: Engine) => buildAdapter(engine, { claudeAuth: () => auth.launch(), claudeEndpoint: (cwd) => auth.endpointProblem(cwd) });
  const sessions = new Map<string, Session>();
  /**
   * حدود خطة الاشتراك بدون جلسة: عملية Claude قصيرة (مثل CodexAdapter.probeModels) تسأل SDK وتنقفل.
   * مفتاح API ما له خطة، فيرجع null بدون أي عملية
   */
  const planUsage = new PlanUsageCache({
    apiKey: () => auth.launch().mode === "apiKey",
    log,
    probe: async (signal) => {
      const adapter = createAdapter("claude-code");
      if (!adapter.planUsage) return null;
      const host: EngineHost = {
        onText: () => {},
        onToolUse: () => {},
        requestApproval: async () => ({ approved: false, reason: "فحص حدود الخطة ما يشغّل أدوات." }),
        onToolDone: () => {},
        onTurnDone: () => {},
        onError: (m) => log.warn("خطأ من عملية فحص حدود الخطة", { data: { message: clip(m, 200) } }),
        onEnded: () => {},
        onEngineSessionId: () => {},
        onResumeFailed: () => {},
      };
      adapter.start({ cwd: os.homedir(), uploadsDir: path.join(userDataDir(), "plan-probe"), log: scope(engineSource("claude-code"), { engine: "claude-code" }) }, host);
      const stop = () => void adapter.close();
      signal.addEventListener("abort", stop, { once: true });
      try {
        return await adapter.planUsage();
      } finally {
        signal.removeEventListener("abort", stop);
        await adapter.close();
      }
    },
  });
  /** الجلسات الثانية (يعرف منها كل جلسة مين يشاركها نفس النسخة بعد /clear) */
  const siblings = () => [...sessions.values()];
  /** نسخة تغيّر عدد اللي يشاركها (جلسة انضافت أو انحذفت): نحدّث معلومات الباقين */
  const refreshSharers = (worktreePath: string | undefined) => {
    if (!worktreePath) return;
    for (const o of sessions.values()) if (o.info().workspace.worktreePath === worktreePath) broadcast({ type: "session", session: o.info() });
  };
  const store = new SessionStore(sessionsDir);
  // الطرفيات تُبث لكل النوافذ مثل أحداث الجلسات؛ رمز الاتصال ما ينتقل لبيئة الصدفة
  const terminals = new TerminalManager({
    shell: () => chosenShell() ?? defaultShell(),
    emit: (e) => broadcast(e),
    spawn: spawnPty,
    secrets: [token],
    // النشاط: المجلد فقط (بدون أوامر ولا مخرجات)
    onLifecycle: (e) => appendActivity({ type: e.kind === "opened" ? "terminal-opened" : "terminal-closed", root: e.cwd, ...(e.owner.startsWith(PROJECT_TERMINAL_PREFIX) ? {} : { sessionId: e.owner }) }),
  });
  /** يضيف الجلسة للقائمة؛ طرفياتها تنقفل معها (وقبل حذف نسختها أو دمجها) */
  const addSession = (s: Session) => {
    sessions.set(s.id, s);
    s.onRelease(() => terminals.closeSession(s.id));
    projectsSvc.notify();
  };
  let connSeq = 0;
  const clients = new Set<WebSocket>();

  const broadcast = (event: ServerEvent) => {
    const data = JSON.stringify(event);
    for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(data);
    if (OVERVIEW_TRIGGERS.has(event.type)) scheduleOverview();
  };
  const team = new TeamService(teamBackend, broadcast);
  /** النظرة العامة: المشتركون يستلمون نسخة جديدة بعد أي تغيّر، مؤجّلة 300ms لتجميع الأحداث المتتالية */
  const OVERVIEW_TRIGGERS = new Set<string>(["session", "session-deleted", "tasks", "projects", "schedule", "activity-event", "tool-request", "edit-request", "question-request", "approval-resolved", "turn-done", "tool-use"]);
  const overviewSubs = new Set<WebSocket>();
  /** المهارات: اكتشاف قراءة فقط مع كاش (المشاريع المسجّلة + مجلدات المستخدم) */
  const skills = new SkillsService({ projects: () => projectsSvc.entries().filter((p) => p.exists).map((p) => ({ key: p.key, name: p.name, dir: p.dir })) });
  let overviewTimer: NodeJS.Timeout | null = null;
  const scheduleOverview = () => {
    if (overviewTimer || !overviewSubs.size) return;
    overviewTimer = setTimeout(() => {
      overviewTimer = null;
      if (!overviewSubs.size) return;
      const data = JSON.stringify({ type: "overview", overview: overviewNow() } satisfies ServerEvent);
      for (const ws of overviewSubs) if (ws.readyState === ws.OPEN) ws.send(data);
    }, 300);
    overviewTimer.unref?.();
  };
  /** أدوار الجلسة المحسوبة (تتجدّد لما يتغيّر آخر نشاط): قراءة سجل القرص مرة لكل تغيّر لا لكل تحديث */
  const turnCache = new Map<string, { at: number; turns: { ts: number; startTs?: number; costUsd?: number }[] }>();
  // DEMO: remove before release
  // الوضع التجريبي: تُحمَّل الوحدة فقط لما SEEWORK_DEMO=1 (وليس production)، فلا تُستورد في التشغيل العادي
  const demoOverview = process.env.SEEWORK_DEMO === "1" && process.env.NODE_ENV !== "production" ? (await import("./demo/overviewFixture.js")).buildDemoOverview : null;
  const overviewNow = () =>
    // DEMO: remove before release
    demoOverview?.() ??
    buildOverview({
      now: () => Date.now(),
      projects: () => projectsSvc.entries(),
      board: (dir) => readBoard(dir),
      sessions: () =>
        [...sessions.values()].map((x) => {
          const info = x.info();
          let c = turnCache.get(info.id);
          if (!c || c.at !== info.lastActivity) {
            c = { at: info.lastActivity, turns: x.turnLog().map((t) => ({ ts: t.ts, ...(t.startTs !== undefined ? { startTs: t.startTs } : {}), ...(t.costUsd !== undefined ? { costUsd: t.costUsd } : {}) })) };
            turnCache.set(info.id, c);
          }
          return { info, pending: x.pendingCounts(), lastLine: x.lastLine, turns: c.turns, steps: x.recentSteps, since: x.busySince, decisions: x.pendingDecisions() };
        }),
      schedule: (dir) => scheduleView(readSchedule(dir), scheduleClock()),
      recent: (limit) => readActivityPage({ limit }).events.map((r) => r.rec),
      brainDocs: (dir) => readDocs(dir ? "project" : "global", dir ?? undefined).length,
    });
  /** سجل المشاريع: يتحدّث من أحداث الجلسات والمهام الموجودة أصلاً */
  const projectsSvc: ProjectsService = new ProjectsService({
    sessionDirs: () => [...sessions.values()].map((x) => x.info().workspace.originalDir),
    // تغيّر المشاريع يغيّر المطابقة: نبث القائمة البعيدة معها
    broadcast: (e) => {
      broadcast(e);
      broadcast({ type: "github-remote", ...githubRemote.state() });
    },
    decorate: (entries): ProjectEntry[] => withManaged(githubRemote.decorate(entries), () => projectsSvc.notify()),
  });
  /** القائمة التلقائية لمستودعات GitHub؛ المطابَق مع مشروع محلي يظهر مرة وحدة كمشروع محلي */
  const githubRemote: GithubCatalog = new GithubCatalog({
    keyFor: remoteKey,
    locals: (): ProjectEntry[] => projectsSvc.entries(),
    idMap: readIdentityMap,
    link: (id, key, dir) => void linkIdentity(id, key, dir),
    // أي تغيّر يعيد بث المشاريع (بيانات GitHub على البطاقات) والقائمة البعيدة معها
    changed: () => projectsSvc.notify(),
  });
  /** تصفح المستودعات عن بعد (قراءة فقط، كاش بالـ sha) */
  const remoteBrowser = new RemoteBrowser();
  /** استيراد GitHub: النسخ يتقدّم ببث للجميع، وعند النجاح يُسجَّل المجلد مشروعاً ويرث هوية المشروع البعيد */
  const clones = new CloneManager({
    emit: (e) => broadcast({ type: "github-clone", ...e }),
    registered: (dir, repo) => {
      const p = projectsSvc.add(dir);
      void githubRemote
        .nodeIdOf(repo)
        .then((id) => {
          if (id) linkIdentity(id, p.key, dir);
          projectsSvc.notify();
        })
        .catch((err: unknown) => log.warn("تعذّر ربط هوية المستودع المنسوخ", { data: { reason: (err as Error).message } }));
    },
  });
  /** جلسات المشروع اللي تمنع نقل أو حذف نسخته: شغّالة أو تنتظر، أو لها نسخة worktree نشطة */
  const activeSessionsIn = (dir: string): number => {
    const key = projectKey(path.resolve(dir));
    return [...sessions.values()].filter((s) => {
      const st = s.info().status;
      return projectKey(s.info().workspace.originalDir) === key && (s.hasActiveWorktree || st === "running" || st === "awaiting-approval" || st === "awaiting-answer");
    }).length;
  };
  /** حذف النسخ المُدارة: الحراسات تحتاج الجلسات، والمحذوف يطلع من القائمة ويرجع «عن بعد» */
  const cleanupDeps = { activeSessions: (d: string) => activeSessionsIn(d), unregister: (d: string) => void removeProject(d) };
  /** الحذف التلقائي للنسخ غير المستخدمة (عند التشغيل وكل 6 ساعات وبعد تغيير الإعداد) */
  const runCleanup = async () => {
    try {
      const r = await sweepManaged(readGithubSettings().cleanupDays, cleanupDeps);
      if (r.deleted.length || r.blocked.length) projectsSvc.notify();
    } catch (err) {
      log.warn("تعذّر التنظيف التلقائي للنسخ المُدارة", { data: { reason: (err as Error).message } });
    }
  };
  const cleanupFirst = setTimeout(() => void runCleanup(), 60_000);
  cleanupFirst.unref();
  const cleanupTimer = setInterval(() => void runCleanup(), 6 * 60 * 60_000);
  cleanupTimer.unref();
  // تحديث حيّ: حالة المشاريع المحلية (إضافة/إزالة/git) تُبث للواجهة لو تغيّرت، بدون زر «تحديث»
  const stopProjectsWatch = projectsSvc.start();
  /** النسخ المُدارة لمشاريع عن بعد (<مجلد البيانات>/repos/<owner>/<repo>) */
  const managed = new ManagedCloner({
    emit: (e) => broadcast({ type: "github-managed", ...e }),
    permission: async (full) => (await repoPermission(full).then((p) => p === "admin" || p === "maintain" || p === "write").catch(() => undefined)),
    registered: async (dir, repo) => {
      const p = projectsSvc.add(dir);
      const id = await githubRemote.nodeIdOf(repo).catch(() => null);
      if (id) linkIdentity(id, p.key, dir);
      projectsSvc.notify();
      return { key: p.key, ...(id ? { nodeId: id } : {}) };
    },
  });
  /** آخر قائمة نماذج لكل محرّك (تنعرف بعد أول تشغيل)؛ تنرسل لكل اتصال جديد */
  const modelsEvents = new Map<string, Extract<ServerEvent, { type: "models" }>>();
  /** أحداث الجلسات: نفس البث، مع حفظ قائمة النماذج */
  const sessionEmit = (event: ServerEvent) => {
    if (event.type === "models") modelsEvents.set(event.engine, event);
    broadcast(event);
  };

  /** الإعدادات: المخزّن في settings.json، والقديمة عبر جسور لمكانها الأصلي (مصدر واحد للحقيقة) */
  const bridgeErr = (fn: () => void) => {
    try {
      fn();
    } catch (err) {
      throw new SettingsError((err as Error).message);
    }
  };
  const settingsStore = new SettingsStore({
    "tasks.concurrency": {
      get: () => readConcurrency(),
      set: (v) =>
        bridgeErr(() => {
          writeConcurrency(v);
          void taskRunner.pump();
        }),
    },
    "commandBar.model": { get: () => commandBar.getModel(), set: (v) => bridgeErr(() => broadcast({ type: "command-bar-settings", model: commandBar.setModel(v) })) },
    "activity.keepDays": {
      get: () => readKeepDays(),
      set: (v) =>
        bridgeErr(() => {
          const days = writeKeepDays(v);
          if (days === null) throw new Error("المدة لازم تكون عدداً صحيحاً بين 1 و3650 يوماً.");
          broadcast({ type: "activity-settings", keepDays: days, rotated: rotateActivity({ keepDays: days }), archives: listArchives() });
        }),
    },
    "github.cleanupDays": {
      get: () => readGithubSettings().cleanupDays,
      set: (v) =>
        bridgeErr(() => {
          writeGithubSettings({ cleanupDays: Number(v) });
          void runCleanup();
          broadcast({ type: "github-remote", ...githubRemote.state() });
        }),
    },
    "projects.dir": {
      get: () => readOnboarding().projectsDir ?? "",
      set: (v) =>
        bridgeErr(() => {
          const state = saveOnboarding({ projectsDir: String(v) || null });
          if (state.projectsDir) writeCloneParent(state.projectsDir);
          broadcast(onboardingEvent());
        }),
    },
    "profile.name": {
      get: () => readProfile()?.name ?? "",
      set: (v) =>
        bridgeErr(() => {
          saveOnboarding({ profile: { ...(readProfile() ?? { email: "" }), name: String(v) } });
          broadcast(onboardingEvent());
        }),
    },
    "profile.email": {
      get: () => readProfile()?.email ?? "",
      set: (v) =>
        bridgeErr(() => {
          saveOnboarding({ profile: { ...(readProfile() ?? { name: "" }), email: String(v) } });
          broadcast(onboardingEvent());
        }),
    },
  });
  const settingsEvent = (extra: { error?: string; key?: string } = {}): Extract<ServerEvent, { type: "settings" }> => ({
    type: "settings",
    values: settingsStore.values(),
    ...(settingsStore.fresh ? { fresh: true } : {}),
    shells: availableShells(),
    dataDir: userDataDir(),
    logsDir: logsDir(),
    ...extra,
  });

  // نفحص المحرّكات مرة عند التشغيل ونحفظ النتيجة؛ أي طلب فحص أثناء فحص جارٍ يشارك نفس الوعد
  let enginesEvent: Extract<ServerEvent, { type: "engines-status" }> | null = null;
  let inflight: Promise<Extract<ServerEvent, { type: "engines-status" }>> | null = null;
  /** نتيجة الفحص الخام؛ حالة Claude تنحسب منها حسب طريقة الاتصال، وتتحدّث لما يتغيّر المفتاح أو الطريقة بدون فحص جديد */
  let rawStatuses: EngineStatus[] = [];
  // git يُفحص مع المحرّكات: بدونه نسخ الجلسات تتعطل وتشتغل الجلسات مباشرة في المجلد
  const runEngineCheck = () =>
    (inflight ??= Promise.all([checkEngines(), checkGit()])
      .then(([statuses, git]) => {
        rawStatuses = statuses;
        // Codex جاهز وما عندنا نماذجه بعد: نجيبها الحين بدال ما ننتظر أول جلسة Codex
        if (statuses.some((x) => x.engine === "codex" && x.state === "ready") && !modelsEvents.has("codex")) {
          void CodexAdapter.probeModels(log).then((models) => {
            if (models && !modelsEvents.has("codex")) sessionEmit({ type: "models", engine: "codex", models });
          });
        }
        return (enginesEvent = { type: "engines-status", statuses: applyClaudeAuth(statuses, auth), checkedAt: Date.now(), git });
      })
      .finally(() => (inflight = null)));
  /** المفتاح أو الطريقة تغيّروا: نعيد حساب حالة Claude ونبثها */
  const refreshClaudeStatus = () => {
    planUsage.invalidate();
    broadcast({ type: "claude-auth", info: auth.info() });
    if (!enginesEvent) return;
    enginesEvent = { ...enginesEvent, statuses: applyClaudeAuth(rawStatuses, auth) };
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
      const s = new Session(meta.cwd, sessionEmit, meta.engine, createAdapter(meta.engine), { store, restore: meta, siblings });
      addSession(s);
    } catch (err) {
      log.warn("تعذّر استعادة جلسة محفوظة", { sessionId: meta.id, err });
    }
  }
  log.info("حُمّلت الجلسات المحفوظة", { data: { count: sessions.size, found: saved.length, dir: store.dir } });

  /** مخطّطات «إنشاء خطة» الشغّالة (في الذاكرة فقط؛ المسودة نفسها في الواجهة) */
  const plans = new Map<string, { run?: PlannerRun; discarded?: boolean }>();

  /** مهام مشروع كما تراها الواجهة */
  const tasksEvent = (dir: string): Extract<ServerEvent, { type: "tasks" }> => {
    const board = readBoard(dir);
    return { type: "tasks", path: dir, lists: board.lists, tasks: board.tasks, concurrency: readConcurrency(), active: taskRunner.runningCount, queued: taskRunner.queued.length };
  };
  /** المهام تشغّل جلسات بنفس مسار start-session، في نسخة مستقلة دائماً، والعقل ينحقن من Session نفسها */
  const taskRunner = new TaskRunner({
    concurrency: readConcurrency,
    changed: (dir) => {
      broadcast(tasksEvent(dir));
      projectsSvc.notify();
    },
    start: async (dir, task, onEnd) => {
      const s = await openSession({ cwd: dir, engine: task.engine, isolation: "worktree", approvalMode: task.approvalMode, task: { id: task.id, title: task.title } });
      const key = `${projectKey(dir)}:${task.id}`;
      // مهمة بدأت من جدول: لو وقفت على موافقة ننبّه المستخدم (إشعار المتصفح الموجود)
      s.onNeedsApproval(() => {
        if (scheduledTasks.has(key)) broadcast({ type: "task-attention", path: dir, taskId: task.id, title: task.title, sessionId: s.id, reason: "approval" });
      });
      s.onRunEnd((end) => {
        scheduledTasks.delete(key);
        onEnd(end);
      });
      await s.send(taskPrompt(task));
      return { sessionId: s.id };
    },
    resume: async (_dir, _task, sessionId, text, onEnd) => {
      const s = sessions.get(sessionId);
      if (!s) throw new TaskError("جلسة المهمة ما عادت موجودة.");
      s.onRunEnd(onEnd);
      await s.send(text);
    },
  });

  /** المراجعة: القرار وأثره على المهمة، والفحوص، والـ patch */
  const review = new ReviewService({
    sessions: () => sessions.values(),
    broadcast,
    titleOf: (s) => s.task?.title,
    tasks: {
      approve: (dir, taskId, sessionId) => void taskRunner.approve(dir, taskId, sessionId),
      requestChanges: async (dir, taskId, sessionId, text) => void (await taskRunner.resume(dir, taskId, sessionId, text)),
      reject: (dir, taskId, sessionId) => void taskRunner.reject(dir, taskId, sessionId, REVIEW_REJECT_REASON),
      status: (dir, taskId) => readBoard(dir).tasks.find((t) => t.id === taskId)?.status,
      info: (dir, taskId) => {
        const t = readBoard(dir).tasks.find((x) => x.id === taskId);
        return t ? { title: t.title, description: [t.description, t.acceptance ? `## معايير القبول\n\n${t.acceptance}` : ""].filter(Boolean).join("\n\n") } : undefined;
      },
    },
  });

  /** مهام دخلت من جدول (في الذاكرة): تنشال لما ينتهي تشغيلها */
  const scheduledTasks = new Set<string>();
  /** ساعة الجدولة: الاختبارات تحقن ساعتها، ولازم نفس الساعة تحسب «الموعد الجاي» وتحفظ الجدول (وإلا يتغيّر الناتج مع الوقت الحقيقي) */
  const scheduleClock = schedule?.now ?? Date.now;
  const scheduleEvent = (dir: string): Extract<ServerEvent, { type: "schedule" }> => ({ type: "schedule", path: dir, schedule: scheduleView(readSchedule(dir), scheduleClock()) });
  const scheduler = new Scheduler({
    enqueue: (dir, ids) => taskRunner.enqueue(dir, ids),
    freeSlots: () => Math.max(0, readConcurrency() - taskRunner.runningCount),
    changed: (dir) => {
      broadcast(scheduleEvent(dir));
      broadcast(tasksEvent(dir));
    },
    scheduled: (dir, ids) => ids.forEach((id) => scheduledTasks.add(`${projectKey(dir)}:${id}`)),
    ...(schedule?.now ? { now: schedule.now } : {}),
    ...(schedule?.tickMs ? { tickMs: schedule.tickMs } : {}),
  });

  /** شريط الأوامر: Claude بأدوات SeeWork فقط؛ الإجراءات المعدِّلة ترجع اقتراحات تنفّذها الواجهة بأوامرها الموجودة */
  const commandBar = new CommandBar({
    projects: () => projectsSvc.entries().filter((p) => p.exists).map((p) => ({ key: p.key, name: p.name, dir: p.dir })),
    board: (dir) => readBoard(dir),
    sessions: () =>
      [...sessions.values()].map((s) => {
        const i = s.info();
        return { id: i.id, project: path.basename(i.workspace.originalDir), engine: i.engine, status: i.status, ...(i.task ? { title: i.task.title } : {}) };
      }),
    signedIn: () => {
      const info = auth.info();
      if (info.mode === "apiKey") return info.keySaved ? null : NO_KEY_MESSAGE;
      const st = enginesEvent?.statuses.find((x) => x.engine === "claude-code");
      if (st?.state === "not-installed" || st?.state === "needs-login") return "Claude غير مسجّل الدخول على هذا الجهاز. افتح الإعدادات لاختيار طريقة الاتصال.";
      return null;
    },
    launch: () => auth.launch(),
    endpointProblem: (cwd) => auth.endpointProblem(cwd),
    ...(commandBarOpts?.runModel ? { runModel: commandBarOpts.runModel } : {}),
    ...(commandBarOpts?.timeoutMs ? { timeoutMs: commandBarOpts.timeoutMs } : {}),
  });

  const http = createServer((_req, res) => {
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
      if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return reject("Origin مرفوض", { origin: clip(origin, 100) });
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
    ws.send(JSON.stringify({ type: "sync", sessionIds: [...sessions.keys()], terminalIds: terminals.ids(), ...osUsername(), ...chatsInfo() } satisfies ServerEvent));
    for (const e of modelsEvents.values()) ws.send(JSON.stringify(e));
    // إعداد Claude بدون المفتاح نفسه (آخر 4 أحرف بس)
    ws.send(JSON.stringify({ type: "claude-auth", info: auth.info() } satisfies ServerEvent));
    ws.send(JSON.stringify({ type: "command-bar-settings", model: commandBar.getModel() } satisfies ServerEvent));
    // الإعداد الأول: محلي فقط (الملف الشخصي ما يطلع من الجهاز)
    ws.send(JSON.stringify(onboardingEvent() satisfies ServerEvent));
    ws.send(JSON.stringify({ type: "projects", projects: projectsSvc.entries() } satisfies ServerEvent));
    projectsSvc.notify();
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
      if (cmd.type === "skills-get" || cmd.type === "skill-get" || cmd.type === "skill-open-folder") {
        // قراءة فقط: الواجهة ترسل معرّفاً من القائمة، والمسارات كلها من الكاش ومحصورة بجذورها
        const id = "id" in cmd ? String(cmd.id ?? "") : "";
        try {
          if (cmd.type === "skills-get") reply({ type: "skills", ...skills.list(cmd.refresh === true) });
          else if (cmd.type === "skill-get") reply({ type: "skill-detail", id, detail: skills.detail(id) });
          else void skills.openFolder(id).then(() => reply({ type: "skill-folder", id, ok: true }), (err) => reply({ type: "skill-folder", id, ok: false, error: (err as Error).message }));
        } catch (err) {
          reply(cmd.type === "skill-get" ? { type: "skill-detail", id, error: (err as Error).message } : { type: "skill-folder", id, ok: false, error: (err as Error).message });
        }
        return;
      }
      if (cmd.type === "plan-usage-get") {
        void planUsage.get().then((r) => reply({ type: "plan-usage", ...r }));
        return;
      }
      if (cmd.type === "engine-usage-get") {
        const days = cmd.days === 30 ? 30 : 7;
        reply({ type: "engine-usage", days, engines: engineUsage([...sessions.values()].map((x) => ({ info: x.info(), turns: x.turnLog() })), days) });
        return;
      }
      if (cmd.type === "overview-get") {
        overviewSubs.add(ws);
        reply({ type: "overview", overview: overviewNow() });
        return;
      }
      if (isTeamCommand(cmd)) {
        void team.handle(cmd, reply);
        return;
      }
      if (cmd.type.startsWith("fs-")) {
        // محتوى الملفات ما يُكتب في السجل: نوع الأمر والسبب فقط
        const f = cmd as FsCommand;
        handleFs(f).then(reply, (err) => {
          const known = err instanceof FsError;
          if (known) log.warn("رُفض أمر ملفات", { data: { command: f.type, reason: clip(err.message, 200) } });
          else log.error("فشل أمر ملفات", { err, data: { command: f.type } });
          reply(fsFailure(f, (err as Error).message, known ? err.problem : undefined));
        });
        return;
      }
      if (cmd.type.startsWith("terminal-")) {
        // محتوى الطرفية ما يُكتب في السجل: نوع الأمر والسبب فقط
        const t = cmd as TerminalCommand;
        handleTerminal(t).catch((err) => {
          log.warn("رُفض أمر طرفية", { data: { command: t.type, reason: clip((err as Error).message, 200) } });
          reply({ type: "terminal-error", message: (err as Error).message, ...("sessionId" in t && typeof t.sessionId === "string" ? { sessionId: t.sessionId } : {}), ...("terminalId" in t && typeof t.terminalId === "string" ? { terminalId: t.terminalId } : {}) });
        });
        return;
      }
      if (cmd.type === "onboarding-get" || cmd.type === "onboarding-save" || cmd.type === "onboarding-complete") {
        // الاسم والبريد ما يُكتبون في السجل؛ نوع الأمر والسبب فقط
        handleOnboarding(cmd, reply).catch((err) => {
          const known = err instanceof OnboardingError;
          if (known) log.warn("رُفض أمر الإعداد الأول", { data: { command: cmd.type, reason: clip((err as Error).message, 200) } });
          else log.error("فشل أمر الإعداد الأول", { err, data: { command: cmd.type } });
          reply(onboardingEvent(known ? (err as Error).message : "تعذّر حفظ الإعداد في مجلد البيانات."));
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
      const command = cmd as Exclude<ClientCommand, { type: "client-log" | "overview-get" | "engine-usage-get" | "plan-usage-get" | "skills-get" | "skill-get" | "skill-open-folder" | "set-claude-auth" | "save-claude-key" | "delete-claude-key" | "test-claude-key" } | TerminalCommand | FsCommand | TeamCommand | OnboardingCommand>;
      handle(command, reply).catch((err) => {
        const sessionId = "sessionId" in command ? command.sessionId : undefined;
        log.error("فشل تنفيذ أمر من الواجهة", { sessionId, err, data: { command: command.type } });
        const clientId = command.type === "prompt" && typeof command.clientId === "string" ? command.clientId : undefined;
        reply({ type: "error", sessionId, message: (err as Error).message, ...(clientId ? { clientId } : {}) });
      });
    });
    ws.on("close", (code) => {
      clients.delete(ws);
      overviewSubs.delete(ws);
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

  /** الإعداد الأول: الحفظ يُبث لكل النوافذ؛ «ابدأ» يُرفض بدون git */
  async function handleOnboarding(cmd: OnboardingCommand, reply: (e: ServerEvent) => void) {
    if (cmd.type === "onboarding-get") return reply(onboardingEvent());
    if (cmd.type === "onboarding-save") {
      const state = saveOnboarding(cmd);
      // مجلد المشاريع يصير مجلد النسخ الافتراضي من GitHub لو ما فيه واحد محفوظ
      if (state.projectsDir && !readCloneParent()) writeCloneParent(state.projectsDir);
      return broadcast(onboardingEvent());
    }
    const problem = await currentGitProblem();
    if (problem) throw new OnboardingError(`ما نقدر نبدأ بدون git: ${problem}`);
    completeOnboarding();
    return broadcast(onboardingEvent());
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
        if (cmd.projectPath !== undefined) {
          // «المجلد المحلي»: لازم مشروع مسجّل (المسار ما يجي حراً من الواجهة)
          const want = path.resolve(cmd.projectPath).toLowerCase();
          const proj = listRegistry({ includeHidden: true }).find((p) => path.resolve(p.dir).toLowerCase() === want);
          if (!proj) throw new Error("المجلد مو مشروعاً مسجّلاً.");
          terminals.open(`${PROJECT_TERMINAL_PREFIX}${proj.dir}`, proj.dir, cmd.cols, cmd.rows);
          return;
        }
        const s = sessions.get(cmd.sessionId!);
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
   * جذر ملفات مساحة العمل: مشروع مسجّل، أو نسخة جلسة نشطة. الجذر للقراءة فقط لو أي جلسة على نفس النسخة
   * وكيلها شغّال (أو تنتظر موافقة/جواباً) أو فيها دمج/حذف جارٍ؛ الخادم هو اللي يفرض هذا عند الحفظ.
   */
  function fsRootOf(root: FsRoot): { dir: string; sessionId?: string; readOnly: boolean } {
    if (!root || typeof root !== "object") throw new FsError("مساحة عمل غير معروفة.");
    if (root.kind === "session") {
      const s = typeof root.sessionId === "string" ? sessions.get(root.sessionId) : undefined;
      if (!s) throw new FsError("الجلسة غير موجودة.");
      const w = s.info().workspace;
      if (w.mode === "direct") {
        // جلسة مباشرة (دردشة بدون مشروع، أو مشروع مو git): مجلدها هو مجلد عملها، بشرط يكون
        // مجلد الدردشات حق SeeWork أو مشروع مسجّل؛ أي مجلد ثاني مرفوض
        const cwd = path.resolve(s.info().cwd);
        const chats = ensureChatsDir();
        const allowed = (!!chats && path.relative(path.resolve(chats), cwd) === "") || projectsSvc.entries().some((e) => path.relative(e.dir, cwd) === "");
        if (!allowed || !existsSync(cwd)) throw new FsError("مجلد الجلسة مو مشروع مسجّل.");
        const readOnly = [...sessions.values()].some((o) => o.info().workspace.mode === "direct" && path.resolve(o.info().cwd) === cwd && (o.busy || !!o.info().workspaceOp));
        return { dir: realRoot(cwd), sessionId: s.id, readOnly };
      }
      if (w.mode !== "worktree" || w.state !== "active" || w.missing || !w.worktreePath) throw new FsError("الجلسة ما لها نسخة نشطة.");
      const readOnly = [...sessions.values()].some((o) => o.info().workspace.worktreePath === w.worktreePath && (o.busy || !!o.info().workspaceOp));
      return { dir: realRoot(w.worktreePath), sessionId: s.id, readOnly };
    }
    if (root.kind === "merge") {
      // مجلد الدمج المعلّق (مجلد المشروع أو النسخة المؤقتة) لحل التعارضات في المحرر
      const s = typeof root.sessionId === "string" ? sessions.get(root.sessionId) : undefined;
      if (!s) throw new FsError("الجلسة غير موجودة.");
      const dir = review.mergeDir(s);
      if (!dir) throw new FsError("ما فيه دمج معلّق لهذي الجلسة.");
      return { dir: realRoot(dir), readOnly: review.isRunning(s.id) };
    }
    if (root.kind === "project") {
      if (typeof root.path !== "string" || !root.path) throw new FsError("مسار المشروع مطلوب.");
      const want = path.resolve(root.path);
      const p = projectsSvc.entries().find((e) => path.relative(e.dir, want) === "");
      if (!p) throw new FsError("المجلد مو مشروع مسجّل.");
      return { dir: realRoot(p.dir), readOnly: false };
    }
    throw new FsError("مساحة عمل غير معروفة.");
  }

  async function handleFs(cmd: FsCommand): Promise<FsEvent> {
    const reqId = fsReqId(cmd);
    const root = fsRootOf(cmd.root);
    switch (cmd.type) {
      case "fs-list":
        return { type: "fs-list", reqId, dir: String(cmd.dir ?? ""), entries: await listDirIn(root.dir, cmd.dir ?? "") };
      case "fs-read":
        return { type: "fs-file", reqId, file: splitRel(cmd.file).join("/"), ...(await readFileIn(root.dir, cmd.file)), readOnly: root.readOnly };
      case "fs-write": {
        const file = splitRel(cmd.file).join("/");
        if (root.readOnly) return { type: "fs-saved", reqId, file, ok: false, readOnly: true, error: "الوكيل يعمل هنا — للقراءة فقط." };
        const r = writeFileIn(root.dir, cmd.file, cmd.content, cmd.baseHash ?? null, cmd.force === true);
        if (!r.ok) return { type: "fs-saved", reqId, file, ok: false, conflict: true, error: "الملف تغيّر على القرص من بعد ما فتحته." };
        appendActivity({ type: "manual-edit", root: root.dir, file, ...(root.sessionId ? { sessionId: root.sessionId } : {}) });
        return { type: "fs-saved", reqId, file, ok: true, hash: r.hash, mtimeMs: r.mtimeMs };
      }
      case "fs-status": {
        const st = await gitStatusIn(root.dir);
        return { type: "fs-status", reqId, git: st.git, files: st.files, readOnly: root.readOnly, ...(st.truncated ? { truncated: true } : {}) };
      }
      default:
        throw new FsError("أمر ملفات غير معروف.");
    }
  }

  let nativePickBusy = false;

  async function handle(cmd: Exclude<ClientCommand, { type: "client-log" | "overview-get" | "engine-usage-get" | "plan-usage-get" | "skills-get" | "skill-get" | "skill-open-folder" | "set-claude-auth" | "save-claude-key" | "delete-claude-key" | "test-claude-key" } | TerminalCommand | FsCommand | TeamCommand | OnboardingCommand>, reply: (e: ServerEvent) => void) {
    if (cmd.type === "list-dir") {
      // نرد على اللي طلب فقط، ما نبث لكل النوافذ
      const listing = await listDir(cmd.path);
      if (listing.error) log.warn("تعذّر سرد مجلد", { data: { path: listing.path, error: listing.error } });
      return reply(listing);
    }

    if (cmd.type === "pick-folder-native") {
      const reqId = String(cmd.reqId ?? "").slice(0, 64);
      // نافذة وحدة بالوقت: طلب ثاني قبل ما تنقفل الأولى يرجع للمتصفح الداخلي
      if (nativePickBusy) return reply({ type: "native-folder", reqId, unavailable: "نافذة اختيار المجلد مفتوحة." });
      nativePickBusy = true;
      try {
        const r = await pickFolderNative(typeof cmd.initialPath === "string" ? { initialPath: cmd.initialPath } : {});
        if ("unavailable" in r) log.warn("نافذة اختيار المجلد الأصلية ما اشتغلت", { data: { reason: r.unavailable } });
        return reply({ type: "native-folder", reqId, ...r });
      } finally {
        nativePickBusy = false;
      }
    }

    if (cmd.type === "check-engines") {
      return broadcast(await runEngineCheck());
    }
    if (cmd.type === "settings-get" || cmd.type === "settings-set" || cmd.type === "settings-reset" || cmd.type === "settings-import") {
      try {
        if (cmd.type === "settings-set") settingsStore.set(String(cmd.key ?? ""), cmd.value);
        else if (cmd.type === "settings-reset") settingsStore.reset(String(cmd.key ?? ""));
        else if (cmd.type === "settings-import") settingsStore.apply(cmd.values && typeof cmd.values === "object" ? cmd.values : {});
      } catch (err) {
        if (!(err instanceof SettingsError)) throw err;
        return reply(settingsEvent({ error: err.message, ...("key" in cmd ? { key: String(cmd.key ?? "") } : {}) }));
      }
      return cmd.type === "settings-get" ? reply(settingsEvent()) : broadcast(settingsEvent());
    }
    if (cmd.type === "open-data-folder") {
      await openInFileManager(cmd.which === "logs" ? logsDir() : userDataDir());
      return;
    }
    if (cmd.type === "diagnostics-get") {
      return reply({ type: "diagnostics", content: diagnostics({ version: typeof cmd.version === "string" ? cmd.version.slice(0, 40) : "?", values: settingsStore.values(), engines: enginesEvent?.statuses.map((s) => ({ engine: s.engine, state: s.state, version: s.version })) }) });
    }
    if (cmd.type === "engine-open-folder") {
      // المسار من نتيجة الفحص نفسها (الواجهة ترسل اسم المحرّك فقط)
      const exe = enginesEvent?.statuses.find((x) => x.engine === cmd.engine)?.path;
      if (!exe) throw new Error("مسار البرنامج غير معروف؛ أعد الفحص.");
      await openInFileManager(path.dirname(exe));
      return;
    }

    if (cmd.type === "inspect-folder") {
      const dir = path.resolve(String(cmd.path ?? ""));
      if (!existsSync(dir) || !statSync(dir).isDirectory()) return reply({ type: "folder-info", info: { path: dir, git: false, reason: `المجلد غير موجود: ${dir}` } });
      return reply({ type: "folder-info", info: await inspectFolder(dir, await currentGitProblem()) });
    }

    if (cmd.type === "activity-get" || cmd.type === "activity-export") {
      const reqId = String(cmd.reqId ?? "");
      const filter = sanitizeActivityFilter(cmd.filter);
      const file = cmd.archive === undefined ? undefined : isArchiveMonth(cmd.archive) ? archiveFile(cmd.archive) : null;
      if (file === null) return reply({ type: "activity-page", reqId, events: [], next: null, projects: {}, archives: listArchives(), keepDays: readKeepDays() });
      if (cmd.type === "activity-export") {
        const format = cmd.format === "csv" ? "csv" : "json";
        return reply({ type: "activity-export", reqId, format, ...exportActivity({ filter, format, ...(file ? { file } : {}) }) });
      }
      const page = readActivityPage({ filter, ...(typeof cmd.cursor === "string" ? { cursor: cmd.cursor } : {}), ...(file ? { file } : {}) });
      const projects = Object.fromEntries(listRegistry({ includeHidden: true }).map((p) => [p.key, { name: p.name, dir: p.dir }]));
      // العدّادات مع أول صفحة فقط (المؤشر يعني «تحميل المزيد» لنفس العرض)
      const counts = cmd.counts === true && !cmd.cursor ? countActivity({ filter, ...(file ? { file } : {}) }) : undefined;
      return reply({ type: "activity-page", reqId, ...page, projects, archives: listArchives(), keepDays: readKeepDays(), ...(counts ? { counts } : {}) });
    }

    if (cmd.type === "activity-settings-get") return reply({ type: "activity-settings", keepDays: readKeepDays(), archives: listArchives() });
    if (cmd.type === "activity-settings-set") {
      const days = writeKeepDays(cmd.keepDays);
      if (days === null) return reply({ type: "activity-settings", keepDays: readKeepDays(), archives: listArchives(), error: "المدة لازم تكون عدداً صحيحاً بين 1 و3650 يوماً." });
      return broadcast({ type: "activity-settings", keepDays: days, rotated: rotateActivity({ keepDays: days }), archives: listArchives() });
    }

    if (cmd.type === "brain-get" || cmd.type === "brain-save" || cmd.type === "brain-move") {
      const dir = typeof cmd.path === "string" && cmd.path ? path.resolve(cmd.path) : undefined;
      let error: string | undefined;
      if (cmd.type === "brain-move") {
        try {
          const end = (e: { scope?: unknown; path?: unknown } | undefined) => {
            if (!e || (e.scope !== "global" && e.scope !== "project")) throw new BrainError("نوع المخزن غير معروف.");
            if (e.scope === "global") return { scope: "global" as const };
            if (typeof e.path !== "string" || !e.path) throw new BrainError("مسار المشروع مطلوب.");
            return { scope: "project" as const, dir: path.resolve(e.path) };
          };
          if (typeof cmd.id !== "string" || !cmd.id) throw new BrainError("الوثيقة غير محددة.");
          moveDoc(cmd.id, end(cmd.from), end(cmd.to), cmd.copy === true);
        } catch (err) {
          if (!(err instanceof BrainError)) throw err;
          error = err.message;
        }
      }
      if (cmd.type === "brain-save") {
        try {
          if (cmd.scope !== "global" && cmd.scope !== "project") throw new BrainError("نوع المخزن غير معروف.");
          if (cmd.scope === "project" && !dir) throw new BrainError("مسار المشروع مطلوب.");
          saveDocs(cmd.scope, cmd.docs, cmd.scope === "project" ? dir : undefined);
        } catch (err) {
          // الحدود والشكل يرجعون للمستخدم بسببهم؛ غيره خطأ حقيقي
          if (!(err instanceof BrainError)) throw err;
          error = err.message;
        }
      }
      // عدد وثائق المشاريع المطلوبة (شريط النطاق)، وملفات التعليمات في جذر المشروع للاستيراد (قراءة فقط)
      const asked = cmd.type === "brain-get" && Array.isArray(cmd.counts) ? cmd.counts.filter((x): x is string => typeof x === "string" && !!x).slice(0, 200) : [];
      const counts = asked.length ? Object.fromEntries(asked.map((p) => [p, readDocs("project", path.resolve(p)).length])) : undefined;
      return reply({
        type: "brain",
        ...(dir ? { path: dir } : {}),
        global: readDocs("global"),
        project: dir ? readDocs("project", dir) : [],
        ...(dir ? brainPreview(dir) : { applied: [] }),
        ...(counts ? { counts } : {}),
        ...(dir ? { imports: brainImports(dir) } : {}),
        ...(error ? { error } : {}),
      });
    }

    if (cmd.type === "set-project-config") {
      const dir = path.resolve(String(cmd.path ?? ""));
      if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
      const loc = await locateRepo(dir).catch(() => null);
      if (!loc) throw new Error("المجلد مو مستودع git، فما له إعداد نسخ ملفات.");
      let error: string | undefined;
      try {
        writeProjectConfig(loc.top, cmd.copyFiles);
      } catch (err) {
        // النمط المرفوض (.. أو مسار مطلق...) يرجع للمستخدم بسببه؛ غيره خطأ حقيقي
        if (!(err instanceof ProjectConfigError)) throw err;
        error = err.message;
        log.warn("رُفض إعداد المشروع", { data: { reason: err.message } });
      }
      const info = await inspectFolder(dir, await currentGitProblem());
      if (error && info.copy) info.copy.error = error;
      return reply({ type: "folder-info", info });
    }

    if (cmd.type === "start-session") {
      const s = await openSession({ cwd: cmd.cwd, engine: cmd.engine, isolation: cmd.isolation, copyFiles: cmd.copyFiles, model: cmd.model, approvalMode: cmd.approvalMode });
      // رسالة أولى (من شريط الأوامر بعد «تنفيذ»): نفس مسار prompt
      if (typeof cmd.prompt === "string" && cmd.prompt.trim()) await s.send(cmd.prompt);
      return;
    }

    if (cmd.type === "command-bar-ask") {
      const reqId = String(cmd.reqId ?? "");
      if (!/^[\w-]{1,64}$/.test(reqId)) throw new Error("معرّف الطلب غير صالح.");
      reply({ type: "command-bar", reqId, state: "running" });
      const ev = await commandBar.ask(reqId, cmd.text, cmd.page);
      // السجل: نص الطلب (مقصوص) وما اقتُرح؛ ما يُنفَّذ منه شي هنا
      if (typeof cmd.text === "string" && cmd.text.trim())
        appendActivity({
          type: "command-asked",
          reqId,
          text: clip(cmd.text.trim(), 500),
          page: typeof cmd.page === "string" ? clip(cmd.page, 40) : "",
          proposed: (ev.actions ?? []).map((a) => outcomeRecord(a)?.summary ?? a.kind),
          result: ev.choices ? "choices" : ev.state,
          ...(ev.actions?.[0] && "project" in ev.actions[0] && ev.actions[0].project ? { project: ev.actions[0].project } : {}),
        });
      return reply(ev);
    }
    if (cmd.type === "command-bar-cancel") return commandBar.cancel(String(cmd.reqId ?? ""));
    if (cmd.type === "command-bar-outcome") {
      const rec = outcomeRecord(cmd.action);
      if (!rec || (cmd.outcome !== "executed" && cmd.outcome !== "cancelled")) throw new Error("نتيجة إجراء غير صالحة.");
      appendActivity({ type: cmd.outcome === "executed" ? "command-executed" : "command-cancelled", reqId: clip(String(cmd.reqId ?? ""), 64), ...rec });
      return;
    }
    if (cmd.type === "command-bar-settings-set") {
      return broadcast({ type: "command-bar-settings", model: commandBar.setModel(cmd.model) });
    }

    if (cmd.type === "schedule-get" || cmd.type === "schedule-save") {
      const dir = path.resolve(String(cmd.path ?? ""));
      if (!cmd.path || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
      if (cmd.type === "schedule-get") return reply(scheduleEvent(dir));
      try {
        saveSchedule(dir, cmd.schedule, scheduleClock());
      } catch (err) {
        if (!(err instanceof TaskError)) throw err;
        log.warn("رُفض حفظ الجدول", { data: { reason: err.message } });
        return reply({ ...scheduleEvent(dir), error: err.message });
      }
      return broadcast(scheduleEvent(dir));
    }

    if (
      cmd.type === "tasks-get" ||
      cmd.type === "task-save" ||
      cmd.type === "task-delete" ||
      cmd.type === "task-list-save" ||
      cmd.type === "task-list-delete" ||
      cmd.type === "task-run" ||
      cmd.type === "task-run-many" ||
      cmd.type === "task-dequeue" ||
      cmd.type === "task-approve" ||
      cmd.type === "task-reset" ||
      cmd.type === "task-retry" ||
      cmd.type === "tasks-set-concurrency"
    ) {
      const dir = path.resolve(String(cmd.path ?? ""));
      if (!cmd.path || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
      try {
        await handleTask(cmd, dir);
      } catch (err) {
        // التحقق والحالة يرجعون للطالب بسببهم؛ غيره خطأ حقيقي
        if (!(err instanceof TaskError)) throw err;
        log.warn("رُفض أمر مهام", { data: { command: cmd.type, reason: err.message } });
        return reply({ ...tasksEvent(dir), error: err.message });
      }
      if (cmd.type === "tasks-get") return reply(tasksEvent(dir));
      // run/dequeue تبث بنفسها عبر المشغّل؛ الباقي نبثه هنا
      projectsSvc.notify();
      return broadcast(tasksEvent(dir));
    }

    if (cmd.type === "github-status-get") {
      const st = await ghStatus();
      return reply({ type: "github-status", ...st, ...(readCloneParent() ? { defaultParent: readCloneParent() } : {}) });
    }
    if (cmd.type === "github-repos-get") {
      const owner = cmd.owner ? String(cmd.owner) : "";
      try {
        await projectsSvc.ensureGit();
        const repos = markLocal(await listRepos(owner || undefined), projectsSvc.entries().filter((p) => p.remoteUrl).map((p) => ({ dir: p.dir, remoteUrl: p.remoteUrl })));
        return reply({ type: "github-repos", owner, repos });
      } catch (err) {
        if (!(err instanceof GithubError)) throw err;
        return reply({ type: "github-repos", owner, repos: [], error: err.message });
      }
    }
    if (cmd.type === "github-clone") {
      try {
        clones.start(String(cmd.repo ?? ""), String(cmd.parent ?? ""));
      } catch (err) {
        if (!(err instanceof GithubError)) throw err;
        reply({ type: "github-clone", id: "", repo: String(cmd.repo ?? ""), state: "failed", error: err.message });
      }
      return;
    }
    if (cmd.type === "github-remote-get") {
      reply({ type: "github-remote", ...githubRemote.state() });
      void githubRemote.refresh(cmd.refresh === true);
      return;
    }
    if (cmd.type === "github-link-resolve") {
      const reqId = String(cmd.reqId ?? "").slice(0, 100);
      try {
        const info = await resolveRepo(String(cmd.input ?? ""));
        const full = info.nameWithOwner.toLowerCase();
        const local = projectsSvc.entries().find((p) => p.github?.id === info.id || p.managed?.repo.toLowerCase() === full || githubSlug(p.remoteUrl) === full);
        return reply({ type: "github-link", reqId, repo: { ...info, ...(local ? { localKey: local.key } : {}) } });
      } catch (err) {
        if (!(err instanceof GithubError)) throw err;
        return reply({ type: "github-link", reqId, error: err.message });
      }
    }
    if (cmd.type === "github-managed-clone") {
      const repo = String(cmd.repo ?? "");
      // النسخ يطول: ما ننتظره هنا (التقدّم يوصل بالبث)
      void managed.start(repo, cmd.confirmLarge === true).catch((err: unknown) => {
        if (!(err instanceof GithubError)) log.warn("فشل النسخ المُدار", { data: { reason: (err as Error).message } });
        reply({ type: "github-managed", repo, state: "failed", error: err instanceof GithubError ? err.message : "تعذّر النسخ." });
      });
      return;
    }
    if (cmd.type === "github-managed-cancel") {
      managed.cancel(String(cmd.repo ?? ""));
      return;
    }
    if (cmd.type === "managed-move") {
      try {
        await moveManaged(String(cmd.path ?? ""), String(cmd.parent ?? ""), { activeSessions: activeSessionsIn });
      } catch (err) {
        if (!(err instanceof GithubError)) throw err;
        return reply({ type: "projects", projects: projectsSvc.entries(), error: err.message });
      }
      projectsSvc.notify();
      return;
    }
    if (cmd.type === "github-browse") {
      const reqId = String(cmd.reqId ?? "").slice(0, 200);
      const repo = String(cmd.repo ?? "");
      try {
        const result = await remoteBrowser.browse(repo, cmd.what, cmd.sha);
        return reply({ type: "github-browse", reqId, repo, result });
      } catch (err) {
        if (!(err instanceof GithubError)) throw err;
        return reply({ type: "github-browse", reqId, repo, error: err.message });
      }
    }
    if (cmd.type === "managed-delete") {
      try {
        const r = await deleteManaged(String(cmd.path ?? ""), "user", cleanupDeps);
        if (!r.deleted) return reply({ type: "projects", projects: projectsSvc.entries(), error: `ما انحذفت النسخة: ${r.reasons.join("، ")}.` });
      } catch (err) {
        if (!(err instanceof GithubError)) throw err;
        return reply({ type: "projects", projects: projectsSvc.entries(), error: err.message });
      }
      projectsSvc.notify();
      return;
    }
    if (cmd.type === "github-remote-settings") {
      if (cmd.cleanupDays !== undefined) {
        const d = Number(cmd.cleanupDays);
        if (!Number.isInteger(d) || d < 0 || d > 3650) return reply({ type: "github-remote", ...githubRemote.state(), error: "عدد الأيام لازم يكون بين 0 و3650." });
        writeGithubSettings({ cleanupDays: d });
        void runCleanup();
      }
      try {
        githubRemote.settings(cmd);
      } catch (err) {
        if (!(err instanceof GithubError)) throw err;
        reply({ type: "github-remote", ...githubRemote.state(), error: err.message });
      }
      return;
    }
    if (cmd.type === "github-clone-cancel") {
      clones.cancel(String(cmd.id ?? ""));
      return;
    }
    if (cmd.type === "projects-get") {
      reply({ type: "projects", projects: projectsSvc.entries() });
      return void projectsSvc.notify();
    }
    if (cmd.type === "project-add") {
      const dir = path.resolve(String(cmd.path ?? ""));
      if (!cmd.path || !existsSync(dir) || !statSync(dir).isDirectory()) return reply({ type: "projects", projects: projectsSvc.entries(), error: `المجلد غير موجود: ${dir}` });
      projectsSvc.add(dir);
      return;
    }
    if (cmd.type === "project-open-folder") {
      // فقط مجلدات مشاريع مسجّلة وموجودة
      const dir = path.resolve(String(cmd.path ?? ""));
      const known = projectsSvc.entries().find((p) => p.exists && path.resolve(p.dir) === dir);
      if (!known) return reply({ type: "projects", projects: projectsSvc.entries(), error: "المشروع غير مسجّل أو مجلده غير موجود." });
      await openInFileManager(known.dir).catch((err: unknown) => reply({ type: "projects", projects: projectsSvc.entries(), error: `تعذّر فتح المجلد: ${(err as Error).message}` }));
      return;
    }
    if (cmd.type === "project-remove") {
      projectsSvc.remove(String(cmd.path ?? ""));
      return;
    }
    if (cmd.type === "projects-refresh") {
      await projectsSvc.refresh(cmd.path ? String(cmd.path) : undefined, cmd.fetch === true && !cmd.path);
      return;
    }
    if (cmd.type === "plan-create" || cmd.type === "plan-cancel" || cmd.type === "plan-approve" || cmd.type === "plan-discard") return handlePlan(cmd, reply);
    if (cmd.type === "review-checks-get" || cmd.type === "review-checks-save") {
      const dir = path.resolve(String(cmd.path ?? ""));
      if (!cmd.path || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
      if (cmd.type === "review-checks-get") return reply({ type: "review-checks", path: dir, checks: readReview(dir).checks });
      try {
        saveChecks(dir, cmd.checks);
      } catch (err) {
        if (!(err instanceof ReviewError)) throw err;
        return reply({ type: "review-checks", path: dir, checks: readReview(dir).checks, error: err.message });
      }
      broadcast({ type: "review-checks", path: dir, checks: readReview(dir).checks });
      // مراجعات جلسات المشروع المفتوحة تتحدّث بالفحوص الجديدة
      for (const s of sessions.values()) if (projectKey(s.info().workspace.originalDir) === projectKey(dir) && s.hasActiveWorktree) void review.broadcastView(s).catch(() => {});
      return;
    }
    if (cmd.type === "review-get" || cmd.type === "review-decide" || cmd.type === "review-run-checks" || cmd.type === "review-patch") return handleReview(cmd, reply);
    if (cmd.type === "merge-plan" || cmd.type === "merge-start" || cmd.type === "merge-resolve" || cmd.type === "merge-run-checks" || cmd.type === "merge-approve" || cmd.type === "merge-complete" || cmd.type === "merge-abort" || cmd.type === "review-pr" || cmd.type === "review-cleanup") return handleMerge(cmd, reply);
    // أوامر الدمج وPR القديمة (بدون بوابة المراجعة) انحذفت: كل دمج أو دفع يمر من merge-start وreview-pr بعد التحقق من الشروط
    if (LEGACY_MERGE_COMMANDS.has(cmd.type as string)) throw new Error("الدمج وفتح PR صاروا من صفحة المراجعة فقط (#/review/<الجلسة>)، بعد اعتماد الـ diff ونجاح الفحوص الإلزامية.");
    return handleSession(cmd, reply);
  }

  /** أوامر صفحة المراجعة لجلسة؛ الرفض (ReviewError/TaskError) يرجع للطالب مع المراجعة الحالية */
  async function handleReview(cmd: Extract<ClientCommand, { type: `review-${"get" | "decide" | "run-checks" | "patch"}` }>, reply: (e: ServerEvent) => void) {
    const s = sessions.get(cmd.sessionId);
    if (!s) throw new Error("الجلسة غير موجودة");
    const refused = async (err: unknown) => {
      if (!(err instanceof ReviewError || err instanceof TaskError)) throw err;
      log.warn("رُفض أمر مراجعة", { sessionId: s.id, data: { command: cmd.type, reason: err.message } });
      reply({ ...(await review.view(s)), error: err.message });
    };
    switch (cmd.type) {
      case "review-get":
        return reply(await review.view(s));
      case "review-decide":
        try {
          await review.decide(s, cmd);
        } catch (err) {
          return refused(err);
        }
        return review.broadcastView(s);
      case "review-run-checks":
        // ما ننتظر نهاية الفحوص: النتائج تُبث أول بأول
        return void review.runChecks(s).catch((err) => refused(err).catch((e) => log.error("تعذّر تشغيل الفحوص", { sessionId: s.id, err: e })));
      case "review-patch":
        try {
          return reply({ type: "review-patch", sessionId: s.id, ...(await review.patch(s)) });
        } catch (err) {
          return reply({ type: "review-patch", sessionId: s.id, fileName: "", patch: "", error: (err as Error).message });
        }
    }
  }

  /** لوحة الدمج وPR من المراجعة؛ الرفض يرجع للطالب كـ merge-result (أو pr-result) برسالته، والمراجعة تُبث بعد كل تغيير */
  async function handleMerge(cmd: Extract<ClientCommand, { type: `merge-${string}` | "review-pr" | "review-cleanup" }>, reply: (e: ServerEvent) => void) {
    const s = sessions.get(cmd.sessionId);
    if (!s) throw new Error("الجلسة غير موجودة");
    const known = (err: unknown) => err instanceof ReviewError || err instanceof WorkspaceError || err instanceof TaskError;
    if (cmd.type === "merge-plan") {
      try {
        return reply({ type: "merge-plan", sessionId: s.id, plan: await review.mergePlan(s, cmd.target) });
      } catch (err) {
        if (!known(err)) throw err;
        return reply({ type: "merge-plan", sessionId: s.id, plan: { target: null, targetHead: null, targets: [], commits: [], uncommitted: 0, where: null, dirty: [] }, error: (err as Error).message });
      }
    }
    if (cmd.type === "review-pr") {
      try {
        const r = await review.openPr(s, cmd);
        reply({ type: "pr-result", sessionId: s.id, ...r });
      } catch (err) {
        if (!known(err)) throw err;
        log.warn("رُفض فتح PR من المراجعة", { sessionId: s.id, data: { reason: (err as Error).message.slice(0, 200) } });
        reply({ type: "pr-result", sessionId: s.id, ok: false, message: (err as Error).message });
      }
      return review.broadcastView(s);
    }
    if (cmd.type === "review-cleanup") {
      try {
        reply({ type: "merge-result", sessionId: s.id, action: "cleanup", ...(await review.cleanup(s)) });
      } catch (err) {
        if (!known(err)) throw err;
        log.warn("رُفض حذف النسخة والفرع", { sessionId: s.id, data: { reason: (err as Error).message.slice(0, 200) } });
        reply({ type: "merge-result", sessionId: s.id, action: "cleanup", ok: false, message: (err as Error).message });
      }
      return review.broadcastView(s);
    }
    if (cmd.type === "merge-run-checks") {
      return void review.runMergeChecks(s).catch(async (err) => {
        if (!known(err)) return log.error("تعذّر تشغيل فحوص نتيجة الدمج", { sessionId: s.id, err });
        reply({ type: "merge-result", sessionId: s.id, action: "complete", ok: false, message: (err as Error).message });
      });
    }
    const action = cmd.type.slice(6) as "start" | "resolve" | "approve" | "complete" | "abort";
    try {
      switch (cmd.type) {
        case "merge-start": {
          const r = await review.mergeStart(s, cmd);
          reply({ type: "merge-result", sessionId: s.id, action, ok: true, ...r });
          break;
        }
        case "merge-resolve":
          reply({ type: "merge-result", sessionId: s.id, action, ok: true, message: await review.mergeResolve(s, cmd.file, cmd.side) });
          break;
        case "merge-approve":
          await review.mergeApprove(s, cmd.resultHash);
          reply({ type: "merge-result", sessionId: s.id, action, ok: true, message: "اعتُمدت نتيجة الدمج." });
          break;
        case "merge-complete": {
          const r = await review.mergeComplete(s, cmd.resultHash);
          reply({ type: "merge-result", sessionId: s.id, action, ok: true, ...r });
          break;
        }
        case "merge-abort":
          reply({ type: "merge-result", sessionId: s.id, action, ...(await review.mergeAbort(s)) });
          break;
      }
    } catch (err) {
      if (!known(err)) throw err;
      log.warn("رُفض أمر دمج", { sessionId: s.id, data: { command: cmd.type, reason: (err as Error).message.slice(0, 200) } });
      reply({ type: "merge-result", sessionId: s.id, action, ok: false, message: (err as Error).message });
    }
    return review.broadcastView(s);
  }

  /** أوامر المهام (المسار متحقق منه) */
  async function handleTask(cmd: Extract<ClientCommand, { path: string; type: `task${string}` }>, dir: string) {
    switch (cmd.type) {
      case "tasks-get":
        return;
      case "task-save":
        return void saveTask(dir, cmd.task);
      case "task-delete":
        taskRunner.dequeue(dir, String(cmd.taskId));
        return deleteTask(dir, String(cmd.taskId));
      case "task-list-save":
        return void saveList(dir, cmd.list);
      case "task-list-delete":
        return deleteList(dir, String(cmd.listId));
      case "task-run": {
        const t = readBoard(dir).tasks.find((x) => x.id === cmd.taskId);
        if (!t) throw new TaskError("المهمة غير موجودة.");
        if (t.status !== "new") throw new TaskError("ما تشتغل إلا المهام الجديدة.");
        taskRunner.enqueue(dir, [t.id]);
        return;
      }
      case "task-run-many": {
        const want = new Set(Array.isArray(cmd.taskIds) ? cmd.taskIds.filter((x): x is string => typeof x === "string") : []);
        const ids = readBoard(dir).tasks.filter((t) => want.has(t.id) && t.status === "new").map((t) => t.id);
        if (!ids.length) throw new TaskError("ما فيه مهام جديدة للتشغيل.");
        taskRunner.enqueue(dir, ids);
        return;
      }
      case "task-dequeue":
        taskRunner.dequeue(dir, String(cmd.taskId));
        return;
      case "task-approve":
        return void taskRunner.approve(dir, String(cmd.taskId));
      case "task-reset":
        return void resetTask(dir, String(cmd.taskId));
      case "task-retry":
        return void taskRunner.retry(dir, String(cmd.taskId));
      case "tasks-set-concurrency":
        writeConcurrency(cmd.value);
        // سقف أعلى: يبدأ اللي في الانتظار
        void taskRunner.pump();
        return;
    }
  }

  /** يرمي برسالة عربية لو المحرّك أو المجلد ما يسمحون بالبدء (للجلسات والمخطّط) */
  async function assertEngineReady(engine: Engine, dir: string) {
    // نمنع البدء برسالة واضحة إذا ثبت أن المحرّك غير جاهز؛ غير معروف/خطأ في الفحص لا يمنع
    await initialCheck;
    const status = enginesEvent?.statuses.find((x) => x.engine === engine);
    if (status?.state === "not-installed") throw new Error(`المحرّك غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: ${status.installCommand} ثم اضغط «إعادة الفحص».`);
    if (status?.state === "needs-login") throw new Error(`المحرّك يحتاج تسجيل دخول. شغّل في الطرفية: ${status.loginCommand} ثم اضغط «إعادة الفحص».`);
    // Claude بطريقة المفتاح: الحالة محسوبة من المفتاح نفسه (ما تنتظر الفحص)
    if (engine === "claude-code" && auth.info().mode === "apiKey" && !auth.info().keySaved) throw new Error(NO_KEY_MESSAGE);
    if (status?.state === "unsupported") throw new Error(`${status.message ?? "إصدار المحرّك غير مدعوم."} حدّثه من الطرفية بالأمر: ${status.installCommand} ثم اضغط «إعادة الفحص».`);
    // محرّك بروتوكوله تجريبي (Codex): ما يبدأ إلا لما الفحص يقول جاهز
    const info = ENGINES.find((e) => e.id === engine);
    if (info?.requiresReady && status?.state !== "ready") throw new Error(`${info.label} غير جاهز بعد (${status?.message ?? "ما اكتمل فحصه"}). افتح قائمة المحرّك واضغط «إعادة الفحص».`);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
    // المفتاح ما يروح إلا لـ api.anthropic.com: إعدادات مُدارة بعنوان ثاني (أو ما قدرنا نقرأها) = ما تبدأ الجلسة
    if (engine === "claude-code") {
      const endpoint = await auth.endpointProblem(dir);
      if (endpoint) throw new Error(endpoint);
    }
  }

  /**
   * «إنشاء خطة»: المخطّط قراءة فقط (planner.ts) والرد للطالب فقط. المسودة تعيش في الواجهة؛
   * الخادم يحفظ المهام فقط عند plan-approve. السجل: plan-created وplan-approved وplan-discarded.
   */
  async function handlePlan(cmd: Exclude<Extract<ClientCommand, { type: `plan-${string}` }>, { type: "plan-usage-get" }>, reply: (e: ServerEvent) => void) {
    if (cmd.type === "plan-cancel") {
      plans.get(String(cmd.planId))?.run?.cancel();
      return;
    }
    const dir = path.resolve(String(cmd.path ?? ""));
    if (!cmd.path || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`المجلد غير موجود: ${dir}`);
    const planId = String(cmd.planId ?? "");
    if (!/^[\w-]{1,64}$/.test(planId)) throw new Error("معرّف الخطة غير صالح.");
    const project = projectKey(dir);
    const ev = (state: PlanState, extra: { tasks?: PlanDraftTask[]; raw?: string; error?: string } = {}) => reply({ type: "plan", path: dir, planId, state, ...extra });

    if (cmd.type === "plan-discard") {
      const p = plans.get(planId);
      if (p?.run) p.discarded = true;
      p?.run?.cancel();
      plans.delete(planId);
      appendActivity({ type: "plan-discarded", project, planId, tasks: Number.isInteger(cmd.tasks) && cmd.tasks >= 0 ? cmd.tasks : 0 });
      return;
    }

    if (cmd.type === "plan-approve") {
      try {
        const r = approvePlan(dir, cmd);
        plans.delete(planId);
        appendActivity({ type: "plan-approved", project, planId, listId: r.listId, taskIds: r.tasks.map((t) => t.id) });
        log.info("اعتُمدت خطة", { data: { tasks: r.tasks.length } });
        ev("approved");
        projectsSvc.notify();
        return broadcast(tasksEvent(dir));
      } catch (err) {
        if (!(err instanceof TaskError)) throw err;
        log.warn("رُفض اعتماد خطة", { data: { reason: err.message } });
        return ev("approve-failed", { error: err.message });
      }
    }

    // plan-create
    const goal = typeof cmd.goal === "string" ? cmd.goal.trim() : "";
    const engines = TASK_ENGINES as readonly unknown[];
    const fail = (error: string) => ev("failed", { error });
    if (!goal) return fail("اكتب الهدف أولاً.");
    if (goal.length > PLAN_MAX_GOAL) return fail(`الهدف أطول من ${PLAN_MAX_GOAL} حرف.`);
    if (!engines.includes(cmd.plannerEngine) || !engines.includes(cmd.defaultEngine)) return fail("المحرّك غير معروف.");
    if (plans.has(planId)) return fail("فيه خطة شغّالة بنفس المعرّف.");
    if (plans.size >= MAX_PLANNERS) return fail(`فيه ${MAX_PLANNERS} مخطّطات شغّالة؛ انتظر واحد يخلص.`);
    const entry: { run?: PlannerRun; discarded?: boolean } = {};
    plans.set(planId, entry);
    try {
      await assertEngineReady(cmd.plannerEngine, dir);
      const adapter = createAdapter(cmd.plannerEngine);
      const plog = scope(engineSource(cmd.plannerEngine), { engine: cmd.plannerEngine });
      entry.run = runPlanner(adapter, { dir, goal, defaultEngine: cmd.defaultEngine, brain: buildBrainPrompt(dir), log: plog });
    } catch (err) {
      plans.delete(planId);
      return fail((err as Error).message);
    }
    ev("running");
    try {
      const { text, plan } = await entry.run.done;
      plans.delete(planId);
      if (!plan.ok) return ev("invalid", { raw: text, error: plan.error });
      appendActivity({ type: "plan-created", project, planId, engine: cmd.plannerEngine, defaultEngine: cmd.defaultEngine, goal: clip(goal, 300), tasks: plan.tasks.length });
      return ev("ready", { tasks: plan.tasks });
    } catch (err) {
      if (err instanceof PlannerCancelled) {
        plans.delete(planId);
        if (!entry.discarded) ev("cancelled");
        return;
      }
      log.warn("فشل المخطّط", { data: { reason: (err as Error).message } });
      plans.delete(planId);
      return fail((err as Error).message);
    }
  }

  /**
   * يبدأ جلسة (من نافذة البدء أو من مهمة): فحص المحرّك والمجلد والنسخة، ثم Session جديدة تُبث للجميع.
   * يرمي برسالة عربية لو تعذّر البدء، وما تبقى نسخة يتيمة.
   */
  async function openSession(opts: { cwd: string; engine?: Engine; isolation?: Isolation; copyFiles?: string[]; model?: string; approvalMode?: ApprovalMode; task?: { id: string; title: string } }): Promise<Session> {
    const cmd = opts;
    {
      const engine = cmd.engine ?? "claude-code";
      const dir = path.resolve(cmd.cwd);
      await assertEngineReady(engine, dir);
      const info = ENGINES.find((e) => e.id === engine);
      if (cmd.isolation !== undefined && cmd.isolation !== "worktree" && cmd.isolation !== "direct") throw new Error("نوع العزل غير معروف.");
      if (cmd.approvalMode !== undefined && cmd.approvalMode !== "manual" && cmd.approvalMode !== "protected") throw new Error("وضع الموافقة غير معروف.");
      // النموذج: نتحقق منه قبل النسخة، ومحرّك ما يدعم اختيار النموذج يتجاهله
      const model = info?.models ? normalizeModel(cmd.model) : undefined;
      // createAdapter يرمي خطأ عربي واضح إذا المحرّك غير معروف أو غير مدعوم؛ نبنيه قبل النسخة حتى ما تبقى نسخة يتيمة
      const adapter = createAdapter(engine);
      const problem = await currentGitProblem();
      const folder = await inspectFolder(dir, problem);
      // الافتراضي: نسخة مستقلة لو المجلد مستودع git
      const isolation = cmd.isolation ?? (folder.git ? "worktree" : "direct");
      if (isolation === "worktree" && !folder.git) throw new Error(`ما نقدر ننشئ نسخة مستقلة لهذا المجلد: ${folder.reason ?? "المجلد مو مستودع git."}`);
      if (cmd.approvalMode === "protected" && isolation !== "worktree") throw new Error("وضع «محمي» لجلسات النسخة المستقلة (worktree) فقط.");
      // النسخة المُدارة ما تتعدّل مباشرة: الجلسات في نسخ worktree منها وتنتهي بـ PR
      if (isolation !== "worktree" && isManagedDir(dir)) throw new Error("مشروع GitHub عن بعد يشتغل بنسخة مستقلة (worktree) فقط، والتغييرات ترجع بـ PR.");
      const id = randomUUID();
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
        // نسخة مُدارة: git fetch قبل كل جلسة جديدة وتقديم للأحدث، عشان الجلسة تبدأ من آخر GitHub
        const fresh = await freshenForSession(dir);
        // البطاقة («متأخر عن GitHub») تتحدّث بعد الجلب
        if (isManagedDir(dir)) void projectsSvc.refresh(dir).catch(() => {});
        const created = await createWorktree(dir, id.slice(0, 8));
        cwd = created.cwd;
        workspace = created.workspace;
        notice = [fresh, describeCopy(created.copy)].filter(Boolean).join(" ") || undefined;
        log.info("أُنشئت نسخة للجلسة", { sessionId: id, data: { branch: workspace.branch, worktree: workspace.worktreePath, base: workspace.baseCommit?.slice(0, 12) } });
      } else {
        // العمل المباشر: لقطات الأوامر والتراجع تشتغل لو المجلد داخل مستودع git (حتى بدون commit)
        workspace = { mode: "direct", originalDir: dir, git: !problem && !!(await locateRepo(dir).catch(() => null)) };
      }
      const s = new Session(cwd, sessionEmit, engine, adapter, { store, id, workspace, notice, model, siblings, approvalMode: cmd.approvalMode, ...(cmd.task ? { task: cmd.task } : {}) });
      addSession(s);
      broadcast({ type: "session", session: s.info() });
      return s;
    }
  }

  async function handleSession(cmd: Extract<ClientCommand, { sessionId: string }>, reply: (e: ServerEvent) => void) {
    const s = sessions.get(cmd.sessionId);
    if (!s) throw new Error("الجلسة غير موجودة");
    switch (cmd.type) {
      case "prompt":
        await s.send(cmd.text, cmd.attachments);
        // للمرسل فقط: الواجهة ما تمسح النص إلا بعد هذا التأكيد
        if (typeof cmd.clientId === "string") reply({ type: "prompt-ack", sessionId: s.id, clientId: cmd.clientId });
        return;
      case "approve":
        return s.approve(cmd.id);
      case "reject":
        return s.reject(cmd.id, cmd.reason);
      case "answer":
        return s.answer(cmd.id, cmd.answers);
      case "set-model":
        return s.setModel(cmd.model);
      case "rename-session":
        return s.rename(cmd.title, cmd.from ?? "");
      case "mark-session-moved": {
        const target = typeof cmd.to === "string" ? sessions.get(cmd.to) : undefined;
        if (!target || target === s) throw new Error("الجلسة الجديدة غير موجودة.");
        if (!isChatsDir(s.projectDir)) throw new Error("النقل إلى مشروع للدردشات المنفصلة فقط.");
        if (isChatsDir(target.projectDir)) throw new Error("الدردشة تنتقل إلى جلسة في مشروع فقط.");
        return s.markMoved(target);
      }
      case "set-approval-mode":
        return s.setApprovalMode(cmd.mode);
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
        const fresh = new Session(s.cwd, sessionEmit, s.engine, adapter, { store, workspace, model: s.currentModel, siblings, notice: "جلسة جديدة بدأت بـ /clear في نفس المجلد" + (workspace.mode === "worktree" ? " ونفس النسخة (الجلسة القديمة باقية في القائمة)." : ".") });
        addSession(fresh);
        broadcast({ type: "session", session: fresh.info() });
        refreshSharers(workspace.worktreePath);
        return;
      }
      case "interrupt":
        return void s.interrupt();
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
      case "undo-shell": {
        const id = String(cmd.id ?? "");
        // بدون acknowledged: نجهّز التأكيد فقط (فيه الملفات اللي تغيّرت بعد الأمر)؛ معها: نتراجع، أو نرجّع تأكيداً جديداً لو تغيّر شي ثاني
        const ack = Array.isArray(cmd.acknowledged) ? cmd.acknowledged.filter((x): x is string => typeof x === "string") : undefined;
        const preview = ack === undefined ? await s.undoPreview(id) : await s.undoShell(id, ack);
        if (preview) reply({ type: "shell-undo-confirm", sessionId: s.id, id, ...preview });
        return;
      }
      case "install-packages":
        // ينتظر نهاية التثبيت؛ النتيجة تُبث كحدث install-result وتنحفظ في السجل، والفشل المبكر يرجع كخطأ
        return s.installPackages();
      case "stop-install":
        return s.stopInstall();
      case "delete-session": {
        // يوقف الوكيل ويحذف النسخة وفرعها وملفات الجلسة؛ لو فيه ملفات ما اندمجت يطلب تأكيداً بعددها أولاً
        if (review.isRunning(s.id)) throw new Error("فحوص المراجعة شغّالة على نسخة الجلسة؛ انتظرها تخلص ثم احذف.");
        if (review.mergePending(s)) throw new Error("فيه دمج معلّق لهذي الجلسة؛ كمّله أو ألغه من صفحة المراجعة ثم احذف.");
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
  log.info("الخادم يعمل", { data: { host, port: actualPort, pid: process.pid } });
  // مهام «قيد التنفيذ» وقت توقف الخادم = فشلت، و«في الانتظار» ترجع للطابور
  taskRunner.restore();
  // مواعيد فاتت والخادم مطفي تنعلّم «فات» (ما تُشغَّل)، وبعدها يبدأ الفحص الدوري
  scheduler.start();

  // النشاط: بث كل حدث جديد للواجهات، وأرشفة الأقدم من مدة الاحتفاظ عند البدء وكل 6 ساعات
  const offActivity = onActivity((rec) => broadcast({ type: "activity-event", rec }));
  const rotate = () => {
    try {
      const n = rotateActivity();
      if (n > 0) broadcast({ type: "activity-settings", keepDays: readKeepDays(), rotated: n, archives: listArchives() });
    } catch (err) {
      log.warn("تعذّرت أرشفة سجل النشاط", { data: { reason: (err as Error).message } });
    }
  };
  rotate();
  const rotateTimer = setInterval(rotate, 6 * 3_600_000);
  rotateTimer.unref();

  let stopping: Promise<void> | null = null;
  const stop = () =>
    (stopping ??= new Promise<void>((resolve) => {
      log.info("إيقاف الخادم", { data: { sessions: sessions.size, clients: clients.size } });
      taskRunner.stop();
      scheduler.stop();
      team.close();
      offActivity();
      clearInterval(rotateTimer);
      review.stopAll();
      for (const p of plans.values()) p.run?.cancel();
      clones.closeAll();
      managed.closeAll();
      clearTimeout(cleanupFirst);
      clearInterval(cleanupTimer);
      stopProjectsWatch();
      if (tokenFile) removeTokenFile(tokenFile, token);
      // مهلة الإغلاق الهادئ مشتركة بين كل الجلسات (تشتغل بالتوازي)، مو مهلة لكل جلسة
      const deadline = Date.now() + SHUTDOWN_GRACE_MS;
      const closing = Promise.all([...sessions.values()].map((s) => s.close({ deadline })).concat(terminals.closeAll()));
      sessions.clear();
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

const fsReqId = (cmd: FsCommand) => (typeof cmd.reqId === "string" ? cmd.reqId.slice(0, 100) : "");

/** رد رفض أمر ملفات بنفس نوع الرد المتوقع، فالواجهة تحل الطلب المعلّق بـ reqId */
function fsFailure(cmd: FsCommand, message: string, problem?: FsReadProblem): FsEvent {
  const reqId = fsReqId(cmd);
  const file = "file" in cmd && typeof cmd.file === "string" ? cmd.file : "";
  switch (cmd.type) {
    case "fs-list":
      return { type: "fs-list", reqId, dir: String(cmd.dir ?? ""), entries: [], error: message };
    case "fs-read":
      return { type: "fs-file", reqId, file, error: message, ...(problem ? { problem } : {}) };
    case "fs-write":
      return { type: "fs-saved", reqId, file, ok: false, error: message };
    default:
      return { type: "fs-status", reqId, git: false, files: {}, readOnly: false, error: message };
  }
}

/** أوامر قديمة تدمج أو تدفع بدون بوابة المراجعة؛ الخادم يرفضها صراحة */
const LEGACY_MERGE_COMMANDS = new Set(["merge-workspace", "create-pr"]);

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

/** مرشّحات النشاط من العميل: نقبل الأنواع الصحيحة فقط (ما نثق بالشكل) */
function sanitizeActivityFilter(raw: unknown): ActivityFilter {
  const x = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (v: unknown, max = 300) => (typeof v === "string" && v ? v.slice(0, max) : undefined);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const group = ACTIVITY_GROUPS.find((g) => g.id === x.group)?.id;
  const out: ActivityFilter = {};
  const set = <K extends keyof ActivityFilter>(k: K, v: ActivityFilter[K] | undefined) => {
    if (v !== undefined) out[k] = v;
  };
  set("project", s(x.project));
  set("session", s(x.session));
  set("task", s(x.task));
  set("group", group);
  set("type", s(x.type, 60));
  set("from", n(x.from));
  set("to", n(x.to));
  set("q", s(x.q));
  const list = (v: unknown, ok: (x: string) => boolean) => (Array.isArray(v) ? v.filter((y): y is string => typeof y === "string" && ok(y)).slice(0, 50) : undefined);
  const groups = list(x.groups, (y) => ACTIVITY_CATEGORIES.some((c) => c.id === y));
  const projectsF = list(x.projects, (y) => y.length <= 300);
  if (groups?.length) out.groups = groups;
  if (projectsF?.length) out.projects = projectsF;
  if (x.actor === "user" || x.actor === "auto" || x.actor === "agent") out.actor = x.actor;
  set("engine", s(x.engine, 40));
  return out;
}
