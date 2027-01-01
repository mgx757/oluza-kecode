import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { engineCaps, type PrFailure, type Preferences, ENGINES, type ApprovalMode, type Attachment, type Engine, type EngineCommand, type ModelChoice, type ProjectTask, type SessionInfo } from "@seework/shared";
import { buildMenu, canCompact } from "./commands";
import { ContextCard } from "./ContextCard";
import { DragBar } from "./DragBar";
import { HelpDialog } from "./CommandDialogs";
import { ChecksBar } from "./Checks";
import { ReviewBar, reviewEngines } from "./Review";
import { NO_PR_COMMENTS, PrComments, type PrCommentResult } from "./PrReview";
import { sessionMode } from "./approvalMode";
import { Composer, type ComposerDraft } from "./Composer";
import { ActionLock, Feed } from "./Chat";
import { PendingApprovalBar } from "./PendingApprovalBar";
import { RunErrorCard } from "./RunErrorCard";
import { rememberModel } from "./models";
import { EXTERNAL_REL, externalHref } from "./safeUrl";
import { PlanCard } from "./PlanCard";
import { OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN } from "./promptAck";
import { IconBrain, IconClose, IconGlobe, IconMerge, IconPanel, IconPullRequest, IconTasks, IconTerminal } from "./icons";
import { TasksPanel } from "./Tasks";
import { PackagesCard } from "./PackagesCard";
import { ProblemCard } from "./ProblemCard";
import { EngineAlert } from "./EngineAlert";
import { hasUnmerged, LineEndingsHint, UnmergedBar } from "./UnmergedBar";
import { checkState } from "./delivery";
import { type LineNote } from "./diffModel";
import { useStickToEnd } from "./useStickToEnd";
import { QueueList } from "./Queue";
import { MergeReviewCard, type MergeReviewAction } from "./MergeReview";
import { activeWorktree, closedCopyNote, isBusy, mergeBlockReason, unusableReason, workspaceOpLabel } from "./sessionUi";
import { type ListPreferences } from "./titles";
import { type ChangesInfo, type EnginesInfo, type FeedItem, type TasksInfo, type WorkspaceResult } from "./useServer";
import { engineSwitched, isEngineSwitch, useFreshTurn } from "./chatLayout";
import { MessageRail } from "./MessageRail";
import { ChatHero } from "./seework/ChatHero";
import { ChatUsage } from "./seework/ChatUsage";
import { ariaShortcut, isShortcut, shortcutLabel } from "./shortcuts";
import { SwChangesInspector } from "./seework/ChangesInspector";
import { SeeworkUi } from "./seework/ui";
import { ApprovalDock, InspectorSlot, QuestionDock } from "./seework/inspectorSlot";
import { ArtkUi } from "./seework/design";
import { TurnSummaryCard, latestSummary } from "./TurnSummary";
import { isPendingApproval, pendingCardKeys } from "./chatModel";
import { composerText as tx, isEnglish, serverText } from "./composerLocale";
import { BrowserPanel, useBrowserView } from "./BrowserPanel";
import { DiffPage, FilesPage, LinkedPrsPage, PrPage } from "./SidePanel";
import { PanelPageContext, sidePanelStore } from "./sidePanelStore";
import { MediaScope } from "./mediaScope";
import { browserStore } from "./browserStore";
import { isRemoteMode } from "./deviceAuth";
import { TerminalPanel } from "./TerminalPanel";
import { ChangesPanel } from "./Workspace";
import { OutboxBubbles, OutboxContext } from "./OutboxView";
import type { OutboxItem } from "./outbox";
import type { ServerClient } from "./serverClient";

type Send = ServerClient["actions"]["send"];

export const NO_NOTES: LineNote[] = [];

/** مرفق من الصندوق يرجع ملف في المربع */
export function attachmentFile(a: Attachment): File {
  const bin = atob(a.dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], a.name, { type: a.mime });
}

/** المفتاح يتغيّر من الكمبيوتر بس، فما نعرض الصف على الجوال المربوط */
export const needsKey = (engine: string, key: { saved: boolean } | null) => !!engineCaps(engine).subscriptionKey && key?.saved === false && !isRemoteMode();

