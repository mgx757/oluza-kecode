import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Typewriter } from "./Typewriter";
import { APPROVAL_MODE_LABEL, ENGINES, engineToolName, type Attachment, type Engine, type EngineCommand, type ModelChoice, type ProjectEntry, type SessionInfo, type SkillEntry } from "@seework/shared";
import { type AlertSettings } from "./alerts";
import { alertSettingsOf, allSettings, getSetting, legacyValues, notifTypesOf, setAllSettings, useSetting } from "./appSettings";
import { buildMenu } from "./commands";
import { HelpDialog, UsageDialog } from "./CommandDialogs";
import { Composer } from "./Composer";
import { ActionLock, Feed } from "./Chat";
import { FolderPicker } from "./FolderPicker";
import { chatContext, movePrompt } from "./moveChat";
import { OFFLINE_MESSAGE } from "./promptAck";
import { EngineLogo } from "./engineLogos";
import { IconChevron, IconClose } from "./icons";
import { isTerminalToggle } from "./keys";
import { onOpenSettingsRequest } from "./EngineUi";
import { ActivityPage } from "./Activity";
import { BrainPage } from "./Brain";
import { TasksPage } from "./Tasks";
import type { StatusFilter } from "./tasksModel";
import { SettingsPage } from "./SettingsPage";
import { Projects, rememberUse, takeUse } from "./Projects";
import { GithubLinkAdd } from "./GithubLinkAdd";
import { RemoteBrowser } from "./RemoteBrowser";
import { pendingOf } from "./projectsModel";
import { AppShell } from "./shell/AppShell";
import { OverviewPage } from "./Overview";
import { SkillsPage, type SkillTarget } from "./Skills";
import { insertText } from "./skillsModel";
import { WorkspaceTabs } from "./Pages";
import { AgentsPage } from "./Agents";
import { CodeToggleButton, ManualEditHint, useCodePanel } from "./CodePanel";
import { ParallelRoom } from "./Parallel";
import { ChatEmpty, ChatsPage } from "./Chats";
import type { ParallelQuery } from "./parallelModel";
import { ReviewPage } from "./Review";
import { ChatHeader } from "./ChatHeader";
import { changedCount } from "./parallelModel";
import { EditorWorkspace } from "./EditorWorkspace";
import { breadcrumbs, hashFor, type Route } from "./nav";
import { searchItems, type SearchItem } from "./searchModel";
import { useRoute } from "./useRoute";
import { lastModel, rememberModel } from "./models";
import { agentDefaults, sessionModeFor } from "./agentDefaults";
/** نموذج الجلسة الجديدة: الافتراضي من صفحة الوكلاء، وإلا آخر نموذج اخترته */
const defaultModel = (e: Engine | undefined) => (e && agentDefaults(e).model) || lastModel(e);
import { splitBulk } from "./risk";
import { activeWorktree, isBusy, lsGet, lsSet, num, sessionStatus, unusableReason, workspaceOpLabel } from "./sessionUi";
import { addRailProject } from "./railProjects";
import { folderName, groupProjects, projectDir, projectKey } from "./sidebarModel";
import { applyTheme, type Theme } from "./theme";
import { useSessionTitles } from "./titles";
import { useAlerts } from "./useAlerts";
import { buildNotifications, loadRead, saveRead, withRead, type Notif } from "./notificationsModel";
import { useServer, type ChangesInfo, type EnginesInfo, type FeedItem, type UsageReport } from "./useServer";
import { Onboarding } from "./Onboarding";
import { firstRunRedirect } from "./onboardingModel";

// xterm كبير: يتحمّل أول ما تنفتح لوحة الطرفية
const TerminalPanel = lazy(() => import("./TerminalPanel").then((m) => ({ default: m.TerminalPanel })));
import { DeleteSessionDialog, StartDialog, UndoDialog } from "./Workspace";

type Send = ReturnType<typeof useServer>["send"];
type PickerMode = "new" | "session" | "dialog" | "project" | "managed-move";

/** عبارات النص الفاضي للدردشة (تتبدّل بالآلة الكاتبة) */
const EMPTY_PHRASES = ["اسألني أي شي، أو ابدأ بفكرة.", "اطلب ميزة جديدة لمشروعك.", 'اكتب "/" لتستخدم مهارة.', "اسأل عن أي ملف في المشروع."] as const;

