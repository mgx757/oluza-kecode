import { brainStart, savedBrain } from "./assistant/brain";
import { ArchMapView } from "./seework/ArchMapView";
import { SafetyView } from "./seework/SafetyView";
import { ProjectLinks } from "./seework/ProjectLinks";
import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
import { type AppControlAction, ENGINES, type Engine, type SessionInfo } from "@seework/shared";
import { loadAlertSettings, saveAlertSettings, type AlertSettings } from "./alerts";
import { onPushOpen, takeSessionParam } from "./pushClient";
import { UsagePage } from "./CommandDialogs";
import { startEffort } from "./agentDefaults";
import { type ComposerDraft } from "./Composer";
import { PwaUpdateBar } from "./PwaUpdateBar";
import { useKeyboardInset, useMobile } from "./mobile";
import { IconClose } from "./icons";
import { turnMark } from "./delivery";
import { onOpenSettingsRequest } from "./EngineUi";
import { PairRequestDialog, RemoteIndicator } from "./RemoteAccess";
import { UpdatePanel, useAutoDownload } from "./Updates";
import { InstallPrompt, WhatsNew } from "./UpdatePrompts";
import { showNotification } from "./alerts";
import { ImportChats } from "./seework/ImportChats";
import { onShareChat } from "./shareChat";

/** «وش الجديد» انقفلت في هذا التشغيل */
const NEWS_KEY = "seework.update.newsClosed";
import { notifyVersion, remindLaterVersion, setRemindLater } from "./updateModel";
import { lastModel, modelsFor, rememberModel } from "./models";
import { activeWorktree, lsGet, lsSet } from "./sessionUi";
import { folderName, groupProjects, isScratch, projectDir, projectKey } from "./sidebarModel";
import { useTheme } from "./theme";
import { dropKeptPage, keptPage, trackPage } from "./resumePage";
import { hideProject, onAppControl } from "./appControl";
import { unkeptScheduled, useListPreferences, useSessionTitles } from "./titles";
import { useAlerts } from "./useAlerts";
import { postAttention } from "./embed";
import { useServer, type FeedItem } from "./useServer";
import { Welcome } from "./Welcome";
import { SeeworkMobileShell } from "./seework/MobileShell";
import { bridge, HOME_PAGE, SeeworkBare, SeeworkShell, engineNotices, pendingNotices, updateNotice, type SwPage } from "./seework/Shell";
import { ONBOARDED_KEY, SwOnboarding } from "./seework/Onboarding";
import { SwActivity } from "./seework/ActivityPage";
import { SwPagePending } from "./seework/Pages";
import { SwOverview } from "./seework/Overview";
import { SwProjects } from "./seework/Projects";
import { SwProjectPage } from "./seework/ProjectPage";
import { SwWorkspace } from "./seework/WorkspacePage";
import { SwTasks } from "./seework/TasksPage";
import { SwChats } from "./seework/ChatsPage";
import { SwToolkit } from "./seework/ToolkitPage";
import { SwGit } from "./seework/GitPage";
import { ProjectGit } from "./seework/ProjectGit";
import { SwAgents } from "./seework/AgentsPage";
import { SwSettings } from "./seework/SettingsPage";
import { onOpenAgentsRequest, onOpenTasksRequest, openAgents, openSettings } from "./settingsNav";
import { ClaudeSection } from "./Settings";
import { CodexSection } from "./CodexAccount";
import { OpenCodeSection } from "./OpenCodeKey";
import { useShortcuts } from "./shortcuts";
import { useDesign } from "./seework/design";
import "./seework/artk1.css";
import "./seework/artk2.css";
import "./seework/artk3.css";
import "./seework/palettes.css";
import "./seework/seework.css";
import "./seework/glass.css";
import "./seework/chat.css";
import "./seework/projectGit.css";
import { AlertMark } from "./AlertMark";
import { EngineErrorMessage } from "./EngineErrorMessage";
import { composerText as tx, isEnglish, serverText } from "./composerLocale";
import { isRemoteMode } from "./deviceAuth";
import { useBotPrefs } from "./assistant/prefs";
import { startCommand } from "./startRules";
import { EngineSetupDialog } from "./EngineSetupDialog";
import { ConnectionStatus } from "./OutboxView";
import { attachmentFile, needsKey, SessionView } from "./SessionView";
import { ProjectComposer, type ProjectChoice } from "./ProjectComposer";
import { SwAbout } from "./seework/AboutPage";
import { updaterBridge } from "./updateModel";
import { SessionDialogs } from "./SessionDialogs";
import { StartDialogs } from "./StartDialogs";
import { useSessionDialogs } from "./useSessionDialogs";
import { useStartChat } from "./useStartChat";

/** المساعد العائم: ينزل بعد الصفحة، فما يأخر فتح التطبيق */
const AssistantBot = lazy(() => import("./assistant/AssistantBot"));

const PANEL_KEY = "seework.panel";

