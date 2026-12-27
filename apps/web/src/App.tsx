import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type AppControlAction, classifyEngineError, engineCaps, type PrFailure, type Preferences, ENGINES, needsTrustPrompt, taskKind, type ApprovalMode, type Attachment, type ClientCommand, type Engine, type EngineCommand, type EngineErrorKind, type Isolation, type ModelChoice, type ProjectTask, type ProjectTrustInfo, type SessionInfo } from "@seework/shared";
import { loadAlertSettings, saveAlertSettings, type AlertSettings } from "./alerts";
import { buildMenu, canCompact } from "./commands";
import { ContextCard } from "./ContextCard";
import { DragBar } from "./DragBar";
import { onPushOpen, takeSessionParam } from "./pushClient";
import { HelpDialog, UsagePage } from "./CommandDialogs";
import { MemoryDialog } from "./MemoryDialog";
import { ChecksBar, ChecksDialog, checksBlock } from "./Checks";
import { ReviewBar, ReviewDialog, reviewEngines } from "./Review";
import { ExportDialog } from "./ExportDialog";
import { NO_PR_COMMENTS, PrComments, PrReviewDialog, type PrCommentResult } from "./PrReview";
import { FullAccessDialog } from "./ApprovalModeUi";
import { startEffort } from "./agentDefaults";
import { ackFullAccess, defaultApprovalMode, needsFullAccessConfirm, sessionMode } from "./approvalMode";
import { Composer, type ComposerDraft } from "./Composer";
import { ActionLock, Feed } from "./Chat";
import { PendingApprovalBar } from "./PendingApprovalBar";
import { EXTERNAL_REL, externalHref } from "./safeUrl";
import { PwaUpdateBar } from "./PwaUpdateBar";
import { useKeyboardInset, useMobile } from "./mobile";
import { PlanCard } from "./PlanCard";
import { FolderPicker } from "./FolderPicker";
import { OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN } from "./promptAck";
import { IconBrain, IconClose, IconGlobe, IconMenu, IconMerge, IconPanel, IconPullRequest, IconTasks, IconTerminal } from "./icons";
import { TasksPanel, taskStart } from "./Tasks";
import { PrDialog } from "./PullRequest";
import { PackagesCard } from "./PackagesCard";
import { ProblemCard } from "./ProblemCard";
import { EngineAlert } from "./EngineAlert";
import { hasUnmerged, LineEndingsHint, UnmergedBar } from "./UnmergedBar";
import { ChangesReviewDialog } from "./ChangesReview";
import { checkState, turnMark } from "./delivery";
import { sameSpot, type LineNote } from "./diffModel";
import { useStickToEnd } from "./useStickToEnd";
import { QueueList } from "./Queue";
import { onOpenSettingsRequest } from "./EngineUi";
import { SettingsDialog } from "./Settings";
import { PairRequestDialog, RemoteIndicator } from "./RemoteAccess";
import { MergeReviewCard, ProjectSettingsDialog, type MergeReviewAction } from "./MergeReview";
import { TrustDialog } from "./TrustDialog";
import { CloneDialog } from "./CloneDialog";
import { Sidebar } from "./Sidebar";
import { UpdatePanel } from "./Updates";
import { notifyVersion, remindLaterVersion, setRemindLater } from "./updateModel";
import { lastModel, modelsFor, rememberModel } from "./models";
import { activeWorktree, closedCopyNote, isBusy, lsGet, lsSet, mergeBlockReason, unusableReason, workspaceOpLabel } from "./sessionUi";
import { folderName, isScratch, projectDir, projectKey } from "./sidebarModel";
import { useTheme } from "./theme";
import { hideProject, onAppControl } from "./appControl";
import { unkeptScheduled, useListPreferences, useSessionTitles, type ListPreferences } from "./titles";
import { useAlerts } from "./useAlerts";
import { parseCwdParam, postAttention } from "./embed";
import { useServer, type ChangesInfo, type EnginesInfo, type FeedItem, type TasksInfo, type WorkspaceResult } from "./useServer";
import { Welcome } from "./Welcome";
import { SeeworkMobileShell } from "./seework/MobileShell";
import { HOME_PAGE, SeeworkBare, SeeworkShell, engineNotices, pendingNotices, updateNotice, type SwPage } from "./seework/Shell";
import { ONBOARDED_KEY, SwOnboarding } from "./seework/Onboarding";
import { SwActivity } from "./seework/ActivityPage";
import { SwPagePending } from "./seework/Pages";
import { SwOverview } from "./seework/Overview";
import { SwProjects } from "./seework/Projects";
import { SwProjectPage } from "./seework/ProjectPage";
import { SwWorkspace } from "./seework/WorkspacePage";
import { SwTasks } from "./seework/TasksPage";
import { SwChats } from "./seework/ChatsPage";
import { engineSwitched, isEngineSwitch, useFreshTurn } from "./chatLayout";
import { MessageRail } from "./MessageRail";
import { SwToolkit } from "./seework/ToolkitPage";
import { SwGit } from "./seework/GitPage";
import { SwAgents } from "./seework/AgentsPage";
import { ChatUsage } from "./seework/ChatUsage";
import { SwSettings } from "./seework/SettingsPage";
import { onOpenAgentsRequest, onOpenTasksRequest, openAgents, openSettings } from "./settingsNav";
import { ClaudeSection } from "./Settings";
import { OpenCodeSection } from "./OpenCodeKey";
import { ariaShortcut, isShortcut, shortcutLabel, useShortcuts } from "./shortcuts";
import { SwChangesInspector } from "./seework/ChangesInspector";
import { SeeworkUi } from "./seework/ui";
import { hidesConnDot, useDesign } from "./seework/design";
import { ApprovalDock, InspectorSlot, QuestionDock } from "./seework/inspectorSlot";
import { ArtkUi } from "./seework/design";
import { TurnSummaryCard, latestSummary } from "./TurnSummary";
import { isPendingApproval, pendingCardKeys } from "./chatModel";
import "./seework/artk1.css";
import "./seework/artk2.css";
import "./seework/artk2-palettes.css";
import "./seework/artk4.css";
import "./seework/seework.css";
import "./seework/glass.css";
import "./seework/chat.css";
import { EngineErrorMessage } from "./EngineErrorMessage";
import { preferredEngine } from "./enginePicker";
import { pickEngine, type AutoPick } from "./pickEngine";
import { AutoEngineNote } from "./AutoEngine";
import { composerText as tx, isEnglish, serverText } from "./composerLocale";

import { BrowserPanel, useBrowserView } from "./BrowserPanel";
import { browserStore } from "./browserStore";
import { isRemoteMode } from "./deviceAuth";
import { TerminalPanel } from "./TerminalPanel";
import { EngineSetupDialog } from "./EngineSetupDialog";
import { ChangesPanel, DeleteSessionDialog, MergeDialog, RewindDialog, StartDialog, UndoDialog } from "./Workspace";
import { ConnectionStatus, OutboxBubbles, OutboxContext } from "./OutboxView";
import type { OutboxItem } from "./outbox";

const PANEL_KEY = "seework.panel";

type Send = ReturnType<typeof useServer>["send"];
type PickerMode = "new" | "session" | "dialog";

