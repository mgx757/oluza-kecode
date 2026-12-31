import { appRequestText } from "./appControl";
import { createContext, useContext, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ENGINES, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, isReadOnlyCommand, isSensitivePath, sensitiveTargets, modelLabel, riskLevel, type ClientCommand, type CommandRisk, type DelegationRunning, type EditFile, type Engine, type PendingEdit, type PendingTool } from "@seework/shared";
import { FEED_WINDOW, FEED_WINDOW_MOBILE, buildBlocks, currentActivity, feedWindowStart, foldActivity, isFailedCommand, isPendingApproval, isPendingDecision, isReadTool, isSearchTool, pendingCardKeys, summarizeActivity, type Block, type RequestItem } from "./chatModel";
import { DiffStats, DiffView, addedText, diffCounts, diffText } from "./DiffView";
import { EngineIcon, IconCompress, IconRetry, IconCheck, IconChevron, IconChevronStart, IconClose, IconCopy, IconFile, IconInfo, IconPaperclip, IconPin, IconSearch, IconTerminal, IconWarn, SeeWorkMark } from "./icons";
import { ariaShortcut, shortcutLabel } from "./shortcuts";
import { bulkApprovable, cardKeyAction, extraCommandInput, focusCard, requestCommand, requestPath, requestRisks } from "./risk";
import { addDraftFiles, buildAnswers, buildAttachments, canAttach, emptyDraft, parseAnswer, removeDraftFile, setOther, submitsOnEnter, toggleOption, activeFiles, type Draft } from "./questionModel";
import { formatSize } from "./attachments";
import { Markdown } from "./Markdown";
import { TasksAddedCard } from "./TasksAdded";
import { HiddenCharsWarning, Reveal } from "./hiddenChars";
import { SensitiveBadge } from "./SensitiveBadge";
import { num } from "./sessionUi";
import { useNow } from "./ticker";
import { elapsedSince, formatElapsed } from "./turnTimer";
import type { Decision, FeedItem } from "./useServer";
import { liveReplies } from "./liveReply";
import { InstallCard, ShellCard } from "./Workspace";
import { ChecksCard } from "./Checks";
import { AgentPlanCard, CheckpointLine } from "./AgentPlan";
import { MemoryProposalCard } from "./MemoryProposal";
import { ReviewCard } from "./Review";
import { TurnSummaryCard, relPath, turnSummaries } from "./TurnSummary";
import { replyRevs, turnMedia } from "./media";
import { MediaGrid, MediaRev, MediaScope } from "./MediaView";
import { AlertMark } from "./AlertMark";
import { EngineErrorMessage } from "./EngineErrorMessage";
import { failedPrompts, isEngineSwitch } from "./chatLayout";
import { continuePrompt, NetworkRetry, QuietNote, retryableError } from "./TurnStatus";
import { DelegationBlock, DelegationRequestCard, SubAgent, SubAgentTag } from "./Delegation";
import { composerText as tx, serverText } from "./composerLocale";
import { UndoDecision, queuedDecisionText, useQueuedDecision } from "./OutboxView";
import { guardDecision, useArmed } from "./armDelay";
import { useMobile } from "./mobile";
import { createPortal } from "react-dom";
import { QuestionPanel } from "./QuestionPanel";
import { QuestionDock } from "./seework/inspectorSlot";
import { useSeework } from "./seework/ui";
import { ArtkUi } from "./seework/design";
import { Ms } from "./seework/Ms";
import { SW_BADGE, SW_BODY_MUTED, SW_CARD, SW_CHIP, SW_ICON_BTN, SW_INPUT, SW_INSET, SW_LABEL, SW_OPTION, SW_TITLE, SW_BTN_PRIMARY } from "./seework/cardUi";

type Send = (cmd: ClientCommand) => void;

/**
 * سبب قفل أزرار الموافقة والرفض والإجابة (دمج أو حذف شغّال، أو الاتصال مقطوع)؛ null = مفتوحة.
 * الضغطة وقت القفل كانت تضيع بصمت، فنعطّل الزر ونعرض السبب بدلها
 */
export const ActionLock = createContext<string | null>(null);
/** false أول 500ms بعد ظهور البطاقة: أزرار القرار واختصاراتها ما تقبل شي (armDelay.ts) */
export const DecisionArmed = createContext(true);

function LockNote({ lock }: { lock: string | null }) {
  return lock ? <span className="muted small-text" role="status">{lock}</span> : null;
}

/** زر أيقونة ينسخ نصاً؛ يتحول لعلامة صح لحظة بعد النسخ */
export function CopyIconButton({ text, label = tx("نسخ", "Copy") }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn small"
      aria-label={done ? tx("تم النسخ", "Copied") : label}
      title={done ? tx("تم النسخ", "Copied") : label}
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
    >
      {done ? <IconCheck size={16} /> : <IconCopy size={16} />}
    </button>
  );
}

/** سطر «انتقل السياق من X إلى Y»: تضغطه فيبيّن النص اللي انرسل للمحرّك الجديد بالضبط */
export function HandoffLine(props: { item: Extract<FeedItem, { kind: "handoff" }> }) {
  const { item } = props;
  const from = ENGINES.find((e) => e.id === item.from)?.label ?? item.from;
  const to = ENGINES.find((e) => e.id === item.to)?.label ?? item.to;
  const size = item.chars.toLocaleString("en-US");
  return (
    <details className="msg notice handoff">
      <summary>
        {item.superseded
          ? tx(`لم يصل السياق إلى ${to}، واستُبدل بالنقل الكامل`, `Context didn’t reach ${to}; a full handoff replaced it`)
          : tx(`انتقل السياق إلى ${to}`, `Context passed to ${to}`)}
      </summary>
      <p className="handoff-facts">
        {item.superseded
          ? tx(`فشل استئناف جلسة ${to}، فلم يصله ما حدث بعده مع ${from}.`, `Resuming ${to}’s session failed, so it didn’t get what happened with ${from} since it left.`)
          : item.since
          ? tx(`ما حدث بعده مع ${from}.`, `What happened with ${from} since it left.`)
          : item.from === item.to
          ? tx("انتقلت المحادثة إلى مشروعها الجديد.", "The conversation moved to its new project.")
          : tx(`من ${from}.`, `From ${from}.`)}
        {" "}{tx(`عدد الرسائل: ${item.messages}، والحجم: ~${size} حرف.`, `Messages: ${item.messages}, size: ~${size} chars.`)}
      </p>
      <pre className="handoff-text" dir="auto">{item.text}</pre>
    </details>
  );
}

/** سطر «تغيّرت إعدادات الثقة» مع زر يعيد تشغيل المحرّك (الخادم يرفض لو الدور شغّال، والرد يطلع خطأ في المحادثة) */

function RestartNotice(props: { text: string; onRestart: () => void }) {
  const [sent, setSent] = useState(false);
  return (
    <div className="msg notice notice-action">
      <span>{serverText(props.text)}</span>
      <button
        type="button"
        className="btn small"
        disabled={sent}
        onClick={() => {
          setSent(true);
          props.onRestart();
        }}
      >
        {sent ? tx("طلبت إعادة التشغيل", "Restart requested") : tx("إعادة التشغيل الآن", "Restart now")}
      </button>
    </div>
  );
}

/** داخل سطر نشاط مفتوح: تفاصيل البطاقة (الـ diff والمدخلات) مفتوحة من البداية، الضغطة على السطر تكفي */
const InActivity = createContext(false);

/** مسار في سطر واحد: نسبي لمجلد الجلسة، ولو طويل ينقص من أوله (اسم الملف يبقى ظاهراً)؛ الكامل في title */
function LinePath({ path, cwd, text }: { path: string; cwd: string; text?: string }) {
  return <span className="path-end mono tools-sum" dir="rtl" title={path}><bdi dir="ltr"><Reveal text={text ?? relPath(path, cwd)} /></bdi></span>;
}

/** أيقونة استخدام أداة واسمها وهدفها، في سطر واحد (سطر نشاط، أو النشاط الشغّال الآن) */
function ToolLine({ tool, target, cwd }: { tool: string; target: string; cwd: string }) {
  return (
    <>
      {isSearchTool(tool) ? <IconSearch size={14} /> : isReadTool(tool) ? <IconFile size={14} /> : <IconTerminal size={14} />}
      {isReadTool(tool) ? <span>{tx("قراءة", "Read")}</span> : isSearchTool(tool) ? <span>{tx("بحث عن", "Search for")}</span> : <bdi className="mono">{tool}</bdi>}
      {target && (isReadTool(tool) ? <LinePath path={target} cwd={cwd} /> : <bdi dir="ltr" className="mono tools-sum" title={target}><Reveal text={target} /></bdi>)}
    </>
  );
}