const NO_MODELS: never[] = [];
export function App() {
  const server = useServer();
  const { sessions, feeds, lost, loaded, connected, lastError, engines, checking, folderInfo, nativeFolder, changes, result, modelsByEngine, send, loadHistory, deleting } = server;
  const [activeId, setActiveId] = useState<string | null>(() => lsGet("seework.activeSession"));
  /** صفحات SeeWork مع سجل تنقل (السابق والتالي في الشريط العلوي) */
  const [swNav, setSwNav] = useState<{ stack: SwPage[]; i: number }>(() => {
    // بعد تبديل اللغة: نفس الصفحة اللي كان فيها
    const kept = keptPage();
    return kept && kept.page !== "chat" ? { stack: ["chat", kept.page], i: 1 } : { stack: ["chat"], i: 0 };
  });
  const swPage = swNav.stack[swNav.i] ?? "chat";
  const goPage = (page: SwPage) => {
    // الاستهلاك نافذة فوق الصفحة الحالية، والإعدادات صفحة
    if (page === "usage") return setUsageOpen({});
    setSwNav((n) => (n.stack[n.i] === page ? n : { stack: [...n.stack.slice(0, n.i + 1), page], i: n.i + 1 }));
  };
  const dialogs = useSessionDialogs(server, setActiveId);
  const { requestMerge, requestDelete, openChangesReview, setProjectSettingsFor, setMemoryOpen, setChecksOpen, setPrOpen, setReviewOpen, setPrReviewOpen, setExportOpen, setApprovalMode, mergeMessages, reviewedTurn } = dialogs;
  const start = useStartChat(server, { goPage, setActiveId, setApprovalMode });
  const { localError, engineReady, rememberEngine, quickEngine, readyEngines, startQuickChat, startProject, openFolder, setPicker, setCloneOpen } = start;
  const [drafts, setDrafts] = useState<Record<string, ComposerDraft>>({});
  // الجوال (<= 760px): مربع الكتابة فوق لوحة المفاتيح
  const mobile = useMobile();
  useKeyboardInset(mobile);
  const [connSlot, setConnSlot] = useState<HTMLElement | null>(null);
  const outboxCtx = useMemo(() => ({ items: server.outbox, drop: (id: string) => void server.dropOutbox(id) }), [server.outbox, server.dropOutbox]); // eslint-disable-line react-hooks/exhaustive-deps
  /** لوحة التغييرات (حالتها تنحفظ، مفتوحة افتراضياً) */
  const [showChanges, setShowChangesState] = useState(() => lsGet(PANEL_KEY) !== "0");
  const setShowChanges = (v: boolean) => {
    setShowChangesState(v);
    lsSet(PANEL_KEY, v ? "1" : "0");
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** الوكيل المفتوحة إعداداته في صفحة الوكلاء */
  const [agentOpen, setAgentOpen] = useState<Engine | null>(null);
  // تغيير الاختصارات يحدّث التلميحات في كل الواجهة
  useShortcuts();
  const [importOpen, setImportOpen] = useState(false);
  /** لوحة الإصدار الجديد: تنفتح بضغطة من المستخدم بس، ما تقاطع العمل */
  const [updateOpen, setUpdateOpen] = useState(false);
  /** «ذكّرني لاحقاً» لإصدار: الإشعار يختفي لين إعادة التشغيل */
  const [remindLater, setRemindLaterState] = useState(remindLaterVersion);
  const updateVersion = notifyVersion(server.updates, remindLater);
  const updater = useAutoDownload(server.updates);
  const updateReady = updater.phase === "ready" ? updater.version : undefined;
  const runningChats = Object.values(sessions).filter((s) => s.status === "running").length;
  const newVersion = !mobile && server.updates?.available ? server.updates.latest?.version : undefined;
  const downloading = updater.version === newVersion && (updater.phase === "downloading" || updater.phase === "verifying");
  // جاهز وما فيه محادثة شغّالة: ضغطة تحدّث على طول. غيرها يفتح «حول» وفيها وش بيوقف
  const railUpdate = newVersion ? {
    version: newVersion,
    percent: downloading ? (updater.phase === "downloading" && updater.total ? Math.floor(((updater.received ?? 0) / updater.total) * 100) : 0) : null,
    run: () => (updateReady === newVersion && !runningChats ? void updaterBridge()?.install() : goPage("about")),
  } : null;
  // نزل التحديث: نسأل هل يثبته، ولو النافذة مو قدامه يوصله إشعار ويندوز
  const askInstall = newVersion && updateReady === newVersion && remindLater !== newVersion ? newVersion : undefined;
  useEffect(() => {
    if (askInstall && !document.hasFocus()) showNotification(tx("تحديث جديد جاهز", "A new update is ready"), tx(`نزل SeeWork ${askInstall}. هل تريد تثبيته الآن؟`, `SeeWork ${askInstall} was downloaded. Install it now?`), "seework-update", () => {});
  }, [askInstall]);
  const [newsClosed, setNewsClosed] = useState(() => sessionStorage.getItem(NEWS_KEY) === "1");
  const latest = server.updates?.latest;
  const news = !newsClosed && !mobile && !isRemoteMode() && server.updates?.updated && latest?.version === server.updates.current && latest.notes ? latest : undefined;
  useEffect(() => {
    onShareChat(setExportOpen);
    return () => onShareChat(null);
  }, [setExportOpen]);
  // حلقة الاستهلاك في الشريط الجانبي: بعد ما يستقر التشغيل، ثم كل 10 دقايق
  const pollPlans = connected && !mobile && !isRemoteMode();
  useEffect(() => {
    if (!pollPlans) return;
    const ask = () => send({ type: "get-usage-page" });
    const first = window.setTimeout(ask, 10_000);
    const every = window.setInterval(ask, 10 * 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [pollPlans, send]);
  /** صفحة الاستهلاك؛ sessionId = فُتحت بـ /usage من جلسة (صف الجلسة ومشروعها) */
  const [usageOpen, setUsageOpen] = useState<{ sessionId?: string } | null>(null);
  // مفتوحة: نطلبها فوراً ثم كل 60 ثانية
  useEffect(() => {
    if (!usageOpen || !connected) return;
    send({ type: "get-usage-page" });
    const t = window.setInterval(() => send({ type: "get-usage-page" }), 60_000);
    return () => window.clearInterval(t);
  }, [!!usageOpen, connected]); // eslint-disable-line react-hooks/exhaustive-deps
  // «فتح الإعدادات» من بطاقة محرّك (مثل «يحتاج مفتاح API»)
  useEffect(() => onOpenSettingsRequest(() => setSettingsOpen(true)), []);
  const [theme, setTheme] = useTheme();
  const [design, setDesign] = useDesign();
  const [alerts, setAlertsState] = useState(loadAlertSettings);
  const setAlerts = (a: AlertSettings) => {
    setAlertsState(a);
    saveAlertSettings(a);
  };
  const inferredTitle = useSessionTitles(sessions, feeds);
  const [sessionPreferences, setSessionPreference] = useListPreferences("seework.sessionPreferences");
  // التنظيف في الخادم والتثبيت هنا. إلغاء التثبيت ينرسل لما يصير بس: جهاز ثاني ممكن يكون مثبّتها عنده
  const updateSessionPreference: typeof setSessionPreference = (id, change) => {
    setSessionPreference(id, change);
    const next = { ...sessionPreferences[id], ...change };
    if (sessions[id]?.schedule?.kept && !next.pinned && !next.name) server.send({ type: "keep-session", sessionId: id, keep: false });
  };
  const unkept = connected ? unkeptScheduled(Object.values(sessions), sessionPreferences).join(" ") : "";
  useEffect(() => {
    for (const id of unkept ? unkept.split(" ") : []) server.send({ type: "keep-session", sessionId: id, keep: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unkept]);
  const [projectPreferences, updateProjectPreference] = useListPreferences("seework.projectPreferences");
  const titleOf = (session: SessionInfo) => sessionPreferences[session.id]?.name ?? inferredTitle(session);
  // الأحدث نشاطاً أولاً؛ الجلسة اللي طلبنا حذفها تختفي فوراً (وترجع لو فشل الحذف)
  const list = Object.values(sessions)
    .filter((s) => !deleting[s.id])
    .sort((a, b) => b.lastActivity - a.lastActivity);
  // الجلسة المفتوحة انحذفت: شاشة الترحيب
  const active = activeId ? list.find((s) => s.id === activeId) : undefined;
  const { count: pendingTotal } = useAlerts({ sessions: list, feeds, lost, settings: alerts, titleOf, onOpenSession: setActiveId });

  // انتباه للإطار الأب (SeeWork Shell): أعداد فقط، عند تغيّر أحدها
  const working = list.some((s) => s.status === "running" && !lost[s.id]);
  useEffect(() => {
    postAttention(pendingTotal, working);
  }, [pendingTotal, working]);

  useEffect(() => {
    if (activeId) lsSet("seework.activeSession", activeId);
    else lsSet("seework.activeSession", "");
  }, [activeId]);

  // سجل الجلسة يُحمّل من الخادم لما تنفتح (وبعد كل إعادة اتصال)
  const needsHistory = connected && !!active && !loaded[active.id];
  useEffect(() => {
    if (needsHistory && activeId) loadHistory(activeId);
  }, [needsHistory, activeId, loadHistory]);

  /** إعدادات المشروع تحتاج فحص المجلد (folderInfo) */
  const openProjectSettings = (dir: string) => {
    send({ type: "inspect-folder", path: dir });
    setProjectSettingsFor({ dir });
  };

  // واجهة SeeWork: هيكل سطح المكتب فوق 760px، وهيكل الجوال تحته
  const Shell = mobile ? SeeworkMobileShell : SeeworkShell;
  // نتائج آخر 30 يوم للاختيار التلقائي: تتجدد مع التنقل بين الصفحات والمحادثات
  const autoOn = !!server.preferences?.autoEngine;
  useEffect(() => {
    if (autoOn && connected) send({ type: "get-engine-stats", days: 30 });
  }, [autoOn, connected, swPage, activeId]); // eslint-disable-line react-hooks/exhaustive-deps
  /** مجلد المشروع المعروض في صفحة المشروع */
  const [swProjectDir, setSwProjectDir] = useState(() => keptPage()?.dir ?? "");
  useEffect(() => trackPage({ page: swPage, dir: swProjectDir }), [swPage, swProjectDir]);
  useEffect(dropKeptPage, []);
  /** المختار في مربع الكتابة في صفحة المشروع؛ يبقى مع التنقل بين الصفحات */
  const [projectChoice, setProjectChoice] = useState<ProjectChoice>({});
  const openAgent = useRef<(engine: Engine | null) => void>(() => {});
  openAgent.current = (engine) => {
    openSettings("sw-set-agents");
    setAgentOpen(engine);
  };
  useEffect(() => onOpenAgentsRequest((e) => openAgent.current(e)), []);
  // الوكيل غيّر شي محفوظ في الواجهة لما طلب المستخدم (seework_app)
  const applyControl = useRef<(action: AppControlAction) => void>(() => {});
  applyControl.current = (a) => {
    const named = (name?: string, pinned?: boolean) => ({ ...(name !== undefined ? { name } : {}), ...(pinned !== undefined ? { pinned } : {}) });
    if (a.kind === "project") updateProjectPreference(projectKey(a.dir), named(a.name, a.pinned));
    else if (a.kind === "hide-project") hideProject(projectKey(a.dir), a.chats);
    else if (a.kind === "chat") updateSessionPreference(a.id, named(a.name, a.pinned));
    else if (a.kind === "theme") setTheme(a.theme);
    // الوكلاء قسم في الإعدادات
    else if (a.page === "agents") openSettings("sw-set-agents");
    else goPage(a.page);
  };
  useEffect(() => onAppControl((a) => applyControl.current(a)), []);
  // إشعار الجوال يفتح محادثته: برسالة لو التطبيق مفتوح، وبـ ?session= لو كان مقفول
  useEffect(() => {
    const open = (id: string) => {
      setActiveId(id);
      goPage("chat");
    };
    const fromUrl = takeSessionParam();
    if (fromUrl) open(fromUrl);
    return onPushOpen(open);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // في SeeWork الإعدادات صفحة: أي طلب فتحها (زر، أمر /settings، openSettings) يروح لها
  useEffect(() => bridge()?.onOpenTasks?.(() => goPage("tasks")), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onOpenTasksRequest(() => goPage("tasks")), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!settingsOpen) return;
    setSettingsOpen(false);
    goPage("settings");
  }, [settingsOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  // التهيئة الأولى (seework_8): أول تشغيل بدون جلسات، بعد ما يوصل فحص المحرّكات (عشان ما تومض قبل وصول الجلسات)
  const [onboarded, setOnboarded] = useState(() => lsGet(ONBOARDED_KEY) === "1");
  const markOnboarded = () => {
    lsSet(ONBOARDED_KEY, "1");
    setOnboarded(true);
  };
  useEffect(() => {
    if (list.length && !onboarded) markOnboarded();
  }, [list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const bot = useBotPrefs();
  /** محادثة سريعة للمساعد بآخر وكيل استُخدم، بدون ما تنتقل لها الواجهة. صلاحيتها الجزئية دائماً: هو يدير التطبيق والمستخدم يوافق */
  const startAssistant = async (text: string) => {
    const own = brainStart(savedBrain(), modelsByEngine.huom ?? []);
    const engine = own?.engine ?? quickEngine();
    if (!own && !engineReady(engine)) throw new Error(tx("لا يوجد وكيل جاهز. جهّز واحدًا من الإعدادات، في قسم الوكلاء.", "No agent is ready. Set one up in Settings, under Agents."));
    const id = await server.startWithPrompt({ ...startCommand(engine, { cwd: "", scratch: true, assistant: true, approvalMode: "partial", ...(own ? { model: own.model } : {}) }), prompt: { text } });
    if (id) updateSessionPreference(id, { name: tx("مساعد SeeWork", "SeeWork assistant") });
    return id;
  };
  const showOnboarding = !onboarded && connected && !!engines && !list.length;
  const [swTerminal, setSwTerminal] = useState(false);
  const [swTerminalBlock, setSwTerminalBlock] = useState<string | null>(null);
  useEffect(() => setSwTerminal(false), [activeId]);

  /** صفحة المهام، أو مهام مشروع واحد داخل صفحته */
  const tasksPage = (only?: string) => (
    <SwTasks
      {...(only === undefined ? {} : { only })}
      sessions={list}
      lost={lost}
      tasks={server.tasks}
      schedules={server.schedules}
      connected={connected}
      send={send}
      onOpenSession={(id) => {
        setActiveId(id);
        goPage("chat");
      }}
      readyEngines={readyEngines}
      judgeEngine={server.preferences?.judgeEngine}
      judging={server.judging}
      teamPlans={server.teamPlans}
      automations={server.automations}
      changes={changes}
      onMerge={requestMerge}
      modelFor={(e) => (ENGINES.find((x) => x.id === e)?.models ? lastModel(e) : undefined)}
      onStartTask={(task, dir, sessionEngine, opts) => {
        // جلسة المهمة بمحرّك آخر جلسة في المشروع (أو المحرّك المفضّل لو ما هو جاهز)؛ المحاولة المتوازية بالمحرّك المختار بالضبط
        const usual = opts?.attempt || readyEngines.includes(sessionEngine) ? sessionEngine : quickEngine();
        if (start.startTask(task, dir, usual, opts) && !opts?.background) goPage("chat");
      }}
    />
  );
  const linksInfo = Object.values(server.links).find((x) => projectKey(x.dir) === projectKey(swProjectDir));
  const loadTasks = useCallback((sessionId: string) => void send({ type: "get-tasks", sessionId }), [send]);

  const projectComposer = (dir: string) => {
    const draftKey = `project:${dir}`;
    const empty: ComposerDraft = { text: "", files: [], sending: false };
    return (
      <ProjectComposer
        dir={dir}
        server={server}
        start={start}
        draft={drafts[draftKey] ?? empty}
        onDraftChange={(change) => setDrafts((m) => ({ ...m, [draftKey]: change(m[draftKey] ?? empty) }))}
        choice={projectChoice}
        onChoice={setProjectChoice}
        sessions={list}
        projectPreferences={projectPreferences}
        onSelectSession={(id) => {
          setActiveId(id);
          goPage("chat");
        }}
        onPickFolder={() => goPage("projects")}
        onSettings={() => setSettingsOpen(true)}
        onUsage={() => setUsageOpen({})}
      />
    );
  };

  /** محتوى المحادثة: الأخطاء، والجلسة المفتوحة أو شاشة الترحيب */
  const chatContent = (
    <>
        {(localError || lastError) && (
        // محرّك رفض يبدأ بعد ضغطتك: السبب مفتوح لأنه رد عليها. غيره علامة بس
        <div className="app-error" key={localError ? `${localError.engine}:${localError.kind}` : lastError?.message}>
          <AlertMark open={!!localError} label={tx("توجد مشكلة: عرض السبب", "There’s a problem: show why")}>
            {localError
              ? <EngineErrorMessage kind={localError.kind} engine={localError.engine} />
              : lastError?.engineFailure
                ? <EngineErrorMessage message={lastError.message} />
                : <p>{serverText(lastError?.message)}</p>}
            {localError && (
              <button type="button" className="icon-btn small" aria-label={tx("إغلاق", "Dismiss")} onClick={start.clearLocalError}>
                <IconClose size={16} />
              </button>
            )}
          </AlertMark>
        </div>
      )}
      {active ? (
        <SessionView
          preferences={server.preferences}
          key={active.id}
          toolsSlot={mobile ? null : undefined}
          outbox={outboxCtx}
          onRestoreOutbox={(item) => {
            server.dropOutbox(item.id);
            // النص والمرفقات يرجعون للمربع (فوق أي نص مكتوب)
            const files = (item.attachments ?? []).map((a) => ({ id: crypto.randomUUID(), file: attachmentFile(a) }));
            setDrafts((current) => {
              const d = current[active.id] ?? { text: "", files: [], sending: false };
              return { ...current, [active.id]: { ...d, text: d.text ? `${item.text ?? ""}\n${d.text}` : item.text ?? "", files: [...files, ...d.files] } };
            });
          }}
          session={active}
          title={titleOf(active)}
          lost={!!lost[active.id]}
          feed={feeds[active.id] ?? []}
          send={send}
          sendPrompt={server.sendPrompt}
          queuePrompt={server.queuePrompt}
          needsKey={needsKey(active.engine, server.openCodeKey)}
          connected={connected}
          engines={engines}
          checking={checking}
          changes={changes[active.id]}
          result={result?.sessionId === active.id ? result : null}
          onClearResult={server.clearResult}
          onReviewMerge={
            result?.action === "update"
              ? (action, fingerprint) => {
                  server.clearResult();
                  send({ type: "update-workspace", sessionId: active.id, lang: isEnglish() ? "en" : "ar", review: { action, fingerprint } });
                }
              : mergeMessages.current[active.id] !== undefined
              ? (action, fingerprint) => {
                  server.clearResult();
                  send({ type: "merge-workspace", sessionId: active.id, message: mergeMessages.current[active.id]!, review: { action, fingerprint } });
                }
              : undefined
          }
          onOpenProjectSettings={active.workspace?.originalDir ? () => setProjectSettingsFor({ dir: active.workspace!.originalDir, start: "merge" }) : undefined}
          showChanges={showChanges}
          onShowChanges={setShowChanges}
          onRequestMerge={() => requestMerge(active)}
          projectPreferences={projectPreferences}
          onPickFolder={() => setPicker("session")}
          branch={active.workspace?.branch ?? (folderInfo?.git && projectKey(folderInfo.path) === projectKey(projectDir(active)) ? (folderInfo.branch === null ? "HEAD" : folderInfo.branch) : undefined)}
          onSelectSession={setActiveId}
          draft={drafts[active.id]}
          onDraftChange={(change) => setDrafts((current) => ({
            ...current,
            [active.id]: change(current[active.id] ?? { text: "", files: [], sending: false }),
          }))}
          onPickEngine={(engine, model) => {
            if (!engineReady(engine)) return;
            if (model) rememberModel(model, engine);
            send({ type: "switch-engine", sessionId: active.id, engine, model: model ?? lastModel(engine), ...startEffort(engine) });
          }}
          sessions={list}
          commands={server.commands[active.id]}
          fetchCommands={server.fetchCommands}
          onOpenUsage={() => setUsageOpen({ sessionId: active.id })}
          onOpenMemory={(draft) => setMemoryOpen({ sessionId: active.id, ...(draft ? { draft } : {}) })}
          onOpenChecks={() => setChecksOpen(active.id)}
          prFailures={server.prFailures[active.id]}
          prComments={server.prComments}
          onReviewPr={() => setPrReviewOpen(active.id)}
          onExport={() => setExportOpen(active.id)}
          onOpenReview={() => setReviewOpen(active.id)}
          onOpenPr={() => setPrOpen({ sessionId: active.id, at: Date.now() })}
          onReviewChanges={() => openChangesReview(active)}
          reviewed={reviewedTurn[active.id] !== undefined && reviewedTurn[active.id] === turnMark(feeds[active.id] ?? [])}
          tasks={server.taskScopes[active.id] ? server.tasks[server.taskScopes[active.id]!] : undefined}
          onStartTask={(task) => start.startTask(task, projectDir(active), active.engine)}
          onOpenSettings={() => setSettingsOpen(true)}
          models={modelsFor(active.engine, modelsByEngine)}
          modelsOf={(e) => modelsFor(e, modelsByEngine)}
          onSetApprovalMode={(mode) => setApprovalMode(active, mode)}
          terminal={{ open: swTerminal, onOpen: setSwTerminal }}
          hideTools
          onTerminalBlock={setSwTerminalBlock}
          seework
        />
      ) : (
        <Welcome
          sessions={list}
          engines={engines}
          checking={checking}
          connected={connected}
          onPickFolder={openFolder}
          onClone={() => setCloneOpen(true)}
          onQuickChat={() => startQuickChat()}
          onRecheck={() => send({ type: "check-engines" })}
          onOpenProject={(p) => p.sessions[0] && setActiveId(p.sessions[0].id)}
        />
      )}
    </>
  );

  return (
    <div className="app">
      <ConnectionStatus connection={server.connection} onRetryNow={server.retryNow} onRelink={server.relink} inline={!showOnboarding} slot={connSlot} />
      <RemoteIndicator />
      <PairRequestDialog send={send} />
      <PwaUpdateBar outbox={server.outbox.length} running={list.filter((s) => s.status === "running").length} />
      {showOnboarding ? (
        <SeeworkBare theme={theme} onTheme={setTheme}>
          <SwOnboarding
            engines={engines}
            initialEngine={quickEngine()}
            connected={connected}
            onStart={(source, engine) => {
              rememberEngine(engine);
              markOnboarded();
              goPage(HOME_PAGE);
              if (source === "local") openFolder();
              else if (source === "github") setCloneOpen(true);
              else {
                goPage("chat");
                startQuickChat(engine);
              }
            }}
            checking={checking}
            onRecheck={() => send({ type: "check-engines" })}
            onSettings={() => {
              markOnboarded();
              openAgents();
            }}
            onSkip={() => {
              markOnboarded();
              goPage(HOME_PAGE);
            }}
          />
        </SeeworkBare>
      ) : (
        <Shell
          page={swPage}
          onPage={goPage}
          canBack={swNav.i > 0}
          canForward={swNav.i < swNav.stack.length - 1}
          onBack={() => setSwNav((n) => ({ ...n, i: Math.max(0, n.i - 1) }))}
          onForward={() => setSwNav((n) => ({ ...n, i: Math.min(n.stack.length - 1, n.i + 1) }))}
          sessions={list}
          activeId={activeId}
          titleOf={titleOf}
          sessionPreferences={sessionPreferences}
          projectPreferences={projectPreferences}
          onSessionPreference={updateSessionPreference}
          onProjectPreference={updateProjectPreference}
          onProjectSettings={openProjectSettings}
          onSelectSession={(id) => {
            setActiveId(id);
            goPage("chat");
          }}
          onNewChat={() => startQuickChat()}
          onNewProject={openFolder}
          onNewSessionIn={(dir) => startProject(dir)}
          onOpenProject={(dir) => {
            setSwProjectDir(dir);
            goPage("project");
          }}
          onDeleteSession={requestDelete}
          onMoveSession={(s, dir, report) => server.moveSession(s.id, dir, report)}
          plans={server.usagePage?.plans}
          design={design}
          onDesign={setDesign}
          tasks={server.tasks}
          notices={[...(mobile ? [] : [...updateNotice(updateVersion, updateReady === updateVersion), ...engineNotices(server.engines?.statuses)]), ...pendingNotices(list, feeds, lost, titleOf)]}
          onOpenUpdate={() => setUpdateOpen(true)}
          update={railUpdate}
          chatTools={active && swPage === "chat" ? {
            changes: showChanges,
            onChanges: () => setShowChanges(!showChanges),
            terminal: { open: swTerminal, off: swTerminalBlock, toggle: () => setSwTerminal((v) => !v) },
          } : undefined}
          connSlot={setConnSlot}
          chatTitle={active ? titleOf(active) : undefined}
          changeCount={active && activeWorktree(active) && !lost[active.id] ? changes[active.id]?.files.length ?? 0 : undefined}
          phoneTerminal={active ? {
            open: swTerminal && swPage === "chat",
            disabled: swTerminalBlock,
            onToggle: () => {
              if (swPage !== "chat") {
                goPage("chat");
                setSwTerminal(true);
              } else setSwTerminal(!swTerminal);
            },
          } : undefined}
        >
          {swPage === "chat" ? <div className="main sw-main">{chatContent}</div>
            : swPage === "overview" ? (
              <SwOverview
                sessions={list}
                phone={mobile}
                notices={pendingNotices(list, feeds, lost, titleOf)}
                feeds={feeds}
                lost={lost}
                titleOf={titleOf}
                tasks={server.tasks}
                send={send}
                onPage={goPage}
                onOpenSession={(id) => {
                  setActiveId(id);
                  goPage("chat");
                }}
                onOpenProject={(dir) => {
                  const first = list.find((s) => projectKey(projectDir(s)) === projectKey(dir));
                  if (first) setActiveId(first.id);
                  goPage("chat");
                }}
              />
            )
            : swPage === "toolkit" ? (
              <SwToolkit
                data={server.toolkit}
                apps={server.apps}
                opened={server.toolkitFile}
                saved={server.toolkitSaved}
                projects={[...new Map(list.filter((s) => !s.workspace.scratch).map((s) => [projectKey(projectDir(s)), projectDir(s)])).values()].map((dir) => ({ dir, name: projectPreferences[projectKey(dir)]?.name ?? folderName(dir) }))}
                current={active && !active.workspace.scratch ? projectDir(active) : undefined}
                connected={connected}
                send={send}
              />
            )
            : swPage === "chats" ? (
              <SwChats
                phone={mobile}
                sessions={list}
                activeId={activeId}
                lost={lost}
                titleOf={titleOf}
                projectName={(dir) => projectPreferences[projectKey(dir)]?.name ?? folderName(dir)}
                chatPinned={(s) => !!sessionPreferences[s.id]?.pinned}
                onOpen={(id) => {
                  setActiveId(id);
                  goPage("chat");
                }}
                onNew={() => startQuickChat()}
                onPin={(s) => updateSessionPreference(s.id, { pinned: !sessionPreferences[s.id]?.pinned })}
                onRename={(s, name) => updateSessionPreference(s.id, { name })}
                onDelete={requestDelete}
              />
            )
            : swPage === "projects" ? (
              <SwProjects
                sessions={list}
                names={projectPreferences}
                tasks={server.tasks}
                onStart={(dir) => {
                  // «بدء العمل» يفتح صفحة المشروع: محادثاته وزر محادثة جديدة
                  setSwProjectDir(dir);
                  goPage("project");
                }}
                onSettings={openProjectSettings}
                onPin={(key) => updateProjectPreference(key, { pinned: !projectPreferences[key]?.pinned })}
                onAddFolder={openFolder}
                onClone={() => setCloneOpen(true)}
                {...(isRemoteMode() || mobile ? {} : { onImport: () => setImportOpen(true) })}
                {...(isRemoteMode() ? {} : { clone: { connected, send, clones: server.clones, nativeFolder, onDone: (path: string) => startProject(path, { cloned: true }) } })}
                {...(active ? { activeDir: projectDir(active) } : {})}
              />
            )
            : swPage === "project" && swProjectDir ? (
              <SwProjectPage
                phone={mobile}
                dir={swProjectDir}
                sessions={list}
                {...(projectPreferences[projectKey(swProjectDir)]?.name ? { name: projectPreferences[projectKey(swProjectDir)]!.name! } : {})}
                pinned={!!projectPreferences[projectKey(swProjectDir)]?.pinned}
                lost={lost}
                activeId={activeId}
                titleOf={titleOf}
                chatPinned={(s) => !!sessionPreferences[s.id]?.pinned}
                onOpenSession={(id) => {
                  setActiveId(id);
                  goPage("chat");
                }}
                tasks={tasksPage(swProjectDir)}
                taskCount={Object.values(server.tasks).find((t) => t && projectKey(t.dir) === projectKey(swProjectDir))?.tasks.length}
                loadTasks={loadTasks}
                {...(list.some((s) => s.workspace.git && projectKey(projectDir(s)) === projectKey(swProjectDir)) ? {
                  git: (sessionId: string) => (
                    <ProjectGit
                      key={projectKey(swProjectDir)}
                      sessionId={sessionId}
                      connected={connected}
                      chats={list.filter((s) => projectKey(projectDir(s)) === projectKey(swProjectDir))}
                      send={send}
                      onOpenChat={(id) => {
                        setActiveId(id);
                        goPage("chat");
                      }}
                    />
                  ),
                } : {})}
                arch={(sessionId) => (
                  <ArchMapView
                    key={projectKey(swProjectDir)}
                    sessionId={sessionId}
                    state={server.arch[sessionId]}
                    connected={connected}
                    send={send}
                    onAsk={(text) => setDrafts((m) => {
                      const key = `project:${swProjectDir}`;
                      const old = m[key] ?? { text: "", files: [], sending: false };
                      return { ...m, [key]: { ...old, text: `${old.text.trimEnd()}${old.text.trim() ? "\n" : ""}${text}` } };
                    })}
                  />
                )}
                safety={(sessionId) => (
                  <SafetyView
                    key={projectKey(swProjectDir)}
                    sessionId={sessionId}
                    info={Object.values(server.safety).find((x) => projectKey(x.dir) === projectKey(swProjectDir))}
                    engine={list.filter((s) => projectKey(projectDir(s)) === projectKey(swProjectDir)).sort((a, b) => b.lastActivity - a.lastActivity)[0]?.engine ?? "claude-code"}
                    connected={connected}
                    send={send}
                  />
                )}
                {...(isRemoteMode() ? {} : {
                  linkCount: linksInfo?.links.length,
                  links: (sessionId: string) => (
                    <ProjectLinks
                      key={projectKey(swProjectDir)}
                      sessionId={sessionId}
                      dir={swProjectDir}
                      info={linksInfo}
                      projects={groupProjects(list).map((p) => ({ dir: projectDir(p.sessions[0]!), name: projectPreferences[p.key]?.name ?? p.name }))}
                      connected={connected}
                      send={send}
                      onOpen={setSwProjectDir}
                    />
                  ),
                })}
                composer={projectComposer(swProjectDir)}
                onPinChat={(s) => updateSessionPreference(s.id, { pinned: !sessionPreferences[s.id]?.pinned })}
                onRenameChat={(s, name) => updateSessionPreference(s.id, { name })}
                onDeleteChat={requestDelete}
                onPin={() => {
                  const key = projectKey(swProjectDir);
                  updateProjectPreference(key, { pinned: !projectPreferences[key]?.pinned });
                }}
                onSettings={() => openProjectSettings(swProjectDir)}
                {...(isRemoteMode() ? {} : { onOpenFolder: (sessionId: string) => void send({ type: "open-folder", sessionId, project: true }) })}
              />
            )
            : swPage === "tasks" ? tasksPage()
            : swPage === "git" ? (
              <SwGit
                active={active}
                sessions={list}
                feeds={feeds}
                lost={lost}
                changes={changes}
                connected={connected}
                titleOf={titleOf}
                send={send}
                onCommit={(s, message) => {
                  // نفس «حفظ ودمج»: النتيجة تظهر في محادثة الجلسة
                  server.clearResult();
                  mergeMessages.current[s.id] = message;
                  send({ type: "merge-workspace", sessionId: s.id, message });
                  setActiveId(s.id);
                  goPage("chat");
                }}
                onReview={openChangesReview}
                onPullRequest={(s) => {
                  setActiveId(s.id);
                  setPrOpen({ sessionId: s.id, at: Date.now() });
                }}
              />
            )
            : swPage === "settings" ? (
              <SwSettings
                agents={<SwAgents
                  engines={engines}
                  checking={checking}
                  sessions={list}
                  lost={lost}
                  connected={connected}
                  modelsOf={(e) => modelsFor(e, modelsByEngine)}
                  onRecheck={() => send({ type: "check-engines" })}
                  acpAgents={server.acpAgents ?? null}
                  send={send}
                  openFor={agentOpen}
                  onOpen={setAgentOpen}
                  accountOf={(e) =>
                    e === "claude-code" ? <ClaudeSection auth={server.claudeAuth} keyTest={server.keyTest} onClearKeyTest={server.clearKeyTest} connected={connected} send={send} />
                    : e === "codex" ? <CodexSection state={server.codexAuth} connected={connected} send={send} />
                    : e === "opencode" ? <OpenCodeSection state={server.openCodeKey ?? null} connected={connected} send={send} />
                    : null}
                />}
                sessions={list}
                engines={engines}
                checking={checking}
                theme={theme}
                onTheme={setTheme}
                design={design}
                onDesign={setDesign}
                alerts={alerts}
                onAlerts={setAlerts}
                onRecheck={() => send({ type: "check-engines" })}
                auditLog={server.auditLog}
                connected={connected}
                send={send}
                trustList={server.trustList}
                acpAgents={server.acpAgents}
                providers={server.providers}
                updates={server.updates}
                preferences={server.preferences}
                readyEngines={readyEngines}
              />
            )
            : swPage === "about" ? (
              <SwAbout info={server.updates} updater={updater} running={runningChats} connected={connected} send={send} />
            )
            : swPage === "activity" ? (
              <SwActivity
                sessions={list}
                feeds={feeds}
                lost={lost}
                titleOf={titleOf}
                loadHistory={loadHistory}
                stats={server.engineStats}
                connected={connected}
                onStats={(days) => send({ type: "get-engine-stats", days })}
                onOpen={(page, id) => {
                  if (id) setActiveId(id);
                  goPage(page);
                }}
              />
            )
            : swPage === "workspace" ? (
              <SwWorkspace
                active={active}
                sessions={list}
                feeds={feeds}
                lost={lost}
                titleOf={titleOf}
                changes={active ? changes[active.id] : undefined}
                tasks={server.tasks}
                send={send}
                onOpenSession={(id) => setActiveId(id)}
                onMerge={() => active && requestMerge(active)}
                onChat={() => goPage("chat")}
                onBack={() => setSwNav((n) => ({ ...n, i: Math.max(0, n.i - 1) }))}
              />
            )
            : <SwPagePending page={swPage} />}
        </Shell>
      )}

      <StartDialogs server={server} start={start} {...(active ? { activeEngine: active.engine } : {})} {...(active && !isScratch(active) ? { activeProject: projectDir(active) } : {})} />
      <SessionDialogs server={server} dialogs={dialogs} titleOf={titleOf} setActiveId={setActiveId} />

      {usageOpen && (
        <UsagePage
          page={server.usagePage}
          engines={engines}
          session={usageOpen.sessionId ? sessions[usageOpen.sessionId] : undefined}
          sessions={list}
          lastTurn={usageOpen.sessionId ? [...(feeds[usageOpen.sessionId] ?? [])].reverse().find((item): item is Extract<FeedItem, { kind: "turn" }> => item.kind === "turn") : undefined}
          loading={!server.usagePage || !!server.usagePage.pending}
          onRefresh={() => send({ type: "get-usage-page" })}
          onClose={() => setUsageOpen(null)}
        />
      )}

      {askInstall ? (
        <InstallPrompt version={askInstall} running={runningChats} onInstall={() => void updaterBridge()?.install()} onLater={() => {
          setRemindLater(askInstall);
          setRemindLaterState(askInstall);
        }} />
      ) : news && <WhatsNew release={news} onClose={() => {
        sessionStorage.setItem(NEWS_KEY, "1");
        setNewsClosed(true);
      }} />}

      {importOpen && (
        <ImportChats connected={connected} send={send} onClose={() => setImportOpen(false)} onDone={(done) => {
          for (const d of done) updateSessionPreference(d.sessionId, { name: d.title });
        }} />
      )}

      {updateOpen && server.updates?.latest && (
        <UpdatePanel
          info={server.updates}
          engines={engines?.statuses}
          running={list.filter((s) => s.status === "running").length}
          send={send}
          onRemindLater={(version) => {
            setRemindLater(version);
            setRemindLaterState(version);
          }}
          onClose={() => setUpdateOpen(false)}
        />
      )}

      {/* تأكيد «تثبيت/تسجيل الدخول/تحديث» وطرفيته المستقلة؛ آخر شي حتى يطلع فوق الإعدادات */}
      <EngineSetupDialog send={send} statuses={engines?.statuses} />
      {bot.visible && !mobile && !isRemoteMode() && !showOnboarding && !!engines && (
        <Suspense>
          <AssistantBot
            sessions={sessions}
            feeds={feeds}
            loaded={loaded}
            connected={connected}
            waiting={pendingTotal > 0}
            send={send}
            sendPrompt={(id, text) => server.sendPrompt(id, text, [])}
            start={startAssistant}
            models={modelsByEngine.huom ?? NO_MODELS}
            loadHistory={loadHistory}
            openChat={(id) => {
              setActiveId(id);
              goPage("chat");
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
