import { useEffect, useId, useRef, useState } from "react";
import { ENGINES, engineToolName, needsTrustPrompt, type ApprovalMode, type Attachment, type ClientCommand, type Engine, type EngineCommand, type Isolation, type ModelChoice, type SessionInfo } from "@kecode/shared";
import { loadAlertSettings, saveAlertSettings, type AlertSettings } from "./alerts";
import { buildMenu } from "./commands";
import { HelpDialog, UsagePage } from "./CommandDialogs";
import { FullAccessDialog } from "./ApprovalModeUi";
import { ackFullAccess, defaultApprovalMode, needsFullAccessConfirm, sessionMode } from "./approvalMode";
import { Composer, type ComposerDraft } from "./Composer";
import { ActionLock, ApprovalActionButton, Feed } from "./Chat";
import { PlanCard } from "./PlanCard";
import { FolderPicker } from "./FolderPicker";
import { OFFLINE_MESSAGE } from "./promptAck";
import { IconClose, IconTerminal, IconWarn } from "./icons";
import { costLabel } from "./cost";
import { useDismiss } from "./useDismiss";
import { isTerminalToggle } from "./keys";
import { onOpenSettingsRequest } from "./EngineUi";
import { SettingsDialog } from "./Settings";
import { TrustDialog } from "./TrustDialog";
import { CloneDialog } from "./CloneDialog";
import { Sidebar } from "./Sidebar";
import { lastModel, rememberModel } from "./models";
import { splitBulk } from "./risk";
import { activeWorktree, isBusy, lsGet, lsSet, num, unusableReason, workspaceOpLabel } from "./sessionUi";
import { isScratch, projectDir } from "./sidebarModel";
import { useTheme } from "./theme";
import { useSessionTitles } from "./titles";
import { useAlerts } from "./useAlerts";
import { parseCwdParam, postAttention } from "./embed";
import { useServer, type ChangesInfo, type EnginesInfo, type FeedItem, type WorkspaceResult } from "./useServer";
import { Welcome } from "./Welcome";

import { TerminalPanel } from "./TerminalPanel";
import { ChangesPanel, DeleteSessionDialog, MergeDialog, StartDialog, UndoDialog } from "./Workspace";

const PANEL_KEY = "kecode.panel";

type Send = ReturnType<typeof useServer>["send"];
type PickerMode = "new" | "session" | "dialog";