export function App() {
  const server = useServer();
  const [route, navigate] = useRoute();
  const { sessions, feeds, lost, loaded, synced, connected, lastError, dirListing, engines, checking, folderInfo, changes, confirm, undoConfirm, modelsByEngine, send, loadHistory, deleteSession, deleting } = server;
  const [localError, setLocalError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** آخر مجلد استُخدم (يبدأ منه متصفح المجلدات) */
  const [cwd, setCwd] = useState(() => lsGet("seework.cwd") ?? "");
  const [picker, setPicker] = useState<PickerMode | null>(null);
  /** «إضافة مشروع محلي»: طلب نافذة النظام الأصلية الجاري (رده في server.nativeFolder) */
  const nativeReq = useRef<string | null>(null);
  /** النسخة المُدارة اللي ننقلها (اختيار المجلد الأب مفتوح) */
  const [moving, setMoving] = useState<ProjectEntry | null>(null);
  /** نافذة «استيراد من GitHub» ومجلد النسخ المختار فيها */
  /** مشروع تفتحه صفحة المهام أولاً (من صفحة المشاريع) */
  const [tasksDir, setTasksDir] = useState<string | null>(null);
  /** نافذة بدء الجلسة (بعد فحص المجلد) */
  const [starting, setStarting] = useState<{ dir: string; engine: Engine } | null>(null);
  /** نموذج الجلسة الجديدة؛ الافتراضي آخر نموذج استُخدم */
  const [startModel, setStartModel] = useState(() => defaultModel("claude-code"));
  /** جلسة نسأل المستخدم يؤكد حذفها */
  const [deleteFor, setDeleteFor] = useState<SessionInfo | null>(null);
  /** عدد الملفات غير المدموجة اللي أكّدها الخادم (هو المرجع لو اختلف عن قائمتنا) */
  const [deleteCount, setDeleteCount] = useState<number | undefined>();
  /** طلبنا تعديلات النسخة للحذف ولسا ما وصل الرد */
  const [deleteAskedAt, setDeleteAskedAt] = useState(0);
  /** نافذة الاستهلاك من القائمة الجانبية (للجلسة المفتوحة) */
  const [usageOpen, setUsageOpen] = useState(false);
  // الإعداد الأول: أول حالة من الخادم تقرر مرة وحدة (ما اكتمل أو SEEWORK_ONBOARDING=1 → #/welcome)
  const firstRunDecided = useRef(false);
  useEffect(() => {
    const ev = server.onboarding?.ev ?? null;
    if (!ev || firstRunDecided.current) return;
    firstRunDecided.current = true;
    if (firstRunRedirect(ev, route.page, false)) navigate({ page: "welcome" });
  }, [server.onboarding]); // eslint-disable-line react-hooks/exhaustive-deps
  // «فتح الإعدادات» من بطاقة محرّك (مثل «يحتاج مفتاح API»)
  useEffect(() => onOpenSettingsRequest(() => navigate({ page: "settings" })), [navigate]);
  // الوضع من الإعدادات («النظام» يُعرض بالوضع الفعلي)؛ زر الشريط يحفظ فاتح/داكن صريحاً
  const themeSetting = useSetting<string>("appearance.theme");
  const theme: Theme = themeSetting === "light" || (themeSetting === "system" && !globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches) ? "light" : "dark";
  const setTheme = (t: Theme) => {
    applyTheme(t);
    send({ type: "settings-set", key: "appearance.theme", value: t });
  };
  // الإعدادات من الخادم: تنطبق على الجذر وتتحفظ نسخة محلية؛ أول مرة (ما فيه ملف) تهاجر القيم المحلية القديمة
  const settingsValues = server.settings?.values;
  useEffect(() => {
    if (settingsValues) setAllSettings(settingsValues);
  }, [settingsValues]);
  const migrated = useRef(false);
  useEffect(() => {
    if (!server.settings?.fresh || migrated.current || !connected) return;
    migrated.current = true;
    send({ type: "settings-import", values: legacyValues() });
  }, [server.settings?.fresh, connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const liveSettings = settingsValues ?? allSettings();
  const alerts = useMemo(() => alertSettingsOf(liveSettings), [liveSettings]);
  const notifTypes = useMemo(() => notifTypesOf(liveSettings), [liveSettings]);
  const setAlerts = (a: AlertSettings) => send({ type: "settings-import", values: { "notify.sound": a.sound, "notify.volume": Math.round((a.volume * 100) / 5) * 5, "notify.desktop": a.notify } });
  const [readIds, setReadIds] = useState(loadRead);
  const markRead = (ids: string[]) =>
    setReadIds((r) => {
      const next = withRead(r, ids);
      if (next !== r) saveRead(next);
      return next;
    });
  /** وقت أول ظهور للطلبات المعلّقة (ما لها وقت من الخادم) */
  const firstSeen = useRef(new Map<string, number>());
  const seenAt = (id: string) => {
    let t = firstSeen.current.get(id);
    if (t === undefined) firstSeen.current.set(id, (t = Date.now()));
    return t;
  };
  const titleOf = useSessionTitles(sessions, feeds);
  // الأحدث نشاطاً أولاً؛ الجلسة اللي طلبنا حذفها تختفي فوراً (وترجع لو فشل الحذف)
  const list = Object.values(sessions)
    .filter((s) => !deleting[s.id])
    .sort((a, b) => b.lastActivity - a.lastActivity);
  const total = Object.keys(sessions).length;
  // الجلسة المفتوحة انحذفت: شاشة الترحيب
  const active = activeId ? list.find((s) => s.id === activeId) : undefined;
  useAlerts({
    sessions: list,
    feeds,
    lost,
    settings: alerts,
    attention: server.attention,
    types: notifTypes,
    titleOf,
    onOpenSession: (id) => {
      setActiveId(id);
      navigate({ page: "workspace", tab: "sessions", parallel: { s: id } });
    },
  });

  // الجلسة تنفتح تلقائياً فقط لما المستخدم ينشئها بنفسه (البدء من نافذة الجلسة الجديدة)؛ التحميل والاتصال يبقون على الشاشة الرئيسية
  const count = useRef(0);
  const startedAt = useRef(0);
  /** الجلسة الجديدة من شريط Kecode: تُختار فيه بدل ما تنفتح في المحادثات */
  const startedInRail = useRef(false);
  useEffect(() => {
    if (total > count.current && startedAt.current && Date.now() - startedAt.current < 30_000) {
      startedAt.current = 0;
      const id = Object.values(sessions).reduce((a, b) => (b.createdAt > a.createdAt ? b : a)).id;
      setActiveId(id);
      navigate(startedInRail.current ? { page: "workspace", tab: "sessions", parallel: { s: id } } : { page: "chats" });
    }
    count.current = total;
  }, [total]); // eslint-disable-line react-hooks/exhaustive-deps

  // الجلسات: الجلسة المختارة في الرابط هي المفتوحة
  const focusId = route.page === "workspace" && route.tab !== "editor" ? route.parallel?.s : undefined;
  useEffect(() => {
    if (focusId && sessions[focusId] && focusId !== activeId) setActiveId(focusId);
  }, [focusId, !!sessions[focusId ?? ""]]); // eslint-disable-line react-hooks/exhaustive-deps

  // الجلسة المفتوحة انحذفت فعلاً من الخادم: ننسى معرّفها
  useEffect(() => {
    if (activeId && !sessions[activeId]) setActiveId(null);
  }, [activeId, sessions]);

  // سجل الجلسة يُحمّل من الخادم لما تنفتح (وبعد كل إعادة اتصال)
  const needsHistory = connected && !!active && !loaded[active.id];
  useEffect(() => {
    if (needsHistory && activeId) loadHistory(activeId);
  }, [needsHistory, activeId, loadHistory]);

  /** true = بدأت الجلسة أو انفتحت نافذة البدء */
  const startSession = (dir: string, engine: Engine = (getSetting<string>("agents.defaultEngine") === "codex" ? "codex" : "claude-code"), model?: string): boolean => {
    const d = dir.trim();
    if (!d) return false;
    startedInRail.current = false;
    // بدء جديد (مو تغيير المحرّك داخل نافذة البدء) يلغي نقل دردشة ما اكتمل
    if (!starting) pendingMove.current = null;
    // رسالة عربية واضحة بدل فشل صامت إذا ثبت أن المحرّك غير جاهز؛ الخادم يتحقق أيضاً
    const st = engines?.statuses.find((x) => x.engine === engine);
    const info = ENGINES.find((e) => e.id === engine);
    const label = info?.label ?? engine;
    if (st?.state === "needs-api-key") {
      setLocalError(`${label} يحتاج مفتاح API. أدخل المفتاح في الإعدادات.`);
      navigate({ page: "settings" });
      return false;
    }
    if (st?.state === "not-installed" || st?.state === "needs-login" || st?.state === "unsupported") {
      const cmd = st.state === "needs-login" ? st.loginCommand : st.installCommand;
      const what = st.state === "not-installed" ? "غير مثبّت على هذا الجهاز" : st.state === "needs-login" ? "يحتاج تسجيل دخول" : "إصداره غير مدعوم";
      setLocalError(`${engineToolName(engine)} ${what}. شغّل في الطرفية: ${cmd} ثم افتح قائمة المحرّك واضغط «إعادة الفحص».`);
      return false;
    }
    if (info?.requiresReady && st?.state !== "ready") {
      setLocalError(`${label} غير جاهز بعد. افتح قائمة المحرّك واضغط «إعادة الفحص».`);
      return false;
    }
    setLocalError(null);
    // الدردشة المنفصلة (مجلد الدردشات): بدون نافذة بدء، نفتح الجلسة مباشرة والمحرّك والنموذج يتغيّرون من داخل الدردشة
    if (server.chatsDir && projectKey(d) === projectKey(server.chatsDir)) {
      const withModel = !!info?.models;
      startedAt.current = Date.now();
      send({ type: "start-session", cwd: d, engine, isolation: "direct", ...(withModel ? { model: model ?? defaultModel(engine) } : {}), ...sessionModeFor(engine) });
      return true;
    }
    setCwd(d);
    lsSet("seework.cwd", d);
    // نافذة جديدة (أو محرّك ثاني فيها) تبدأ بالنموذج المختار أو آخر نموذج استُخدم لهذا المحرّك؛ تغيير المجلد يحافظ على اختيارها
    if (model || starting?.engine !== engine) setStartModel(model ?? defaultModel(engine));
    // نفحص المجلد أولاً (git؟ تعديلات غير محفوظة؟) ونعرض نافذة البدء
    setStarting({ dir: d, engine });
    send({ type: "inspect-folder", path: d });
    send({ type: "brain-get", path: d });
    return true;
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

  /** «إضافة مشروع محلي»: نافذة اختيار المجلد الأصلية للنظام، وإن ما اشتغلت نرجع لمتصفح المجلدات الداخلي */
  const addLocalProject = () => {
    const reqId = `nf-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    nativeReq.current = reqId;
    if (!send({ type: "pick-folder-native", reqId, ...(cwd ? { initialPath: cwd } : {}) })) {
      nativeReq.current = null;
      setPicker("project");
    }
  };
  const nativeAnswer = server.nativeFolder;
  useEffect(() => {
    if (!nativeAnswer || nativeAnswer.reqId !== nativeReq.current) return;
    nativeReq.current = null;
    if (nativeAnswer.path) {
      setCwd(nativeAnswer.path);
      lsSet("seework.cwd", nativeAnswer.path);
      send({ type: "project-add", path: nativeAnswer.path });
    } else if (nativeAnswer.unavailable) setPicker("project");
  }, [nativeAnswer]); // eslint-disable-line react-hooks/exhaustive-deps

  /** «حذف» من قائمة الجلسة في القائمة الجانبية = حذف الجلسة، بعد نافذة تأكيد */
  /** «دردشة جديدة منفصلة»: جلسة بدون مشروع، في مجلد الدردشات المنفصلة اللي يجهّزه الخادم */
  const newChat = () => {
    if (server.chatsDir) startSession(server.chatsDir);
    else setPicker("new");
  };
  /** «+» في رأس شريط Kecode: نفس الدردشة المنفصلة، وتُختار في الشريط */
  const newRailChat = () => {
    newChat();
    startedInRail.current = !!server.chatsDir;
  };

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

  const error = localError ?? lastError;

  const chatsKey = server.chatsDir ? projectKey(server.chatsDir) : null;
  /** اسم المستخدم للتحية في المحادثة الجديدة */
  const userName = server.onboarding?.ev.profile?.name ?? server.username;
  /** المشاريع المسجّلة لاختيار مشروع المحادثة الجديدة */
  const projectOptions = server.projects.filter((p) => p.exists && (!chatsKey || projectKey(p.dir) !== chatsKey)).map((p) => ({ dir: p.dir, label: folderName(p.dir) }));
  /** مشروع المحادثة الجديدة (null = بدون مشروع) */
  const [newChatDir, setNewChatDir] = useState<string | null>(null);
  const projectList = groupProjects(list).filter((p) => p.key !== chatsKey);
  const activeKey = active ? projectKey(projectDir(active)) : null;
  const waiting = list.filter((s) => s.status === "awaiting-approval" || s.status === "awaiting-answer").length;
  const isChatSession = !!active && activeKey === chatsKey;
  const crumbs = breadcrumbs(route, { project: active ? (isChatSession ? "دردشات منفصلة" : folderName(projectDir(active))) : undefined, session: active ? titleOf(active) : undefined });
  /** صفحة الجلسات بمرشّحات وجلسة مختارة (تنحفظ في الرابط) */
  const openParallel = (parallel: ParallelQuery) => navigate({ page: "workspace", tab: "sessions", parallel });
  /** فتح جلسة = اختيارها في صفحة الجلسات، مع إبقاء مرشّحات الرابط الحالية */
  const openSession = (id: string, extra: ParallelQuery = {}) => {
    setActiveId(id);
    openParallel({ ...(route.page === "workspace" ? route.parallel : undefined), ...extra, s: id });
  };
  const notifItems = buildNotifications({
    sessions: list,
    feeds,
    lost,
    engines: engines?.statuses,
    enginesAt: engines?.checkedAt,
    rows: server.bell.rows,
    projects: server.bell.projects,
    titleOf,
    seenAt,
    types: notifTypes,
    projectOf: (s) => folderName(projectDir(s)),
  });
  const openNotif = (n: Notif) => {
    if (n.sessionId) openSession(n.sessionId);
    else navigate(n.route);
  };
  /** «فتح في مساحة العمل»: يضاف المشروع لشريط الجلسات مفتوحاً، ثم آخر جلسة فيه، وإلا جلسة جديدة فيه */
  const openProjectWorkspace = (p: ProjectEntry) => {
    const key = projectKey(p.dir);
    const mine = list.filter((s) => projectKey(projectDir(s)) === key);
    addRailProject(key);
    if (mine.length) return openSession(mine[0].id, { project: key });
    openParallel({ project: key });
    startSession(p.dir);
  };
  /** انتهى تنزيل نسخة مُدارة طلبها «تشغيل وكيل» أو «مساحة العمل»: نكمل الإجراء على المجلد الجديد */
  useEffect(() => {
    for (const m of Object.values(server.github.managed)) {
      if (m.state !== "done" && m.state !== "failed" && m.state !== "cancelled") continue;
      const use = takeUse(m.repo);
      if (!use || m.state !== "done" || !m.dir) continue;
      if (use === "agent") startSession(m.dir);
      else openProjectWorkspace({ dir: m.dir } as ProjectEntry);
    }
  }, [server.github.managed]); // eslint-disable-line react-hooks/exhaustive-deps
  /** الطلبات المعلّقة: بطاقات مساحة العمل مصفّاة للمشروع، وأول جلسة فيها طلب تنفتح */
  const openProjectPending = (p: ProjectEntry) => {
    const key = projectKey(p.dir);
    const mine = list.filter((s) => projectKey(projectDir(s)) === key);
    const target = mine.find((s) => pendingOf(s, feeds[s.id]) > 0) ?? mine[0];
    if (target) openSession(target.id, { project: key });
    else openParallel({ project: key });
  };
  const pickSearch = (item: SearchItem) => {
    if (item.kind === "page") navigate(item.route);
    else openSession(item.sessionId);
  };

  /** الجلسة المفتوحة لصفحتي المحادثات ومساحة العمل (نفس العرض، وضع مختلف) */
  const sessionViewFor = (active: SessionInfo, mode: "chat" | "workspace", extra: { compact?: boolean; composerTop?: React.ReactNode; wrapPrompt?: (t: string) => string; onSent?: () => void } = {}) => (
      <SessionView
        key={active.id}
        mode={mode}
        {...extra}
        session={active}
        title={titleOf(active)}
        composerInsert={composerInsert?.sessionId === active.id ? composerInsert : null}
        onInserted={() => setComposerInsert(null)}
        lost={!!lost[active.id]}
        feed={feeds[active.id] ?? []}
        send={send}
        sendPrompt={server.sendPrompt}
        connected={connected}
        engines={engines}
        checking={checking}
        changes={changes[active.id]}
        onPickFolder={() => setPicker("session")}
        onPickEngine={(engine, model) => startSession(projectDir(active), engine, model)}
        sessions={list}
        commands={server.commands[active.id]}
        fetchCommands={server.fetchCommands}
        usage={server.usage[active.id]}
        onOpenSettings={() => navigate({ page: "settings" })}
        onNavigate={navigate}
        modelsByEngine={modelsByEngine}
        isChat={!!chatsKey && projectKey(projectDir(active)) === chatsKey}
        onDelete={() => requestDelete(active)}
        userName={userName}
        chatsDir={server.chatsDir}
        projectOptions={projectOptions}
        onPickProject={(d) => d && projectKey(d) !== projectKey(projectDir(active)) && startSession(d, active.engine)}
        skills={(server.skills?.skills ?? []).filter((k) => k.engine === active.engine && (!k.project || k.project.key === projectKey(projectDir(active))))}
      />
  );
  /** Kecode: لوحة الكود، وشريط «عدّلت … بنفسك» فوق مربع الكتابة */
  const code = useCodePanel();
  const sessionView = (mode: "chat" | "workspace") =>
    active &&
    sessionViewFor(
      active,
      mode,
      mode === "workspace"
        ? {
            onSent: () => code.sent(active.id),
            composerTop: (
              <ManualEditHint
                session={active}
                edits={code.manual[active.id]}
                onTell={(text) => {
                  setComposerInsert({ sessionId: active.id, text });
                  code.told(active.id);
                }}
              />
            ),
          }
        : {},
    );

  /** «عدّل بالوكيل» من المحرر: جلسة موجودة، أو جلسة جديدة نرسل لها الطلب أول ما تظهر في المشروع */
  /** «استخدم في جلسة» من المهارات: النص يُدرج في خانة الكتابة (ما يُرسل). جلسة جديدة: ينتظر ظهورها في مشروعها */
  const [composerInsert, setComposerInsert] = useState<{ sessionId: string; text: string } | null>(null);
  const pendingSkill = useRef<{ key: string; text: string; known: Set<string> } | null>(null);
  /** محادثة جديدة بنص جاهز في مربع الكتابة (اقتراحات الحالة الفاضية): يُدرج أول ما تظهر الجلسة */
  const startWithText = (dir: string, text: string) => {
    if (!dir) return;
    pendingSkill.current = { key: projectKey(dir), text, known: new Set(list.map((s) => s.id)) };
    startSession(dir);
  };
  const useSkill = (skill: SkillEntry, target: SkillTarget) => {
    const text = insertText(skill);
    if ("sessionId" in target) {
      setComposerInsert({ sessionId: target.sessionId, text });
      setActiveId(target.sessionId);
      navigate({ page: "chats" });
      return;
    }
    pendingSkill.current = { key: projectKey(target.newInDir), text, known: new Set(list.map((s) => s.id)) };
    startSession(target.newInDir, skill.engine);
  };
  /** «نقل إلى مشروع»: دردشة تنتظر جلستها الجديدة؛ start ينحط لما تبدأ الجلسة من نافذة البدء */
  const pendingMove = useRef<{ from: string; text: string; start?: { key: string; known: Set<string>; at: number } } | null>(null);
  const moveChat = (s: SessionInfo, dir: string) => {
    const context = chatContext(feeds[s.id]);
    if (!context || !startSession(dir)) return;
    pendingSkill.current = null;
    pendingMove.current = { from: s.id, text: movePrompt(titleOf(s), context) };
  };
  // الجلسة الجديدة ظهرت: السياق في مربع كتابتها (ما يُرسل)، والدردشة تتعلّم، والجلسة تُختار في الشريط
  useEffect(() => {
    const p = pendingMove.current;
    if (!p?.start) return;
    const { key, known, at } = p.start;
    const fresh = list.find((s) => !known.has(s.id) && !s.task && projectKey(projectDir(s)) === key && !unusableReason(s));
    if (!fresh) return;
    pendingMove.current = null;
    // فشل البدء من زمان: جلسة ظهرت لاحقاً مو جلستنا
    if (Date.now() - at > 180_000) return;
    send({ type: "mark-session-moved", sessionId: p.from, to: fresh.id });
    setComposerInsert({ sessionId: fresh.id, text: p.text });
    setActiveId(fresh.id);
    openParallel({ s: fresh.id });
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const p = pendingSkill.current;
    if (!p) return;
    const fresh = list.find((s) => !p.known.has(s.id) && projectKey(projectDir(s)) === p.key && !unusableReason(s));
    if (!fresh) return;
    pendingSkill.current = null;
    setComposerInsert({ sessionId: fresh.id, text: p.text });
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps
  /** «+ جلسة جديدة» من لوحة «مهام الوكلاء»: نبدأها في المشروع، وأول ما تظهر تُختار في اللوحة (بدون مغادرة المحرر) */
  const pendingAgent = useRef<{ key: string; known: Set<string> } | null>(null);
  const [newAgentSession, setNewAgentSession] = useState<{ id: string; n: number } | null>(null);
  const newAgentSessionIn = (p: ProjectEntry) => {
    pendingAgent.current = { key: projectKey(p.dir), known: new Set(list.map((s) => s.id)) };
    startSession(p.dir);
  };
  useEffect(() => {
    const p = pendingAgent.current;
    if (!p) return;
    const fresh = list.find((s) => !p.known.has(s.id) && projectKey(projectDir(s)) === p.key && !unusableReason(s));
    if (!fresh) return;
    pendingAgent.current = null;
    setNewAgentSession((x) => ({ id: fresh.id, n: (x?.n ?? 0) + 1 }));
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps

  // مكتبة المهارات لقائمة / في مربع الكتابة: تنجاب مرة بعد الاتصال
  useEffect(() => {
    if (connected && !server.skills) send({ type: "skills-get" });
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps

  // #/review/<sessionId>: المراجعة تُصفّى على هذي الجلسة
  useEffect(() => {
    if (route.page === "review" && route.session && sessions[route.session]) setActiveId(route.session);
  }, [route.page, route.session, !!sessions[route.session ?? ""]]); // eslint-disable-line react-hooks/exhaustive-deps
  // المراجعة تعرض حالة مهمة الجلسة: نجيب مهام مشروعها لو ما وصلت بعد
  useEffect(() => {
    if (route.page === "review" && connected && active?.task && activeKey && !server.tasks[activeKey]) send({ type: "tasks-get", path: projectDir(active) });
  }, [route.page, connected, active?.id, activeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const page = (() => {
    switch (route.page) {
      case "projects":
        if (route.remote) {
          const slug = route.remote;
          return (
            <RemoteBrowser
              key={slug.toLowerCase()}
              slug={slug}
              repo={server.github.remote?.repos.find((r) => r.nameWithOwner.toLowerCase() === slug.toLowerCase())}
              browse={server.github.browse}
              connected={connected}
              send={send}
              onBack={() => navigate({ page: "projects" })}
            />
          );
        }
        return (
          <Projects
            projects={server.projects.filter((p) => !chatsKey || projectKey(p.dir) !== chatsKey)}
            error={server.projectsError}
            sessions={list}
            feeds={feeds}
            lost={lost}
            connected={connected}
            send={send}
            tab={route.projectsTab ?? "all"}
            onTab={(t) => navigate({ page: "projects", projectsTab: t })}
            onOpenSettings={() => navigate({ page: "settings" })}
            onAddLocal={addLocalProject}
            renderLinkPanel={(close) => (
              <GithubLinkAdd
                github={server.github}
                managedClones={server.github.managed}
                projects={server.projects}
                connected={connected}
                send={send}
                onClose={close}
                onOpen={(p) => {
                  close();
                  openProjectWorkspace(p);
                }}
              />
            )}
            onOpenWorkspace={openProjectWorkspace}
            onOpenPending={openProjectPending}
            onOpenTasks={(p) => {
              setTasksDir(p.dir);
              navigate({ page: "tasks" });
            }}
            reviewChecks={server.reviewChecks}
            remote={server.github.remote}
            onOpenRemote={(r) => navigate({ page: "projects", remote: r.nameWithOwner })}
            managedClones={server.github.managed}
            onMoveManaged={(p) => {
              setMoving(p);
              setPicker("managed-move");
            }}
            onUseRemote={(r, action, confirmLarge) => {
              rememberUse(r.nameWithOwner, action);
              send({ type: "github-managed-clone", repo: r.nameWithOwner, ...(confirmLarge ? { confirmLarge: true } : {}) });
            }}
          />
        );
      case "workspace":
        return (
          <div className="page-fill">
            <WorkspaceTabs tab={route.tab ?? "sessions"} onTab={(tab) => navigate({ page: "workspace", tab })} />
            {route.tab === "editor" ? (
              <EditorWorkspace projects={server.projects.filter((p) => p.exists && (!chatsKey || projectKey(p.dir) !== chatsKey))} sessions={list} titleOf={titleOf} activeSessionId={activeId} connected={connected} route={route} onNavigate={navigate} onStartNew={(dir) => startSession(dir)} feeds={feeds} lost={lost} send={send} loaded={loaded} loadHistory={loadHistory} sendPrompt={server.sendPrompt} onOpenSession={openSession} onNewAgentSession={newAgentSessionIn} newAgentSession={newAgentSession} renderChat={sessionViewFor} />
            ) : (
              <ParallelRoom
                synced={synced}
                sessions={list}
                feeds={feeds}
                lost={lost}
                loaded={loaded}
                changes={changes}
                projects={server.projects.filter((p) => !chatsKey || projectKey(p.dir) !== chatsKey)}
                titleOf={titleOf}
                connected={connected}
                send={send}
                loadHistory={loadHistory}
                tasks={server.tasks}
                q={route.parallel ?? {}}
                onQuery={openParallel}
                onNew={() => setPicker("new")}
                onNewChat={newRailChat}
                onMoveChat={moveChat}
                onNewIn={(dir) => startSession(dir)}
                onOpenProjects={() => navigate({ page: "projects" })}
                chatsKey={chatsKey}
                onDelete={requestDelete}
                focusView={active && sessionView("workspace")}
                code={code}
              />
            )}
          </div>
        );
      case "chats":
        return (
          <ChatsPage sessions={list} feeds={feeds} lost={lost} changes={changes} titleOf={titleOf} chatsKey={chatsKey} activeId={active?.id} onPick={setActiveId} onNew={newChat} onDelete={requestDelete} send={send}>
            {active ? (
              <div className="page-fill">{sessionView("chat")}</div>
            ) : (
              <div className="page-fill ch-fresh">
                <ChatEmpty
                  name={userName}
                  dir={newChatDir}
                  chatsDir={server.chatsDir ?? null}
                  projects={projectOptions}
                  onDir={setNewChatDir}
                  onSuggest={(text) => startWithText(newChatDir ?? server.chatsDir ?? "", text)}
                  disabled={connected ? null : OFFLINE_MESSAGE}
                >
                  <button type="button" className="btn primary" disabled={!connected || !(newChatDir ?? server.chatsDir)} onClick={() => (newChatDir ?? server.chatsDir) && startSession((newChatDir ?? server.chatsDir)!)}>
                    محادثة جديدة
                  </button>
                </ChatEmpty>
              </div>
            )}
          </ChatsPage>
        );
      case "review":
        return (
          <ReviewPage
            session={active}
            sessions={list}
            titleOf={titleOf}
            lost={lost}
            connected={connected}
            review={active ? server.reviews[active.id] : undefined}
            reviews={server.reviews}
            merge={active ? server.merges[active.id] : undefined}
            checksState={activeKey ? server.reviewChecks[activeKey] : undefined}
            patch={server.reviewPatch}
            task={active?.task && activeKey ? server.tasks[activeKey]?.tasks.find((t) => t.id === active.task!.id) : undefined}
            send={send}
            onSelect={(id) => navigate({ page: "review", session: id })}
            onOpenChat={(id) => {
              setActiveId(id);
              navigate({ page: "chats" });
            }}
            onUsage={() => {
              if (!active) return;
              send({ type: "get-usage", sessionId: active.id });
              setUsageOpen(true);
            }}
            onDelete={requestDelete}
            onNavigate={navigate}
          />
        );
      case "welcome":
        return null;
      case "agents":
        return <AgentsPage engines={engines} checking={checking} connected={connected} onRecheck={() => send({ type: "check-engines" })} send={send} usage={server.engineUsage} claudeAuth={server.claudeAuth} keyTest={server.keyTest} onClearKeyTest={server.clearKeyTest} modelsByEngine={modelsByEngine} sessions={list} lost={lost} titleOf={titleOf} onOpenSession={(id) => openSession(id)} />;
      case "settings":
        return (
          <SettingsPage
            section={route.settingsSection}
            onSection={(sec) => navigate({ page: "settings", settingsSection: sec })}
            settings={server.settings}
            connected={connected}
            send={send}
            github={server.github.remote}
            githubStatus={server.github.status}
            diagnostics={server.diagnostics}
            onRerunOnboarding={() => navigate({ page: "welcome" })}
            onNavigate={navigate}
          />
        );
      case "tasks":
        return <TasksPage key={hashFor(route)} initialDir={route.tasks?.project ? (server.projects.find((p) => projectKey(p.dir) === route.tasks!.project)?.dir ?? tasksDir) : tasksDir} initialStatus={route.tasks?.status as StatusFilter | undefined} openNew={route.tasks?.new} registered={server.projects} sessions={list} tasks={server.tasks} schedules={server.schedules} plans={server.plans} connected={connected} send={send} chatsDir={server.chatsDir} onOpenSession={openSession} />;
      case "skills":
        return (
          <SkillsPage
            state={server.skills}
            details={server.skillDetails}
            folder={server.skillFolder}
            connected={connected}
            send={send}
            sessions={list}
            projects={server.projects}
            titleOf={titleOf}
            dirOfSession={projectDir}
            onUse={useSkill}
            query={route.skills}
            onQuery={(q) => navigate({ page: "skills", ...(Object.keys(q).length ? { skills: q } : {}) })}
          />
        );
      case "brain":
        return <BrainPage sessions={list} brain={server.brain} connected={connected} send={send} activeDir={active ? projectDir(active) : null} initialGlobal={route.brainScope === "global"} />;
      case "activity":
        return <ActivityPage route={route} server={server} connected={connected} send={send} onNavigate={navigate} />;
      case "overview":
        return (
          <OverviewPage
            overview={server.overview}
            name={server.onboarding?.ev.profile?.name}
            connected={connected}
            projects={server.projects}
            send={send}
            onNewSession={() => setPicker("new")}
            onOpenSession={openSession}
            onOpenChat={(id) => {
              setActiveId(id);
              navigate({ page: "chats" });
            }}
            onNavigate={navigate}
          />
        );
    }
  })();

  // الإعداد الأول: ملء الشاشة بدون الشريطين
  if (route.page === "welcome")
    return (
      <Onboarding
        ob={server.onboarding}
        engines={engines}
        checking={checking}
        github={server.github.status}
        claudeAuth={server.claudeAuth}
        keyTest={server.keyTest}
        onClearKeyTest={server.clearKeyTest}
        connected={connected}
        send={send}
        theme={theme}
        onTheme={setTheme}
        alerts={alerts}
        onAlerts={setAlerts}
        dirListing={dirListing}
        onDone={() => navigate({ page: "overview" })}
      />
    );

  return (
    <>
      <AppShell
        theme={theme}
        onTheme={setTheme}
        claudeAuth={server.claudeAuth}
        send={send}
        commandBar={{ results: server.commandBar, model: server.commandBarModel, fetchBrain: server.fetchBrain }}
        route={route}
        onNavigate={navigate}
        crumbs={crumbs}
        connected={connected}
        onReconnect={server.reconnect}
        notifs={{ items: notifItems, read: readIds, onMarkRead: markRead, onOpen: openNotif, onHistory: () => navigate({ page: "activity" }) }}
        waiting={waiting}
        searchItems={searchItems(list, titleOf, chatsKey)}
        onPickSearch={pickSearch}
        banner={
          error && (
            <div className="app-error" role="alert">
              <span>{error}</span>
              {localError && (
                <button type="button" className="icon-btn small" aria-label="إغلاق" onClick={() => setLocalError(null)}>
                  <IconClose size={14} />
                </button>
              )}
            </div>
          )
        }
      >
        {page}
      </AppShell>

      {starting && (
        <StartDialog
          dir={starting.dir}
          engine={starting.engine}
          info={folderInfo}
          git={engines?.git}
          engines={engines}
          onClose={() => {
            pendingMove.current = null;
            setStarting(null);
          }}
          onPickFolder={() => setPicker("dialog")}
          onPickEngine={(engine) => startSession(starting.dir, engine)}
          model={startModel}
          models={modelsByEngine[starting.engine]}
          onPickModel={setStartModel}
          onSaveCopy={(copyFiles) => send({ type: "set-project-config", path: starting.dir, copyFiles })}
          applied={server.brain?.path && projectKey(server.brain.path) === projectKey(starting.dir) ? server.brain.applied : null}
          budget={server.brain?.path && projectKey(server.brain.path) === projectKey(starting.dir) ? server.brain.budget : null}
          onStart={(isolation, copyFiles) => {
            const withModel = !!ENGINES.find((e) => e.id === starting.engine)?.models;
            if (withModel) rememberModel(startModel, starting.engine);
            const move = pendingMove.current;
            if (move) move.start = { key: projectKey(starting.dir), known: new Set(Object.keys(sessions)), at: Date.now() };
            startedAt.current = move ? 0 : Date.now();
            send({ type: "start-session", cwd: starting.dir, engine: starting.engine, isolation, ...(copyFiles?.length ? { copyFiles } : {}), ...(withModel ? { model: startModel } : {}), ...sessionModeFor(starting.engine) });
            setStarting(null);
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

      {deleteFor && sessions[deleteFor.id] && (
        <DeleteSessionDialog
          session={sessions[deleteFor.id]}
          title={titleOf(sessions[deleteFor.id])}
          files={deleteChanges?.error ? undefined : deleteChanges?.files}
          loading={deleteLoading}
          blocked={server.reviews[deleteFor.id]?.mergeState ? "فيه دمج معلّق لهذي الجلسة؛ كمّله أو ألغه من صفحة المراجعة ثم احذف." : undefined}
          count={deleteCount}
          onClose={() => setDeleteFor(null)}
          onDelete={(confirmFiles) => {
            deleteSession(deleteFor.id, confirmFiles);
            setDeleteFor(null);
          }}
          onMerge={() => {
            // الدمج وPR من صفحة المراجعة فقط
            navigate({ page: "review", session: deleteFor.id });
            setDeleteFor(null);
          }}
        />
      )}

      {usageOpen && active && <UsageDialog session={active} sessions={list} report={server.usage[active.id]} onClose={() => setUsageOpen(false)} />}

      <FolderPicker
        open={picker !== null}
        initialPath={picker === "session" && active ? projectDir(active) : picker === "dialog" && starting ? starting.dir : cwd}
        listing={dirListing}
        requestList={(path) => send({ type: "list-dir", path })}
        chooseLabel={picker === "session" ? "فتح جلسة في هذا المجلد" : picker === "project" ? "إضافة هذا المجلد" : picker === "managed-move" ? "النقل إلى هذا المجلد" : "اختيار هذا المجلد"}
        onClose={() => setPicker(null)}
        onChoose={(path) => {
          if (picker === "project") send({ type: "project-add", path });
          else if (picker === "managed-move" && moving) {
            send({ type: "managed-move", path: moving.dir, parent: path });
            setMoving(null);
          }
          else if (picker === "session") startSession(path, active?.engine);
          else if (picker === "dialog" && starting) {
            // الاختيار يعبّي حقل المجلد فقط ويفحصه؛ البدء بيد المستخدم (زر «بدء الجلسة»)
            const d = path.trim();
            setCwd(d);
            lsSet("seework.cwd", d);
            setStarting({ ...starting, dir: d });
            send({ type: "inspect-folder", path: d });
          }
          else startSession(path);
          setPicker(null);
        }}
      />
    </>
  );
}

/**
 * وضع الموافقة للجلسة: زر يبدّل بين يدوي ومحمي. محمي لجلسات النسخة المستقلة فقط،
 * والخطر وخارج المشروع والتثبيت وغير المعروف تنتظرك فيه دائماً.
 */
function ApprovalModeSwitch(props: { session: SessionInfo; disabled: boolean; send: Send }) {
  const mode = props.session.approvalMode ?? "manual";
  const canProtect = activeWorktree(props.session);
  const next = mode === "manual" ? "protected" : "manual";
  const blocked = props.disabled || (next === "protected" && !canProtect);
  const title =
    mode === "protected"
      ? "محمي: يوافق تلقائياً على القراءة والتعديل داخل نسخة الجلسة فقط. الخطر وخارج المشروع وتثبيت الحزم وأي شي غير معروف تنتظرك دائماً. اضغط للتحويل إلى يدوي."
      : canProtect
        ? "يدوي: كل طلب ينتظر موافقتك. اضغط للتحويل إلى محمي."
        : "يدوي: كل طلب ينتظر موافقتك. «محمي» لجلسات النسخة المستقلة (worktree) فقط.";
  return (
    <button type="button" className={`pill approval-mode ${mode}`} aria-label={`وضع الموافقة: ${APPROVAL_MODE_LABEL[mode]}`} title={title} disabled={blocked} onClick={() => props.send({ type: "set-approval-mode", sessionId: props.session.id, mode: next })}>
      {APPROVAL_MODE_LABEL[mode]}
    </button>
  );
}

export function SessionView(props: {
  composerInsert?: { text: string } | null;
  onInserted?: () => void;
  session: SessionInfo;
  title: string;
  lost?: boolean;
  feed: FeedItem[];
  send: Send;
  /** رسالة المستخدم: ينحل بعد تأكيد الخادم */
  sendPrompt: (sessionId: string, text: string, attachments: Attachment[]) => Promise<void>;
  /** الاتصال بالخادم مفتوح؛ غير كذا الإرسال والموافقات معطّلة */
  connected: boolean;
  engines: EnginesInfo | null;
  checking: boolean;
  changes?: ChangesInfo;
  onPickFolder: () => void;
  onPickEngine: (e: Engine, model?: string) => void;
  /** كل الجلسات (نافذة /usage تجمع منها المشروع) */
  sessions: SessionInfo[];
  /** أوامر المحرّك وسكلزه لهذي الجلسة (undefined = ما انجابت) */
  commands?: EngineCommand[];
  fetchCommands: (sessionId: string) => Promise<EngineCommand[]>;
  /** آخر تقرير /usage لهذي الجلسة */
  usage?: UsageReport;
  onOpenSettings: () => void;
  modelsByEngine: Record<Engine, ModelChoice[]>;
  /** دردشة منفصلة (بدون مشروع): اقتراحات البداية تختلف */
  isChat?: boolean;
  /** chat = المحادثات (مربع الكتابة)، workspace = مساحة العمل (المحادثة وبطاقات الموافقة بدون مربع كتابة). الافتراضي chat */
  mode?: "chat" | "workspace";
  /** نسخة مضغوطة (لوحة «مهام الوكلاء» في المحرر): رسائل بسطرين وبطاقات أصغر ومربع كتابة بلا اختيار المحرّك */
  compact?: boolean;
  /** يظهر فوق مربع الكتابة (شرائح السياق والإجراءات السريعة) */
  composerTop?: React.ReactNode;
  /** يغلّف نص الرسالة قبل إرسالها (سياق الملف) */
  wrapPrompt?: (text: string) => string;
  /** بعد ما يستلم الخادم رسالة من مربع الكتابة */
  onSent?: () => void;
  /** الانتقال لصفحة (مثلاً «التغييرات» في المراجعة وGit) */
  onNavigate?: (r: Route) => void;
  /** «حذف» من قائمة ⋮ في رأس المحادثة */
  onDelete?: () => void;
  /** مهارات المكتبة لقائمة / */
  skills?: SkillEntry[];
  /** المحادثة الفاضية: اسم المستخدم للتحية، ومجلد الدردشات والمشاريع لاختيار المشروع */
  userName?: string;
  chatsDir?: string;
  projectOptions?: { dir: string; label: string }[];
  /** اختيار مشروع آخر من المحادثة الفاضية = محادثة جديدة فيه */
  onPickProject?: (dir: string) => void;
}) {
  const { session, feed, send } = props;
  const mode = props.mode ?? "chat";
  const ws = session.workspace;
  const endRef = useRef<HTMLDivElement>(null);
  const busy = isBusy(session.status);
  const status = sessionStatus(session, !!props.lost);
  const unusable = unusableReason(session);
  // الدمج أو الحذف شغّال: الكتابة والموافقات مقفلة حتى يرجع الخادم بالنتيجة
  const workspaceOp = workspaceOpLabel(session);
  const offline = !props.connected;
  // الانقطاع يقفل الموافقات والإجابات كمان: الضغطة كانت تضيع بصمت والبطاقة تبقى معلّقة
  const lock = workspaceOp ?? (offline ? OFFLINE_MESSAGE : null);
  const worktree = activeWorktree(session) && !props.lost;
  /** لوحة الطرفية (Ctrl+`)؛ فتح طرفية جديدة معطّل للجلسة المنقطعة أو المنتهية أو بدون اتصال */
  const [showTerminal, setShowTerminal] = useState(false);
  const terminalBlock = props.lost ? "الجلسة منقطعة؛ ما تنفتح لها طرفية." : unusable ?? workspaceOp ?? (offline ? OFFLINE_MESSAGE : null);
  const terminalUnavailable = !!props.lost || !!unusable;
  useEffect(() => {
    // المضغوط (لوحة المحرر): Ctrl+` للوحة الطرفية في المحرر نفسه
    if (props.compact) return;
    // التقاط (capture) قبل الطرفية نفسها، فالاختصار يشتغل والتركيز داخلها
    const onKey = (e: KeyboardEvent) => {
      if (!isTerminalToggle(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setShowTerminal((v) => (v ? false : !terminalUnavailable));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [terminalUnavailable, props.compact]);
  /** نوافذ أوامر SeeWork: /usage و/help */
  const [showUsage, setShowUsage] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const engineLabel = ENGINES.find((e) => e.id === session.engine)?.label ?? session.engine;
  /** أوامر SeeWork اللي ينفّذها الأب (غير /model اللي في مربع الكتابة) */
  const seeworkCommand = (name: "clear" | "usage" | "settings" | "help") => {
    if (name === "clear") return void send({ type: "clear-session", sessionId: session.id });
    if (name === "settings") return props.onOpenSettings();
    if (name === "usage") {
      send({ type: "get-usage", sessionId: session.id });
      return setShowUsage(true);
    }
    // /help: القائمة الكاملة، ونحدّث أوامر المحرّك لو ما انجابت
    void props.fetchCommands(session.id).catch(() => {});
    setShowHelp(true);
  };

  // نتبع آخر المحادثة بس لو المستخدم عندها؛ لو طلع لفوق يقرأ، ما نسحبه، ويظهر زر «لآخر المحادثة»
  const scrollRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const stick = useRef(true);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = near;
    setAtBottom(near);
  };
  // رسالة جديدة منك ترجّعك لآخر المحادثة دايماً
  useEffect(() => {
    if (feed[feed.length - 1]?.kind === "user") stick.current = true;
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [feed.length]);
  // أي تغيّر في طول المحتوى (نص يتدفّق، «يعمل…»، بطاقة موافقة، صورة تتحمّل) يلحقه التمرير لحظياً لو أنت تحت
  useEffect(() => {
    const el = scrollRef.current;
    const col = el?.firstElementChild;
    if (!el || !col || typeof ResizeObserver === "undefined") return;
    const pin = () => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    };
    const ro = new ResizeObserver(pin);
    ro.observe(col);
    ro.observe(el);
    pin();
    return () => ro.disconnect();
  }, [session.id]);

  /** «إعادة المحاولة»: آخر رسالة لك تنرسل من جديد (نصها بس؛ المرفقات ما تنعاد) */
  const lastUserText = (() => {
    for (let i = feed.length - 1; i >= 0; i--) {
      const it = feed[i];
      if (it.kind === "user") return it.text;
    }
    return null;
  })();
  const retry = lastUserText && !busy && !lock && !props.lost && !unusable ? () => void props.sendPrompt(session.id, lastUserText, []).catch(() => {}) : undefined;

  const pending = feed.filter((f) => (f.kind === "edit" || f.kind === "request") && f.state === "pending");
  const { bulk, risky } = splitBulk(pending, session.cwd);

  return (
    <>
      {mode === "chat" && (
        <ChatHeader
          session={session}
          title={props.title}
          project={folderName(ws?.originalDir ?? session.cwd)}
          status={status}
          models={props.modelsByEngine[session.engine]}
          changed={worktree ? changedCount(feed, props.changes && !props.changes.error ? props.changes.files.length : undefined) : 0}
          reviewHref={hashFor({ page: "review", session: session.id })}
          onRename={(t) => send({ type: "rename-session", sessionId: session.id, title: t, from: props.title })}
          onUsage={() => seeworkCommand("usage")}
          onDelete={props.onDelete}
        />
      )}

      {session.unsaved && (
        <p className="notice-bar" role="alert">
          تنبيه: الجلسة ما تنحفظ على القرص حالياً، فبتضيع لو أُعيد تشغيل الخادم. التفاصيل في السجل (pnpm logs).
        </p>
      )}
      {unusable && (
        <p className="notice-bar" role="alert">
          {unusable}
        </p>
      )}
      {lock && (
        <p className="notice-bar" role="status">
          {lock}
        </p>
      )}
      {showUsage && <UsageDialog session={session} sessions={props.sessions} report={props.usage} onClose={() => setShowUsage(false)} />}
      {showHelp && <HelpDialog items={buildMenu(props.commands ?? [])} engineLabel={engineLabel} loading={!props.commands} onClose={() => setShowHelp(false)} />}

      <div className="work">
        <section aria-label="المحادثة" className={`chat ${mode === "workspace" ? "chat-ws" : ""} ${props.compact ? "chat-compact" : ""}`}>
          <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
            <div
              className="chat-col"
              onClick={
                props.compact
                  ? (e) => {
                      // المضغوط: الرسالة بسطرين، والنقر عليها يوسّعها أو يطويها
                      const t = e.target as HTMLElement;
                      const m = t.closest(".msg");
                      if (m && !t.closest("a, button, input, textarea, pre, code, summary")) m.classList.toggle("expanded");
                    }
                  : undefined
              }
            >
              {session.movedTo && (
                <p className="msg notice">
                  انتقلت إلى <bdi>{session.movedTo.project}</bdi>
                  {props.sessions.some((s) => s.id === session.movedTo!.sessionId) && (
                    <>
                      {" · "}
                      <a href={hashFor({ page: "workspace", tab: "sessions", parallel: { s: session.movedTo.sessionId } })}>فتح</a>
                    </>
                  )}
                </p>
              )}
              {feed.length === 0 &&
                (mode === "chat" && !props.compact ? (
                  <ChatEmpty
                    name={props.userName}
                    engine={session.engine}
                    dir={projectDir(session)}
                    chatsDir={props.chatsDir ?? null}
                    projects={props.projectOptions ?? []}
                    onDir={(d) => props.onPickProject?.(d)}
                    onSuggest={(p) => void props.sendPrompt(session.id, p, []).catch(() => {})}
                    disabled={unusable ?? workspaceOp ?? (props.lost ? "الجلسة منقطعة" : offline ? OFFLINE_MESSAGE : null)}
                  />
                ) : (
                  <div className="session-empty">
                    <span className="session-empty-logo">
                      <EngineLogo engine={session.engine} size={30} />
                    </span>
                    <strong>من أين نبدأ الآن؟</strong>
                    {props.isChat ? <Typewriter phrases={EMPTY_PHRASES} /> : <p>{`جاهز للعمل على ${folderName(ws?.originalDir ?? session.cwd)}. اكتب طلبك.`}</p>}
                  </div>
                ))}
              <ActionLock.Provider value={lock}>
                <Feed feed={feed} sessionId={session.id} cwd={session.cwd} engine={session.engine} worktree={worktree} running={session.status === "running"} send={send} onRetry={retry} />
              </ActionLock.Provider>
              <div ref={endRef} />
            </div>
          </div>

          <footer className="composer">
            {!atBottom && (
              <button type="button" className="to-bottom" aria-label="الانتقال لآخر المحادثة" title="لآخر المحادثة" onClick={() => endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" })}>
                <IconChevron size={14} />
                أحدث الرسائل
              </button>
            )}
            {pending.length > 1 && (
              <div className="bulk">
                <span>
                  {num(pending.length)} طلبات بانتظارك
                  {risky.length > 0 && <small className="muted"> · {num(risky.length)} خطرة تحتاج موافقة لحالها</small>}
                </span>
                {bulk.length > 1 && (
                  <button type="button" className="btn primary small" disabled={!!lock} title={lock ?? undefined} onClick={() => bulk.forEach((p) => send({ type: "approve", sessionId: session.id, id: p.key }))}>
                    {risky.length ? `موافقة على ${num(bulk.length)} غير الخطرة` : "موافقة على الكل"}
                  </button>
                )}
              </div>
            )}
            {props.composerTop}
            <Composer
              compact={props.compact}
              busy={busy}
              disabled={props.lost || !!unusable || !!workspaceOp}
              disabledHint={unusable ?? workspaceOp ?? undefined}
              offline={offline}
              cwd={ws?.originalDir ?? session.cwd}
              engine={session.engine}
              onSend={(text, attachments) => props.sendPrompt(session.id, props.wrapPrompt ? props.wrapPrompt(text) : text, attachments).then(() => props.onSent?.())}
              onStop={() => send({ type: "interrupt", sessionId: session.id })}
              onPickFolder={props.onPickFolder}
              onPickEngine={props.onPickEngine}
              engines={props.engines}
              checking={props.checking}
              onRecheck={() => send({ type: "check-engines" })}
              model={session.model}
              modelsByEngine={props.modelsByEngine}
              onPickModel={(model) => send({ type: "set-model", sessionId: session.id, model })}
              commands={props.commands}
              loadCommands={() => props.fetchCommands(session.id)}
              onSeeWorkCommand={seeworkCommand}
              skills={props.skills}
              tools={mode === "chat" && !props.compact ? <ApprovalModeSwitch session={session} disabled={!!lock || !!props.lost || !!unusable} send={send} /> : <CodeToggleButton />}
              branch={mode === "workspace" ? session.workspace.branch : undefined}
              terminal={mode === "chat" ? { open: showTerminal, unavailable: terminalUnavailable, toggle: () => setShowTerminal((v) => !v) } : undefined}
              insert={props.composerInsert}
              onInserted={props.onInserted}
            />
          </footer>
          {showTerminal && (
            <Suspense fallback={<div className="term-panel term-loading">جاري تحميل الطرفية…</div>}>
              <TerminalPanel sessionId={session.id} send={send} disabled={terminalBlock} onClose={() => setShowTerminal(false)} />
            </Suspense>
          )}
        </section>

      </div>
    </>
  );
}