/** سطر نشاط منتهي داخل الملخص: عنوانه، والضغط عليه يفتح بطاقته كاملة (الـ diff، أو الأمر، أو الملفات مع «تراجع») */
function ActivityRow({ item, cwd, renderItem }: { item: FeedItem; cwd: string; renderItem: (item: FeedItem) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const stats = useMemo(() => {
    if (item.kind !== "edit") return null;
    const all = [item.edit, ...(item.edit.more ?? [])].map(editStats);
    return all.some((s) => !s) ? null : all.reduce((a, s) => ({ added: a!.added + s!.added, removed: a!.removed + s!.removed }), { added: 0, removed: 0 });
  }, [item]);
  // استخدام أداة بدون طلب موافقة: ما عندنا عنه غير هذا السطر
  if (item.kind === "assistant") return <li className="activity-said">{renderItem(item)}</li>;
  if (item.kind === "tool") return <li className="activity-row"><ToolLine tool={item.tool} target={item.summary} cwd={cwd} /></li>;
  const failed = isFailedCommand(item);
  const state = item.kind === "edit" || item.kind === "request" || item.kind === "delegation-request" ? item.state : "approved";
  const code = item.kind === "request" ? item.exit?.code : undefined;
  let line: React.ReactNode = null;
  if (item.kind === "request") line = <ToolLine tool={item.request.tool} target={readTarget(item.request)} cwd={cwd} />;
  else if (item.kind === "edit") {
    const files = 1 + (item.edit.more?.length ?? 0);
    const { filePath, movePath } = item.edit;
    line = (
      <>
        <IconFile size={14} />
        <span>{files > 1 ? tx(`تغييرات في ${num(files)} ملفات`, `Changes in ${files} files`) : editTitle(item.edit)}</span>
        <LinePath path={filePathLabel(item.edit)} cwd={cwd} text={movePath ? `${relPath(filePath, cwd)} → ${relPath(movePath, cwd)}` : relPath(filePath, cwd)} />
        {stats && <DiffStats {...stats} />}
      </>
    );
  } else if (item.kind === "shell") {
    line = (
      <>
        <IconTerminal size={14} />
        <span>{item.note === "changed" ? tx(`ملفات غيّرها الأمر: ${num(item.files.length)}`, `Files changed by the command: ${item.files.length}`) : tx("تغييرات الأمر غير معروفة", "Command changes unknown")}</span>
        <bdi dir="ltr" className="mono tools-sum" title={item.command}><Reveal text={item.command} /></bdi>
      </>
    );
  } else if (item.kind === "thinking") line = <><IconInfo size={14} /><span>{tx("التفكير", "Thinking")}</span></>;
  else if (item.kind === "delegation-request") line = <><EngineIcon engine={item.engine} size={14} /><span>{tx("طلب تفويض", "Delegation request")}</span><bdi className="tools-sum" dir="auto">{item.task}</bdi></>;
  return (
    <li className={`activity-row ${failed ? "failed" : ""}`}>
      <button type="button" className="activity-row-head" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        {line}
        {failed && <span className="edit-state rejected">{code ? tx(`فشل (رمز ${code})`, `Failed (exit ${code})`) : tx("فشل", "Failed")}</span>}
        {state !== "approved" && <span className={`edit-state ${state}`}>{stateText(state)}</span>}
        {open ? <IconChevron size={14} /> : <IconChevronStart size={14} />}
      </button>
      {open && (
        <div id={id} className="activity-detail">
          <InActivity.Provider value={true}>
            {item.kind === "thinking" ? <div className="thinking-body"><Markdown text={item.text} /></div> : renderItem(item)}
          </InActivity.Provider>
        </div>
      )}
    </li>
  );
}

/**
 * أنشطة الدور المنتهية في سطر ملخص واحد؛ الضغط يفتح سطراً لكل نشاط، وكل سطر يفتح تفاصيله.
 * وهي مطوية تبقى سطور الأوامر الفاشلة ظاهرة، وشارة لو انوافق تلقائياً على أمر خطر
 */
function ActivityGroup({ items, cwd, renderItem }: { items: FeedItem[]; cwd: string; renderItem: (item: FeedItem) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const failed = items.filter(isFailedCommand);
  const risky = useMemo(() => items.filter((it) => it.kind === "request" && it.auto && it.state === "approved" && riskLevel(requestRisks(it.request, cwd)) === "danger").length, [items, cwd]);
  const shown = open ? items : failed;
  return (
    <div className="tools activity">
      <button type="button" className="tools-toggle" aria-expanded={open} aria-controls={shown.length ? id : undefined} onClick={() => setOpen((v) => !v)}>
        <span>{summarizeActivity(items)}</span>
        {risky > 0 && <span className="risk-badge"><IconWarn size={14} />{tx(`${num(risky)} خطر، تمت الموافقة عليه تلقائياً`, `${risky} risky, auto-approved`)}</span>}
        {open ? <IconChevron size={16} /> : <IconChevronStart size={16} />}
      </button>
      {shown.length > 0 && (
        <ol id={id} className="tools-list" aria-label={open ? tx("أنشطة الدور", "Turn activity") : tx("أوامر فشلت", "Failed commands")}>
          {shown.map((it) => <ActivityRow key={it.key} item={it} cwd={cwd} renderItem={renderItem} />)}
        </ol>
      )}
    </div>
  );
}

/** كم ننتظر قبل عرض بطاقة معلّقة والجلسة «تعمل» */
export const SETTLE_MS = 400;

/**
 * الموافقة التلقائية: الطلب يوصل معلّقاً وينحل بعده بلحظة، فبطاقة كاملة تطلع وتختفي مع كل أداة وتنقز المحادثة.
 * طول ما الجلسة «تعمل» (الخادم ما أعلن انتظار قرارك) ننتظر لحظة قبل عرضها. طلب ينتظرك فعلاً يغيّر الحالة فتنعرض فوراً،
 * وبعد المهلة تنعرض في كل الأحوال. مؤقّت تسليح الأزرار يبدأ من ظهورها
 */
function Settle({ hold, children }: { hold: boolean; children: React.ReactNode }) {
  const [waiting, setWaiting] = useState(() => hold && typeof window !== "undefined");
  useEffect(() => {
    if (!waiting) return;
    if (!hold) return setWaiting(false);
    const t = setTimeout(() => setWaiting(false), SETTLE_MS);
    return () => clearTimeout(t);
  }, [hold, waiting]);
  return waiting && hold ? null : children;
}

function editTitle(f: EditFile | PendingEdit): string {
  if (f.tool === "Delete") return tx("حذف ملف", "Delete file");
  if (f.movePath) return tx("نقل ملف", "Move file");
  if (f.raw !== undefined) return tx("تعديل ملف", "Edit file");
  return (f.truncated ? !f.truncated.newFile : f.before) ? tx("تعديل ملف", "Edit file") : tx("ملف جديد", "New file");
}

const filePathLabel = (f: EditFile) => (f.movePath ? `${f.filePath} → ${f.movePath}` : f.filePath);

function editStats(f: EditFile): { added: number; removed: number } | null {
  if (f.truncated) return { added: f.truncated.added, removed: f.truncated.removed };
  if (f.raw !== undefined) return null;
  return diffCounts(f.before, f.after);
}

function editCopyText(f: EditFile): string {
  if (f.truncated) return "";
  return f.raw !== undefined ? f.raw : diffText(f.before, f.after);
}

/** محتوى ملف واحد في بطاقة التعديل: diff، أو ملخص لو مقطوع، أو التغيير الخام لو ما قدرنا نطبّقه */
function EditBody({ file, pending }: { file: EditFile; pending: boolean }) {
  const cut = file.truncated;
  if (cut) {
    return (
      <div className="card-note">
        {tx("التعديل كبير، فحُفظ ملخصه فقط بدون المحتوى:", "The edit is large, so only its summary was saved, without content:")} <bdi dir="ltr">+{num(cut.added)} / −{num(cut.removed)}</bdi> {tx("سطر (تقريبي).", "lines (approximate).")}
      </div>
    );
  }
  if (file.raw !== undefined) {
    return (
      <>
        <div className="card-note">{tx("تعذّر تطبيق هذا التغيير على الملف الحالي، فهذا التغيير كما أرسله المحرّك. راجعه قبل أن تقرر.", "This change couldn't be applied to the current file, so it's shown as the engine sent it. Review it before deciding.")}</div>
        <pre className="tool-input" dir="ltr">
          <Reveal text={file.raw} />
        </pre>
      </>
    );
  }
  return <DiffView before={file.before} after={file.after} pending={pending} />;
}

const STATE_TEXT: Record<Decision, string> = { pending: "ينتظر موافقتك", approved: "تمت الموافقة", rejected: "مرفوض", cancelled: "أُلغي", restart: "أُلغي بسبب إعادة التشغيل" };
const STATE_TEXT_EN: Record<Decision, string> = { pending: "Awaiting your approval", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled", restart: "Cancelled by restart" };
/** وافق عليه الخادم حسب وضع الموافقات (جزئي أو كامل) */
export const AUTO_TEXT = "وافق تلقائياً";
const stateText = (state: Decision, auto?: boolean) => (auto && state === "approved" ? tx(AUTO_TEXT, "Auto-approved") : tx(STATE_TEXT[state], STATE_TEXT_EN[state]));

const submittedText = () => tx("أُرسل القرار…", "Decision sent…");

/** مكان البطاقة بين الطلبات المعلّقة في الجلسة (لزر «التالي») */
export interface PendingNav {
  index: number;
  total: number;
  nextKey: string;
}

/** «2 من 3 · التالي»: يظهر لما فيه أكثر من طلب معلّق في الجلسة */
function NextPending({ nav }: { nav?: PendingNav }) {
  if (!nav || nav.total < 2) return null;
  return (
    <span className="pending-nav">
      <span className="muted small-text">
        {tx(`${num(nav.index + 1)} من ${num(nav.total)}`, `${nav.index + 1} of ${nav.total}`)}
      </span>
      <button type="button" className="btn small" onClick={() => focusCard(nav.nextKey)}>
        {tx("التالي", "Next")}
      </button>
    </span>
  );
}

/**
 * البطاقة المعلّقة تاخذ التركيز لما توصل، بس لو المستخدم مو داخل شي ثاني (ما نسرق التركيز من مربع الكتابة).
 * التركيز التلقائي ما يرسم حلقة (لون الانتظار يكفي): data-auto-focus يبقى لين تطلع البطاقة من التركيز
 */
function useFocusWhenIdle(ref: React.RefObject<HTMLElement | null>, pending: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !pending || (document.activeElement && document.activeElement !== document.body)) return;
    el.dataset.autoFocus = "";
    el.addEventListener("focusout", () => delete el.dataset.autoFocus, { once: true });
    el.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Y/N على البطاقة المحددة؛ ما يشتغل داخل حقل كتابة ولا الطرفية */
function onCardKey(e: React.KeyboardEvent, enabled: boolean, armed: boolean, approve: () => void, reject: () => void, danger = false) {
  if (!enabled || e.target !== e.currentTarget || e.repeat || e.nativeEvent.isComposing) return;
  const action = cardKeyAction(e, danger);
  if (!action) return;
  // أول 500ms: المفتاح ينبلع (ما يروح لشي ثاني) وما يصير قرار
  e.preventDefault();
  guardDecision(armed, action === "approve" ? approve : reject);
}

export function ApprovalActionButton({ action, label, text, disabled, lock, armed: armedProp, onClick }: {
  action: "approve" | "reject";
  label: string;
  /** كلمة ظاهرة جنب الأيقونة (تبان على الجوال بس، mobile.css) */
  text?: string;
  disabled?: boolean;
  lock?: string | null;
  /** يتجاوز سياق DecisionArmed (شريط الموافقات له مؤقّته) */
  armed?: boolean;
  onClick: () => void;
}) {
  const armedCtx = useContext(DecisionArmed);
  const armed = armedProp ?? armedCtx;
  // aria-disabled مو disabled: الزر ما يفقد التركيز ولا يتغيّر شكله فجأة، بس الضغطة تنرمى
  return (
    <button type="button" className={`icon-btn small approval-action ${action}`} aria-label={label} title={lock ?? label} disabled={disabled}
      aria-disabled={!disabled && !armed ? true : undefined} data-arming={!disabled && !armed ? "" : undefined}
      onClick={() => guardDecision(armed, onClick)}>
      {action === "approve" ? <IconCheck size={16} /> : <IconClose size={16} />}
      {text && <span className="approval-action-text">{text}</span>}
    </button>
  );
}

function ApprovalActions({ disabled, lock, danger = false, group = false, groupApprove, target, foot = false, onApprove, onReject }: {
  disabled: boolean;
  /** الجوال: صف أسفل البطاقة، «رفض» في البداية و«موافق» في النهاية وبينهم المسافة كاملة */
  foot?: boolean;
  lock: string | null;
  danger?: boolean;
  group?: boolean;
  /** بطاقة القراءات: كم من المعلّق يدخل في «موافقة على الكل» */
  groupApprove?: GroupApprove;
  target?: string;
  onApprove: () => void;
  onReject: () => void;
}) {
  const approveLabel = danger ? tx("موافقة رغم الخطر", "Approve despite risk") : group ? groupApprove && groupApprove.count < groupApprove.of ? tx(`موافقة على ${num(groupApprove.count)} من ${num(groupApprove.of)} طلبات`, `Approve ${groupApprove.count} of ${groupApprove.of} requests`) : tx("موافقة على كل الطلبات المتاحة", "Approve all available requests") : target ? tx(`موافقة على ${target}`, `Approve ${target}`) : tx("موافقة", "Approve");
  const rejectLabel = group ? tx("رفض كل الطلبات المتاحة", "Reject all available requests") : target ? tx(`رفض ${target}`, `Reject ${target}`) : tx("رفض", "Reject");
  const approve = <ApprovalActionButton key="approve" action="approve" label={approveLabel} text={danger ? tx("موافقة رغم الخطر", "Approve anyway") : tx("موافق", "Approve")} disabled={disabled} lock={lock} onClick={onApprove} />;
  const reject = <ApprovalActionButton key="reject" action="reject" label={rejectLabel} text={tx("رفض", "Reject")} disabled={disabled} lock={lock} onClick={onReject} />;
  // ولا طلب يدخل في الموافقة الجماعية: زر الرفض بس، والموافقة من صف كل طلب
  const yes = groupApprove?.count === 0 ? null : approve;
  if (foot) return <div className="approval-foot" role="group" aria-label={tx("قرار الطلب", "Request decision")}>{[reject, yes]}</div>;
  return <div className="approval-actions" role="group" aria-label={tx("قرار الطلب", "Request decision")}>{danger ? [reject, yes] : [yes, reject]}</div>;
}

function ApprovalMeta({ cwd, engine, worktree, nav }: { cwd?: string; engine?: Engine; worktree?: boolean; nav?: PendingNav }) {
  // بطاقة من وكيل فرعي: محرّكه هو، بوسم «فرعي»
  const sub = useContext(SubAgent);
  const provider = ENGINES.find((item) => item.id === engine);
  if (!cwd && !provider && !sub && !worktree && (!nav || nav.total < 2)) return null;
  return (
    <div className="approval-meta">
      {sub ? <SubAgentTag engine={sub} /> : provider && <span className="approval-provider"><EngineIcon engine={provider.id} size={13} /><bdi>{provider.label}</bdi></span>}
      {cwd && <span className="approval-cwd"><span>{tx("مجلد العمل", "Working folder")}</span> <bdi dir="ltr" className="mono" title={cwd}><Reveal text={cwd} /></bdi></span>}
      {worktree && <span className="approval-worktree">{tx("نسخة الجلسة", "Session copy")}</span>}
      <NextPending nav={nav} />
    </div>
  );
}

/** تنبيه «خارج المشروع» (لون signal، مو أحمر): المسار في الشارة، وباقي المسارات في الـ title */
function OutsideBadge({ paths }: { paths: string[] }) {
  const first = paths[0];
  return (
    <span className="risk-badge outside" title={paths.length ? `${tx("خارج مجلد الجلسة:", "Outside the session folder:")}\n${paths.join("\n")}` : tx("خارج مجلد الجلسة", "Outside the session folder")}>
      <IconInfo size={14} />
      <span>{tx("خارج المشروع", "Outside the project")}</span>
      {first && (
        <bdi dir="ltr" className="mono risk-path">
          <Reveal text={first} />
        </bdi>
      )}
      {paths.length > 1 && <span>+{num(paths.length - 1)}</span>}
    </span>
  );
}

type GroupApprove = { count: number; of: number };

export function ApprovalFrame(props: {
  cardKey: string;
  state: Decision;
  statusText?: string;
  head: React.ReactNode;
  icon?: React.ReactNode;
  copyText?: string;
  cwd?: string;
  engine?: Engine;
  worktree?: boolean;
  risks?: CommandRisk[];
  nav?: PendingNav;
  auto?: boolean;
  submitted?: boolean;
  group?: boolean;
  groupApprove?: GroupApprove;
  details?: React.ReactNode;
  onApprove: () => void;
  onReject: () => void;
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState<boolean>();
  const inActivity = useContext(InActivity);
  const ref = useRef<HTMLElement>(null);
  const lock = useContext(ActionLock);
  // القرار انحفظ والاتصال مقطوع: البطاقة مقفلة عليه، وتبيّن «ينتظر الاتصال» مع «تراجع»
  const queuedItem = useQueuedDecision(props.cardKey);
  const queued = props.group ? undefined : queuedItem;
  const pending = props.state === "pending";
  const auto = !!props.auto && props.state === "approved";
  const showDetails = expanded ?? (!auto || inActivity);
  const disabled = !!lock || !!props.submitted;
  const level = riskLevel(props.risks ?? []);
  const danger = level === "danger";
  const outsidePaths = level === "outside" ? props.risks!.flatMap((r) => (r.path ? [r.path] : [])) : [];
  const detailsId = `approval-details-${props.cardKey}`;
  useFocusWhenIdle(ref, pending && !props.submitted);
  const armed = useArmed(pending && !props.submitted && !queued);
  /** ولا طلب في بطاقة القراءات يدخل في «موافقة على الكل»: بدون زر موافقة وبدون Y */
  const noApprove = props.groupApprove?.count === 0;
  const partial = props.groupApprove && props.groupApprove.count < props.groupApprove.of ? props.groupApprove : undefined;
  // على الجوال الأزرار تنزل لأسفل البطاقة (بعد التفاصيل)، كبيرة ومتباعدة
  const mobile = useMobile();
  const sw = useSeework();
  const artk = useContext(ArtkUi);
  if (sw && artk) {
    // ARTK1 (stitch_/_1 Compact Approval Card): صف واحد فيه الدرع والعنوان وزرّي القرار، والتفاصيل تحته.
    // نفس منطق SeeWork بالضبط: التسليح، والقفل، والصندوق، والمخاطر، والاختصارات Y وN.
    const statusText = pending && queued ? queuedDecisionText(queued) : pending && props.submitted ? submittedText() : props.statusText ?? stateText(props.state, auto);
    const badge = pending
      ? "shrink-0 rounded-md bg-warning-container px-1.5 py-0.5 font-label text-label-sm text-on-warning-container"
      : props.state === "approved"
        ? "shrink-0 rounded-md bg-success-container px-1.5 py-0.5 font-label text-label-sm text-on-success-container"
        : "shrink-0 rounded-md bg-light-surface-container dark:bg-dark-surface-container px-1.5 py-0.5 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";
    const decide = (fn: () => void) => () => guardDecision(armed, fn);
    // مثل التصميم: الـ diff مقفول من البداية (الملفات وأعداد الأسطر ظاهرة في جسم البطاقة)، وينفتح من الزر جنب العنوان
    const artkOpen = expanded ?? false;
    const arming = !disabled && !armed;
    const approveText = danger ? tx("موافقة رغم الخطر", "Approve anyway") : partial ? tx(`موافقة على ${num(partial.count)} من ${num(partial.of)}`, `Approve ${partial.count} of ${partial.of}`) : props.group ? tx("موافقة على الكل", "Approve all") : tx("موافقة", "Approve");
    return (
      <DecisionArmed.Provider value={armed}>
      <article
        ref={ref}
        id={`card-${props.cardKey}`}
        data-artk1-approval=""
        className={`rounded-xl border ${danger && pending ? "border-light-error/60 dark:border-dark-error/60" : "border-light-outline-variant dark:border-dark-outline-variant"} bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-md overflow-hidden`}
        tabIndex={pending && !props.submitted ? 0 : undefined}
        aria-keyshortcuts={pending && !disabled && armed ? (danger || noApprove ? ariaShortcut("reject") : `${ariaShortcut("approve")} ${ariaShortcut("reject")}`) : undefined}
        data-arming={pending && !armed ? "" : undefined}
        onKeyDown={(e) => onCardKey(e, pending && !disabled, armed, props.onApprove, props.onReject, danger || noApprove)}
      >
        <header className="px-gutter-sm py-1.5 flex items-center justify-between gap-gutter-sm">
          <div className="flex items-center gap-gutter-sm min-w-0">
            <span className={`inline-flex size-6 items-center justify-center rounded-md shrink-0 ${danger ? "bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container" : "bg-warning-container/80 text-on-warning-container"}`} aria-hidden="true">
              <Ms n="shield" className="text-icon-sm" />
            </span>
            <h3 className="min-w-0 font-label text-label-lg text-light-on-surface dark:text-dark-on-surface [overflow-wrap:anywhere]" data-approval-head="">{props.head}</h3>
            {props.details && (
              <button type="button" aria-controls={detailsId} aria-expanded={artkOpen} onClick={() => setExpanded(!artkOpen)} title={artkOpen ? tx("إخفاء التفاصيل", "Hide details") : tx("عرض التفاصيل", "Show details")} aria-label={artkOpen ? tx("إخفاء التفاصيل", "Hide details") : tx("عرض التفاصيل", "Show details")} className="inline-flex items-center gap-1 rounded-md border border-light-outline-variant/70 dark:border-dark-outline-variant/70 bg-light-surface-container dark:bg-dark-surface-container px-1.5 py-0.5 font-mono text-mono-xs text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors shrink-0">
                <Ms n={artkOpen ? "expand_less" : "expand_more"} className="text-icon-sm" />
              </button>
            )}
          </div>
          {pending && !queued ? (
            <div className="flex items-center gap-gutter-xs shrink-0" data-decision-row="compact">
              <button type="button" disabled={disabled} aria-disabled={arming ? true : undefined} data-arming={arming ? "" : undefined} title={lock ?? undefined} onClick={decide(props.onReject)} className="h-7 inline-flex items-center gap-1 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-gutter-sm font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change">
                <span>{tx("رفض", "Reject")}</span>
                <kbd className="font-mono text-mono-2xs opacity-65" dir="ltr">{shortcutLabel("reject")}</kbd>
              </button>
              {!noApprove && (
                <button type="button" disabled={disabled} aria-disabled={arming ? true : undefined} data-arming={arming ? "" : undefined} title={lock ?? undefined} onClick={decide(props.onApprove)} className={`h-7 inline-flex items-center gap-1 rounded-lg px-gutter-sm font-label text-label-sm hover:opacity-90 transition-opacity duration-state-change ${danger ? "bg-light-error dark:bg-dark-error text-light-on-error dark:text-dark-on-error" : "bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary"}`}>
                  <Ms n="check" className="text-icon-sm" />
                  <span>{approveText}</span>
                  {!danger && <kbd className="font-mono text-mono-2xs opacity-80" dir="ltr">{shortcutLabel("approve")}</kbd>}
                </button>
              )}
            </div>
          ) : (
            <span className={badge} role="status">{statusText}</span>
          )}
        </header>
        <div className="px-gutter-sm pb-gutter-sm pt-0.5 space-y-gutter-sm">
          {danger && pending && (
            <ul className="space-y-gutter-xs rounded-lg bg-light-error-container dark:bg-dark-error-container px-gutter-md py-gutter-sm font-body text-body-sm text-light-on-error-container dark:text-dark-on-error-container" aria-label={tx("لماذا هذا الأمر خطر", "Why this command is risky")}>
              {props.risks!.map((r) => <li key={r.kind + r.label} dir="auto">{serverText(r.label)}</li>)}
            </ul>
          )}
          {level === "outside" && <OutsideBadge paths={outsidePaths} />}
          <div className="sw-approval-body">{props.children}</div>
          {props.details && artkOpen && <div id={detailsId} className="sw-approval-details">{props.details}</div>}
          {pending && lock && <div className="approval-lock"><LockNote lock={lock} /></div>}
          <div className="flex items-center justify-between gap-gutter-sm">
            <span className="min-w-0 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant [overflow-wrap:anywhere]" data-approval-meta="">
              <ApprovalMeta cwd={props.cwd} engine={props.engine} worktree={props.worktree} nav={pending ? props.nav : undefined} />
            </span>
            {pending && queued && <UndoDecision item={queued} />}
            {pending && !queued && <span className={badge} role="status">{statusText}</span>}
          </div>
        </div>
      </article>
      </DecisionArmed.Provider>
    );
  }
  if (sw) {
    // تصميم SeeWork (seework_1: card-action): نفس المنطق (التسليح، والصندوق، والقفل، والمخاطر)، markup التصميم
    const statusText = pending && queued ? queuedDecisionText(queued) : pending && props.submitted ? submittedText() : props.statusText ?? stateText(props.state, auto);
    const badge = pending
      ? "rounded-sm bg-warning-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-warning-container"
      : props.state === "approved"
        ? "rounded-sm bg-success-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-success-container"
        : "rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-gutter-xs font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";
    const decide = (fn: () => void) => () => guardDecision(armed, fn);
    const btnDisabled = disabled;
    return (
      <DecisionArmed.Provider value={armed}>
      <article
        ref={ref}
        id={`card-${props.cardKey}`}
        className="rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md space-y-gutter-md"
        tabIndex={pending && !props.submitted ? 0 : undefined}
        aria-keyshortcuts={pending && !disabled && armed ? (danger || noApprove ? ariaShortcut("reject") : `${ariaShortcut("approve")} ${ariaShortcut("reject")}`) : undefined}
        data-arming={pending && !armed ? "" : undefined}
        onKeyDown={(e) => onCardKey(e, pending && !disabled, armed, props.onApprove, props.onReject, danger || noApprove)}
      >
        <header className="flex items-center justify-between gap-gutter-sm">
          <div className="flex items-center gap-gutter-sm min-w-0">
            <Ms n="shield" className={`text-icon-md ${danger ? "text-light-error dark:text-dark-error" : "text-warning"}`} />
            {/* بدون قصّ: العنوان فيه اسم الأداة (أداة MCP اسمها طويل) */}
            <h3 className="min-w-0 font-title text-title-md text-light-on-surface dark:text-dark-on-surface [overflow-wrap:anywhere]" data-approval-head="">{props.head}</h3>
          </div>
          <span className={badge} role="status">{statusText}</span>
        </header>
        <div className="space-y-gutter-sm">
          {danger && pending && (
            <ul className="space-y-gutter-xs rounded-sm bg-light-error-container dark:bg-dark-error-container px-gutter-md py-gutter-sm font-body text-body-sm text-light-on-error-container dark:text-dark-on-error-container" aria-label={tx("لماذا هذا الأمر خطر", "Why this command is risky")}>
              {props.risks!.map((r) => <li key={r.kind + r.label} dir="auto">{serverText(r.label)}</li>)}
            </ul>
          )}
          {level === "outside" && <OutsideBadge paths={outsidePaths} />}
          <div className="sw-approval-body">{props.children}</div>
          {props.details && showDetails && <div id={detailsId} className="sw-approval-details">{props.details}</div>}
        </div>
        {pending && lock && <div className="approval-lock"><LockNote lock={lock} /></div>}
        {/* «رفض» في بداية صف القرار و«موافقة» في نهايته، بينهم عرض البطاقة كامل (كل بطاقات الموافقة في SeeWork) */}
        <footer className="space-y-gutter-sm pt-gutter-xs">
          <div className="flex items-center justify-between gap-gutter-sm">
            {/* بدون قصّ: مجلد العمل جزء من الأمر اللي ينفّذ، فيلتف بدل «…» */}
            <span className="min-w-0 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant [overflow-wrap:anywhere]" data-approval-meta="">
              <ApprovalMeta cwd={props.cwd} engine={props.engine} worktree={props.worktree} nav={pending ? props.nav : undefined} />
            </span>
            {props.details && (
              <button type="button" aria-controls={detailsId} aria-expanded={showDetails} onClick={() => setExpanded(!showDetails)} className="inline-flex size-7 items-center justify-center rounded-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container" aria-label={showDetails ? tx("إخفاء التفاصيل", "Hide details") : tx("عرض التفاصيل", "Show details")}>
                <Ms n={showDetails ? "expand_more" : "chevron_left"} className="text-icon-sm ms-flip" />
              </button>
            )}
          </div>
          {pending && (
          <div className="flex items-center justify-between gap-gutter-sm" data-decision-row="apart">
            {queued ? <UndoDecision item={queued} /> : (
              <>
                <button type="button" disabled={btnDisabled} aria-disabled={!btnDisabled && !armed ? true : undefined} data-arming={!btnDisabled && !armed ? "" : undefined} title={lock ?? undefined} onClick={decide(props.onReject)} className="rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change">
                  <span>{`${tx("رفض", "Reject")} (${shortcutLabel("reject")})`}</span>
                </button>
                {!noApprove && <button type="button" disabled={btnDisabled} aria-disabled={!btnDisabled && !armed ? true : undefined} data-arming={!btnDisabled && !armed ? "" : undefined} title={lock ?? undefined} onClick={decide(props.onApprove)} className={danger ? "rounded-sm bg-light-error dark:bg-dark-error px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-error dark:text-dark-on-error hover:opacity-90 transition-opacity duration-state-change" : "rounded-sm bg-light-primary dark:bg-dark-primary px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity duration-state-change"}>
                  <span>{danger ? tx("موافقة رغم الخطر", "Approve anyway") : `${partial ? tx(`موافقة على ${num(partial.count)} من ${num(partial.of)}`, `Approve ${partial.count} of ${partial.of}`) : props.group ? tx("موافقة على الكل", "Approve all") : tx("موافقة مرة واحدة", "Approve once")} (${shortcutLabel("approve")})`}</span>
                </button>}
              </>
            )}
          </div>
          )}
        </footer>
      </article>
      </DecisionArmed.Provider>
    );
  }
  return (
    <DecisionArmed.Provider value={armed}>
    <article
      ref={ref}
      id={`card-${props.cardKey}`}
      className={`edit-card approval-card ${props.group ? "reads" : ""} ${props.state} ${danger ? "danger" : ""} ${auto ? "auto" : ""}`}
      tabIndex={pending && !props.submitted ? 0 : undefined}
      aria-keyshortcuts={pending && !disabled && armed ? (danger || noApprove ? ariaShortcut("reject") : `${ariaShortcut("approve")} ${ariaShortcut("reject")}`) : undefined}
      data-arming={pending && !armed ? "" : undefined}
      onKeyDown={(e) => onCardKey(e, pending && !disabled, armed, props.onApprove, props.onReject, danger || noApprove)}
    >
      <header className="edit-head">
        <span className="muted approval-operation-icon">{props.icon ?? <IconFile size={16} />}</span>
        <strong className="approval-operation">{props.head}</strong>
        {danger && (
          <span className="risk-badge" title={props.risks!.map((r) => serverText(r.label)).join("\n")}>
            <IconWarn size={14} />
            {tx("خطر", "Risky")}
          </span>
        )}
        {level === "outside" && <OutsideBadge paths={outsidePaths} />}
        <span className={`edit-state ${props.state} ${auto ? "auto" : ""}`} role="status">
          {pending && queued ? queuedDecisionText(queued) : pending && props.submitted ? submittedText() : props.statusText ?? stateText(props.state, auto)}
        </span>
        {props.copyText ? <CopyIconButton text={props.copyText} /> : null}
        {props.details && (
          <button type="button" className="icon-btn small" aria-controls={detailsId} aria-expanded={showDetails} aria-label={showDetails ? tx("إخفاء التفاصيل", "Hide details") : tx("عرض التفاصيل", "Show details")} title={showDetails ? tx("إخفاء التفاصيل", "Hide details") : tx("عرض التفاصيل", "Show details")} onClick={() => setExpanded(!showDetails)}>
            {showDetails ? <IconChevron size={16} /> : <IconChevronStart size={16} />}
          </button>
        )}
        {pending && (queued ? <UndoDecision item={queued} /> : !mobile && <ApprovalActions disabled={disabled} lock={lock} danger={danger} group={props.group} groupApprove={props.groupApprove} onApprove={props.onApprove} onReject={props.onReject} />)}
      </header>
      <ApprovalMeta cwd={props.cwd} engine={props.engine} worktree={props.worktree} nav={pending ? props.nav : undefined} />
      {danger && pending && (
        <ul className="risk-list" aria-label={tx("لماذا هذا الأمر خطر", "Why this command is risky")}>
          {props.risks!.map((r) => (
            <li key={r.kind + r.label} dir="auto">
              {serverText(r.label)}
            </li>
          ))}
        </ul>
      )}
      {props.children}
      {props.details && <div id={detailsId} className="approval-details" hidden={!showDetails}>{showDetails && props.details}</div>}
      {pending && lock && <div className="approval-lock"><LockNote lock={lock} /></div>}
      {pending && mobile && !queued && <ApprovalActions foot disabled={disabled} lock={lock} danger={danger} group={props.group} groupApprove={props.groupApprove} onApprove={props.onApprove} onReject={props.onReject} />}
    </article>
    </DecisionArmed.Provider>
  );
}

function EditCard(props: { item: Extract<FeedItem, { kind: "edit" }>; worktree: boolean; cwd?: string; engine?: Engine; sessionId: string; nav?: PendingNav; send: Send }) {
  const { item } = props;
  const files = useMemo(() => [item.edit, ...(item.edit.more ?? [])], [item.edit]);
  const single = files.length === 1;
  const stats = useMemo(() => files.map(editStats), [files]);
  const copyText = useMemo(() => single ? editCopyText(files[0]) : files.map((f) => `${filePathLabel(f)}\n${editCopyText(f)}`).join("\n\n"), [files, single]);
  const mobile = useMobile();
  return (
    <ApprovalFrame
      cardKey={item.key}
      state={item.state}
      auto={item.auto}
      submitted={item.submitted}
      worktree={props.worktree}
      cwd={props.cwd}
      engine={props.engine}
      nav={props.nav}
      copyText={copyText}
      head={single ? editTitle(files[0]) : tx(`تغييرات في ${num(files.length)} ملفات`, `Changes in ${files.length} files`)}
      onApprove={() => props.send({ type: "approve", sessionId: props.sessionId, id: item.key })}
      onReject={() => props.send({ type: "reject", sessionId: props.sessionId, id: item.key })}
      details={single ? (
        <EditBody file={files[0]} pending={item.state === "pending"} />
      ) : (
        <>
          {files.map((f, i) => mobile ? (
            // الجوال: كل ملف ينطوي؛ الأول مفتوح، والباقي برأسه (المسار والأرقام)
            <details key={i} className="edit-file" open={i === 0}>
              <summary className="edit-file-head">
                <bdi dir="ltr" className="mono"><Reveal text={filePathLabel(f)} /></bdi>
                {stats[i] && <DiffStats {...stats[i]!} />}
              </summary>
              <EditBody file={f} pending={item.state === "pending"} />
            </details>
          ) : (
            <section key={i} className="edit-file">
              <div className="edit-file-head">
                <bdi dir="ltr" className="mono">
                  <Reveal text={filePathLabel(f)} />
                </bdi>
                <span className="muted small-text">{editTitle(f)}</span>
              </div>
              <EditBody file={f} pending={item.state === "pending"} />
            </section>
          ))}
        </>
      )}
    >
      <HiddenCharsWarning texts={files.flatMap((f) => [filePathLabel(f), f.raw, f.truncated ? "" : addedText(f.before, f.after)])} />
      <ul className="approval-files" aria-label={tx("الملفات المتأثرة", "Affected files")}>
        {files.map((file, i) => (
          <li key={i}>
            <bdi dir="ltr" className="mono" title={filePathLabel(file)}><Reveal text={filePathLabel(file)} /></bdi>
            {!single && <span className="muted">{editTitle(file)}</span>}
            <SensitiveBadge targets={[file.filePath, file.movePath ?? ""].filter(isSensitivePath)} />
            {stats[i] && <DiffStats {...stats[i]!} />}
          </li>
        ))}
      </ul>
    </ApprovalFrame>
  );
}

function requestCwd(request: PendingTool, fallback: string) {
  const cwd = request.input.cwd;
  return typeof cwd === "string" && cwd.trim() ? cwd : fallback;
}

function RequestCard(props: { item: Extract<FeedItem, { kind: "request" }>; worktree: boolean; sessionId: string; cwd: string; engine?: Engine; nav?: PendingNav; send: Send }) {
  const { item } = props;
  const { request } = item;
  const command = requestCommand(request);
  const target = requestPath(request);
  const desc = typeof request.input.description === "string" ? request.input.description : "";
  // رسالة الوكيل لمحادثة ثانية (أداة message_chat): لمين، وبأي صلاحيات، ونصها
  const chatMessage = request.tool === "MessageChat" && typeof request.input.message === "string" ? request.input.message : null;
  // إدارة التطبيق (أداة seework_app): وش يصير بكلام واضح، والتفاصيل تحته
  const app = request.tool === "seework_app" ? appRequestText(request.input, tx) : null;
  const appMessage = app && typeof request.input.message === "string" ? request.input.message : null;
  const appFolder = app && typeof request.input.folder === "string" ? request.input.folder : null;
  const input = command === null && chatMessage === null ? JSON.stringify(request.input, null, 2) : undefined;
  // باقي مدخلات الأمر (تشغيل بالخلفية، بدون sandbox…) تبان تحته، ما تختفي
  const extra = command === null ? null : extraCommandInput(request.input);
  const extraText = extra && JSON.stringify(extra, null, 2);
  const risks = useMemo(() => requestRisks(request, props.cwd), [request, props.cwd]);
  // خطوات الوكيل في المعاينة (أداة preview_screenshot): قائمة ظاهرة، مو داخل التفاصيل
  const steps = request.tool === "PreviewSteps" && Array.isArray(request.input.steps) ? request.input.steps.map(String) : null;
  return (
    <ApprovalFrame
      cardKey={item.key}
      state={item.state}
      auto={item.auto}
      submitted={item.submitted}
      worktree={props.worktree}
      cwd={requestCwd(request, props.cwd)}
      engine={props.engine}
      risks={risks}
      nav={props.nav}
      icon={command === null ? <IconFile size={16} /> : <IconTerminal size={16} />}
      copyText={command ?? chatMessage ?? input}
      head={app ? app.head : chatMessage !== null ? tx("رسالة إلى محادثة أخرى", "Message to another chat") : steps ? tx("نقر وكتابة في المعاينة", "Click and type in the preview") : <>{command === null ? tx("استخدام", "Use") : tx("تشغيل", "Run")} <bdi>{request.tool}</bdi></>}
      details={input && <pre className="tool-input" dir="ltr"><Reveal text={input} /></pre>}
      onApprove={() => props.send({ type: "approve", sessionId: props.sessionId, id: item.key })}
      onReject={() => props.send({ type: "reject", sessionId: props.sessionId, id: item.key })}
    >
      <HiddenCharsWarning texts={[command, chatMessage, target, input, extraText, requestCwd(request, props.cwd)]} />
      <SensitiveBadge targets={sensitiveTargets(request)} />
      {desc && <p className="approval-description muted" dir="auto">{desc}</p>}
      {target && <ul className="approval-files" aria-label={tx("المسارات المتأثرة", "Affected paths")}><li><bdi dir="ltr" className="mono" title={target}><Reveal text={target} /></bdi></li></ul>}
      {chatMessage !== null && (
        <>
          <p className="approval-description" dir="auto">{tx(`إلى وكيل محادثة «${String(request.input.chat)}» (${String(request.input.engine)}). `, `To the agent of chat “${String(request.input.chat)}” (${String(request.input.engine)}). `)}{request.input.access === "full"
            ? tx("انتبه: هذه المحادثة بوصول كامل، فسينفّذ وكيلها دون أن يسألك.", "Note: that chat has full access, so its agent will act without asking you.")
            : tx("يعمل وكيلها بصلاحيات محادثته.", "Its agent works with that chat's own permissions.")}</p>
          <pre className="tool-input approval-command" dir="auto"><Reveal text={chatMessage} /></pre>
        </>
      )}
      {app && <p className="approval-description" dir="auto"><Reveal text={app.body} /></p>}
      {appFolder && <pre className="tool-input approval-command" dir="ltr"><Reveal text={appFolder} /></pre>}
      {appMessage && <pre className="tool-input approval-command" dir="auto"><Reveal text={appMessage} /></pre>}
      {steps && <pre className="tool-input approval-command" dir="ltr"><Reveal text={steps.join("\n")} /></pre>}
      {command !== null && <pre className="tool-input approval-command" dir="ltr"><Reveal text={command} /></pre>}
      {extraText && (
        <div className="approval-extra" data-approval-extra="">
          <p className="muted small-text approval-description">{tx("إعدادات أخرى للأمر", "Other command settings")}</p>
          <pre className="tool-input" dir="ltr"><Reveal text={extraText} /></pre>
        </div>
      )}
    </ApprovalFrame>
  );
}

/** هدف طلب قراءة بكلمات قصيرة: المسار، أو النمط، أو الأمر */
function readTarget(r: RequestItem["request"]): string {
  const v = requestPath(r) ?? (typeof r.input.pattern === "string" ? r.input.pattern : null) ?? requestCommand(r) ?? "";
  return v;
}

function ReadsRowState(props: { it: RequestItem }) {
  const { it } = props;
  const queued = useQueuedDecision(it.key);
  return <span className={`edit-state ${it.state} ${it.auto ? "auto" : ""}`}>{it.state !== "pending" ? stateText(it.state, it.auto) : queued ? queuedDecisionText(queued) : submittedText()}</span>;
}

/** أزرار صف القراءة، أو «تراجع» لو قراره ينتظر الاتصال */
/**
 * قرار صف قراءة: «رفض» قبل المسار (البداية) و«موافقة» بعده (النهاية)، مو جنب بعض (اللمس). التسليح 500ms من بطاقة الإطار (DecisionArmed).
 * `slot` يحدد أي زر ينرسم هنا؛ التراجع عن قرار محفوظ (غير متصل) في النهاية.
 */
function ReadsRowActions(props: { slot: "start" | "end"; it: RequestItem; label: string; lock: string | null; decide: (type: "approve" | "reject", list: RequestItem[]) => void }) {
  const { it } = props;
  const queued = useQueuedDecision(it.key);
  if (queued) return props.slot === "end" ? <UndoDecision item={queued} /> : null;
  const disabled = !!props.lock || !!it.submitted;
  return props.slot === "start"
    ? <ApprovalActionButton action="reject" label={tx(`رفض ${props.label}`, `Reject ${props.label}`)} disabled={disabled} lock={props.lock} onClick={() => props.decide("reject", [it])} />
    : <ApprovalActionButton action="approve" label={tx(`موافقة على ${props.label}`, `Approve ${props.label}`)} disabled={disabled} lock={props.lock} onClick={() => props.decide("approve", [it])} />;
}

/**
 * طلبات قراءة متتالية في نفس الدور. أزرار الرأس تحسم الطلبات المتاحة، ولكل صف قراره وتفاصيله.
 */
function ReadsCard(props: { items: RequestItem[]; sessionId: string; cwd: string; engine: Engine; worktree: boolean; nav?: PendingNav; send: Send }) {
  const { items } = props;
  const pendingItems = items.filter((i) => i.state === "pending");
  const pending = pendingItems.length > 0;
  const remaining = pendingItems.filter((i) => !i.submitted);
  // «موافقة على الكل» ما تشمل القراءة برا المشروع: كل وحدة من صفها
  const together = remaining.filter((i) => bulkApprovable(i.request, props.cwd));
  const [open, setOpen] = useState<string | null>(null);
  const lock = useContext(ActionLock);
  const risks = useMemo(() => items.map((i) => requestRisks(i.request, props.cwd)), [items, props.cwd]);

  const decide = (type: "approve" | "reject", list: RequestItem[]) => list.forEach((i) => props.send({ type, sessionId: props.sessionId, id: i.key }));
  const unanimous = items.every((i) => i.state === items[0].state);
  const agg: Decision = pending ? "pending" : unanimous ? items[0].state : "cancelled";
  const allAuto = agg === "approved" && items.every((i) => i.auto);
  const label = pending ? tx(`${num(remaining.length)} من ${num(items.length)} تنتظر`, `${remaining.length} of ${items.length} waiting`) : unanimous ? undefined : tx("حُسمت", "Decided");

  return (
    <ApprovalFrame
      cardKey={items[0].key}
      state={agg}
      statusText={label}
      auto={allAuto}
      submitted={pending && remaining.length === 0}
      group
      head={tx(`${num(items.length)} طلبات قراءة`, `${items.length} read requests`)}
      icon={<IconSearch size={16} />}
      cwd={props.cwd}
      engine={props.engine}
      worktree={props.worktree}
      risks={risks.flat()}
      nav={props.nav}
      groupApprove={{ count: together.length, of: remaining.length }}
      onApprove={() => decide("approve", together)}
      onReject={() => decide("reject", remaining)}
    >
      <HiddenCharsWarning texts={items.flatMap((it) => [requestCommand(it.request) ?? JSON.stringify(it.request.input), requestCwd(it.request, props.cwd)])} />
      <ul className="reads-list">
        {items.map((it, i) => {
          const isOpen = open === it.key;
          const target = readTarget(it.request);
          const rowCwd = requestCwd(it.request, props.cwd);
          const rowLabel = `${it.request.tool} ${target}`.trim();
          return (
            <li key={it.key} className={`reads-row ${it.state}`}>
              <div className="approval-read-row" data-decision-row="apart">
                {it.state === "pending" && <ReadsRowActions slot="start" it={it} label={rowLabel} lock={lock} decide={decide} />}
                <button type="button" className="reads-head" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : it.key)}>
                  {isOpen ? <IconChevron size={14} /> : <IconChevronStart size={14} />}
                  <bdi className="mono reads-tool">{it.request.tool}</bdi>
                  <bdi dir="ltr" className="mono reads-target" title={target}><Reveal text={target} /></bdi>
                  {riskLevel(risks[i]) === "outside" && <span className="reads-out">{tx("خارج المشروع", "Outside the project")}</span>}
                  <SensitiveBadge targets={sensitiveTargets(it.request)} />
                  {(it.state !== "pending" || it.submitted) && <ReadsRowState it={it} />}
                </button>
                {it.state === "pending" && <ReadsRowActions slot="end" it={it} label={rowLabel} lock={lock} decide={decide} />}
              </div>
              {isOpen && (
                <div className="reads-detail">
                  {rowCwd !== props.cwd && <ApprovalMeta cwd={rowCwd} />}
                  <pre className="tool-input" dir="ltr">
                    <Reveal text={requestCommand(it.request) ?? JSON.stringify(it.request.input, null, 2)} />
                  </pre>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </ApprovalFrame>
  );
}

const QUESTION_STATE_TEXT: Record<Decision, [string, string]> = {
  pending: ["ينتظر إجابتك", "Awaiting your answer"],
  approved: ["تمت الإجابة", "Answered"],
  rejected: ["لم تُجب", "Not answered"],
  cancelled: ["أُلغي", "Cancelled"],
  restart: ["أُلغي بسبب إعادة التشغيل", "Cancelled by restart"],
};

/**
 * بطاقة سؤال من الوكيل (AskUserQuestion): كل الأسئلة في بطاقة وحدة. سؤال واحد باختيار واحد يُرسل بضغطة الخيار،
 * وغيره (متعدد، أو أكثر من سؤال، أو إجابة أخرى) بزر «إرسال». بعد الإجابة تنقفل وتعلّم المختار.
 */
/** سؤال انتهى: السؤال وجوابه نص عادي في المحادثة، بدون بطاقة ولا الخيارات اللي ما اخترتها */
function AnsweredQuestions({ item, drafts, sub, cardRef }: { item: Extract<FeedItem, { kind: "question" }>; drafts: Draft[]; sub: Engine | null | undefined; cardRef: React.Ref<HTMLElement> }) {
  const answered = item.state === "approved";
  return (
    <article ref={cardRef} id={`card-${item.key}`} aria-label={tx("سؤال من الوكيل", "Question from the agent")} className="q-answered sw-bidi">
      {sub && <div className={SW_LABEL}><SubAgentTag engine={sub} /></div>}
      {item.questions.map((q, i) => {
        const answer = [...(drafts[i]?.chosen ?? []), drafts[i]?.other ?? ""].filter((x) => x.trim()).join(tx("، ", ", "));
        return (
          <div key={i}>
            <p className="q-answered-q" dir="auto">{q.question}</p>
            {answered && <p className="q-answered-a" dir="auto">{answer || tx("بدون جواب", "No answer")}</p>}
          </div>
        );
      })}
      {!answered && <p className="q-answered-q" role="status">{tx(...QUESTION_STATE_TEXT[item.state])}</p>}
    </article>
  );
}

function QuestionCard(props: { item: Extract<FeedItem, { kind: "question" }>; sessionId: string; nav?: PendingNav; send: Send }) {
  const { item } = props;
  const pending = item.state === "pending";
  const ref = useRef<HTMLElement>(null);
  const lock = useContext(ActionLock);
  const sub = useContext(SubAgent);
  const sw = useSeework();
  const dock = useContext(QuestionDock);
  const [page, setPage] = useState(0);
  useFocusWhenIdle(ref, pending);
  // نفس تسليح بطاقة الموافقة: سؤال طلع تحت المؤشر أو الإصبع ما يتجاوب أول 500ms (الخيار الواحد يرسل بضغطة)
  const armed = useArmed(pending, item.key);
  const [drafts, setDrafts] = useState<Draft[]>(() => item.questions.map(emptyDraft));
  const shown = pending ? drafts : item.questions.map((q) => parseAnswer(q, item.answers?.[q.question]));
  const instant = item.questions.length === 1 && !item.questions[0].multiSelect;
  const ready = buildAnswers(item.questions, drafts);

  const fileInput = useRef<HTMLInputElement>(null);
  const attachTarget = useRef(0);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);

  const submit = async (ds: Draft[]) => {
    const answers = buildAnswers(item.questions, ds);
    if (!answers || lock || sending || !armed) return;
    setSending(true);
    try {
      const attachments = await buildAttachments(item.questions, ds);
      props.send({ type: "answer", sessionId: props.sessionId, id: item.key, answers, ...(attachments ? { attachments } : {}) });
    } catch {
      setNote(tx("تعذّرت قراءة الملف.", "Couldn’t read the file."));
    } finally {
      setSending(false);
    }
  };
  const addFiles = (list: FileList | null) => {
    const qi = attachTarget.current;
    if (!list?.length || !pending) return;
    const incoming = Array.from(list).map((file) => ({ id: `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`, file }));
    const r = addDraftFiles(item.questions, drafts, qi, incoming);
    setDrafts(r.drafts);
    const notes = [
      r.tooBig.length ? tx(`تجاوز الحد (${formatSize(MAX_ATTACHMENT_BYTES)}): ${r.tooBig.join("، ")}`, `Over the limit (${formatSize(MAX_ATTACHMENT_BYTES)}): ${r.tooBig.join(", ")}`) : "",
      r.dropped > 0 ? tx(`الحد الأقصى ${MAX_ATTACHMENTS} مرفقات في الجواب`, `At most ${MAX_ATTACHMENTS} attachments per answer`) : "",
    ].filter(Boolean);
    setNote(notes.join(" — "));
  };
  const update = (qi: number, next: Draft, send = false) => {
    // ضغطة ترسل الجواب (خيار في سؤال واحد) أول 500ms: تنرمى كلها، حتى الاختيار ما يتغيّر
    if (send && !armed) return;
    const all = drafts.map((d, i) => (i === qi ? next : d));
    setDrafts(all);
    if (send) void submit(all);
  };

  const showFoot = pending && (!instant || !!drafts[0].other.trim() || (props.nav?.total ?? 0) > 1 || !!lock);
  const showSend = !instant || !!drafts[0].other.trim();
  if (sw) {
    // SeeWork: نفس البيانات والأحداث، بشكل بطاقة الموافقة. الجواب ينرسل بضغطة بس: الخيار (سؤال واحد باختيار واحد) أو «إرسال».
    // Enter في «إجابة أخرى» يرسل بس لو الحقل فيه نص (Enter في حقل فاضي ما يرسل شي)، وما فيه إرسال عند ترك الحقل
    const title = item.questions.length > 1 ? tx(`${num(item.questions.length)} أسئلة من الوكيل`, `${item.questions.length} questions from the agent`) : tx("سؤال من الوكيل", "Question from the agent");
    const question = (q: (typeof item.questions)[number], qi: number) => (
          <fieldset key={qi} className="min-w-0 space-y-gutter-sm" disabled={!pending || !!lock}>
            <legend className="mb-gutter-sm flex min-w-0 flex-wrap items-baseline gap-gutter-sm">
              {q.header && <span className={SW_CHIP} dir="auto">{q.header}</span>}
              <span className="min-w-0 font-body text-body-md text-light-on-surface dark:text-dark-on-surface [overflow-wrap:anywhere]" dir="auto">{q.question}</span>
            </legend>
            {q.multiSelect && pending && <p className={SW_LABEL} dir="auto">{tx("يمكنك اختيار أكثر من خيار", "You can pick more than one")}</p>}
            <div className="space-y-gutter-xs">
              {q.options.map((o) => {
                const on = shown[qi].chosen.includes(o.label);
                const text = (
                  <span className="flex min-w-0 flex-col">
                    <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface" dir="auto">{o.label}</span>
                    {o.description && <span className={SW_BODY_MUTED} dir="auto">{o.description}</span>}
                  </span>
                );
                return q.multiSelect ? (
                  <label key={o.label} className={`${on ? SW_OPTION.on : SW_OPTION.off} q-choice cursor-pointer`}>
                    <input type="checkbox" className="mt-[3px] size-[14px] shrink-0 accent-light-primary dark:accent-dark-primary" checked={on} onChange={() => update(qi, toggleOption(q, drafts[qi], o.label))} />
                    {text}
                  </label>
                ) : (
                  <button key={o.label} type="button" className={`${on ? SW_OPTION.on : SW_OPTION.off} q-choice`} aria-pressed={on} onClick={() => update(qi, toggleOption(q, drafts[qi], o.label), instant)}>
                    <Ms n={on ? "check_circle" : "radio_button_unchecked"} className="mt-[2px] text-icon-md text-light-on-surface-variant dark:text-dark-on-surface-variant" />
                    {text}
                  </button>
                );
              })}
            </div>
            {pending ? (
              <div className="space-y-gutter-xs">
                <div className="flex items-center gap-gutter-xs">
                  <input
                    className={SW_INPUT}
                    aria-label={tx(`إجابة أخرى: ${q.question}`, `Other answer: ${q.question}`)}
                    placeholder={tx("إجابة أخرى…", "Other answer…")}
                    dir={drafts[qi].other ? "auto" : undefined}
                    value={drafts[qi].other}
                    onChange={(e) => update(qi, setOther(q, drafts[qi], e.target.value))}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      // في النافذة: Enter يروح للسؤال اللي بعده، وفي آخر سؤال يرسل
                      if (dock && qi < item.questions.length - 1) {
                        if (drafts[qi].other.trim()) setPage(qi + 1);
                      } else if (submitsOnEnter(!!ready, drafts[qi].other)) void submit(drafts);
                    }}
                  />
                  {canAttach(q, drafts[qi]) && (
                    <button
                      type="button"
                      className={`${SW_ICON_BTN} border border-light-outline-variant dark:border-dark-outline-variant`}
                      aria-label={tx(`إرفاق ملف: ${q.question}`, `Attach a file: ${q.question}`)}
                      title={tx(`إرفاق ملف (حتى ${formatSize(MAX_ATTACHMENT_BYTES)})`, `Attach a file (up to ${formatSize(MAX_ATTACHMENT_BYTES)})`)}
                      onClick={() => {
                        attachTarget.current = qi;
                        fileInput.current?.click();
                      }}
                    >
                      <Ms n="attach_file" className="text-icon-md" />
                    </button>
                  )}
                </div>
                {activeFiles(q, drafts[qi]).length > 0 && (
                  <ul className="flex flex-wrap gap-gutter-xs" aria-label={tx("المرفقات", "Attachments")}>
                    {activeFiles(q, drafts[qi]).map(({ id, file }) => (
                      <li key={id} className={`${SW_CHIP} max-w-full`} title={file.name}>
                        <Ms n="attach_file" className="text-icon-sm" />
                        <bdi className="truncate">{file.name}</bdi>
                        <span dir="ltr">{formatSize(file.size)}</span>
                        <button type="button" className="inline-flex rounded-sm hover:text-light-on-surface dark:hover:text-dark-on-surface" aria-label={tx(`إزالة ${file.name}`, `Remove ${file.name}`)} onClick={() => update(qi, removeDraftFile(drafts[qi], id))}>
                          <Ms n="close" className="text-icon-sm" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              shown[qi].other && (
                <p className={`${SW_INSET} font-body text-body-sm text-light-on-surface dark:text-dark-on-surface`} dir="auto">
                  <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">{tx("إجابة أخرى: ", "Other answer: ")}</span>
                  <span dir="auto">{shown[qi].other}</span>
                </p>
              )
            )}
          </fieldset>
        );
    if (pending && dock) {
      const files = <input ref={fileInput} type="file" multiple hidden onChange={(e) => {
        addFiles(e.target.files);
        e.target.value = "";
      }} />;
      return (
        <>
          <p id={`card-${item.key}`} className="q-docked muted small-text"><Ms n="help" className="text-icon-md text-warning" />{dock.key === item.key ? tx("سألك الوكيل: أجب من النافذة فوق مربع الكتابة", "The agent asked you something: answer in the panel above the message box") : tx("يظهر سؤال آخر من الوكيل بعد أن تجيب عن الأول", "Another question appears after you answer the first one")}</p>
          {dock.key === item.key && createPortal(
            <QuestionPanel
              panelRef={ref}
              page={page}
              answered={item.questions.map((q, i) => !!buildAnswers([q], [drafts[i]]))}
              arming={!armed}
              showSend={showSend}
              canSend={!!ready && !lock && !sending}
              onPage={setPage}
              onSend={() => void submit(drafts)}
              source={sub && <SubAgentTag engine={sub} />}
              note={<>{files}{note && <p className={SW_LABEL} dir="auto">{note}</p>}{lock && <div className="approval-lock"><LockNote lock={lock} /></div>}</>}
            >
              {question(item.questions[page], page)}
            </QuestionPanel>,
            dock.slot,
          )}
        </>
      );
    }
    if (!pending) return <AnsweredQuestions item={item} drafts={shown} sub={sub} cardRef={ref} />;
    return (
      <article ref={ref} id={`card-${item.key}`} tabIndex={pending ? 0 : undefined} aria-label={title} className={`${SW_CARD} sw-bidi`} data-arming={pending && !armed ? "" : undefined}>
        <header className="flex items-center justify-between gap-gutter-sm">
          <div className="flex items-center gap-gutter-sm min-w-0">
            <Ms n="help" className="text-icon-md text-warning" />
            <h3 className={`${SW_TITLE} truncate`}>{title}</h3>
          </div>
          <span className={pending ? SW_BADGE.pending : item.state === "approved" ? SW_BADGE.done : SW_BADGE.neutral} role="status">{tx(...QUESTION_STATE_TEXT[item.state])}</span>
        </header>
        {sub && <div className={SW_LABEL}><SubAgentTag engine={sub} /></div>}
        {item.questions.map(question)}
        {pending && (
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        )}
        {pending && note && <p className={SW_LABEL} dir="auto">{note}</p>}
        {pending && lock && <div className="approval-lock"><LockNote lock={lock} /></div>}
        {showFoot && (
          <footer className="flex items-center justify-between gap-gutter-sm pt-gutter-xs">
            <span className={`flex min-w-0 items-center gap-gutter-sm ${SW_LABEL}`}>
              {!ready && item.questions.length > 1 && <span>{tx("أجب عن كل الأسئلة", "Answer every question")}</span>}
              <NextPending nav={props.nav} />
            </span>
            {showSend && (
              <button type="button" className={SW_BTN_PRIMARY} disabled={!ready || !!lock || sending} onClick={() => void submit(drafts)}>
                <span>{tx("إرسال", "Send")}</span>
              </button>
            )}
          </footer>
        )}
      </article>
    );
  }

  return (
    <article ref={ref} id={`card-${item.key}`} tabIndex={pending ? 0 : undefined} className={`edit-card q-card ${item.state}`} data-arming={pending && !armed ? "" : undefined}>
      <header className="edit-head">
        <span className="muted">
          <IconInfo size={16} />
        </span>
        <strong className="edit-path">{item.questions.length > 1 ? tx(`${num(item.questions.length)} أسئلة من الوكيل`, `${item.questions.length} questions from the agent`) : tx("سؤال من الوكيل", "Question from the agent")}</strong>
        <span className={`edit-state ${item.state}`}>{tx(...QUESTION_STATE_TEXT[item.state])}</span>
      </header>
      {sub && <div className="approval-meta"><SubAgentTag engine={sub} /></div>}
      {item.questions.map((q, qi) => (
        <fieldset key={qi} className="q-block" disabled={!pending || !!lock}>
          <legend className="q-legend">
            {q.header && (
              <span className="q-chip" dir="auto">
                {q.header}
              </span>
            )}
            <span className="q-text" dir="auto">
              {q.question}
            </span>
          </legend>
          {q.multiSelect && pending && <span className="muted small-text">{tx("يمكنك اختيار أكثر من خيار", "You can pick more than one")}</span>}
          <div className="q-options">
            {q.options.map((o) => {
              const on = shown[qi].chosen.includes(o.label);
              const text = (
                <span className="q-opt-text">
                  <strong dir="auto">{o.label}</strong>
                  {o.description && (
                    <small className="muted" dir="auto">
                      {o.description}
                    </small>
                  )}
                </span>
              );
              return q.multiSelect ? (
                <label key={o.label} className={`q-option ${on ? "on" : ""}`}>
                  <input type="checkbox" checked={on} onChange={() => update(qi, toggleOption(q, drafts[qi], o.label))} />
                  {text}
                </label>
              ) : (
                <button key={o.label} type="button" className={`q-option ${on ? "on" : ""}`} aria-pressed={on} onClick={() => update(qi, toggleOption(q, drafts[qi], o.label), instant)}>
                  {on && <IconCheck size={16} />}
                  {text}
                </button>
              );
            })}
          </div>
          {pending ? (
            <div className="q-other-row">
              <input
                className="q-other"
                aria-label={tx(`إجابة أخرى: ${q.question}`, `Other answer: ${q.question}`)}
                placeholder={tx("إجابة أخرى…", "Other answer…")}
                dir="auto"
                value={drafts[qi].other}
                onChange={(e) => update(qi, setOther(q, drafts[qi], e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && ready) {
                    e.preventDefault();
                    void submit(drafts);
                  }
                }}
              />
              {canAttach(q, drafts[qi]) && (
                <button
                  type="button"
                  className="btn q-attach"
                  aria-label={tx(`إرفاق ملف: ${q.question}`, `Attach a file: ${q.question}`)}
                  title={tx(`إرفاق ملف (حتى ${formatSize(MAX_ATTACHMENT_BYTES)})`, `Attach a file (up to ${formatSize(MAX_ATTACHMENT_BYTES)})`)}
                  onClick={() => {
                    attachTarget.current = qi;
                    fileInput.current?.click();
                  }}
                >
                  <IconPaperclip size={14} />
                </button>
              )}
              {activeFiles(q, drafts[qi]).length > 0 && (
                <div className="composer-attachments q-attachments" aria-label={tx("المرفقات", "Attachments")}>
                  {activeFiles(q, drafts[qi]).map(({ id, file }) => (
                    <span key={id} className="composer-attachment" title={file.name}>
                      <span className="composer-attachment-icon">
                        <IconPaperclip size={14} />
                      </span>
                      <span className="composer-attachment-meta">
                        <bdi>{file.name}</bdi>
                        <small dir="ltr">{formatSize(file.size)}</small>
                      </span>
                      <button type="button" className="composer-dismiss" aria-label={tx(`إزالة ${file.name}`, `Remove ${file.name}`)} onClick={() => update(qi, removeDraftFile(drafts[qi], id))}>
                        <IconClose size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            shown[qi].other && (
              <p className="q-other-answer">
                <span className="muted">{tx("إجابة أخرى: ", "Other answer: ")}</span>
                <span dir="auto">{shown[qi].other}</span>
              </p>
            )
          )}
        </fieldset>
      ))}
      {pending && (
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      )}
      {pending && note && <p className="muted small-text q-note">{note}</p>}
      {pending && (!instant || drafts[0].other.trim() || (props.nav?.total ?? 0) > 1 || lock) && (
        <footer className="edit-foot">
          {(!instant || drafts[0].other.trim()) && (
            <button type="button" className="btn primary" disabled={!ready || !!lock || sending} onClick={() => void submit(drafts)}>
              {tx("إرسال", "Send")}
            </button>
          )}
          <LockNote lock={lock} />
          {!ready && item.questions.length > 1 && <span className="muted small-text">{tx("أجب عن كل الأسئلة", "Answer every question")}</span>}
          <NextPending nav={props.nav} />
        </footer>
      )}
    </article>
  );
}

/** كيف تنعرض بطاقة أمر shell: كاملة، أو سطر صغير (not-git بعد أول مرة)، أو ما تنعرض (أمر يقرأ بس) */
export type ShellMode = "full" | "compact" | "hidden";

export function FeedEntry(props: { item: FeedItem; /** تنبيهات المحرّك على هذي الرسالة */ warnings?: string[] | undefined; sessionId: string; cwd?: string; engine?: Engine; worktree?: boolean; nav?: PendingNav; shellMode?: ShellMode; running?: boolean; send: Send; /** زر «إعادة المحاولة» تحت الخطأ */ onRetry?: () => void; /** إصدار الصور المكتوبة في الرد */ mediaRev?: string; /** فشل المحرّك في هذي الرسالة: علامة جنبها */ failure?: Extract<FeedItem, { kind: "error" }> | undefined }) {
  const { item, sessionId, send } = props;
  const sw = useSeework();
  const worktree = !!props.worktree;
  switch (item.kind) {
    case "user":
      if (sw) return <SwUserMessage item={item} running={props.running} failure={props.failure} warnings={props.warnings} engine={props.engine} onRetry={props.onRetry} onRewind={() => item.checkpoint && send({ type: "rewind-files", sessionId, checkpoint: item.checkpoint })} />;
      return (
        <div className={`msg user${item.steered ? " steered" : ""}`}>
          {item.from && <small className="msg-steered">{tx(`من وكيل محادثة «${item.from}»`, `From the agent of chat “${item.from}”`)}</small>}
          {item.steered && <small className="msg-steered">{tx("وُجّهت أثناء الدور", "Sent during the turn")}</small>}
          <div dir="auto">{item.text}</div>
          {item.files?.length ? (
            <div className="msg-files">
              {item.files.map((f, i) => (
                <span key={i} className={`attach-chip static ${f.missing ? "missing" : ""}`} dir="auto" title={f.missing ? tx("المرفق غير متوفر", "Attachment unavailable") : undefined}>
                  <IconPaperclip size={14} />
                  {f.name}
                  {f.missing && <small className="attach-missing"> · {tx("المرفق غير متوفر", "Attachment unavailable")}</small>}
                </span>
              ))}
            </div>
          ) : null}
          {item.checkpoint && (
            <button
              type="button"
              className="msg-rewind icon-btn small"
              disabled={props.running}
              title={props.running ? tx("أوقف الدور الحالي أولاً", "Stop the current turn first") : tx("أعد الملفات إلى حالتها قبل هذه الرسالة", "Restore files to before this message")}
              aria-label={tx("أعد الملفات إلى حالتها قبل هذه الرسالة", "Restore files to before this message")}
              onClick={() => item.checkpoint && send({ type: "rewind-files", sessionId, checkpoint: item.checkpoint })}
            >
              <IconRetry size={14} />
            </button>
          )}
        </div>
      );
    case "assistant":
      return (
        <MediaRev.Provider value={props.mediaRev ?? "start"}>
          {sw ? <SwAssistantMessage text={item.text} /> : <div className="msg assistant"><Markdown text={item.text} /></div>}
        </MediaRev.Provider>
      );
    case "thinking":
      return (
        <details className="msg thinking">
          <summary>{tx("التفكير", "Thinking")}</summary>
          <div className="thinking-body">
            <Markdown text={item.text} />
          </div>
        </details>
      );
    case "tool":
      return <div className="tools"><ol className="tools-list"><ActivityRow item={item} cwd={props.cwd ?? ""} renderItem={() => null} /></ol></div>;
    case "turn":
      return null;
    case "error":
      return (
        <AlertMark label={tx("توقف هنا بخطأ: عرض السبب", "It stopped here with an error: show why")}>
          {item.engineFailure ? <EngineErrorMessage message={item.text} code={item.errorCode} engine={props.engine} onRetry={props.onRetry} /> : <p>{serverText(item.text)}</p>}
        </AlertMark>
      );
    case "handoff":
      return <HandoffLine item={item} />;
    case "notice":
      return item.action === "restart-engine" ? <RestartNotice text={item.text} onRestart={() => send({ type: "restart-engine", sessionId })} /> : item.compact ? <div className="msg-compact" role="status"><span><IconCompress size={14} />{serverText(item.text)}</span></div> : <div className="msg notice">{serverText(item.text)}</div>;
    case "edit":
      return <EditCard item={item} cwd={props.cwd} engine={props.engine} worktree={worktree} sessionId={sessionId} nav={props.nav} send={send} />;
    case "install":
      return <InstallCard item={item} />;
    case "checks":
      return <ChecksCard item={item} sessionId={sessionId} running={props.running} send={send} />;
    case "plan":
      return <AgentPlanCard item={item} live={props.running} />;
    case "checkpoint":
      return <CheckpointLine item={item} />;
    case "tasks-added":
      return <TasksAddedCard item={item} />;
    case "memory-proposal":
      return <MemoryProposalCard item={item} sessionId={sessionId} send={send} />;
    case "review":
      return <ReviewCard item={item} sessionId={sessionId} running={props.running} send={send} />;
    case "shell":
      if (props.shellMode === "hidden") return null;
      return <ShellCard item={item} compact={props.shellMode === "compact"} onUndo={() => send({ type: "undo-shell", sessionId, id: item.key.replace(/^shell-/, "") })} />;
    case "request":
      return <RequestCard item={item} worktree={worktree} sessionId={sessionId} cwd={props.cwd ?? ""} engine={props.engine} nav={props.nav} send={send} />;
    case "question":
      return <QuestionCard item={item} sessionId={sessionId} nav={props.nav} send={send} />;
    case "delegation-request":
      return <DelegationRequestCard item={item} sessionId={sessionId} nav={props.nav} send={send} />;
    case "delegation":
      return <DelegationBlock item={item} items={[]} sessionId={sessionId} send={send} renderBlock={() => null} />;
  }
}

/**
 * عرض بطاقات أوامر shell في الجلسة: «تغييرات غير معروفة» لأمر يقرأ بس ما تنعرض (سجلات قديمة قبل ما يتجاوزها الخادم)،
 * وبطاقة not-git الكاملة مرة وحدة في الجلسة وبعدها سطر صغير.
 */
export function shellModes(feed: FeedItem[]): Record<string, ShellMode> {
  const out: Record<string, ShellMode> = {};
  let notGitShown = false;
  for (const it of feed) {
    if (it.kind !== "shell" || it.note === "changed") continue;
    if (isReadOnlyCommand(it.command)) out[it.key] = "hidden";
    else if (it.note === "not-git") {
      out[it.key] = notGitShown ? "compact" : "full";
      notGitShown = true;
    }
  }
  return out;
}

/** الطلبات المعلّقة بترتيبها في المحادثة: مكان كل وحدة والتالية بعدها (تلف للأولى) */
export function pendingNav(feed: FeedItem[]): Record<string, PendingNav> {
  const keys = pendingCardKeys(feed, isPendingDecision);
  const out: Record<string, PendingNav> = {};
  keys.forEach((k, i) => (out[k] = { index: i, total: keys.length, nextKey: keys[(i + 1) % keys.length] }));
  return out;
}

/** مؤقّت الدور الشغّال (يحسب من وقت الخادم، فيبقى صحيحاً بعد إعادة التحميل)؛ الساعة مشتركة، مو interval لكل مكوّن */
function TurnTimer({ startedAt }: { startedAt: number }) {
  const now = useNow(1000);
  const text = formatElapsed(elapsedSince(startedAt, now));
  return (
    <span className="turn-timer mono" dir="ltr" aria-label={tx(`مضى ${text}`, `${text} elapsed`)}>
      {text}
    </span>
  );
}

const useLiveReply = (sessionId: string) => {
  const read = () => liveReplies.get(sessionId);
  return useSyncExternalStore(liveReplies.subscribe, read, read);
};

/**
 * الرد وهو ينكتب، بنفس شكل الرد النهائي. lastText = آخر رد في المحادثة: لما يساوي النهائي يختفي هذا في نفس الرسمة.
 * مكوّن لحاله: ما ينرسم مع كل كلمة إلا هو
 */
function LiveReplyView(props: { sessionId: string; lastText: string | undefined; onGrow?: (() => void) | undefined }) {
  const live = useLiveReply(props.sessionId);
  // نص طويل: React يأجّل رسم الماركداون لو الجهاز مشغول بدل ما يعلّق الكتابة
  const text = useDeferredValue(live?.text ?? "");
  const shown = !!live && !!text.trim() && !(live.done && props.lastText === live.text);
  const { onGrow } = props;
  useEffect(() => {
    if (shown) onGrow?.();
  }, [text, shown, onGrow]);
  const sw = useSeework();
  if (!shown) return null;
  return (
    // قارئ الشاشة يقرأ الرد لما يكتمل، مو كلمة كلمة
    <div className="live-reply" aria-live="off" aria-busy="true" data-live-reply="">
      {sw ? <SwAssistantMessage text={text} /> : <div className="msg assistant"><Markdown text={text} /></div>}
    </div>
  );
}

/** «يفكّر…» تصير «يكتب…» والرد ينكتب */
function ThinkingLabel(props: { sessionId: string; label: string }) {
  const live = useLiveReply(props.sessionId);
  return <>{live && !live.done ? tx(`${props.label} يكتب…`, `${props.label} is writing…`) : tx(`${props.label} يفكّر…`, `${props.label} is thinking…`)}</>;
}

/** المحادثة: رسائل المستخدم فقاعات، ردود المساعد نص مفتوح، وتحت كل رد مكتمل نسخ */
export function Feed(props: { feed: FeedItem[]; sessionId: string; cwd: string; engine: Engine; worktree: boolean; running: boolean; /** رسالة نوصل لها حتى لو كانت من الأقدم المخفي */ reveal?: { key: string } | null; turnStartedAt?: number; /** الدور ينتظر رجوع الشبكة */ networkWait?: boolean; /** موعد محاولة الإكمال الجاية */ networkRetryAt?: number; /** ما وصل شي من الدور من هذا الوقت */ quietSince?: number; /** الجلسة تقبل رسالة الحين: يطلع زر «إعادة المحاولة» تحت الخطأ */ canRetry?: boolean; send: Send; /** «تذكّر هذا»: يفتح ذاكرة المشروع بنص الرد */ onRemember?: (text: string) => void; /** أزرار إضافية تحت آخر دور (مثل «شغّل الفحوص») */ lastTurnExtra?: React.ReactNode; /** تفويض شغّال (وكيل فرعي) */ delegation?: DelegationRunning; /** زاد طول الرد اللي ينكتب، أو تحمّلت صورة */ onGrow?: () => void; /** التصميم له لوحة «البيئة»، وملخص الدور فيها بدل المحادثة */ summaryInPanel?: boolean }) {
  const sw = useSeework();
  const failures = useMemo(() => (sw ? failedPrompts(props.feed) : null), [props.feed, sw]);
  const blocks = useMemo(() => foldActivity(buildBlocks(failures ? props.feed.filter((it) => !isEngineSwitch(it) && !failures.hidden.has(it.key)) : props.feed)), [props.feed, failures]);
  const shells = useMemo(() => shellModes(props.feed), [props.feed]);
  const navs = useMemo(() => pendingNav(props.feed), [props.feed]);
  const summaries = useMemo(() => (props.summaryInPanel ? null : turnSummaries(props.feed)), [props.feed, props.summaryInPanel]);
  const engines = useMemo(() => turnEngines(props.feed, props.engine), [props.feed, props.engine]);
  const media = useMemo(() => turnMedia(props.feed, props.cwd), [props.feed, props.cwd]);
  const revs = useMemo(() => replyRevs(props.feed), [props.feed]);
  const { send, onGrow, sessionId } = props;
  const mediaScope = useMemo(() => ({ sessionId, send, ...(onGrow ? { onGrow } : {}) }), [sessionId, send, onGrow]);
  const lastTurnKey = useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]!;
      if (b.kind === "turn") return b.item.key;
    }
    return null;
  }, [blocks]);
  const label = ENGINES.find((e) => e.id === props.engine)?.label ?? tx("المحرّك", "The engine");
  /** آخر رد في المحادثة: لما يساوي اللي ينكتب، النهائي يحل محله */
  const lastText = useMemo(() => {
    for (let i = props.feed.length - 1; i >= 0; i--) {
      const it = props.feed[i]!;
      if (it.kind === "assistant" && !it.sub) return it.text;
    }
    return undefined;
  }, [props.feed]);
  // نافذة العرض: آخر FEED_WINDOW كتلة (تزيد بـ«عرض الأقدم»)، وترجع للافتراضي لما تتغيّر الجلسة
  const windowSize = useMobile() ? FEED_WINDOW_MOBILE : FEED_WINDOW;
  const [shown, setShown] = useState({ sessionId: props.sessionId, limit: windowSize });
  const current = shown.sessionId === props.sessionId ? shown : { sessionId: props.sessionId, limit: windowSize };
  const start = feedWindowStart(blocks, current.limit, (key) => key in navs);
  // وقت التفويض: الشغّال هو الوكيل الفرعي
  const now = props.running ? currentActivity(props.feed) : null;
  const working = props.networkWait ? tx("الشبكة منقطعة، وسيكمل الدور تلقائياً عند عودتها…", "Connection lost. The turn will continue when it’s back…") : props.delegation ? tx(`${ENGINES.find((e) => e.id === props.delegation!.engine)?.label ?? props.delegation.engine} (فرعي) يعمل…`, `${ENGINES.find((e) => e.id === props.delegation!.engine)?.label ?? props.delegation.engine} (sub-agent) is working…`) : props.quietSince !== undefined ? tx(`قد يكون ${label} معلّقاً.`, `${label} may be stuck.`) : !now ? <ThinkingLabel sessionId={props.sessionId} label={label} /> : tx(`${label} يعمل…`, `${label} is working…`);
  const retry = () => void props.send({ type: "prompt", sessionId: props.sessionId, text: continuePrompt() });
  const retryKey = useMemo(() => (props.canRetry && !props.running ? retryableError(props.feed) : null), [props.feed, props.canRetry, props.running]);
  const restore = useRef<{ scroller: HTMLElement; top: number; height: number } | null>(null);
  // بعد «عرض الأقدم» نثبّت اللي كان على الشاشة: المحتوى الجديد ينضاف فوق، فنزيد التمرير بقد ما زاد الطول
  useIsoLayoutEffect(() => {
    const saved = restore.current;
    restore.current = null;
    if (saved) saved.scroller.scrollTop = saved.top + saved.scroller.scrollHeight - saved.height;
  }, [current.limit]);
  // من فهرس الرسائل: نعرض الأقدم لين الرسالة، وبعد ما تنرسم ننزل لها مرة وحدة
  const revealed = useRef(props.reveal);
  useEffect(() => {
    const want = props.reveal;
    if (!want || revealed.current === want) return;
    const i = blocks.findIndex((b) => b.kind === "item" && b.item.key === want.key);
    if (i >= 0 && i < start) return setShown({ sessionId: props.sessionId, limit: blocks.length - i });
    revealed.current = want;
    document.querySelector(`[data-user-msg="${CSS.escape(want.key)}"]`)?.scrollIntoView({ block: "start" });
  }, [props.reveal, start]); // eslint-disable-line react-hooks/exhaustive-deps
  const showEarlier = (e: React.MouseEvent<HTMLElement>) => {
    const scroller = scrollParent(e.currentTarget);
    restore.current = scroller && { scroller, top: scroller.scrollTop, height: scroller.scrollHeight };
    setShown({ sessionId: props.sessionId, limit: current.limit + windowSize });
  };
  const feedBlock = (b: Block): React.ReactNode => {
    if (b.kind === "activity" || b.kind === "tools") return <ActivityGroup key={b.key} items={b.items} cwd={props.cwd} renderItem={(item) => feedBlock({ kind: "item", item })} />;
    if (b.kind === "delegation") return <DelegationBlock key={b.item.key} item={b.item} items={b.items} running={props.delegation} sessionId={props.sessionId} send={props.send} renderBlock={feedBlock} />;
    if (b.kind === "turn") {
      const summary = summaries?.get(b.item.key);
      const shots = media.turns.get(b.item.key);
      return (
        // ترتيب الدور: رسالتك، ثم وش سوى الوكيل، ثم رده وصوره، ثم اسمه ونموذجه وكم استغرق
        <div key={b.item.key} className="turn-end">
          {shots && <MediaGrid items={shots} />}
          <div className="turn-foot">
            <AgentLine engine={engines.get(b.item.key) ?? props.engine} models={b.item.models} durationMs={b.item.durationMs} />
            <div className="turn-actions">
              {/* «إعادة المحاولة» تطلع تحت الخطأ نفسه (retryableError) */}
              {b.reply && <CopyIconButton text={b.reply} label={tx("نسخ الرد", "Copy reply")} />}
              {b.reply && props.onRemember && (
                <button type="button" className="icon-btn small" aria-label={tx("تذكّر هذا", "Remember this")} title={tx("تذكّر هذا في الذاكرة", "Remember this in memory")} onClick={() => props.onRemember?.(b.reply!)}>
                  <IconPin size={16} />
                </button>
              )}
              {b.item.key === lastTurnKey && props.lastTurnExtra}
            </div>
            {summary && <TurnSummaryCard summary={summary} cwd={props.cwd} />}
          </div>
        </div>
      );
    }
    if (b.kind === "reads") return <Settle key={b.key} hold={props.running}><ReadsCard items={b.items} sessionId={props.sessionId} cwd={props.cwd} engine={props.engine} worktree={props.worktree} nav={navs[b.key]} send={props.send} /></Settle>;
    const failure = failures?.byUser.get(b.item.key);
    const entry = (
      <FeedEntry
        failure={failure}
        warnings={failures?.warnings.get(b.item.key)}
        key={b.item.key}
        item={b.item}
        sessionId={props.sessionId}
        cwd={props.cwd}
        engine={props.engine}
        worktree={props.worktree}
        nav={navs[b.item.key]}
        shellMode={shells[b.item.key]}
        running={props.running}
        send={props.send}
        mediaRev={revs.of.get(b.item.key)}
        onRetry={(failure?.key ?? b.item.key) === retryKey ? retry : undefined}
      />
    );
    return isPendingApproval(b.item) ? <Settle key={b.item.key} hold={props.running}>{entry}</Settle> : entry;
  };
  return (
    <MediaScope.Provider value={mediaScope}>
      {start > 0 && (
        <div className="feed-earlier">
          <button type="button" className="btn small" onClick={showEarlier}>
            {tx(`عرض الأقدم (${num(start)} مخفية)`, `Show earlier (${start} hidden)`)}
          </button>
        </div>
      )}
      {blocks.slice(start).map(feedBlock)}
      {props.running && <MediaRev.Provider value={revs.live}><LiveReplyView sessionId={props.sessionId} lastText={lastText} onGrow={props.onGrow} /></MediaRev.Provider>}
      {/* الدور ما خلص: الصورة تطلع أول ما تتولّد، وبعد نهايته تثبت تحت الرد */}
      {media.open.length > 0 && <MediaGrid items={media.open} />}
      {props.running && (
        <div className="working" role="status">
          <span className="working-logo">
            <SeeWorkMark size={16} />
          </span>
          <span>{working}</span>
          {props.turnStartedAt !== undefined && <TurnTimer startedAt={props.turnStartedAt} />}
          {props.networkRetryAt !== undefined && <NetworkRetry at={props.networkRetryAt} onRetry={retry} />}
          {props.quietSince !== undefined && !props.networkWait && <QuietNote since={props.quietSince} onStop={() => void props.send({ type: "interrupt", sessionId: props.sessionId })} />}
          {/* يتغيّر مع كل أداة: قارئ الشاشة ما يقاطع المستخدم فيه */}
          {now && <span className="working-now" aria-live="off">{now.kind === "tool" ? <ToolLine tool={now.tool} target={now.summary} cwd={props.cwd} /> : <ToolLine tool={now.request.tool} target={readTarget(now.request)} cwd={props.cwd} />}</span>}
        </div>
      )}
    </MediaScope.Provider>
  );
}

/** useLayoutEffect في المتصفح؛ في العرض على الخادم (الاختبارات) ما له عمل فنتفادى تحذير React */
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** أقرب أب يتمرّر عموديًا (حاوية المحادثة) */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

/* ===== SeeWork (seework_1): رسالة المستخدم ورد الوكيل بنفس markup التصميم ===== */
/** شكل رسالة المستخدم؛ الرسالة اللي تنتظر دورها (Queue.tsx) بنفس الشكل */
export const userBubble = (phone: boolean, artk: unknown) => `${phone ? "max-w-[90%] px-gutter-md py-gutter-sm" : artk ? "max-w-[78%] px-gutter-lg py-gutter-md rounded-2xl rounded-ss-sm shadow-sm" : "max-w-[75%] px-gutter-lg py-gutter-md"} ${artk ? "" : "rounded "}bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant space-y-gutter-sm`;

function SwUserMessage(props: { item: Extract<FeedItem, { kind: "user" }>; running?: boolean; failure?: Extract<FeedItem, { kind: "error" }> | undefined; warnings?: string[] | undefined; engine?: Engine; onRetry?: () => void; onRewind: () => void }) {
  const { item } = props;
  const phone = useMobile();
  const artk = useContext(ArtkUi);
  const { failure, warnings } = props;
  const [why, setWhy] = useState(false);
  const whyId = useId();
  const whyRef = useRef<HTMLDivElement>(null);
  // آخر رسالة: السبب ينفتح تحت حد الشاشة، فننزل له
  useEffect(() => {
    if (why) whyRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [why]);
  return (
    <div data-user-msg={item.key}>
    <div className="flex justify-start items-center gap-gutter-sm">
      <div data-sw-msg="user" className={`group relative ${userBubble(phone, artk)}`}>
        {item.from && <p className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant" dir="auto">{tx(`من وكيل محادثة «${item.from}»`, `From the agent of chat “${item.from}”`)}</p>}
        {item.steered && <p className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{tx("وُجّهت أثناء الدور", "Sent during the turn")}</p>}
        <p className="font-body text-body-md text-light-on-surface dark:text-dark-on-surface text-pretty whitespace-pre-wrap" dir="auto">{item.text}</p>
        {item.files?.length ? (
          <div className="flex flex-wrap gap-gutter-xs pt-gutter-xs">
            {item.files.map((f, i) => (
              <span key={i} className={`inline-flex items-center gap-gutter-xs ${artk ? "rounded-md py-1" : "rounded-sm py-gutter-xs"} border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant`} dir="ltr" title={f.missing ? tx("المرفق غير متوفر", "Attachment unavailable") : undefined}>
                <Ms n="attach_file" className="text-icon-sm" /> {f.name}
              </span>
            ))}
          </div>
        ) : null}
        {item.checkpoint && (
          <button type="button" disabled={props.running} onClick={props.onRewind} title={props.running ? tx("أوقف الدور الحالي أولاً", "Stop the current turn first") : tx("أعد الملفات إلى حالتها قبل هذه الرسالة", "Restore files to before this message")} aria-label={tx("أعد الملفات إلى حالتها قبل هذه الرسالة", "Restore files to before this message")} className="absolute -bottom-3 end-2 hidden group-hover:inline-flex size-6 items-center justify-center rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant">
            <Ms n="history" className="text-icon-sm" />
          </button>
        )}
      </div>
      {failure && (
        <button type="button" className="msg-failed" aria-expanded={why} aria-controls={why ? whyId : undefined} title={tx("لم يصل رد على هذه الرسالة. اضغط لعرض السبب.", "This message got no reply. Select to see why.")} aria-label={tx("لم يصل رد على هذه الرسالة: عرض السبب", "This message got no reply: show why")} onClick={() => setWhy((v) => !v)}>
          <Ms n="error" className="text-icon-xl" />
        </button>
      )}
      {!failure && warnings && (
        <button type="button" className="msg-failed warn" aria-expanded={why} aria-controls={why ? whyId : undefined} title={tx("يوجد تنبيه على هذه الرسالة. اضغط لقراءته.", "There’s a note about this message. Select to read it.")} aria-label={tx("تنبيه على هذه الرسالة: عرضه", "A note about this message: show it")} onClick={() => setWhy((v) => !v)}>
          <Ms n="info" className="text-icon-xl" />
        </button>
      )}
    </div>
    {failure && why && <div ref={whyRef} id={whyId} className="msg-failed-why" role="status"><EngineErrorMessage message={failure.text} code={failure.errorCode} engine={props.engine} onRetry={props.onRetry} />{warnings?.map((t) => <p key={t}>{serverText(t)}</p>)}</div>}
    {!failure && warnings && why && <div ref={whyRef} id={whyId} className="msg-failed-why warn" role="status">{warnings.map((t) => <p key={t}>{serverText(t)}</p>)}</div>}
    </div>
  );
}

function SwAssistantMessage(props: { text: string }) {
  return (
    <article className="sw-prose space-y-gutter-sm pe-gutter-sm font-body text-body-md text-light-on-surface dark:text-dark-on-surface">
      <Markdown text={props.text} />
    </article>
  );
}

/** محرّك كل دور: المحادثة ممكن تنتقل بين المحرّكات، والأدوار القديمة تبقى باسم اللي اشتغل فيها */
export function turnEngines(feed: readonly FeedItem[], current: Engine): Map<string, Engine> {
  const out = new Map<string, Engine>();
  let engine = current;
  for (let i = feed.length - 1; i >= 0; i--) {
    const it = feed[i]!;
    if (it.kind === "handoff") engine = it.from;
    else if (it.kind === "turn") out.set(it.key, engine);
  }
  return out;
}

/** آخر سطر في الدور: اسم الوكيل، والنموذج اللي اشتغل فعلاً، وكم استغرق */
function AgentLine({ engine, models, durationMs }: { engine: Engine; models?: string[] | undefined; durationMs?: number | undefined }) {
  return (
    <div className="turn-agent">
      <span className="turn-agent-mark"><EngineIcon engine={engine} size={14} /></span>
      <span className="turn-agent-name">{ENGINES.find((e) => e.id === engine)?.label ?? engine}</span>
      {models?.length ? <span className="turn-agent-model" title={tx("النموذج الذي عمل فعلاً في هذا الرد", "The model that actually produced this reply")}>{models.map((m) => modelLabel(m)).join(" + ")}</span> : null}
      {durationMs !== undefined && (
        <span className="turn-took" title={tx("مدة الدور", "Turn duration")}>
          {tx("استغرق", "Took")} <bdi className="mono" dir="ltr">{formatElapsed(durationMs)}</bdi>
        </span>
      )}
    </div>
  );
}