export function App() {
  const server = useServer();
  const { sessions, feeds, lost, loaded, connected, lastError, dirListing, engines, checking, folderInfo, nativeFolder, changes, confirm, result, undoConfirm, models, send, loadHistory, deleteSession, deleting } = server;
  const [localError, setLocalError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(() => lsGet("kecode.activeSession"));
  const [drafts, setDrafts] = useState<Record<string, ComposerDraft>>({});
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
  /** بدء مباشر في مشروع (بلا نافذة بدء): ينتظر رد فحص المجلد ليقرر لزوم نافذة الثقة */
  const [directStart, setDirectStart] = useState<{ dir: string; cloned?: boolean } | null>(null);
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

  useEffect(() => {
    if (activeId) lsSet("kecode.activeSession", activeId);
    else lsSet("kecode.activeSession", "");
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
    const label = info?.label ?? engine;
    if (st?.state === "needs-api-key") {
      setLocalError(`${label} يحتاج مفتاح API. أدخل المفتاح في الإعدادات.`);
      setSettingsOpen(true);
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
    return true;
  };

  /** محادثة سريعة: تبدأ فوراً بلا مشروع ولا نافذة بدء (الخادم ينشئ لها مجلداً مؤقتاً) */
  const startQuickChat = (engine: Engine = "claude-code") => {
    if (!engineReady(engine)) return;
    const withModel = !!ENGINES.find((e) => e.id === engine)?.models;
    startedAt.current = Date.now();
    send({ type: "start-session", cwd: "", scratch: true, engine, approvalMode: defaultApprovalMode(), ...(withModel ? { model: lastModel() } : {}) });
  };

  const startSession = (dir: string, engine: Engine = "claude-code") => {
    const d = dir.trim();
    if (!d) return;
    if (!engineReady(engine)) return;
    setCwd(d);
    lsSet("kecode.cwd", d);
    // نافذة جديدة تبدأ بآخر نموذج استُخدم (تغيير المحرّك داخلها يحافظ على اختيارها)
    if (!starting) setStartModel(lastModel());
    // نفحص المجلد أولاً (git؟ تعديلات غير محفوظة؟) ونعرض نافذة البدء
    setStarting({ dir: d, engine });
    send({ type: "inspect-folder", path: d });
  };

  /** جلسة جديدة في مشروع تبدأ فوراً وتنفتح: Claude والنموذج الأخير، والعزل يقرره الخادم. نفحص المجلد أولاً فقط عشان نافذة «الثقة بالمجلد» */
  const startProject = (dir: string, opts: { cloned?: boolean } = {}) => {
    const d = dir.trim();
    if (!d) return;
    const engine: Engine = "claude-code";
    if (!engineReady(engine)) return;
    setCwd(d);
    lsSet("kecode.cwd", d);
    setDirectStart({ dir: d, ...(opts.cloned ? { cloned: true } : {}) });
    send({ type: "inspect-folder", path: d });
  };
  useEffect(() => {
    if (!directStart || !folderInfo) return;
    const cmd: Extract<ClientCommand, { type: "start-session" }> = { type: "start-session", cwd: directStart.dir, engine: "claude-code", model: lastModel(), approvalMode: defaultApprovalMode() };
    setDirectStart(null);
    // مستودع مستنسخ للتو غير موثوق: نافذة الثقة قبل أول جلسة حتى لو ما فيه إعدادات Claude، وما نوثقه تلقائياً أبداً
    const fresh = !!directStart.cloned && !!folderInfo.trust && folderInfo.trust.decision === null;
    setTrustCloned(fresh);
    if (fresh || needsTrustPrompt(folderInfo.trust)) return setTrustPending(cmd);
    startedAt.current = Date.now();
    send(cmd);
  }, [folderInfo]); // eslint-disable-line react-hooks/exhaustive-deps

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

  /** «حفظ ودمج» من قائمة الجلسة: نفتح الجلسة (النتيجة تظهر فيها) ونجيب التعديلات للنافذة */
  const requestMerge = (s: SessionInfo) => {
    setActiveId(s.id);
    send({ type: "get-changes", sessionId: s.id });
    setMergeFor(s);
  };
  const toggleChangesFor = (s: SessionInfo) => {
    if (s.id === activeId) return setShowChanges(!showChanges);
    setActiveId(s.id);
    setShowChanges(true);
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

  /** «وصول كامل» ينتظر التأكيد (مرة لكل جلسة) */
  const [fullFor, setFullFor] = useState<SessionInfo | null>(null);
  /** تغيير وضع الموافقات: من حبة مربع الكتابة أو قائمة ⋯ للجلسة */
  const setApprovalMode = (s: SessionInfo, mode: ApprovalMode) => {
    if (needsFullAccessConfirm(s.id, mode)) return setFullFor(s);
    send({ type: "set-approval-mode", sessionId: s.id, mode });
  };

  const error = localError ?? lastError;

  return (
    <div className="app">
      <Sidebar
        sessions={list}
        activeId={activeId}
        lost={lost}
        connected={connected}
        titleOf={titleOf}
        onSelect={setActiveId}
        onNewSession={startProject}
        onQuickChat={() => startQuickChat()}
        onPickFolder={openFolder}
        onClone={() => setCloneOpen(true)}
        onDeleteSession={requestDelete}
        onMergeSession={requestMerge}
        onToggleChanges={toggleChangesFor}
        onSetApprovalMode={setApprovalMode}
        showChanges={showChanges}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenUsage={() => setUsageOpen({})}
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
            showChanges={showChanges}
            onShowChanges={setShowChanges}
            onPickFolder={() => setPicker("session")}
            onSelectSession={setActiveId}
            draft={drafts[active.id]}
            onDraftChange={(change) => setDrafts((current) => ({
              ...current,
              [active.id]: change(current[active.id] ?? { text: "", files: [], sending: false }),
            }))}
            onPickEngine={(engine) => (isScratch(active) ? startQuickChat(engine) : startSession(projectDir(active), engine))}
            sessions={list}
            commands={server.commands[active.id]}
            fetchCommands={server.fetchCommands}
            onOpenUsage={() => setUsageOpen({ sessionId: active.id })}
            onOpenSettings={() => setSettingsOpen(true)}
            models={models}
            onSetApprovalMode={(mode) => setApprovalMode(active, mode)}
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
            const cmd: Extract<ClientCommand, { type: "start-session" }> = { type: "start-session", cwd: starting.dir, engine: starting.engine, isolation, approvalMode: defaultApprovalMode(), ...(copyFiles?.length ? { copyFiles } : {}), ...(withModel ? { model: startModel } : {}) };
            setStarting(null);
            // إعدادات المشروع لـ Claude بس: أول مرة على المجلد (أو خادم MCP جديد) نسأل قبل البدء
            if (starting.engine === "claude-code" && needsTrustPrompt(folderInfo?.trust)) return setTrustPending(cmd);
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

      {trustPending && folderInfo?.trust && (
        <TrustDialog
          info={folderInfo.trust}
          cloned={trustCloned}
          onClose={() => {
            setTrustPending(null);
            setTrustCloned(false);
          }}
          onDecide={(decision, mcp) => {
            startedAt.current = Date.now();
            send({ ...trustPending, trust: { decision, ...(decision === "trusted" ? { mcp } : {}) } });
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

      {usageOpen && (
        <UsagePage
          page={server.usagePage}
          session={usageOpen.sessionId ? sessions[usageOpen.sessionId] : undefined}
          sessions={list}
          lastTurn={usageOpen.sessionId ? [...(feeds[usageOpen.sessionId] ?? [])].reverse().find((item): item is Extract<FeedItem, { kind: "turn" }> => item.kind === "turn") : undefined}
          loading={!server.usagePage || !!server.usagePage.pending}
          onRefresh={() => send({ type: "get-usage-page" })}
          onClose={() => setUsageOpen(null)}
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
        initialPath={picker === "session" && active && !isScratch(active) ? projectDir(active) : picker === "dialog" && starting ? starting.dir : cwd}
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
          else startProject(path);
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
  /** لوحة التغييرات (الحالة عند الأب لأن زر إظهارها في قائمة الجلسة) */
  showChanges: boolean;
  onShowChanges: (v: boolean) => void;
  onPickFolder: () => void;
  onSelectSession: (id: string) => void;
  draft?: ComposerDraft;
  onDraftChange?: (change: (draft: ComposerDraft) => ComposerDraft) => void;
  onPickEngine: (e: Engine) => void;
  /** كل الجلسات (نافذة /usage تجمع منها المشروع) */
  sessions: SessionInfo[];
  /** أوامر المحرّك وسكلزه لهذي الجلسة (undefined = ما انجابت) */
  commands?: EngineCommand[];
  fetchCommands: (sessionId: string) => Promise<EngineCommand[]>;
  /** صفحة الاستهلاك (/usage) */
  onOpenUsage?: () => void;
  onOpenSettings: () => void;
  models: ModelChoice[];
  onSetApprovalMode?: (mode: ApprovalMode) => void;
}) {
  const { session, feed, send } = props;
  const ws = session.workspace;
  const endRef = useRef<HTMLDivElement>(null);
  const busy = isBusy(session.status);
  const unusable = unusableReason(session);
  // الدمج أو الحذف شغّال: الكتابة والموافقات مقفلة حتى يرجع الخادم بالنتيجة
  const workspaceOp = workspaceOpLabel(session);
  const offline = !props.connected;
  const supportsEffort = session.engine === "claude-code" || session.engine === "codex";
  // الانقطاع يقفل الموافقات والإجابات كمان: الضغطة كانت تضيع بصمت والبطاقة تبقى معلّقة
  const lock = workspaceOp ?? (offline ? OFFLINE_MESSAGE : null);
  const worktree = activeWorktree(session) && !props.lost;
  const { showChanges, onShowChanges: setShowChanges } = props;
  // عنوان الجلسة يظهر في عنوان تبويب المتصفح فقط
  useEffect(() => {
    document.title = `${props.title} · Kecode`;
    return () => {
      document.title = "Kecode";
    };
  }, [props.title]);
  /** لوحة الطرفية (Ctrl+`)؛ فتح طرفية جديدة معطّل للجلسة المنقطعة أو المنتهية أو بدون اتصال */
  const [showTerminal, setShowTerminal] = useState(false);
  const terminalBlock = props.lost ? "الجلسة منقطعة؛ ما تنفتح لها طرفية." : unusable ?? workspaceOp ?? (session.planMode ? "الطرفية معطّلة أثناء التخطيط." : offline ? OFFLINE_MESSAGE : null);
  const terminalUnavailable = !!props.lost || !!unusable || !!session.planMode;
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
  /** نافذة /help (و/usage صفحة على مستوى التطبيق) */
  const [showHelp, setShowHelp] = useState(false);
  const engineLabel = ENGINES.find((e) => e.id === session.engine)?.label ?? session.engine;
  /** أوامر Kecode اللي ينفّذها الأب (غير /model اللي في مربع الكتابة) */
  const kecodeCommand = (name: "clear" | "usage" | "settings" | "help") => {
    if (name === "clear") return void send({ type: "clear-session", sessionId: session.id });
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

  useEffect(() => {
    // أقواس المعقوفة مهمة: كروم الحديث يرجّع Promise من scrollIntoView، وReact يعامل أي قيمة راجعة كدالة تنظيف
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [feed.length]);

  // اللوحة مفتوحة: نحدّثها بعد كل دور أو أمر غيّر ملفات
  useEffect(() => {
    if (showChanges && worktree) requestChanges();
  }, [showChanges, turns]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = feed.filter((f) => f.kind === "edit" || f.kind === "request").filter((f) => f.state === "pending");
  const { bulk, risky } = splitBulk(pending, session.cwd);
  const availableBulk = bulk.filter((item) => !item.submitted);

  return (
    <>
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

      {showHelp && <HelpDialog items={buildMenu(session.planMode ? [] : props.commands ?? [])} engineLabel={engineLabel} loading={!session.planMode && !props.commands} onClose={() => setShowHelp(false)} />}

      <div className="work">
        <section aria-label="المحادثة" className="chat">
          <div className="chat-tools">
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
            <UsageButton usage={session.usage} engine={session.engine} restored={!!session.restored} />
          </div>
          <div className="chat-scroll">
            <div className="chat-col">
              {feed.length === 0 && (
                <div className="session-empty">
                  <strong>من أين نبدأ الآن؟</strong>
                </div>
              )}
              <ActionLock.Provider value={lock}>
                <Feed feed={feed} sessionId={session.id} cwd={session.cwd} engine={session.engine} worktree={worktree} running={session.status === "running"} turnStartedAt={session.turnStartedAt} send={send} />
              </ActionLock.Provider>
              {session.pendingPlan && <PlanCard key={session.pendingPlan.id} plan={session.pendingPlan} sessionId={session.id} disabled={busy || !!lock || !!props.lost || !!unusable} send={send} />}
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
                  <ApprovalActionButton action="approve" label={risky.length ? `موافقة على ${num(availableBulk.length)} من الطلبات غير الخطرة` : "موافقة على كل الطلبات المتاحة"} disabled={!!lock || !availableBulk.length} lock={lock} onClick={() => availableBulk.forEach((p) => send({ type: "approve", sessionId: session.id, id: p.key }))} />
                )}
              </div>
            )}
            <Composer
              busy={busy}
              disabled={props.lost || !!unusable || !!workspaceOp}
              disabledHint={unusable ?? workspaceOp ?? undefined}
              offline={offline}
              cwd={ws?.originalDir ?? session.cwd}
              scratch={!!ws?.scratch}
              engine={session.engine}
              onSend={(text, attachments) => props.sendPrompt(session.id, text, attachments)}
              onStop={() => send({ type: "interrupt", sessionId: session.id })}
              onPickFolder={props.onPickFolder}
              sessions={props.sessions}
              onSelectSession={props.onSelectSession}
              draft={props.draft}
              onDraftChange={props.onDraftChange}
              onPickEngine={props.onPickEngine}
              engines={props.engines}
              checking={props.checking}
              onRecheck={() => send({ type: "check-engines" })}
              model={session.model}
              models={props.models}
              onPickModel={(model) => send({ type: "set-model", sessionId: session.id, model })}
              effort={session.effort}
              effortOptions={session.effortOptions}
              onLoadEffort={supportsEffort ? () => send({ type: "get-effort-options", sessionId: session.id }) : undefined}
              onPickEffort={supportsEffort ? (effort) => send({ type: "set-effort", sessionId: session.id, effort }) : undefined}
              commands={props.commands}
              loadCommands={() => props.fetchCommands(session.id)}
              onKecodeCommand={kecodeCommand}
              approvalMode={sessionMode(session)}
              planMode={!!session.planMode}
              onTogglePlan={session.pendingPlan ? undefined : () => send({ type: "set-plan-mode", sessionId: session.id, enabled: !session.planMode })}
              onPickApprovalMode={props.onSetApprovalMode}
            />
          </footer>
          {showTerminal && (
              <TerminalPanel sessionId={session.id} send={send} disabled={terminalBlock} onClose={() => setShowTerminal(false)} />
          )}
        </section>

        {showChanges && worktree && <ChangesPanel session={session} changes={props.changes} loading={loadingChanges} busy={busy || !!session.planMode} send={send} onRefresh={requestChanges} onClose={() => setShowChanges(false)} />}
      </div>
    </>
  );
}

/** تجاوز التكلفة هذا الحد (بالدولار) يلوّن أيقونة الاستهلاك بلون التنبيه */
export const COST_WARN_USD = 1;

/** زر الاستهلاك العائم: أيقونة تحذير تفتح نافذة صغيرة بالتكلفة والمدخلات والمخرجات والكاش */
export function UsageButton({ usage, engine, restored }: { usage: SessionInfo["usage"]; engine: Engine; restored?: boolean }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const id = useId();
  useDismiss(wrapRef, open, () => setOpen(false));
  const over = (usage.costUsd ?? 0) > COST_WARN_USD;
  return (
    <div className="usage-wrap" ref={wrapRef}>
      <button type="button" className={`icon-btn usage-btn ${over ? "over" : ""}`} aria-label="استهلاك الجلسة" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} title={`استهلاك الجلسة${over ? " (تجاوزت $1)" : ""}${restored ? " · مستعادة" : ""}`} onClick={() => setOpen((v) => !v)}>
        <IconWarn size={18} />
      </button>
      {open && (
        <div id={id} role="dialog" aria-label="استهلاك الجلسة" className="popover usage-pop">
          <dl className="usage-list">
            <dt>التكلفة</dt>
            <dd dir="ltr">{costLabel(usage.costUsd, engine)}</dd>
            <dt>المدخلات</dt>
            <dd dir="ltr">{num(usage.inputTokens)}</dd>
            <dt>المخرجات</dt>
            <dd dir="ltr">{num(usage.outputTokens)}</dd>
            <dt>الكاش (قراءة)</dt>
            <dd dir="ltr">{num(usage.cacheReadTokens)}</dd>
            <dt>الكاش (كتابة)</dt>
            <dd dir="ltr">{num(usage.cacheCreationTokens)}</dd>
          </dl>
          {restored && <p className="usage-note muted">مستعادة: أُعيد بناء الجلسة من سجلها بعد تلف ملفها؛ التكلفة من آخر دور مسجّل.</p>}
        </div>
      )}
    </div>
  );
}