export function App() {
  const server = useServer();
  const { sessions, feeds, lost, loaded, connected, lastError, dirListing, engines, checking, folderInfo, nativeFolder, changes, confirm, result, undoConfirm, modelsByEngine, send, loadHistory, deleteSession, deleting } = server;
  const [localError, setLocalError] = useState<{ engine: Engine; kind: EngineErrorKind } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(() => lsGet("seework.activeSession"));
  const [drafts, setDrafts] = useState<Record<string, ComposerDraft>>({});
  // الجوال (<= 760px): القائمة الجانبية درج، ومربع الكتابة فوق لوحة المفاتيح
  const mobile = useMobile();
  useKeyboardInset(mobile);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null);
  const [connSlot, setConnSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!mobile) setDrawerOpen(false);
  }, [mobile]);
  /** أي اختيار من الدرج يقفله أول */
  const viaDrawer = <A extends unknown[]>(fn: (...args: A) => void) => (...args: A) => {
    setDrawerOpen(false);
    fn(...args);
  };
  const outboxCtx = useMemo(() => ({ items: server.outbox, drop: (id: string) => void server.dropOutbox(id) }), [server.outbox, server.dropOutbox]); // eslint-disable-line react-hooks/exhaustive-deps
  /** آخر مجلد استُخدم (يبدأ منه متصفح المجلدات) */
  const [cwd, setCwd] = useState(() => lsGet("seework.cwd") ?? "");
  const [picker, setPicker] = useState<PickerMode | null>(null);
  /** نافذة بدء الجلسة (بعد فحص المجلد) */
  const [starting, setStarting] = useState<{ dir: string; engine: Engine } | null>(null);
  /** أمر بدء الجلسة ينتظر قرار نافذة «الثقة بالمجلد» */
  const [trustPending, setTrustPending] = useState<{ cmd: Extract<ClientCommand, { type: "start-session" }>; info: ProjectTrustInfo } | null>(null);
  /** نموذج الجلسة الجديدة؛ الافتراضي آخر نموذج استُخدم */
  const [startModel, setStartModel] = useState(() => lastModel());
  /** جلسة نسأل المستخدم يؤكد حذفها */
  const [deleteFor, setDeleteFor] = useState<SessionInfo | null>(null);
  /** عدد الملفات غير المدموجة اللي أكّدها الخادم (هو المرجع لو اختلف عن قائمتنا) */
  const [deleteCount, setDeleteCount] = useState<number | undefined>();
  /** طلبنا تعديلات النسخة للحذف ولسا ما وصل الرد */
  const [deleteAskedAt, setDeleteAskedAt] = useState(0);
  /** «حفظ ودمج أولاً» من نافذة الحذف */
  const [mergeFor, setMergeFor] = useState<SessionInfo | null>(null);
  /** رسالة آخر «حفظ ودمج» لكل جلسة: بطاقة المراجعة تعيد الأمر بنفس الرسالة */
  const mergeMessages = useRef<Record<string, string>>({});
  /** إعدادات المشروع (المجلد الأصلي) */
  const [projectSettingsFor, setProjectSettingsFor] = useState<string | null>(null);
  /** بدء مباشر في مشروع (بلا نافذة بدء): ينتظر رد فحص المجلد ليقرر لزوم نافذة الثقة */
  /** بدء مباشر في مشروع؛ model وapprovalMode وplanMode من مربع الكتابة في صفحة المشروع (بدونها: آخر نموذج والوضع الافتراضي) */
  const [directStart, setDirectStart] = useState<{ dir: string; engine: Engine; cloned?: boolean; model?: string; approvalMode?: ApprovalMode; planMode?: boolean; withPrompt?: boolean; pick?: AutoPick } | null>(null);
  /** نافذة «استنساخ من Git…» */
  const [cloneOpen, setCloneOpen] = useState(false);
  /** نافذة الثقة لمستودع استنسخناه للتو (تطلع دائماً قبل أول جلسة) */
  const [trustCloned, setTrustCloned] = useState(false);
  /** «فتح مجلد آخر…» أرسلناها لنافذة النظام وننتظر ردها */
  const [nativePending, setNativePending] = useState(false);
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
  /** لوحة الإصدار الجديد: تنفتح بضغطة من المستخدم بس، ما تقاطع العمل */
  const [updateOpen, setUpdateOpen] = useState(false);
  /** «ذكّرني لاحقاً» لإصدار: الإشعار يختفي لين إعادة التشغيل */
  const [remindLater, setRemindLaterState] = useState(remindLaterVersion);
  const updateVersion = notifyVersion(server.updates, remindLater);
  /** صفحة الاستهلاك؛ sessionId = فُتحت بـ /usage من جلسة (صف الجلسة ومشروعها) */
  const [usageOpen, setUsageOpen] = useState<{ sessionId?: string } | null>(null);
  /** نافذة ذاكرة المشروع لجلسة؛ draft = نص من «تذكّر هذا» */
  const [memoryOpen, setMemoryOpen] = useState<{ sessionId: string; draft?: string } | null>(null);
  /** نافذة إعداد الفحوص لجلسة */
  const [checksOpen, setChecksOpen] = useState<string | null>(null);
  /** نافذة «مراجعة التغييرات» (askedAt = آخر طلب تحديث)، وملاحظات الأسطر لكل جلسة، والدور اللي انراجع */
  const [changesReview, setChangesReview] = useState<{ sessionId: string; askedAt: number } | null>(null);
  const [lineNotes, setLineNotes] = useState<Record<string, LineNote[]>>({});
  const [reviewedTurn, setReviewedTurn] = useState<Record<string, string>>({});
  /** نافذة «افتح طلب دمج»؛ at = وقت فتحها (الردود الأقدم ما تنحسب) */
  const [prOpen, setPrOpen] = useState<{ sessionId: string; at: number } | null>(null);
  /** نافذة «راجع بمحرّك ثاني» لجلسة */
  const [reviewOpen, setReviewOpen] = useState<string | null>(null);
  const [prReviewOpen, setPrReviewOpen] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState<string | null>(null);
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
  const total = Object.keys(sessions).length;
  // الجلسة المفتوحة انحذفت: شاشة الترحيب
  const active = activeId ? list.find((s) => s.id === activeId) : undefined;
  const { count: pendingTotal } = useAlerts({ sessions: list, feeds, lost, settings: alerts, titleOf, onOpenSession: setActiveId });

  // ?cwd=<مسار مطلق>: نقرأه مرة وحدة وننظف الرابط؛ يفتح نافذة البدء فقط، والبدء بيد المستخدم (والثقة بالمجلد تنطبق)
  const [cwdParam] = useState(() => {
    const dir = parseCwdParam(window.location.search);
    if (new URLSearchParams(window.location.search).has("cwd")) {
      const url = new URL(window.location.href);
      url.searchParams.delete("cwd");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    return dir;
  });
  const [cwdHandled, setCwdHandled] = useState(false);
  useEffect(() => {
    if (!cwdParam || cwdHandled || !connected || !engines) return;
    setCwdHandled(true);
    startSession(cwdParam);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // انتباه للإطار الأب (SeeWork Shell): أعداد فقط، عند تغيّر أحدها
  const working = list.some((s) => s.status === "running" && !lost[s.id]);
  useEffect(() => {
    postAttention(pendingTotal, working);
  }, [pendingTotal, working]);

  // الجلسة تنفتح تلقائياً (وتنتقل الواجهة لصفحة المحادثة) فقط لما المستخدم ينشئها بنفسه؛ التحميل والاتصال يبقون على الصفحة الحالية
  const count = useRef(0);
  const startedAt = useRef(0);
  /**
   * أول رسالة من مربع الكتابة في صفحة المشروع: تروح مع start-session نفسه (الخادم يرسلها أول ما تنشأ الجلسة ويأكّد).
   * بعد التأكيد ننتقل للمحادثة؛ الفشل أو قفل نافذة الثقة يرجع النص للمربع مع الخطأ.
   * handedOff: انبنى أمر البدء (انرسل أو ينتظر نافذة الثقة)، فالمهلة ما عادت تخصه
   */
  const firstPrompt = useRef<{ text: string; attachments: Attachment[]; fullAccess: boolean; at: number; handedOff: boolean; resolve: () => void; reject: (e: Error) => void } | null>(null);
  const dropFirstPrompt = (error: Error) => {
    const pending = firstPrompt.current;
    firstPrompt.current = null;
    pending?.reject(error);
  };
  const finishFirstPrompt = () => {
    const pending = firstPrompt.current;
    firstPrompt.current = null;
    if (!pending) return;
    pending.resolve();
    goPage("chat");
  };
  /** يرسل أمر البدء: برسالة أولى ينتظر تأكيد الخادم، وبدونها إرسال عادي */
  const dispatchStart = (cmd: Extract<ClientCommand, { type: "start-session" }>) => {
    if (!cmd.prompt) return void send(cmd);
    server.startWithPrompt({ ...cmd, prompt: cmd.prompt }).then(finishFirstPrompt, (err: unknown) => dropFirstPrompt(err instanceof Error ? err : new Error(String(err))));
  };
  useEffect(() => {
    if (total > count.current && startedAt.current && Date.now() - startedAt.current < 30_000) {
      startedAt.current = 0;
      const newest = Object.values(sessions).reduce((a, b) => (b.createdAt > a.createdAt ? b : a)).id;
      setActiveId(newest);
      const pick = startingPick.current;
      startingPick.current = null;
      if (pick) setAutoPicks((m) => ({ ...m, [newest]: pick }));
      const pending = firstPrompt.current;
      if (pending) {
        // برسالة أولى: ننتقل للمحادثة بعد تأكيد الخادم (dispatchStart). «وصول كامل» يمر بنافذة التأكيد المعتادة على الجلسة الجديدة
        const created = sessions[newest];
        if (pending.fullAccess && created) setApprovalMode(created, "full");
        // بدون رسالة أولى (محادثة جديدة من القائمة الجانبية، نافذة البدء، …): المحادثة تنفتح فوراً من أي صفحة
      } else goPage("chat");
    }
    count.current = total;
  }, [total]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeId) lsSet("seework.activeSession", activeId);
    else lsSet("seework.activeSession", "");
  }, [activeId]);

  // سجل الجلسة يُحمّل من الخادم لما تنفتح (وبعد كل إعادة اتصال)
  const needsHistory = connected && !!active && !loaded[active.id];
  useEffect(() => {
    if (needsHistory && activeId) loadHistory(activeId);
  }, [needsHistory, activeId, loadHistory]);

  /** يتحقق إن المحرّك جاهز للبدء، ويعرض رسالة واضحة لو لا */
  const engineReady = (engine: Engine): boolean => {
    // رسالة عربية واضحة بدل فشل صامت إذا ثبت أن المحرّك غير جاهز؛ الخادم يتحقق أيضاً
    const st = engines?.statuses.find((x) => x.engine === engine);
    const info = ENGINES.find((e) => e.id === engine);
    if (st?.state === "needs-api-key") {
      setLocalError({ engine, kind: "authentication_required" });
      setSettingsOpen(true);
      return false;
    }
    if (st?.state === "not-installed" || st?.state === "needs-login" || st?.state === "unsupported") {
      const kind = st.state === "not-installed" ? "missing_dependency" : st.state === "needs-login" ? "authentication_required" : "unsupported_version";
      setLocalError({ engine, kind });
      return false;
    }
    if (info?.requiresReady && st?.state !== "ready") {
      setLocalError({ engine, kind: classifyEngineError(st?.message ?? "") ?? "engine_not_ready" });
      return false;
    }
    setLocalError(null);
    return true;
  };

  /** آخر محرّك بدأ فيه المستخدم جلسة (للجلسة السريعة) */
  const LAST_ENGINE_KEY = "seework.engine";
  const rememberEngine = (engine: Engine) => lsSet(LAST_ENGINE_KEY, engine);
  const quickEngine = () => preferredEngine(engines, lsGet(LAST_ENGINE_KEY));
  const readyEngines = (engines?.statuses ?? []).filter((x) => x.state === "ready").map((x) => x.engine);
  /** «اختر المحرّك تلقائياً» (مطفّي من البداية): اختيار من نتائج المحرّكات في نوع هذي المهمة؛ null = مطفّي */
  const autoPick = (text: string | null, usual: Engine = quickEngine()): AutoPick | null =>
    server.preferences?.autoEngine ? pickEngine(server.monthStats, text ? taskKind(text) : null, readyEngines, usual) : null;
  /** سبب الاختيار التلقائي للجلسة اللي تبدأ الحين، وبعدها لكل جلسة بدأت به (ينعرض تحت مربع الكتابة) */
  const startingPick = useRef<AutoPick | null>(null);
  const [autoPicks, setAutoPicks] = useState<Record<string, AutoPick>>({});

  /** محادثة سريعة: تبدأ فوراً بلا مشروع ولا نافذة بدء (الخادم ينشئ لها مجلداً مؤقتاً) */
  const startQuickChat = (chosen?: Engine) => {
    const pick = chosen ? null : autoPick(null);
    const engine = chosen ?? pick?.engine ?? quickEngine();
    if (!engineReady(engine)) return;
    const withModel = !!ENGINES.find((e) => e.id === engine)?.models;
    // المحرّك المعتاد هو اللي يختاره المستخدم، مو الاختيار التلقائي
    if (!pick) rememberEngine(engine);
    startingPick.current = pick;
    startedAt.current = Date.now();
    send({ type: "start-session", cwd: "", scratch: true, engine, approvalMode: defaultApprovalMode(engine), ...startEffort(engine), ...(withModel ? { model: lastModel(engine) } : {}) });
  };

  const startSession = (dir: string, engine: Engine = quickEngine()) => {
    const d = dir.trim();
    if (!d) return;
    if (!engineReady(engine)) return;
    setCwd(d);
    lsSet("seework.cwd", d);
    // نافذة جديدة تبدأ بآخر نموذج استُخدم (تغيير المحرّك داخلها يحافظ على اختيارها)
    // ونفس النافذة بمحرّك ثاني تبدأ بآخر نموذج لذاك المحرّك (اسم نموذج Claude ما يصلح لـ OpenCode)
    if (!starting || starting.engine !== engine) setStartModel(lastModel(engine));
    // نفحص المجلد أولاً (git؟ تعديلات غير محفوظة؟) ونعرض نافذة البدء
    setStarting({ dir: d, engine });
    send({ type: "inspect-folder", path: d });
  };

  /** جلسة جديدة في مشروع تبدأ فوراً وتنفتح: آخر محرّك شغّال ونموذجه الأخير، والعزل يقرره الخادم. نفحص المجلد أولاً فقط عشان نافذة «الثقة بالمجلد» */
  const startProject = (dir: string, opts: { cloned?: boolean; engine?: Engine; model?: string; approvalMode?: ApprovalMode; planMode?: boolean; withPrompt?: boolean; pick?: AutoPick } = {}): boolean => {
    const d = dir.trim();
    if (!d) return false;
    const pick = opts.pick ?? (opts.engine ? null : autoPick(null));
    const engine = opts.engine ?? pick?.engine ?? quickEngine();
    if (!engineReady(engine)) return false;
    setCwd(d);
    lsSet("seework.cwd", d);
    setDirectStart({
      dir: d,
      engine,
      ...(opts.cloned ? { cloned: true } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.approvalMode ? { approvalMode: opts.approvalMode } : {}),
      ...(opts.planMode ? { planMode: true } : {}),
      ...(opts.withPrompt ? { withPrompt: true } : {}),
      ...(pick ? { pick } : {}),
    });
    send({ type: "inspect-folder", path: d });
    return true;
  };
  useEffect(() => {
    if (!directStart || !folderInfo) return;
    const engine = directStart.engine;
    const withModel = !!ENGINES.find((e) => e.id === engine)?.models;
    const model = directStart.model ?? lastModel(engine);
    const cmd: Extract<ClientCommand, { type: "start-session" }> = {
      type: "start-session",
      cwd: directStart.dir,
      engine,
      ...(withModel ? { model } : {}),
      approvalMode: directStart.approvalMode ?? defaultApprovalMode(engine),
      ...startEffort(engine),
      ...(directStart.planMode ? { planMode: true } : {}),
    };
    // الرسالة الأولى (صفحة المشروع) تروح مع الأمر نفسه
    const pending = directStart.withPrompt ? firstPrompt.current : null;
    if (pending) {
      pending.handedOff = true;
      cmd.prompt = { text: pending.text, ...(pending.attachments.length ? { attachments: pending.attachments } : {}) };
    }
    setDirectStart(null);
    if (!directStart.pick) rememberEngine(engine);
    startingPick.current = directStart.pick ?? null;
    if (withModel && directStart.model) rememberModel(directStart.model, engine);
    // نافذة الثقة حسب قدرة المحرّك (محرّك بدون قرار ثقة ما تطلع له)
    const trustKind = engineCaps(engine).trust;
    const trust = trustKind === "project" ? folderInfo.openCodeTrust : trustKind === "claude" ? folderInfo.trust : undefined;
    // مستودع مستنسخ للتو غير موثوق: نافذة الثقة قبل أول جلسة حتى لو ما فيه إعدادات للمحرّك، وما نوثقه تلقائياً أبداً
    const fresh = !!directStart.cloned && !!trust && trust.decision === null;
    setTrustCloned(fresh);
    if (trust && (fresh || needsTrustPrompt(trust))) return setTrustPending({ cmd, info: trust });
    startedAt.current = Date.now();
    dispatchStart(cmd);
  }, [folderInfo]); // eslint-disable-line react-hooks/exhaustive-deps

  /** إعدادات المشروع تحتاج فحص المجلد (folderInfo) */
  const openProjectSettings = (dir: string) => {
    send({ type: "inspect-folder", path: dir });
    setProjectSettingsFor(dir);
  };

  /** «فتح مجلد آخر…»: نافذة Windows الأصلية (من آخر مجلد استُخدم)؛ لو ما اشتغلت (غير ويندوز أو فشل) نفتح متصفح المجلدات الداخلي */
  const openFolder = () => {
    if (nativePending) return;
    if (!connected || !send({ type: "pick-folder-native", ...(cwd ? { initial: cwd } : {}) })) return setPicker("new");
    setNativePending(true);
  };
  useEffect(() => {
    if (!connected) setNativePending(false);
  }, [connected]);
  useEffect(() => {
    if (!nativePending || !nativeFolder) return;
    setNativePending(false);
    if (nativeFolder.path) startProject(nativeFolder.path);
    else if (nativeFolder.error) setPicker("new");
  }, [nativeFolder]); // eslint-disable-line react-hooks/exhaustive-deps

  /** المراجعة الكاملة: تُحسب للدور الحالي، والتغييرات تنجاب من جديد */
  const openChangesReview = (s: SessionInfo) => {
    setReviewedTurn((m) => ({ ...m, [s.id]: turnMark(feeds[s.id] ?? []) }));
    setChangesReview({ sessionId: s.id, askedAt: Date.now() });
    send({ type: "get-changes", sessionId: s.id });
  };
  // النافذة مفتوحة وخلص دور: نجيب التغييرات الجديدة بدل ما يراجع المستخدم نسخة قديمة
  const reviewingTurn = changesReview ? turnMark(feeds[changesReview.sessionId] ?? []) : null;
  useEffect(() => {
    const id = changesReview?.sessionId;
    if (id && sessions[id] && reviewingTurn !== reviewedTurn[id]) openChangesReview(sessions[id]);
  }, [reviewingTurn]); // eslint-disable-line react-hooks/exhaustive-deps

  /** «حفظ ودمج» من قائمة الجلسة: نفتح الجلسة (النتيجة تظهر فيها) ونجيب التعديلات للنافذة */
  const requestMerge = (s: SessionInfo) => {
    setActiveId(s.id);
    send({ type: "get-changes", sessionId: s.id });
    setMergeFor(s);
  };

  // الخادم يطلب تأكيداً: فيه ملفات ما اندمجت بتنحذف مع الجلسة (العدد عنده هو المرجع)
  useEffect(() => {
    if (!confirm) return;
    server.clearConfirm();
    const s = sessions[confirm.sessionId];
    if (!s) return;
    setDeleteCount(confirm.files);
    setDeleteFor(s);
  }, [confirm]); // eslint-disable-line react-hooks/exhaustive-deps

  /** «حذف» من قائمة الجلسة في القائمة الجانبية = حذف الجلسة، بعد نافذة تأكيد */
  const requestDelete = (s: SessionInfo) => {
    setDeleteCount(undefined);
    setDeleteFor(s);
    // النسخة المستقلة: نجيب التعديلات اللي ما اندمجت عشان نعرضها قبل الحذف
    if (activeWorktree(s) && !lost[s.id]) {
      setDeleteAskedAt(Date.now());
      send({ type: "get-changes", sessionId: s.id });
    }
  };
  const deleteChanges = deleteFor ? changes[deleteFor.id] : undefined;
  const deleteLoading = deleteAskedAt > (deleteChanges?.at ?? 0);

  // واجهة SeeWork (تصميم Stitch): هيكل سطح المكتب فوق 760px، وهيكل الجوال (MobileShell) تحته. هيكل v2 القديم تحت (ينحذف في الجزء الثاني)
  const seework = true;
  const Shell = mobile ? SeeworkMobileShell : SeeworkShell;
  /** صفحات SeeWork مع سجل تنقل (السابق والتالي في الشريط العلوي) */
  const [swNav, setSwNav] = useState<{ stack: SwPage[]; i: number }>({ stack: ["chat"], i: 0 });
  const swPage = swNav.stack[swNav.i] ?? "chat";
  // نتائج آخر 30 يوم للاختيار التلقائي: تتجدد مع التنقل بين الصفحات والمحادثات
  const autoOn = !!server.preferences?.autoEngine;
  useEffect(() => {
    if (autoOn && connected) send({ type: "get-engine-stats", days: 30 });
  }, [autoOn, connected, swPage, activeId]); // eslint-disable-line react-hooks/exhaustive-deps
  /** مجلد المشروع المعروض في صفحة المشروع */
  const [swProjectDir, setSwProjectDir] = useState("");
  /** مربع الكتابة في صفحة المشروع (قبل ما توجد جلسة): المحرّك والنموذج ووضع الموافقات والتخطيط للمحادثة اللي تبدأ منه */
  const [projEngine, setProjEngine] = useState<Engine | null>(null);
  const [projModel, setProjModel] = useState<string | null>(null);
  const [projMode, setProjMode] = useState<ApprovalMode | null>(null);
  const [projPlan, setProjPlan] = useState(false);
  const goPage = (page: SwPage) => {
    // الاستهلاك نافذة فوق الصفحة الحالية، والإعدادات صفحة
    if (page === "usage") return setUsageOpen({});
    setSwNav((n) => (n.stack[n.i] === page ? n : { stack: [...n.stack.slice(0, n.i + 1), page], i: n.i + 1 }));
  };
  const openAgent = useRef<(engine: Engine | null) => void>(() => {});
  openAgent.current = (engine) => {
    goPage("agents");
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
  useEffect(() => onOpenTasksRequest(() => goPage("tasks")), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!settingsOpen || !seework) return;
    setSettingsOpen(false);
    goPage("settings");
  }, [settingsOpen, seework]); // eslint-disable-line react-hooks/exhaustive-deps
  // التهيئة الأولى (seework_8): أول تشغيل بدون جلسات، بعد ما يوصل فحص المحرّكات (عشان ما تومض قبل وصول الجلسات)
  const [onboarded, setOnboarded] = useState(() => lsGet(ONBOARDED_KEY) === "1");
  const markOnboarded = () => {
    lsSet(ONBOARDED_KEY, "1");
    setOnboarded(true);
  };
  useEffect(() => {
    if (list.length && !onboarded) markOnboarded();
  }, [list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const showOnboarding = seework && !onboarded && connected && !!engines && !list.length;
  const [swTerminal, setSwTerminal] = useState(false);
  const [swTerminalBlock, setSwTerminalBlock] = useState<string | null>(null);
  const swBrowser = useBrowserView(activeId ?? undefined).open;
  useEffect(() => setSwTerminal(false), [activeId]);

  /** «وصول كامل» ينتظر التأكيد (مرة لكل جلسة) */
  const [fullFor, setFullFor] = useState<SessionInfo | null>(null);
  /** تغيير وضع الموافقات: من حبة مربع الكتابة أو قائمة ⋯ للجلسة */
  const setApprovalMode = (s: SessionInfo, mode: ApprovalMode) => {
    if (needsFullAccessConfirm(s.id, mode)) return setFullFor(s);
    send({ type: "set-approval-mode", sessionId: s.id, mode });
  };

  /**
   * مربع الكتابة الفعلي (نفس مربع المحادثة) في صفحة المشروع: أول رسالة تبدأ محادثة جديدة في المشروع بالمحرّك والنموذج والأوضاع
   * المختارة فيه، وتنرسل لها مع مرفقاتها. ينحل بعد ما تنرسل؛ الرفض يبقي النص في المربع مع رسالة الخطأ
   */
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
      changes={changes}
      onMerge={requestMerge}
      modelFor={(e) => (ENGINES.find((x) => x.id === e)?.models ? lastModel(e) : undefined)}
      onStartTask={(task, dir, sessionEngine, opts) => {
        // جلسة المهمة بمحرّك آخر جلسة في المشروع (أو المحرّك المفضّل لو ما هو جاهز)، وتنفتح تلقائياً؛
        // المحاولة المتوازية بالمحرّك اللي اختاره المستخدم بالضبط، والخلفية ما تفتح المحادثة (تبقى في اللوحة)
        const usual = opts?.attempt || readyEngines.includes(sessionEngine) ? sessionEngine : quickEngine();
        const pick = opts?.attempt ? null : autoPick(`${task.title}\n${task.detail ?? ""}`, usual);
        const engine = pick?.engine ?? usual;
        if (!engineReady(engine)) return;
        if (!opts?.background) startingPick.current = pick;
        const withModel = !!ENGINES.find((e) => e.id === engine)?.models;
        if (!opts?.background) startedAt.current = Date.now();
        send({ type: "start-session", cwd: dir, engine, approvalMode: defaultApprovalMode(engine), ...startEffort(engine), task: taskStart(task, !!opts?.attempt), ...(withModel ? { model: lastModel(engine) } : {}) });
        if (!opts?.background) goPage("chat");
      }}
    />
  );
  const loadTasks = useCallback((sessionId: string) => void send({ type: "get-tasks", sessionId }), [send]);

  const projectComposer = (dir: string) => {
    const draftKey = `project:${dir}`;
    const draft = drafts[draftKey] ?? { text: "", files: [], sending: false };
    const auto = projEngine ? null : autoPick(draft.text);
    const engine = projEngine ?? auto?.engine ?? quickEngine();
    const withModel = !!ENGINES.find((e) => e.id === engine)?.models;
    const model = projModel ?? lastModel(engine);
    const mode = projMode ?? defaultApprovalMode(engine);
    const plan = engineCaps(engine).planMode ? projPlan : undefined;
    const notStarted = () => new Error(tx("ما بدأت المحادثة. حاول مرة ثانية", "The chat didn't start. Try again"));
    return (
      <>
      <Composer
        busy={false}
        offline={!connected}
        cwd={dir}
        engine={engine}
        draft={draft}
        onDraftChange={(change) => setDrafts((m) => ({ ...m, [draftKey]: change(m[draftKey] ?? { text: "", files: [], sending: false }) }))}
        onSend={(text, attachments) => new Promise<void>((resolve, reject) => {
          if (firstPrompt.current) return reject(notStarted());
          const at = Date.now();
          firstPrompt.current = { text, attachments, fullAccess: mode === "full", at, handedOff: false, resolve, reject };
          const started = startProject(dir, {
            engine,
            ...(withModel ? { model } : {}),
            ...(mode !== "full" ? { approvalMode: mode } : {}),
            ...(plan ? { planMode: true } : {}),
            withPrompt: true,
            ...(auto ? { pick: auto } : {}),
          });
          if (!started) return dropFirstPrompt(notStarted());
          // فحص المجلد ما رجع (قبل ما ينبني أمر البدء)؛ بعده التأكيد له مهلته، ونافذة الثقة تنتظر المستخدم
          setTimeout(() => {
            if (firstPrompt.current?.at === at && !firstPrompt.current.handedOff) dropFirstPrompt(notStarted());
          }, 60_000);
        })}
        onStop={() => {}}
        onPickFolder={() => goPage("projects")}
        sessions={list}
        projectPreferences={projectPreferences}
        onSelectSession={(id) => {
          setActiveId(id);
          goPage("chat");
        }}
        onPickEngine={(e) => {
          if (!engineReady(e)) return;
          setProjEngine(e);
          setProjModel(null);
        }}
        engines={engines}
        {...(withModel ? { model } : {})}
        models={modelsFor(engine, modelsByEngine)}
        onPickModel={(m) => {
          setProjModel(m);
          // النموذج لمحرّك محدد: نثبّت المحرّك معه بدل ما يتغيّر مع الكتابة
          if (auto) setProjEngine(engine);
        }}
        loadCommands={() => Promise.resolve([])}
        onSeeWorkCommand={(name) => {
          // بدون جلسة: الإعدادات والاستهلاك بس (باقي الأوامر تخص جلسة)
          if (name === "settings") setSettingsOpen(true);
          else if (name === "usage") setUsageOpen({});
        }}
        approvalMode={mode}
        {...(plan !== undefined ? { planMode: plan, onTogglePlan: () => setProjPlan((v) => !v) } : {})}
        onPickApprovalMode={setProjMode}
      />
      {server.preferences?.autoEngine && (
        <AutoEngineNote pick={auto} onAuto={() => {
          setProjEngine(null);
          setProjModel(null);
        }} />
      )}
      </>
    );
  };

  /** محتوى المحادثة: الأخطاء، والجلسة المفتوحة أو شاشة الترحيب (مشترك بين الهيكل القديم وSeeWork) */
  const chatContent = (
    <>
        {(localError || lastError) && (
        <div className="app-error" role="alert">
          {localError
            ? <EngineErrorMessage kind={localError.kind} engine={localError.engine} />
            : lastError?.engineFailure
              ? <EngineErrorMessage message={lastError.message} />
              : <span>{serverText(lastError?.message)}</span>}
          {localError && (
            <button type="button" className="icon-btn small" aria-label={tx("إغلاق", "Dismiss")} onClick={() => setLocalError(null)}>
              <IconClose size={16} />
            </button>
          )}
        </div>
      )}
      {active ? (
        <SessionView
          preferences={server.preferences}
          key={active.id}
          toolsSlot={mobile ? toolsSlot : undefined}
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
          onOpenProjectSettings={active.workspace?.originalDir ? () => setProjectSettingsFor(active.workspace!.originalDir) : undefined}
          showChanges={showChanges}
          onShowChanges={setShowChanges}
          onRequestMerge={() => requestMerge(active)}
          projectPreferences={projectPreferences}
          onPickFolder={() => setPicker("session")}
          branch={active.workspace?.branch ?? (folderInfo?.git && projectKey(folderInfo.path) === projectKey(projectDir(active)) ? (folderInfo.branch === null ? "HEAD" : folderInfo.branch) : undefined)}
          onSelectSession={setActiveId}
          draft={drafts[active.id]}
          autoPick={autoPicks[active.id]}
          onDraftChange={(change) => setDrafts((current) => ({
            ...current,
            [active.id]: change(current[active.id] ?? { text: "", files: [], sending: false }),
          }))}
          onPickEngine={(engine) => {
            if (engineReady(engine)) send({ type: "switch-engine", sessionId: active.id, engine, model: lastModel(engine), ...startEffort(engine) });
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
          onStartTask={(task) => {
            // جلسة المهمة بنفس محرّك الجلسة الحالية وآخر نموذج له، والعزل يقرره الخادم؛ تنفتح تلقائياً
            const pick = autoPick(`${task.title}\n${task.detail ?? ""}`, active.engine);
            const engine = pick?.engine ?? active.engine;
            if (!engineReady(engine)) return;
            const withModel = !!ENGINES.find((e) => e.id === engine)?.models;
            startingPick.current = pick;
            startedAt.current = Date.now();
            send({ type: "start-session", cwd: projectDir(active), engine, approvalMode: defaultApprovalMode(engine), ...startEffort(engine), task: taskStart(task), ...(withModel ? { model: lastModel(engine) } : {}) });
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          models={modelsFor(active.engine, modelsByEngine)}
          modelsOf={(e) => modelsFor(e, modelsByEngine)}
          onSetApprovalMode={(mode) => setApprovalMode(active, mode)}
          {...(seework ? { terminal: { open: swTerminal, onOpen: setSwTerminal }, hideTools: true, onTerminalBlock: setSwTerminalBlock, seework: true } : {})}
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
      <ConnectionStatus connection={server.connection} onRetryNow={server.retryNow} onRelink={server.relink} inline={(mobile || hidesConnDot(design)) && !showOnboarding} slot={connSlot} />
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
      ) : seework ? (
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
          onProjectSettings={(dir) => {
            send({ type: "inspect-folder", path: dir });
            setProjectSettingsFor(dir);
          }}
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
          theme={theme}
          onTheme={setTheme}
          design={design}
          onDesign={setDesign}
          tasks={server.tasks}
          notices={[...(mobile ? [] : [...updateNotice(updateVersion), ...engineNotices(server.engines?.statuses)]), ...pendingNotices(list, feeds, lost, titleOf)]}
          onOpenUpdate={() => setUpdateOpen(true)}
          chatTools={active && swPage === "chat" ? {
            changes: showChanges,
            onChanges: () => setShowChanges(!showChanges),
            terminal: swTerminal,
            onTerminal: () => setSwTerminal(!swTerminal),
            terminalDisabled: swTerminalBlock,
            browser: swBrowser,
            ...(isRemoteMode() ? {} : { onBrowser: () => browserStore.toggle(active.id) }),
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
                composer={projectComposer(swProjectDir)}
                onPinChat={(s) => updateSessionPreference(s.id, { pinned: !sessionPreferences[s.id]?.pinned })}
                onRenameChat={(s, name) => updateSessionPreference(s.id, { name })}
                onDeleteChat={requestDelete}
                onPin={() => {
                  const key = projectKey(swProjectDir);
                  updateProjectPreference(key, { pinned: !projectPreferences[key]?.pinned });
                }}
                onSettings={() => openProjectSettings(swProjectDir)}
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
            : swPage === "agents" ? (
              <SwAgents
                engines={engines}
                checking={checking}
                sessions={list}
                lost={lost}
                connected={connected}
                modelsOf={(e) => modelsFor(e, modelsByEngine)}
                onRecheck={() => send({ type: "check-engines" })}
                onAddAgent={() => openSettings("set-acp")}
                openFor={agentOpen}
                onOpen={setAgentOpen}
                accountOf={(e) =>
                  e === "claude-code" ? <ClaudeSection auth={server.claudeAuth} keyTest={server.keyTest} onClearKeyTest={server.clearKeyTest} connected={connected} send={send} />
                  : e === "opencode" ? <OpenCodeSection state={server.openCodeKey ?? null} connected={connected} send={send} />
                  : null}
              />
            )
            : swPage === "settings" ? (
              <SwSettings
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
                updates={server.updates}
                preferences={server.preferences}
                readyEngines={readyEngines}
                onOpenUpdate={() => setUpdateOpen(true)}
              />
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
      ) : (
        // الجوال: الهيكل القديم (v2) بألوان SeeWork، القائمة درج والأدوات في الشريط العلوي
        <>
          {drawerOpen && <div className="drawer-backdrop" aria-hidden="true" onClick={() => setDrawerOpen(false)} />}
          <Sidebar
            drawer={{ open: drawerOpen, onClose: () => setDrawerOpen(false) }}
            sessions={list}
            activeId={activeId}
            lost={lost}
            connected={connected}
            titleOf={titleOf}
            onSelect={viaDrawer(setActiveId)}
            onNewSession={viaDrawer(startProject)}
            onQuickChat={viaDrawer(() => startQuickChat())}
            onPickFolder={viaDrawer(openFolder)}
            onClone={viaDrawer(() => setCloneOpen(true))}
            onDeleteSession={requestDelete}
            sessionPreferences={sessionPreferences}
            projectPreferences={projectPreferences}
            onSessionPreference={updateSessionPreference}
            onProjectPreference={updateProjectPreference}
            onOpenSettings={viaDrawer(() => setSettingsOpen(true))}
            updateVersion={updateVersion}
            onOpenUpdate={viaDrawer(() => setUpdateOpen(true))}
            onOpenUsage={viaDrawer(() => setUsageOpen({}))}
          />

          <main className="main">
            <header className="m-topbar">
              <button type="button" className="icon-btn" aria-label={tx("القائمة", "Menu")} aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}>
                <IconMenu size={20} />
              </button>
              <strong className="m-title"><bdi>{active ? titleOf(active) : "SeeWork"}</bdi></strong>
              <div className="m-tools" ref={setToolsSlot} />
            </header>
            {chatContent}
          </main>
        </>
      )}

      {starting && (
        <StartDialog
          focusStart={!!cwdParam && starting.dir === cwdParam}
          dir={starting.dir}
          engine={starting.engine}
          info={folderInfo}
          git={engines?.git}
          engines={engines}
          onClose={() => setStarting(null)}
          onPickFolder={() => setPicker("dialog")}
          onPickEngine={(engine) => startSession(starting.dir, engine)}
          model={startModel}
          models={modelsFor(starting.engine, modelsByEngine)}
          onPickModel={setStartModel}
          onSaveCopy={(copyFiles) => send({ type: "set-project-config", path: starting.dir, copyFiles })}
          onStart={(isolation: Isolation, copyFiles) => {
            const withModel = !!ENGINES.find((e) => e.id === starting.engine)?.models;
            if (withModel) rememberModel(startModel, starting.engine);
            rememberEngine(starting.engine);
            const cmd: Extract<ClientCommand, { type: "start-session" }> = { type: "start-session", cwd: starting.dir, engine: starting.engine, isolation, approvalMode: defaultApprovalMode(starting.engine), ...startEffort(starting.engine), ...(copyFiles?.length ? { copyFiles } : {}), ...(withModel ? { model: startModel } : {}) };
            setStarting(null);
            // نافذة الثقة حسب قدرة المحرّك: claude = إعدادات Claude مع MCP، project = إعدادات المشروع (OpenCode)
            const trustKind = engineCaps(starting.engine).trust;
            const trust = trustKind === "project" ? folderInfo?.openCodeTrust : trustKind === "claude" ? folderInfo?.trust : undefined;
            if (trust && needsTrustPrompt(trust)) return setTrustPending({ cmd, info: trust });
            startedAt.current = Date.now();
            send(cmd);
          }}
        />
      )}

      {cloneOpen && (
        <CloneDialog
          connected={connected}
          send={send}
          clones={server.clones}
          nativeFolder={nativeFolder}
          onClose={() => setCloneOpen(false)}
          onDone={(path) => {
            setCloneOpen(false);
            startProject(path, { cloned: true });
          }}
        />
      )}

      {trustPending && (
        <TrustDialog
          info={trustPending.info}
          cloned={trustCloned}
          onClose={() => {
            setTrustPending(null);
            setTrustCloned(false);
            dropFirstPrompt(new Error(""));
          }}
          onDecide={(decision, mcp, hooks) => {
            startedAt.current = Date.now();
            dispatchStart({ ...trustPending.cmd, trust: { decision, root: trustPending.info.root, ...(decision === "trusted" && engineCaps(trustPending.info.engine ?? "claude-code").trust === "claude" ? { mcp, ...(hooks ? { hooks } : {}) } : {}) } });
            setTrustPending(null);
            setTrustCloned(false);
          }}
        />
      )}

      {fullFor && sessions[fullFor.id] && (
        <FullAccessDialog
          direct={sessions[fullFor.id].workspace?.mode !== "worktree"}
          folder={sessions[fullFor.id].workspace?.originalDir ?? sessions[fullFor.id].cwd}
          onClose={() => setFullFor(null)}
          onConfirm={() => {
            ackFullAccess(fullFor.id);
            send({ type: "set-approval-mode", sessionId: fullFor.id, mode: "full" });
            setFullFor(null);
          }}
        />
      )}

      {undoConfirm && (
        <UndoDialog
          confirm={undoConfirm}
          onClose={server.clearUndoConfirm}
          onConfirm={() => {
            // الخادم يتأكد مرة ثانية: لو تغيّر ملف جديد بعد هذا التأكيد يرجّع تأكيداً جديداً بدل ما يتراجع
            send({ type: "undo-shell", sessionId: undoConfirm.sessionId, id: undoConfirm.id, acknowledged: undoConfirm.changed });
            server.clearUndoConfirm();
          }}
        />
      )}

      {server.rewindConfirm && (
        <RewindDialog
          confirm={server.rewindConfirm}
          onClose={server.clearRewindConfirm}
          onConfirm={() => {
            const c = server.rewindConfirm!;
            // الخادم يحسب الملفات من جديد: لو تغيّر ملف ما هو في القائمة يرجّع تأكيداً جديداً بدل ما يرجّع
            send({ type: "rewind-files", sessionId: c.sessionId, checkpoint: c.checkpoint, files: c.files });
            server.clearRewindConfirm();
          }}
        />
      )}

      {deleteFor && sessions[deleteFor.id] && (
        <DeleteSessionDialog
          session={sessions[deleteFor.id]}
          title={titleOf(sessions[deleteFor.id])}
          files={deleteChanges?.error ? undefined : deleteChanges?.files}
          loading={deleteLoading}
          count={deleteCount}
          onClose={() => setDeleteFor(null)}
          onDelete={(confirmFiles) => {
            deleteSession(deleteFor.id, confirmFiles);
            setDeleteFor(null);
          }}
          onMerge={() => {
            // النتيجة تظهر في الجلسة نفسها، فنفتحها
            setActiveId(deleteFor.id);
            setMergeFor(deleteFor);
            setDeleteFor(null);
          }}
        />
      )}

      {mergeFor && sessions[mergeFor.id] && activeWorktree(sessions[mergeFor.id]) && (
        <MergeDialog
          session={sessions[mergeFor.id]}
          changes={changes[mergeFor.id]}
          onClose={() => setMergeFor(null)}
          onMerge={(message) => {
            server.clearResult();
            mergeMessages.current[mergeFor.id] = message;
            send({ type: "merge-workspace", sessionId: mergeFor.id, message });
            setMergeFor(null);
          }}
        />
      )}

      {projectSettingsFor && <ProjectSettingsDialog dir={projectSettingsFor} info={folderInfo} connected={connected} send={send} onClose={() => setProjectSettingsFor(null)} />}

      {reviewOpen && sessions[reviewOpen] && (
        <ReviewDialog
          sessionId={reviewOpen}
          engines={reviewEngines(sessions[reviewOpen]!.engine, engines?.statuses)}
          worktree={activeWorktree(sessions[reviewOpen]!)}
          send={send}
          onClose={() => setReviewOpen(null)}
        />
      )}

      {exportOpen && sessions[exportOpen] && <ExportDialog sessionId={exportOpen} load={server.fetchReport} onClose={() => setExportOpen(null)} />}

      {prReviewOpen && sessions[prReviewOpen] && (
        <PrReviewDialog
          sessionId={prReviewOpen}
          engines={reviewEngines(null, engines?.statuses)}
          blocked={!connected ? tx("ننتظر الاتصال.", "Waiting for the connection.") : isBusy(sessions[prReviewOpen]!.status) ? tx("انتظر نهاية الدور.", "Wait for the turn to end.") : null}
          send={send}
          onClose={() => setPrReviewOpen(null)}
        />
      )}

      {changesReview && sessions[changesReview.sessionId] && (() => {
        const s = sessions[changesReview.sessionId]!;
        const queued = isBusy(s.status) || !!s.workspaceOp || !!s.switchingEngine || !!s.queue?.length;
        return (
          <ChangesReviewDialog
            session={s}
            changes={changes[s.id]}
            loading={changesReview.askedAt > (changes[s.id]?.at ?? 0)}
            notes={lineNotes[s.id] ?? NO_NOTES}
            onNotes={(notes) => setLineNotes((m) => ({ ...m, [s.id]: notes }))}
            queued={queued}
            sendBlock={!connected ? tx(OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN) : lost[s.id] ? tx("الجلسة منقطعة.", "The session is disconnected.") : unusableReason(s) ?? (s.workspaceOp === "deleting" ? workspaceOpLabel(s) : null)}
            onSend={(text) => {
              if (queued) return send({ type: "queue-add", sessionId: s.id, text, ...(s.model ? { model: s.model } : {}) }) !== false;
              // ما تأكد الاستلام: الملاحظات ترجع بدل ما تضيع
              const kept = lineNotes[s.id] ?? NO_NOTES;
              server.sendPrompt(s.id, text, []).catch(() => setLineNotes((m) => ({ ...m, [s.id]: [...kept, ...(m[s.id] ?? NO_NOTES).filter((n) => !kept.some((k) => sameSpot(k, n)))] })));
              return true;
            }}
            onRefresh={() => openChangesReview(s)}
            onClose={() => setChangesReview(null)}
          />
        );
      })()}

      {prOpen && sessions[prOpen.sessionId] && (
        <PrDialog
          key={prOpen.at}
          sessionId={prOpen.sessionId}
          openedAt={prOpen.at}
          draft={server.prDrafts[prOpen.sessionId]}
          result={server.prResults[prOpen.sessionId]}
          blocked={mergeBlockReason(sessions[prOpen.sessionId]!, connected)}
          send={send}
          onClose={() => setPrOpen(null)}
        />
      )}
      {checksOpen && sessions[checksOpen] && (
        <ChecksDialog sessionId={checksOpen} config={server.checksConfig[checksOpen]} connected={connected} runBlock={checksBlock(sessions[checksOpen]!)} send={send} onClose={() => setChecksOpen(null)} />
      )}

      {memoryOpen && sessions[memoryOpen.sessionId] && (
        <MemoryDialog
          key={memoryOpen.sessionId + (memoryOpen.draft ?? "")}
          sessionId={memoryOpen.sessionId}
          scratch={!!sessions[memoryOpen.sessionId]!.workspace?.scratch}
          memory={server.memoryScopes[memoryOpen.sessionId] ? server.memory[server.memoryScopes[memoryOpen.sessionId]!] : undefined}
          connected={connected}
          draft={memoryOpen.draft}
          send={send}
          onClose={() => setMemoryOpen(null)}
        />
      )}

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

      {settingsOpen && !seework && (
        <SettingsDialog
          sessions={list}
          engines={engines}
          checking={checking}
          theme={theme}
          onTheme={setTheme}
          alerts={alerts}
          onAlerts={setAlerts}
          onRecheck={() => send({ type: "check-engines" })}
          claudeAuth={server.claudeAuth}
          keyTest={server.keyTest}
          onClearKeyTest={server.clearKeyTest}
          connected={connected}
          send={send}
          trustList={server.trustList}
          acpAgents={server.acpAgents}
          updates={server.updates}
          preferences={server.preferences}
          readyEngines={readyEngines}
          onOpenUpdate={() => setUpdateOpen(true)}
          onClose={() => setSettingsOpen(false)}
        />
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

      <FolderPicker
        open={picker !== null}
        initialPath={picker === "session" && active && !isScratch(active) ? projectDir(active) : picker === "dialog" && starting ? starting.dir : cwd}
        listing={dirListing}
        requestList={(path) => send({ type: "list-dir", path })}
        chooseLabel={picker === "session" ? tx("فتح جلسة في هذا المجلد", "Open a session in this folder") : tx("اختيار هذا المجلد", "Choose this folder")}
        onClose={() => setPicker(null)}
        onChoose={(path) => {
          if (picker === "session") startSession(path, active?.engine);
          else if (picker === "dialog" && starting) {
            // الاختيار يعبّي حقل المجلد فقط ويفحصه؛ البدء بيد المستخدم (زر «بدء الجلسة»)
            const d = path.trim();
            setCwd(d);
            lsSet("seework.cwd", d);
            setStarting({ ...starting, dir: d });
            send({ type: "inspect-folder", path: d });
          }
          else startProject(path);
          setPicker(null);
        }}
      />

      {/* تأكيد «تثبيت/تسجيل الدخول/تحديث» وطرفيته المستقلة؛ آخر شي حتى يطلع فوق الإعدادات */}
      <EngineSetupDialog send={send} statuses={engines?.statuses} />
    </div>
  );
}

const NO_NOTES: LineNote[] = [];

/** مرفق من الصندوق يرجع ملف في المربع */
function attachmentFile(a: Attachment): File {
  const bin = atob(a.dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], a.name, { type: a.mime });
}

/** المفتاح يتغيّر من الكمبيوتر بس، فما نعرض الصف على الجوال المربوط */
const needsKey = (engine: string, key: { saved: boolean } | null) => !!engineCaps(engine).subscriptionKey && key?.saved === false && !isRemoteMode();

export function SessionView(props: {
  /** الجوال: مكان أدوات الجلسة في الشريط العلوي (createPortal)؛ بدون قيمة = فوق المحادثة كما هي */
  toolsSlot?: HTMLElement | null;
  /** صندوق الصادر (رسائل وقرارات تنتظر الاتصال أو التأكيد) */
  outbox?: { items: readonly OutboxItem[]; drop: (id: string) => void };
  onRestoreOutbox?: (item: OutboxItem) => void;
  session: SessionInfo;
  title: string;
  lost?: boolean;
  feed: FeedItem[];
  send: Send;
  /** رسالة المستخدم: ينحل بعد تأكيد الخادم */
  /** الضغط التلقائي للسياق مفعّل */
  preferences?: Preferences | null | undefined;
  sendPrompt: (sessionId: string, text: string, attachments: Attachment[]) => Promise<void>;
  /** رسالة بمرفقاتها تنتظر دورها */
  queuePrompt?: (sessionId: string, text: string, attachments: Attachment[]) => Promise<void>;
  needsKey?: boolean;
  /** الاتصال بالخادم مفتوح؛ غير كذا الإرسال والموافقات معطّلة */
  connected: boolean;
  engines: EnginesInfo | null;
  checking: boolean;
  changes?: ChangesInfo;
  result?: WorkspaceResult | null;
  onClearResult?: () => void;
  /** رد بطاقة مراجعة الدمج (undefined = ما نعرف رسالة الدمج، فالبطاقة تنعرض بدون أزرار الدمج) */
  onReviewMerge?: (action: MergeReviewAction, fingerprint: string) => void;
  /** يفتح إعدادات المشروع (فيها فحص ما قبل الدمج) */
  onOpenProjectSettings?: () => void;
  /** لوحة التغييرات (الحالة عند الأب لأن زر إظهارها في قائمة الجلسة) */
  showChanges: boolean;
  onShowChanges: (v: boolean) => void;
  onRequestMerge?: () => void;
  projectPreferences?: ListPreferences;
  onPickFolder: () => void;
  branch?: string;
  onSelectSession: (id: string) => void;
  draft?: ComposerDraft;
  /** المحرّك اختاره SeeWork لهذي الجلسة: نعرض السبب لين ثاني رسالة أو تغيير المحرّك */
  autoPick?: AutoPick | undefined;
  onDraftChange?: (change: (draft: ComposerDraft) => ComposerDraft) => void;
  onPickEngine: (e: Engine) => void;
  /** كل الجلسات (نافذة /usage تجمع منها المشروع) */
  sessions: SessionInfo[];
  /** أوامر المحرّك وسكلزه لهذي الجلسة (undefined = ما انجابت) */
  commands?: EngineCommand[];
  fetchCommands: (sessionId: string) => Promise<EngineCommand[]>;
  /** صفحة الاستهلاك (/usage) */
  onOpenUsage?: () => void;
  /** نافذة ذاكرة المشروع (draft = نص جاهز للإضافة من «تذكّر هذا») */
  onOpenMemory?: (draft?: string) => void;
  /** نافذة إعداد فحوص المشروع */
  onOpenChecks?: () => void;
  prFailures?: PrFailure[];
  prComments?: Record<string, PrCommentResult>;
  onReviewPr?: () => void;
  onExport?: () => void;
  /** نافذة «راجع بمحرّك ثاني» */
  onOpenReview?: () => void;
  /** نافذة «افتح طلب دمج (PR)» */
  onOpenPr?: () => void;
  /** نافذة «مراجعة التغييرات» الكاملة */
  onReviewChanges?: () => void;
  /** تغييرات آخر دور انفتحت مراجعتها */
  reviewed?: boolean;
  /** لوحة مهام مشروع الجلسة (undefined = ما انجابت) */
  tasks?: TasksInfo;
  onStartTask?: (task: ProjectTask) => void;
  onOpenSettings: () => void;
  models: ModelChoice[];
  /** نماذج أي محرّك: «نفّذها بـ…» في بطاقة الخطة */
  modelsOf?: (e: Engine) => ModelChoice[];
  onSetApprovalMode?: (mode: ApprovalMode) => void;
  /** واجهة SeeWork: الطرفية يتحكم فيها الشريط العلوي، وأدوات المحادثة هناك بدل فوق المحادثة */
  terminal?: { open: boolean; onOpen: (open: boolean) => void };
  hideTools?: boolean;
  /** واجهة SeeWork: المحادثة ترسم markup التصميم */
  seework?: boolean;
  /** يبلّغ الأب سبب تعطّل الطرفية (null = متاحة) */
  onTerminalBlock?: (reason: string | null) => void;
}) {
  const { session, feed, send } = props;
  const ws = session.workspace;
  const endRef = useRef<HTMLDivElement>(null);
  const busy = isBusy(session.status);
  const switchingEngine = !!session.switchingEngine;
  const unusable = unusableReason(session);
  const closedCopy = closedCopyNote(session);
  // الدمج أو الحذف شغّال: الكتابة والموافقات مقفلة حتى يرجع الخادم بالنتيجة
  const workspaceOp = workspaceOpLabel(session);
  const offline = !props.connected;
  // وكلاء ACP: المستويات من الوكيل نفسه بعد تشغيله، فالاختيار يظهر بس لو أعلن عنها
  const supportsEffort = engineCaps(session.engine).effort === "static" || !!session.effortOptions?.length;
  // الانقطاع ما يقفل الموافقات والإجابات: القرار ينحفظ في صندوق الصادر وينرسل لما يرجع الاتصال
  const lock = workspaceOp;
  const worktree = activeWorktree(session) && !props.lost;
  const mergeBlock = mergeBlockReason(session, props.connected) ?? (switchingEngine ? tx("جاري تبديل المحرّك…", "Switching engine…") : null);
  const { showChanges, onShowChanges: setShowChanges } = props;
  // ARTK1: صندوق «تعديلات الوكيل» داخل لوحة البيئة يسار المحادثة بدل ما يطفو فوقها
  const inspectorSlot = useContext(InspectorSlot);
  // ARTK1: الطلب المعلّق فوق مربع الكتابة، واحد واحد (ApprovalFrame يرسم فيه أول طلب)
  const artk = useContext(ArtkUi) && !!props.seework;
  /** ملخص الدور في لوحة «البيئة»، لما تكون مفتوحة */
  const panelSummary = useMemo(() => (inspectorSlot ? latestSummary(feed) : null), [inspectorSlot, feed]);
  const [approvalDockEl, setApprovalDockEl] = useState<HTMLDivElement | null>(null);
  const [questionDockEl, setQuestionDockEl] = useState<HTMLDivElement | null>(null);
  const onCompact = props.feed.length && canCompact(session.engine, props.commands) ? () => props.sendPrompt(session.id, "/compact", []) : undefined;
  const questionKey = feed.find((it) => it.kind === "question" && it.state === "pending")?.key;
  const questionDock = useMemo(() => (props.seework && questionDockEl && questionKey ? { slot: questionDockEl, key: questionKey } : null), [props.seework, questionDockEl, questionKey]);
  /** لوحة مهام المشروع (للمشاريع، مو للمحادثات السريعة) */
  const [showTasks, setShowTasks] = useState(false);
  const canTasks = !ws?.scratch && !!props.onStartTask;
  useEffect(() => {
    if (showTasks && canTasks && props.connected) send({ type: "get-tasks", sessionId: session.id });
  }, [showTasks, props.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const sessionsById = Object.fromEntries(props.sessions.map((s) => [s.id, s]));
  // عنوان الجلسة يظهر في عنوان تبويب المتصفح فقط
  useEffect(() => {
    document.title = `${props.title} · SeeWork`;
    return () => {
      document.title = "SeeWork";
    };
  }, [props.title]);
  /** لوحة الطرفية (Ctrl+`)؛ فتح طرفية جديدة معطّل للجلسة المنقطعة أو المنتهية أو بدون اتصال */
  const [ownTerminal, setOwnTerminal] = useState(false);
  const showTerminal = props.terminal ? props.terminal.open : ownTerminal;
  const showBrowser = useBrowserView(session.id).open;
  const terminalRef = useRef(showTerminal);
  terminalRef.current = showTerminal;
  const setShowTerminal = (v: boolean | ((open: boolean) => boolean)) => {
    const next = typeof v === "function" ? v(terminalRef.current) : v;
    terminalRef.current = next;
    if (props.terminal) props.terminal.onOpen(next);
    else setOwnTerminal(next);
  };
  const terminalBlock = props.lost ? tx("الجلسة منقطعة؛ ما تنفتح لها طرفية.", "The session is disconnected; no terminal can open for it.") : unusable ?? closedCopy ?? workspaceOp ?? (session.planMode ? tx("الطرفية معطّلة أثناء التخطيط.", "The terminal is disabled while planning.") : offline ? tx(OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN) : null);
  const terminalUnavailable = !!props.lost || !!unusable || !!closedCopy || !!session.planMode;
  const reportTerminalBlock = props.onTerminalBlock;
  useEffect(() => {
    reportTerminalBlock?.(terminalUnavailable ? terminalBlock ?? "" : null);
  }, [terminalUnavailable, terminalBlock, reportTerminalBlock]);
  useEffect(() => {
    // التقاط (capture) قبل الطرفية نفسها، فالاختصار يشتغل والتركيز داخلها
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut(e, "terminal")) return;
      e.preventDefault();
      e.stopPropagation();
      setShowTerminal((v) => (v ? false : !terminalUnavailable));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [terminalUnavailable]);
  /** نافذة /help (و/usage صفحة على مستوى التطبيق) */
  const [showHelp, setShowHelp] = useState(false);
  const engineLabel = ENGINES.find((e) => e.id === session.engine)?.label ?? session.engine;
  /** أقسام لوحة «البيئة» تطلع لما يجي وقتها */
  const switched = useMemo(() => engineSwitched(feed), [feed]);
  const edited = showChanges && worktree && !!(props.changes?.files.length || props.changes?.error);
  /** أوامر SeeWork اللي ينفّذها الأب (غير /model اللي في مربع الكتابة) */
  const seeworkCommand = (name: "clear" | "usage" | "memory" | "checks" | "pr" | "export" | "settings" | "help") => {
    if (name === "checks") return props.onOpenChecks?.();
    if (name === "pr") return props.onReviewPr?.();
    if (name === "export") return props.onExport?.();
    if (name === "clear") return void send({ type: "clear-session", sessionId: session.id });
    if (name === "memory") return props.onOpenMemory?.();
    if (name === "settings") return props.onOpenSettings();
    if (name === "usage") return props.onOpenUsage?.();
    // /help: القائمة الكاملة، ونحدّث أوامر المحرّك لو ما انجابت
    void props.fetchCommands(session.id).catch(() => {});
    setShowHelp(true);
  };
  /** طلبنا تغييرات ولسا ما وصل الرد */
  const [askedAt, setAskedAt] = useState(0);
  const loadingChanges = askedAt > (props.changes?.at ?? 0);
  const requestChanges = () => {
    setAskedAt(Date.now());
    send({ type: "get-changes", sessionId: session.id });
  };
  const turns = feed.filter((f) => f.kind === "turn" || f.kind === "shell").length;

  // رسالة المستخدم نفسه تنزّله لآخر المحادثة دائماً؛ غيرها بس لو كان عند آخرها
  const { away, toEnd, follow } = useStickToEnd(endRef);
  // بمفتاحها مو بآخر عنصر: الدور السريع يوصل أول خطوة مع الرسالة نفسها
  const lastMine = useMemo(() => [...feed].reverse().find((f) => f.kind === "user")?.key, [feed]);
  const spacerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const railItems = useMemo(() => feed.flatMap((f) => (f.kind === "user" ? [{ key: f.key, text: f.text, steered: !!f.steered }] : [])), [feed]);
  const ownTurns = railItems.filter((m) => !m.steered);
  useFreshTurn(spacerRef, { count: ownTurns.length, key: ownTurns.at(-1)?.key });
  /** رسالة أقدم من المعروض: Feed يعرضها وينزل لها */
  const [reveal, setReveal] = useState<{ key: string } | null>(null);
  const jumpTo = (key: string) => {
    const el = viewRef.current?.querySelector(`[data-user-msg="${CSS.escape(key)}"]`);
    if (el) el.scrollIntoView({ block: "start", behavior: "smooth" });
    else setReveal({ key });
  };
  useEffect(() => follow(true), [feed.length, follow]);
  useEffect(() => toEnd(true), [lastMine, toEnd]);
  // رسالة انضافت للانتظار تنعرض آخر المحادثة
  const waiting = session.queue?.length ?? 0;
  const hadWaiting = useRef(waiting);
  useEffect(() => {
    if (waiting > hadWaiting.current) toEnd(true);
    hadWaiting.current = waiting;
  }, [waiting, toEnd]);
  const growing = useCallback(() => follow(false), [follow]);
  // سطر «يفكّر» وتذييل الدور يطلعون ويختفون مع الحالة، بدون عنصر جديد في المحادثة
  useEffect(() => follow(false), [session.status, session.turnStartedAt, session.networkWait, session.quietSince, session.pendingPlan?.id, follow]);

  // اللوحة مفتوحة: نحدّثها بعد كل دور أو أمر غيّر ملفات، وبعد الدمج أو التحديث (بداية النسخة تغيّرت)
  useEffect(() => {
    if (showChanges && worktree) requestChanges();
  }, [showChanges, turns, ws?.baseCommit, ws?.mergedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // أدوات الجلسة (الطرفية، الذاكرة، المهام…): على الجوال تنعرض في الشريط العلوي بدل ما تغطي المحادثة
  const chatTools = (
    <div className="chat-tools">
      <button
        type="button"
        className={`icon-btn ${showTerminal ? "on" : ""}`}
        aria-label={tx("الطرفية", "Terminal")}
        aria-expanded={showTerminal}
        aria-keyshortcuts={ariaShortcut("terminal")}
        disabled={terminalUnavailable && !showTerminal}
        title={terminalUnavailable ? terminalBlock ?? undefined : `${showTerminal ? tx("إخفاء الطرفية", "Hide terminal") : tx("الطرفية", "Terminal")} (${shortcutLabel("terminal")})`}
        onClick={() => setShowTerminal(!showTerminal)}
      >
        <IconTerminal size={18} />
      </button>
      {!isRemoteMode() && (
        <button type="button" className={`icon-btn ${showBrowser ? "on" : ""}`} aria-label={tx("المتصفح", "Browser")} aria-pressed={showBrowser} title={tx("المتصفح", "Browser")} onClick={() => browserStore.toggle(session.id)}>
          <IconGlobe size={18} />
        </button>
      )}
      {props.onOpenMemory && (
        <button type="button" className="icon-btn" aria-label={ws?.scratch ? tx("ذاكرة المحادثة", "Chat memory") : tx("ذاكرة المشروع", "Project memory")} title={ws?.scratch ? tx("ذاكرة المحادثة (/memory)", "Chat memory (/memory)") : tx("ذاكرة المشروع (/memory)", "Project memory (/memory)")} onClick={() => props.onOpenMemory?.()}>
          <IconBrain size={18} />
        </button>
      )}
      {canTasks && (
        <button type="button" className={`icon-btn ${showTasks ? "on" : ""}`} aria-label={tx("مهام المشروع", "Project tasks")} aria-pressed={showTasks} title={tx("مهام المشروع", "Project tasks")} onClick={() => setShowTasks(!showTasks)}>
          <IconTasks size={18} />
        </button>
      )}
      {worktree && (
        <>
          <button type="button" className={`icon-btn ${showChanges ? "on" : ""}`} aria-label={tx("لوحة التغييرات", "Changes panel")} aria-pressed={showChanges} title={tx("لوحة التغييرات", "Changes panel")} onClick={() => setShowChanges(!showChanges)}>
            <IconPanel size={18} />
          </button>
          {props.onRequestMerge && <button type="button" className="icon-btn" aria-label={tx("حفظ ودمج", "Save and merge")} title={mergeBlock ?? tx("حفظ ودمج", "Save and merge")} disabled={!!mergeBlock} onClick={props.onRequestMerge}>
            <IconMerge size={18} />
          </button>}
          {props.onOpenPr && <button type="button" className="icon-btn" aria-label={tx("افتح طلب دمج (PR)", "Open a pull request")} title={mergeBlock ?? tx("افتح طلب دمج (PR) بأداة gh", "Open a pull request with gh")} disabled={!!mergeBlock} onClick={props.onOpenPr}>
            <IconPullRequest size={18} />
          </button>}
          {ws?.pr && externalHref(ws.pr.url) && <a className="icon-btn pr-link" href={externalHref(ws.pr.url)} target="_blank" rel={EXTERNAL_REL} aria-label={tx("عرض طلب الدمج", "View pull request")} title={ws.pr.url}>
            PR
          </a>}
        </>
      )}
    </div>
  );

  /** المراجعة والفحوص: في لوحة «البيئة»، وتحت آخر دور لو التصميم ما فيه لوحة (الجوال) */
  const turnTools = !ws?.scratch && !props.lost && !unusable && !closedCopy && props.onOpenChecks ? (
    <span className="turn-tools">
      {props.onOpenReview && (
        <ReviewBar
          running={session.delegation}
          disabled={busy ? tx("انتظر نهاية الدور.", "Wait for the turn to end.") : null}
          onOpen={props.onOpenReview}
          onCancel={() => send({ type: "cancel-delegation", sessionId: session.id })}
        />
      )}
      {/* بدون لوحة: الشريط فوق مربع الكتابة فيه الفحص وإعداده، فما نكرره */}
      {(artk || !(worktree && hasUnmerged(session))) && (
        <ChecksBar
          running={session.checks}
          busy={busy || !!session.planMode}
          onRun={() => send({ type: "run-checks", sessionId: session.id })}
          onStop={() => send({ type: "stop-checks", sessionId: session.id })}
          onSettings={props.onOpenChecks}
        />
      )}
    </span>
  ) : undefined;

  return (
    <>
      {session.unsaved && (
        <p className="notice-bar" role="alert">
          {tx("تنبيه: الجلسة ما تنحفظ على القرص حالياً، فبتضيع لو أُعيد تشغيل الخادم. التفاصيل في السجل (pnpm logs).", "Warning: the session isn't being saved to disk right now, so it will be lost if the server restarts. Details are in the log (pnpm logs).")}
        </p>
      )}
      {unusable && (
        <p className="notice-bar" role="alert">
          {unusable}
        </p>
      )}
      {closedCopy && (
        <p className="notice-bar" role="status">
          {closedCopy}
        </p>
      )}
      {lock && (
        <p className="notice-bar" role="status">
          {lock}
        </p>
      )}
      {props.result?.review ? (
        <MergeReviewCard
          message={props.result.message}
          review={props.result.review}
          disabled={props.onReviewMerge ? mergeBlock : tx("افتح «حفظ ودمج» مرة ثانية للمتابعة.", "Open “Save and merge” again to continue.")}
          onAction={(action, fingerprint) => props.onReviewMerge?.(action, fingerprint)}
          onCancel={() => props.onClearResult?.()}
          onOpenSettings={props.onOpenProjectSettings}
        />
      ) : props.result && !(props.result.ok && props.result.conflict) && ( // حل التعارض ماشي: شريط الجلسة يعرض حالته
        <div className={`ws-result ${props.result.ok ? "ok" : "bad"}`} role="status">
          <div className="ws-result-body">
            <span>{serverText(props.result.message)}</span>
            {props.result.lineEndings && <LineEndingsHint info={props.result.lineEndings} total={props.result.files?.length ?? 0} />}
          </div>
          {props.result.action === "merge" && !!props.result.conflict?.length && (
            <button
              type="button"
              className="btn small primary ws-result-action"
              data-solve-conflict=""
              disabled={!!mergeBlock}
              title={mergeBlock ?? tx("يجيب آخر الفرع الأصلي لنسخة الجلسة، والوكيل يحل التعارض فيها. مشروعك ما يتغيّر.", "Brings the latest original branch into the session copy, and the agent resolves the conflicts there. Your project doesn't change.")}
              onClick={() => {
                props.onClearResult?.();
                send({ type: "update-workspace", sessionId: session.id, lang: isEnglish() ? "en" : "ar" });
              }}
            >
              {tx("حلّ التعارض بالوكيل", "Resolve with the agent")}
            </button>
          )}
          <button type="button" className="icon-btn small" aria-label={tx("إغلاق", "Close")} onClick={props.onClearResult}>
            <IconClose size={16} />
          </button>
        </div>
      )}

      {showHelp && <HelpDialog items={buildMenu(session.planMode ? [] : props.commands ?? [])} engineLabel={engineLabel} loading={!session.planMode && !props.commands} onClose={() => setShowHelp(false)} />}

      <SeeworkUi.Provider value={!!props.seework}>
      <ApprovalDock.Provider value={artk && approvalDockEl ? { slot: approvalDockEl, keys: pendingCardKeys(feed, isPendingApproval) } : null}>
      <QuestionDock.Provider value={questionDock}>
      <div className={props.seework ? "work sw-work" : "work"}>
        <section aria-label={tx("المحادثة", "Chat")} className={props.seework ? "chat sw-chat" : "chat"}>
          {props.seework && <ChatUsage session={session} />}
          {props.hideTools ? null : props.toolsSlot ? createPortal(chatTools, props.toolsSlot) : chatTools}
          <div className="chat-scroll" ref={viewRef}>
            {props.seework && <MessageRail items={railItems} view={viewRef} onJump={jumpTo} />}
            {inspectorSlot && createPortal(
              <>
                <ContextCard session={session} preferences={props.preferences} onCompact={onCompact} disabled={busy || offline || !!props.lost || !!workspaceOp || !!unusable || !!session.planMode} />
                {turns > 0 && turnTools && <ActionLock.Provider value={lock}>{turnTools}</ActionLock.Provider>}
                {panelSummary && <TurnSummaryCard docked summary={panelSummary.summary} cwd={session.cwd} {...(panelSummary.earlier ? { note: tx("من دور سابق", "from an earlier turn") } : {})} />}
                {panelSummary && edited && <DragBar name="env-summary" axis="y" of="previous" min={64} rest={150} label={tx("اسحب لتغيير الارتفاع، وضغطتين ترجّعه", "Drag to change the height, double-click to reset")} />}
                {/* التغييرات تطلع لما يعدّل الوكيل ملفات أو يتبدّل المحرّك */}
                {(edited || switched) && <SwChangesInspector docked session={session} changes={edited ? props.changes : undefined} loading={loadingChanges} note={switched ? tx(`تم التبديل إلى ${engineLabel}`, `Switched to ${engineLabel}`) : undefined} onClose={() => setShowChanges(false)} onOpenFull={props.onReviewChanges} />}
              </>,
              inspectorSlot,
            )}
            {props.seework && showChanges && worktree && !inspectorSlot && (
              <SwChangesInspector session={session} changes={props.changes} loading={loadingChanges} onClose={() => setShowChanges(false)} onReview={props.onOpenReview} onOpenFull={props.onReviewChanges} />)}
            <div className="chat-col">
              {(props.seework ? feed.every(isEngineSwitch) : feed.length === 0) && (
                <div className="session-empty">
                  <strong>{tx("ما الذي تود إنجازه اليوم؟", "What would you like to get done today?")}</strong>
                  <span>{tx("اكتب فكرتك، ولنبدأ العمل عليها معًا.", "Write your idea, and let's start working on it together.")}</span>
                </div>
              )}
              <ActionLock.Provider value={lock}><PrComments.Provider value={props.prComments ?? NO_PR_COMMENTS}>
              <OutboxContext.Provider value={props.outbox ?? null}>
                <Feed feed={feed} sessionId={session.id} cwd={session.cwd} engine={session.engine} worktree={worktree} running={session.status === "running"} turnStartedAt={session.turnStartedAt} networkWait={session.networkWait} networkRetryAt={session.networkRetryAt} quietSince={session.quietSince} canRetry={!props.lost && !unusable && (session.status === "idle" || session.status === "error")} delegation={session.delegation} onGrow={growing} reveal={reveal} summaryInPanel={artk} send={send} onRemember={props.onOpenMemory}
                  lastTurnExtra={artk ? undefined : turnTools}
                />
                {props.onRestoreOutbox && <OutboxBubbles sessionId={session.id} onRestore={props.onRestoreOutbox} />}
              </OutboxContext.Provider>
              </PrComments.Provider></ActionLock.Provider>
              {session.pendingPlan && <PlanCard key={session.pendingPlan.id} plan={session.pendingPlan} sessionId={session.id} disabled={busy || !!lock || offline || !!props.lost || !!unusable || !!session.delegation} send={send}
                delegateEngines={reviewEngines(session.engine, props.engines?.statuses)}
                engine={session.engine} model={session.model} modelsOf={props.modelsOf}
                onSplit={canTasks ? () => {
                  send({ type: "plan-to-tasks", sessionId: session.id, planId: session.pendingPlan!.id });
                  setShowTasks(true);
                } : undefined} />}
              {session.queue?.length ? (
                <QueueList
                  sessionId={session.id}
                  queue={session.queue}
                  paused={session.queuePaused}
                  model={session.model}
                  models={props.models}
                  modelSupported={!!ENGINES.find((e) => e.id === session.engine)?.models}
                  disabled={props.lost ? tx("الجلسة منقطعة.", "The session is disconnected.") : offline ? tx(OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN) : null}
                  waitingFor={workspaceOp ?? (session.install?.running ? tx("بعد تثبيت الحزم", "After packages are installed") : null) ?? (switchingEngine ? tx("جاري تبديل المحرّك…", "Switching engine…") : null)}
                  send={send}
                />
              ) : null}
              <div aria-hidden="true">
                <div ref={spacerRef} />
                <div ref={endRef} />
              </div>
            </div>
          </div>

          <footer className="composer">
            {away && (
              <div className="chat-to-end-slot">
                <button type="button" className="chat-to-end" aria-label={tx("آخر المحادثة", "Latest messages")} title={tx("آخر المحادثة", "Latest messages")} onClick={() => toEnd(true)}>
                  <svg width="26" height="12" viewBox="0 0 26 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m2 2 11 8 11-8" /></svg>
                </button>
              </div>
            )}
            {artk ? <div ref={setApprovalDockEl} className="artk-approval-dock empty:hidden" /> : <PendingApprovalBar key={session.id} feed={feed} cwd={session.cwd} lock={lock} onApprove={(id) => send({ type: "approve", sessionId: session.id, id })} />}
            <UnmergedBar key={`unmerged-${session.id}`} session={session} send={send} mergeBlock={mergeBlock} onMerge={props.onRequestMerge} onOpenPr={worktree ? props.onOpenPr : undefined} onReview={worktree ? props.onReviewChanges : undefined} reviewed={props.reviewed} checks={checkState(feed, session.lastChecks)} prFailures={props.prFailures} onOpenChecks={worktree ? props.onOpenChecks : undefined} setupInPanel={artk} disabled={props.lost ? tx("الجلسة منقطعة.", "The session is disconnected.") : offline ? tx(OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN) : null} />
            <PackagesCard key={`packages-${session.id}`} session={session} send={send} disabled={props.lost ? tx("الجلسة منقطعة.", "The session is disconnected.") : offline ? tx(OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN) : workspaceOp ?? unusable ?? null} />
            <EngineAlert status={props.engines?.statuses.find((s) => s.engine === session.engine)} />
            <ProblemCard session={session} send={send} disabled={props.lost ? tx("الجلسة منقطعة.", "The session is disconnected.") : offline ? tx(OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN) : workspaceOp ?? unusable ?? null} />
            {props.seework && <div ref={setQuestionDockEl} className="q-dock-slot empty:hidden" />}
            <Composer
              busy={busy}
              working={session.status === "running" && !offline && !props.lost}
              // الدمج وتبديل المحرّك يوقفون الإرسال مؤقتاً بس: الرسائل تنضاف للانتظار. الحذف ينهي الجلسة فيقفل المربع
              disabled={props.lost || !!unusable || session.workspaceOp === "deleting"}
              queueMode={busy || !!workspaceOp || switchingEngine || !!session.queue?.length}
              held={!!workspaceOp || switchingEngine}
              onQueue={(text) => send({ type: "queue-add", sessionId: session.id, text, ...(session.model ? { model: session.model } : {}) })}
              disabledHint={switchingEngine ? tx("جاري تبديل المحرّك…", "Switching engine…") : unusable ?? workspaceOp ?? undefined}
              offline={offline}
              cwd={ws?.originalDir ?? session.cwd}
              branch={props.branch ?? ws?.branch}
              scratch={!!ws?.scratch}
              engine={session.engine}
              onSend={(text, attachments) => props.sendPrompt(session.id, text, attachments)}
              onQueueFiles={props.queuePrompt ? (text, attachments) => props.queuePrompt!(session.id, text, attachments) : undefined}
              needsKey={props.needsKey}
              onStop={() => send({ type: "interrupt", sessionId: session.id })}
              onPickFolder={props.onPickFolder}
              sessions={props.sessions}
              projectPreferences={props.projectPreferences}
              onSelectSession={props.onSelectSession}
              draft={props.draft}
              onDraftChange={props.onDraftChange}
              onPickEngine={props.onPickEngine}
              engines={props.engines}
              model={session.model}
              models={props.models}
              onLoadModels={engineCaps(session.engine).preloadModels ? () => send({ type: "get-models", sessionId: session.id }) : undefined}
              onPickModel={(model) => send({ type: "set-model", sessionId: session.id, model })}
              effort={session.effort}
              effortOptions={session.effortOptions}
              onLoadEffort={supportsEffort ? () => send({ type: "get-effort-options", sessionId: session.id }) : undefined}
              onPickEffort={supportsEffort ? (effort) => send({ type: "set-effort", sessionId: session.id, effort }) : undefined}
              commands={props.commands}
              loadCommands={() => props.fetchCommands(session.id)}
              onSeeWorkCommand={seeworkCommand}
              approvalMode={sessionMode(session)}
              planMode={engineCaps(session.engine).planMode ? !!session.planMode : undefined}
              onTogglePlan={session.pendingPlan ? undefined : () => send({ type: "set-plan-mode", sessionId: session.id, enabled: !session.planMode })}
              onPickApprovalMode={props.onSetApprovalMode}
            />
            {props.autoPick?.engine === session.engine && feed.filter((i) => i.kind === "user").length < 2 && <AutoEngineNote pick={props.autoPick} onAuto={() => {}} />}
          </footer>
          {showTerminal && (
              <TerminalPanel sessionId={session.id} send={send} disabled={terminalBlock} onClose={() => setShowTerminal(false)} {...(props.seework ? { seework: true } : {})} />
          )}
        </section>

        {showBrowser && !isRemoteMode() && (
          <DragBar name="browser-size" axis="x" of="next" min={280} rest={330} label={tx("اسحب لتغيير العرض، وضغطتين ترجّعه", "Drag to change the width, double-click to reset")} />
        )}
        {showBrowser && !isRemoteMode() && (
          <BrowserPanel key={session.id} sessionId={session.id} send={send} connected={props.connected} chatText={() => JSON.stringify(feed.slice(-150))} onReport={props.onDraftChange && ((text) => props.onDraftChange!((d) => ({ ...d, text: d.text.trim() ? `${d.text.trimEnd()}\n\n${text}` : text })))} onClose={() => browserStore.patch(session.id, { open: false })} />
        )}
        {showTasks && canTasks && (
          <TasksPanel
            sessionId={session.id}
            tasks={props.tasks}
            sessions={sessionsById}
            disabled={lock ?? (props.lost ? tx("الجلسة منقطعة.", "The session is disconnected.") : null)}
            send={send}
            onStart={props.onStartTask!}
            onOpenSession={props.onSelectSession}
            onClose={() => setShowTasks(false)}
          />
        )}
        {!props.seework && showChanges && worktree && <ChangesPanel session={session} changes={props.changes} loading={loadingChanges} busy={busy || !!session.planMode} send={send} onRefresh={requestChanges} onClose={() => setShowChanges(false)} />}
      </div>
      </QuestionDock.Provider>
      </ApprovalDock.Provider>
      </SeeworkUi.Provider>
    </>
  );
}

