import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { ENGINES, engineToolName, modelLabel, needsTrustPrompt, type Attachment, type ClientCommand, type Engine, type EngineCommand, type Isolation, type ModelChoice, type SessionInfo, type UsageTotals } from "@kecode/shared";
import { loadAlertSettings, saveAlertSettings, type AlertSettings } from "./alerts";
import { buildMenu } from "./commands";
import { HelpDialog, UsageDialog } from "./CommandDialogs";
import { Composer } from "./Composer";
import { ActionLock, Feed } from "./Chat";
import { FolderPicker } from "./FolderPicker";
import { OFFLINE_MESSAGE } from "./promptAck";
import { IconBranch, IconClose, IconFolder, IconMerge, IconPanel, IconTerminal } from "./icons";
import { isTerminalToggle } from "./keys";
import { onOpenSettingsRequest } from "./EngineUi";
import { SettingsDialog } from "./Settings";
import { TrustDialog } from "./TrustDialog";
import { Sidebar } from "./Sidebar";
import { lastModel, rememberModel } from "./models";
import { splitBulk } from "./risk";
import { activeWorktree, engineName, isBusy, lsGet, lsSet, num, unusableReason, workspaceOpLabel } from "./sessionUi";
import { folderName, projectDir } from "./sidebarModel";
import { useTheme } from "./theme";
import { useSessionTitles } from "./titles";
import { useAlerts } from "./useAlerts";
import { parseCwdParam, postAttention } from "./embed";
import { useServer, type ChangesInfo, type EnginesInfo, type FeedItem, type UsageReport, type WorkspaceResult } from "./useServer";
import { Welcome } from "./Welcome";

// xterm كبير: يتحمّل أول ما تنفتح لوحة الطرفية
const TerminalPanel = lazy(() => import("./TerminalPanel").then((m) => ({ default: m.TerminalPanel })));
import { ChangesPanel, DeleteSessionDialog, MergeDialog, StartDialog, UndoDialog } from "./Workspace";

type Send = ReturnType<typeof useServer>["send"];
type PickerMode = "new" | "session" | "dialog";