/** آخر سؤال عن نماذج المزوّدين من قائمة النماذج */
let modelsAsked = 0;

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
  onDraftChange?: (change: (draft: ComposerDraft) => ComposerDraft) => void;
  onPickEngine: (e: Engine, model?: string) => void;
  /** كل الجلسات (نافذة /usage تجمع منها المشروع) */
  sessions: SessionInfo[];
  /** أوامر المحرّك وSkills حقته لهذي الجلسة (undefined = ما انجابت) */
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
  /** button: زرها جنب استهلاك المحادثة (الجوال زره في الشريط السفلي) */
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
  const mergeBlock = mergeBlockReason(session, props.connected) ?? (switchingEngine ? tx("جارٍ تبديل المحرّك…", "Switching engine…") : null);
  const { showChanges, onShowChanges: setShowChanges } = props;
  // ARTK1: صندوق «تعديلات الوكيل» داخل لوحة البيئة يسار المحادثة بدل ما يطفو فوقها
  const inspectorSlot = useContext(InspectorSlot);
  /** ARTK1: الصفحة المفتوحة في القائمة اليسار. null = تصميم ثاني */
  const panelPage = useContext(PanelPageContext);
  const panelScope = useMemo(() => ({ sessionId: session.id, send }), [session.id, send]);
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
  const terminalBlock = props.lost ? tx("الجلسة منقطعة؛ لا يمكن فتح طرفية لها.", "The session is disconnected; no terminal can open for it.") : unusable ?? closedCopy ?? workspaceOp ?? (session.planMode ? tx("الطرفية معطّلة أثناء التخطيط.", "The terminal is disabled while planning.") : offline ? tx(OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN) : null);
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

  // بمفتاحها مو بآخر عنصر: الدور السريع يوصل أول خطوة مع الرسالة نفسها
  const lastMine = useMemo(() => [...feed].reverse().find((f) => f.kind === "user")?.key, [feed]);
  const spacerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const railItems = useMemo(() => feed.flatMap((f) => (f.kind === "user" ? [{ key: f.key, text: f.text, steered: !!f.steered }] : [])), [feed]);
  const ownTurns = railItems.filter((m) => !m.steered);
  const settle = useFreshTurn(spacerRef, { count: ownTurns.length, key: ownTurns.at(-1)?.key });
  // رسالة المستخدم نفسه تنزّله لآخر المحادثة دائماً؛ غيرها بس لو كان عند آخرها
  const { away, toEnd, follow } = useStickToEnd(endRef, settle);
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
  const browserProps = {
    sessionId: session.id,
    send,
    connected: props.connected,
    chatText: () => JSON.stringify(feed.slice(-150)),
    chatSize: feed.length,
    ...(props.onDraftChange ? { onReport: (text: string) => props.onDraftChange!((d) => ({ ...d, text: d.text.trim() ? `${d.text.trimEnd()}\n\n${text}` : text })) } : {}),
  };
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
          {tx("تنبيه: الجلسة لا تُحفظ على القرص حالياً، فستضيع إذا أُعيد تشغيل الخادم. التفاصيل في السجل (pnpm logs).", "Warning: the session isn't being saved to disk right now, so it will be lost if the server restarts. Details are in the log (pnpm logs).")}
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
          disabled={props.onReviewMerge ? mergeBlock : tx("افتح «حفظ ودمج» مرة أخرى للمتابعة.", "Open “Save and merge” again to continue.")}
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
              title={mergeBlock ?? tx("يجلب آخر الفرع الأصلي إلى نسخة الجلسة، ويحل الوكيل التعارض فيها. لا يتغيّر مشروعك.", "Brings the latest original branch into the session copy, and the agent resolves the conflicts there. Your project doesn't change.")}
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
            {inspectorSlot && panelPage && panelPage !== "env" && createPortal(
              <MediaScope.Provider value={panelScope}>
                {(panelPage === "browser" || panelPage === "device") && <BrowserPanel key={`${session.id}:${panelPage}`} page={panelPage} {...browserProps} onClose={() => sidePanelStore.close(panelPage)} />}
                {panelPage === "files" && <FilesPage key={`${session.id}:${session.cwd}`} sessionId={session.id} send={send} connected={props.connected} stamp={`${turns}:${session.cwd}`} />}
                {panelPage === "diff" && <DiffPage key={session.id} session={session} changes={props.changes} loading={loadingChanges} send={send} connected={props.connected} stamp={String(turns)} onOpenFull={props.onReviewChanges} />}
                {panelPage === "pr" && <PrPage session={session} send={send} disabled={lock} busy={busy} block={mergeBlock ?? undefined} failures={props.prFailures} onOpenPr={worktree ? props.onOpenPr : undefined} />}
                {panelPage === "linked" && <LinkedPrsPage session={session} chats={props.sessions ?? []} send={send} connected={props.connected} onOpenChat={(id) => props.onSelectSession?.(id)} />}
              </MediaScope.Provider>,
              inspectorSlot,
            )}
            {inspectorSlot && (!panelPage || panelPage === "env") && createPortal(
              <>
                <ContextCard session={session} preferences={props.preferences} onCompact={onCompact} disabled={busy || offline || !!props.lost || !!workspaceOp || !!unusable || !!session.planMode} />
                {turns > 0 && turnTools && <ActionLock.Provider value={lock}>{turnTools}</ActionLock.Provider>}
                {panelSummary && <TurnSummaryCard docked summary={panelSummary.summary} cwd={session.cwd} {...(panelSummary.earlier ? { note: tx("من دور سابق", "from an earlier turn") } : {})} />}
                {panelSummary && edited && <DragBar name="env-summary" axis="y" of="previous" min={64} rest={150} label={tx("اسحب لتغيير الارتفاع، وانقر نقرتين لإعادته", "Drag to change the height, double-click to reset")} />}
                {/* التغييرات تطلع لما يعدّل الوكيل ملفات أو يتبدّل المحرّك */}
                {(edited || switched) && <SwChangesInspector docked session={session} changes={edited ? props.changes : undefined} loading={loadingChanges} note={switched ? tx(`تم التبديل إلى ${engineLabel}`, `Switched to ${engineLabel}`) : undefined} onClose={() => setShowChanges(false)} onOpenFull={props.onReviewChanges} />}
              </>,
              inspectorSlot,
            )}
            {props.seework && showChanges && worktree && !inspectorSlot && (
              <SwChangesInspector session={session} changes={props.changes} loading={loadingChanges} onClose={() => setShowChanges(false)} onReview={props.onOpenReview} onOpenFull={props.onReviewChanges} />)}
            <div className="chat-col">
              {(props.seework ? feed.every(isEngineSwitch) : feed.length === 0) && (
                <ChatHero engine={session.engine} engines={props.engines} model={session.model} modelsOf={props.modelsOf} disabled={!props.connected || busy || !!session.switchingEngine} onPick={(engine, model) => props.onPickEngine(engine, model)} onPickModel={(model) => {
                  rememberModel(model, session.engine);
                  send({ type: "set-model", sessionId: session.id, model });
                }} />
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
                  waitingFor={workspaceOp ?? (session.install?.running ? tx("بعد تثبيت الحزم", "After packages are installed") : null) ?? (switchingEngine ? tx("جارٍ تبديل المحرّك…", "Switching engine…") : null)}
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
            {!isRemoteMode() && <RunErrorCard key={`run-${session.id}`} sessionId={session.id} connected={!offline && !props.lost} busy={busy || !!workspaceOp} disabled={unusable ?? undefined} send={send} onFix={(text) => props.sendPrompt(session.id, text, [])} />}
            {props.seework && <div ref={setQuestionDockEl} className="q-dock-slot empty:hidden" />}
            <Composer
              busy={busy}
              working={session.status === "running" && !offline && !props.lost}
              // الدمج وتبديل المحرّك يوقفون الإرسال مؤقتاً بس: الرسائل تنضاف للانتظار. الحذف ينهي الجلسة فيقفل المربع
              disabled={props.lost || !!unusable || session.workspaceOp === "deleting"}
              queueMode={busy || !!workspaceOp || switchingEngine || !!session.queue?.length}
              held={!!workspaceOp || switchingEngine}
              onQueue={(text) => send({ type: "queue-add", sessionId: session.id, text, ...(session.model ? { model: session.model } : {}) })}
              disabledHint={switchingEngine ? tx("جارٍ تبديل المحرّك…", "Switching engine…") : unusable ?? workspaceOp ?? undefined}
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
              modelsOf={props.modelsOf}
              engines={props.engines}
              model={session.model}
              models={props.models}
              onLoadModels={engineCaps(session.engine).preloadModels ? () => send({ type: "get-models", sessionId: session.id }) : undefined}
              onOpenModels={() => {
                // Ollama أو LM Studio ممكن اشتغل بعد فتح SeeWork: نسأل مع فتح القائمة، مو أكثر من مرة في الدقيقة
                if (isRemoteMode() || Date.now() - modelsAsked < 60_000) return;
                modelsAsked = Date.now();
                send({ type: "providers-check" });
              }}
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
          </footer>
          {showTerminal && (
              <TerminalPanel sessionId={session.id} send={send} disabled={terminalBlock} onClose={() => setShowTerminal(false)} {...(props.seework ? { seework: true } : {})} />
          )}
        </section>

        {showBrowser && !panelPage && !isRemoteMode() && (
          <DragBar name="browser-size" axis="x" of="next" min={280} rest={330} label={tx("اسحب لتغيير العرض، وانقر نقرتين لإعادته", "Drag to change the width, double-click to reset")} />
        )}
        {showBrowser && !panelPage && !isRemoteMode() && (
          <BrowserPanel key={session.id} {...browserProps} onClose={() => browserStore.patch(session.id, { open: false })} />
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