export function App() {
  const server = useServer();
  const { sessions, feeds, lost, loaded, connected, lastError, dirListing, engines, checking, folderInfo, changes, confirm, result, undoConfirm, username, models, send, loadHistory, deleteSession, deleting } = server;
  const [localError, setLocalError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** آخر مجلد استُخدم (يبدأ منه متصفح المجلدات) */
  const [cwd, setCwd] = useState(() => lsGet("kecode.cwd") ?? "");
  const [picker, setPicker] = useState<PickerMode | null>(null);
  /** نافذة بدء الجلسة (بعد فحص المجلد) */
  const [starting, setStarting] = useState<{ dir: string; engine: Engine } | null>(null);
  /** أمر بدء الجلسة ينتظر قرار نافذة «الثقة بالمجلد» */
  const [trustPending, setTrustPending] = useState<Extract<ClientCommand, { type: "start-session" }> | null>(null);
  /** نموذج الجلسة الجديدة؛ الافتراضي آخر نموذج استُخدم */
  const [startModel, setStartModel] = useState(lastModel);
  /** جلسة نسأل المستخدم يؤكد حذفها */
  const [deleteFor, setDeleteFor] = useState<SessionInfo | null>(null);
  /** عدد الملفات غير المدموجة اللي أكّدها الخادم (هو المرجع لو اختلف عن قائمتنا) */
  const [deleteCount, setDeleteCount] = useState<number | undefined>();
  /** طلبنا تعديلات النسخة للحذف ولسا ما وصل الرد */
  const [deleteAskedAt, setDeleteAskedAt] = useState(0);
  /** «حفظ ودمج أولاً» من نافذة الحذف */
  const [mergeFor, setMergeFor] = useState<SessionInfo | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // «فتح الإعدادات» من بطاقة محرّك (مثل «يحتاج مفتاح API»)
  useEffect(() => onOpenSettingsRequest(() => setSettingsOpen(true)), []);
  const [theme, setTheme] = useTheme();
  const [alerts, setAlertsState] = useState(loadAlertSettings);
  const setAlerts = (a: AlertSettings) => {
    setAlertsState(a);
    saveAlertSettings(a);
  };
  const titleOf = useSessionTitles(sessions, feeds);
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

  // انتباه للإطار الأب (OLUZA Shell): أعداد فقط، عند تغيّر أحدها
  const working = list.some((s) => s.status === "running" && !lost[s.id]);
  useEffect(() => {
    postAttention(pendingTotal, working);
  }, [pendingTotal, working]);

  // الجلسة تنفتح تلقائياً فقط لما المستخدم ينشئها بنفسه (البدء من نافذة الجلسة الجديدة)؛ التحميل والاتصال يبقون على الشاشة الرئيسية
  const count = useRef(0);
  const startedAt = useRef(0);
  useEffect(() => {
    if (total > count.current && startedAt.current && Date.now() - startedAt.current < 30_000) {
      startedAt.current = 0;
      setActiveId(Object.values(sessions).reduce((a, b) => (b.createdAt > a.createdAt ? b : a)).id);
    }
    count.current = total;
  }, [total]); // eslint-disable-line react-hooks/exhaustive-deps

  // الجلسة المفتوحة انحذفت فعلاً من الخادم: ننسى معرّفها
  useEffect(() => {
    if (activeId && !sessions[activeId]) setActiveId(null);
  }, [activeId, sessions]);

  // سجل الجلسة يُحمّل من الخادم لما تنفتح (وبعد كل إعادة اتصال)
  const needsHistory = connected && !!active && !loaded[active.id];
  useEffect(() => {
    if (needsHistory && activeId) loadHistory(activeId);
  }, [needsHistory, activeId, loadHistory]);

  const startSession = (dir: string, engine: Engine = "claude-code") => {
    const d = dir.trim();
    if (!d) return;
    // رسالة عربية واضحة بدل فشل صامت إذا ثبت أن المحرّك غير جاهز؛ الخادم يتحقق أيضاً
    const st = engines?.statuses.find((x) => x.engine === engine);
    const info = ENGINES.find((e) => e.id === engine);
    const label = info?.label ?? engine;
    if (st?.state === "needs-api-key") {
      setLocalError(`${label} يحتاج مفتاح API. أدخل المفتاح في الإعدادات.`);
      setSettingsOpen(true);
      return;
    }
    if (st?.state === "not-installed" || st?.state === "needs-login" || st?.state === "unsupported") {
      const cmd = st.state === "needs-login" ? st.loginCommand : st.installCommand;
      const what = st.state === "not-installed" ? "غير مثبّت على هذا الجهاز" : st.state === "needs-login" ? "يحتاج تسجيل دخول" : "إصداره غير مدعوم";
      setLocalError(`${engineToolName(engine)} ${what}. شغّل في الطرفية: ${cmd} ثم افتح قائمة المحرّك واضغط «إعادة الفحص».`);
      return;
    }
    if (info?.requiresReady && st?.state !== "ready") {
      setLocalError(`${label} غير جاهز بعد. افتح قائمة المحرّك واضغط «إعادة الفحص».`);
      return;
    }
    setLocalError(null);
    setCwd(d);
    lsSet("kecode.cwd", d);
    // نافذة جديدة تبدأ بآخر نموذج استُخدم (تغيير المحرّك داخلها يحافظ على اختيارها)
    if (!starting) setStartModel(lastModel());
    // نفحص المجلد أولاً (git؟ تعديلات غير محفوظة؟) ونعرض نافذة البدء
    setStarting({ dir: d, engine });
    send({ type: "inspect-folder", path: d });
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

  const error = localError ?? lastError;

  return (
    <div className="app">
      <Sidebar
        sessions={list}
        activeId={activeId}
        lost={lost}
        connected={connected}
        username={username}
        titleOf={titleOf}
        onSelect={setActiveId}
        onNewSession={(dir) => startSession(dir)}
        onPickFolder={() => setPicker("new")}
        onDeleteSession={requestDelete}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="main">
        {error && (
          <div className="app-error" role="alert">
            <span>{error}</span>
            {localError && (
              <button type="button" className="icon-btn small" aria-label="إغلاق" onClick={() => setLocalError(null)}>
                <IconClose size={16} />
              </button>
            )}
          </div>
        )}
        {active ? (
          <SessionView
            key={active.id}
            session={active}
            title={titleOf(active)}
            lost={!!lost[active.id]}
            feed={feeds[active.id] ?? []}
            send={send}
            sendPrompt={server.sendPrompt}
            connected={connected}
            engines={engines}
            checking={checking}
            changes={changes[active.id]}
            result={result?.sessionId === active.id ? result : null}
            onClearResult={server.clearResult}
            onPickFolder={() => setPicker("session")}
            onPickEngine={(engine) => startSession(projectDir(active), engine)}
            sessions={list}
            commands={server.commands[active.id]}
            fetchCommands={server.fetchCommands}
            usage={server.usage[active.id]}
            onOpenSettings={() => setSettingsOpen(true)}
            models={models}
          />
        ) : (
          <Welcome
            sessions={list}
            engines={engines}
            checking={checking}
            connected={connected}
            onNewSession={() => setPicker("new")}
            onRecheck={() => send({ type: "check-engines" })}
            onOpenProject={(p) => p.sessions[0] && setActiveId(p.sessions[0].id)}
          />
        )}
      </main>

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
          models={models}
          onPickModel={setStartModel}
          onSaveCopy={(copyFiles) => send({ type: "set-project-config", path: starting.dir, copyFiles })}
          onStart={(isolation: Isolation, copyFiles) => {
            const withModel = !!ENGINES.find((e) => e.id === starting.engine)?.models;
            if (withModel) rememberModel(startModel);
            const cmd: Extract<ClientCommand, { type: "start-session" }> = { type: "start-session", cwd: starting.dir, engine: starting.engine, isolation, ...(copyFiles?.length ? { copyFiles } : {}), ...(withModel ? { model: startModel } : {}) };
            setStarting(null);
            // إعدادات المشروع لـ Claude بس: أول مرة على المجلد (أو خادم MCP جديد) نسأل قبل البدء
            if (starting.engine === "claude-code" && needsTrustPrompt(folderInfo?.trust)) return setTrustPending(cmd);
            startedAt.current = Date.now();
            send(cmd);
          }}
        />
      )}

      {trustPending && folderInfo?.trust && (
        <TrustDialog
          info={folderInfo.trust}
          onClose={() => setTrustPending(null)}
          onDecide={(decision, mcp) => {
            startedAt.current = Date.now();
            send({ ...trustPending, trust: { decision, ...(decision === "trusted" ? { mcp } : {}) } });
            setTrustPending(null);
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
            send({ type: "merge-workspace", sessionId: mergeFor.id, message });
            setMergeFor(null);
          }}
        />
      )}

      {settingsOpen && (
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
          onClose={() => setSettingsOpen(false)}
        />
      )}

      <FolderPicker
        open={picker !== null}
        initialPath={picker === "session" && active ? projectDir(active) : picker === "dialog" && starting ? starting.dir : cwd}
        listing={dirListing}
        requestList={(path) => send({ type: "list-dir", path })}
        chooseLabel={picker === "session" ? "فتح جلسة في هذا المجلد" : "اختيار هذا المجلد"}
        onClose={() => setPicker(null)}
        onChoose={(path) => {
          if (picker === "session") startSession(path, active?.engine);
          else if (picker === "dialog" && starting) {
            // الاختيار يعبّي حقل المجلد فقط ويفحصه؛ البدء بيد المستخدم (زر «بدء الجلسة»)
            const d = path.trim();
            setCwd(d);
            lsSet("kecode.cwd", d);
            setStarting({ ...starting, dir: d });
            send({ type: "inspect-folder", path: d });
          }
          else startSession(path);
          setPicker(null);
        }}
      />
    </div>
  );
}

export function SessionView(props: {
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
  result?: WorkspaceResult | null;
  onClearResult?: () => void;
  onPickFolder: () => void;
  onPickEngine: (e: Engine) => void;
  /** كل الجلسات (نافذة /usage تجمع منها المشروع) */
  sessions: SessionInfo[];
  /** أوامر المحرّك وسكلزه لهذي الجلسة (undefined = ما انجابت) */
  commands?: EngineCommand[];
  fetchCommands: (sessionId: string) => Promise<EngineCommand[]>;
  /** آخر تقرير /usage لهذي الجلسة */
  usage?: UsageReport;
  onOpenSettings: () => void;
  models: ModelChoice[];
}) {
  const { session, feed, send } = props;
  const ws = session.workspace;
  const supportsModels = !!ENGINES.find((e) => e.id === session.engine)?.models;
  const endRef = useRef<HTMLDivElement>(null);
  const busy = isBusy(session.status);
  const unusable = unusableReason(session);
  // الدمج أو الحذف شغّال: الكتابة والموافقات مقفلة حتى يرجع الخادم بالنتيجة
  const workspaceOp = workspaceOpLabel(session);
  const offline = !props.connected;
  // الانقطاع يقفل الموافقات والإجابات كمان: الضغطة كانت تضيع بصمت والبطاقة تبقى معلّقة
  const lock = workspaceOp ?? (offline ? OFFLINE_MESSAGE : null);
  const worktree = activeWorktree(session) && !props.lost;
  // اللوحة مفتوحة افتراضياً (حسب التصميم) وتنحفظ حالتها
  const [showChanges, setShowChangesState] = useState(() => lsGet("kecode.panel") !== "0");
  const setShowChanges = (v: boolean) => {
    setShowChangesState(v);
    lsSet("kecode.panel", v ? "1" : "0");
  };
  const [merging, setMerging] = useState(false);
  /** لوحة الطرفية (Ctrl+`)؛ فتح طرفية جديدة معطّل للجلسة المنقطعة أو المنتهية أو بدون اتصال */
  const [showTerminal, setShowTerminal] = useState(false);
  const terminalBlock = props.lost ? "الجلسة منقطعة؛ ما تنفتح لها طرفية." : unusable ?? workspaceOp ?? (offline ? OFFLINE_MESSAGE : null);
  const terminalUnavailable = !!props.lost || !!unusable;
  useEffect(() => {
    // التقاط (capture) قبل الطرفية نفسها، فالاختصار يشتغل والتركيز داخلها
    const onKey = (e: KeyboardEvent) => {
      if (!isTerminalToggle(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setShowTerminal((v) => (v ? false : !terminalUnavailable));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [terminalUnavailable]);
  /** نوافذ أوامر Kecode: /usage و/help */
  const [showUsage, setShowUsage] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const engineLabel = ENGINES.find((e) => e.id === session.engine)?.label ?? session.engine;
  /** أوامر Kecode اللي ينفّذها الأب (غير /model اللي في مربع الكتابة) */
  const kecodeCommand = (name: "clear" | "usage" | "settings" | "help") => {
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
  /** طلبنا تغييرات ولسا ما وصل الرد */
  const [askedAt, setAskedAt] = useState(0);
  const loadingChanges = askedAt > (props.changes?.at ?? 0);
  const requestChanges = () => {
    setAskedAt(Date.now());
    send({ type: "get-changes", sessionId: session.id });
  };
  const turns = feed.filter((f) => f.kind === "turn" || f.kind === "shell").length;

  useEffect(() => {
    // أقواس المعقوفة مهمة: كروم الحديث يرجّع Promise من scrollIntoView، وReact يعامل أي قيمة راجعة كدالة تنظيف
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [feed.length]);

  // اللوحة مفتوحة: نحدّثها بعد كل دور أو أمر غيّر ملفات
  useEffect(() => {
    if (showChanges && worktree) requestChanges();
  }, [showChanges, turns]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = feed.filter((f) => (f.kind === "edit" || f.kind === "request") && f.state === "pending");
  const { bulk, risky } = splitBulk(pending, session.cwd);
  const installRunning = !!session.install?.running;

  return (
    <>
      <header className="topbar">
        {/* يمين: أين أنا */}
        <div className="topbar-where">
          <nav aria-label="المسار" className="crumbs">
            <span className="crumb-project">
              <IconFolder size={16} />
              <bdi dir="ltr" className="mono">
                {folderName(ws?.originalDir ?? session.cwd)}
              </bdi>
            </span>
            <span className="crumb-sep" aria-hidden="true">
              ›
            </span>
            <h1>{props.title}</h1>
          </nav>
          <div className="badges">
            <span className="pill engine">
              <i aria-hidden="true" />
              {engineName(session.engine)}
            </span>
            {session.restored && (
              <span className="pill restored" title="تلف ملف بيانات هذه الجلسة فأُعيد بناؤها من سجلها. المحادثة والمجلد والمحرّك كما كانت، والتكلفة من آخر دور مسجّل.">
                مستعادة
              </span>
            )}
            {ws?.mode === "worktree" && (
              <span className="pill branch" title={ws.originalDir}>
                <IconBranch size={13} />
                <bdi dir="ltr" className="mono ink">
                  {ws.branch}
                </bdi>
                <span>من</span>
                <bdi dir="ltr" className="mono">
                  {ws.baseBranch ?? "HEAD منفصل"}
                </bdi>
              </span>
            )}
          </div>
        </div>

        {/* يسار: الاستهلاك ثم الإجراءات */}
        <div className="topbar-end">
          {supportsModels && (
            <span className="pill model" title="النموذج للرسائل الجاية">
              {modelLabel(session.model, props.models)}
            </span>
          )}
          <UsageBar usage={session.usage} />
          {worktree && <span className="vsep" aria-hidden="true" />}
          <div className="topbar-actions">
            <button
              type="button"
              className={`icon-btn ${showTerminal ? "on" : ""}`}
              aria-label="الطرفية"
              aria-expanded={showTerminal}
              aria-keyshortcuts="Control+`"
              disabled={terminalUnavailable && !showTerminal}
              title={terminalUnavailable ? terminalBlock ?? undefined : showTerminal ? "إخفاء الطرفية (Ctrl+`)" : "الطرفية (Ctrl+`)"}
              onClick={() => setShowTerminal(!showTerminal)}
            >
              <IconTerminal size={18} />
            </button>
            {worktree && (
              <button type="button" className={`icon-btn ${showChanges ? "on" : ""}`} aria-label="لوحة التغييرات" aria-expanded={showChanges} title={showChanges ? "إخفاء لوحة التغييرات" : "إظهار لوحة التغييرات"} onClick={() => setShowChanges(!showChanges)}>
                <IconPanel size={18} />
              </button>
            )}
            {worktree && (
              <button
                type="button"
                className="btn primary merge"
                disabled={busy || installRunning || !!lock}
                title={busy ? "أوقف الجلسة أولاً" : installRunning ? "تثبيت الحزم شغّال" : lock ?? "commit في النسخة ثم دمج في الفرع الأصلي"}
                onClick={() => {
                  requestChanges();
                  setMerging(true);
                }}
              >
                <IconMerge size={16} />
                حفظ ودمج
              </button>
            )}
          </div>
        </div>
      </header>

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
      {props.result && (
        <div className={`ws-result ${props.result.ok ? "ok" : "bad"}`} role="status">
          <span>{props.result.message}</span>
          <button type="button" className="icon-btn small" aria-label="إغلاق" onClick={props.onClearResult}>
            <IconClose size={16} />
          </button>
        </div>
      )}

      {merging && worktree && (
        <MergeDialog
          session={session}
          changes={loadingChanges ? undefined : props.changes}
          onClose={() => setMerging(false)}
          onMerge={(message) => {
            setMerging(false);
            props.onClearResult?.();
            send({ type: "merge-workspace", sessionId: session.id, message });
          }}
        />
      )}

      {showUsage && <UsageDialog session={session} sessions={props.sessions} report={props.usage} onClose={() => setShowUsage(false)} />}
      {showHelp && <HelpDialog items={buildMenu(props.commands ?? [])} engineLabel={engineLabel} loading={!props.commands} onClose={() => setShowHelp(false)} />}

      <div className="work">
        <section aria-label="المحادثة" className="chat">
          <div className="chat-scroll">
            <div className="chat-col">
              {feed.length === 0 && (
                <div className="session-empty">
                  <strong>من أين نبدأ الآن؟</strong>
                </div>
              )}
              <ActionLock.Provider value={lock}>
                <Feed feed={feed} sessionId={session.id} cwd={session.cwd} engine={session.engine} worktree={worktree} running={session.status === "running"} send={send} />
              </ActionLock.Provider>
              <div ref={endRef} />
            </div>
          </div>

          <footer className="composer">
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
            <Composer
              busy={busy}
              disabled={props.lost || !!unusable || !!workspaceOp}
              disabledHint={unusable ?? workspaceOp ?? undefined}
              offline={offline}
              cwd={ws?.originalDir ?? session.cwd}
              engine={session.engine}
              onSend={(text, attachments) => props.sendPrompt(session.id, text, attachments)}
              onStop={() => send({ type: "interrupt", sessionId: session.id })}
              onPickFolder={props.onPickFolder}
              onPickEngine={props.onPickEngine}
              engines={props.engines}
              checking={props.checking}
              onRecheck={() => send({ type: "check-engines" })}
              model={session.model}
              models={props.models}
              onPickModel={(model) => send({ type: "set-model", sessionId: session.id, model })}
              commands={props.commands}
              loadCommands={() => props.fetchCommands(session.id)}
              onKecodeCommand={kecodeCommand}
            />
          </footer>
          {showTerminal && (
            <Suspense fallback={<div className="term-panel term-loading">جاري تحميل الطرفية…</div>}>
              <TerminalPanel sessionId={session.id} send={send} disabled={terminalBlock} onClose={() => setShowTerminal(false)} />
            </Suspense>
          )}
        </section>

        {showChanges && worktree && <ChangesPanel session={session} changes={props.changes} loading={loadingChanges} busy={busy} send={send} onRefresh={requestChanges} onClose={() => setShowChanges(false)} />}
      </div>
    </>
  );
}

/** مربع الاستهلاك: ↑ مدخلات ↓ مخرجات (التسميات لقارئ الشاشة فقط). التكلفة تبقى في الحالة وتظهر في /usage والإعدادات */
export function UsageBar({ usage }: { usage: UsageTotals }) {
  const compact = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  return (
    <dl className="usage" aria-label="استهلاك الجلسة" dir="ltr" title={`من الكاش: ${num(usage.cacheReadTokens)} · مدخلات: ${num(usage.inputTokens)} · مخرجات: ${num(usage.outputTokens)}`}>
      <div className="usage-tok">
        <dt className="sr-only">مدخلات</dt>
        <span aria-hidden="true">↑</span>
        <dd>{compact(usage.inputTokens)}</dd>
      </div>
      <div className="usage-tok">
        <dt className="sr-only">مخرجات</dt>
        <span aria-hidden="true">↓</span>
        <dd>{compact(usage.outputTokens)}</dd>
      </div>
    </dl>
  );
}
