import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ENGINES, isReadOnlyCommand, modelLabel, riskLevel, type ClientCommand, type CommandRisk, type EditFile, type Engine, type PendingEdit } from "@seework/shared";
import { activityCounts, buildBlocks, foldActivity, isReadTool, isSearchTool, readGroups, summarizeActivity, summarizeTools, type ActivityEntry, type RequestItem, type ToolItem } from "./chatModel";
import { dayLabel, sameDay, timeLabel } from "./chatsModel";
import { OpenFileContext } from "./CodePanel";
import { costLabel, usdFull } from "./cost";
import { DiffStats, DiffView, diffCounts, diffText } from "./DiffView";
import { EngineLogo } from "./engineLogos";
import { IconCheck, IconChevron, IconClose, IconChevronStart, IconCopy, IconFile, IconInfo, IconPaperclip, IconRetry, IconSearch, IconTerminal, IconWarn } from "./icons";
import { cardKeyAction, focusCard, requestCommand, requestPath, requestRisks } from "./risk";
import { buildAnswers, emptyDraft, parseAnswer, setOther, toggleOption, type Draft } from "./questionModel";
import { RichText } from "./RichText";
import { num } from "./sessionUi";
import type { Decision, FeedItem } from "./useServer";
import { InstallCard, ShellCard } from "./Workspace";

type Send = (cmd: ClientCommand) => void;

/**
 * سبب قفل أزرار الموافقة والرفض والإجابة (دمج أو حذف شغّال، أو الاتصال مقطوع)؛ null = مفتوحة.
 * الضغطة وقت القفل كانت تضيع بصمت، فنعطّل الزر ونعرض السبب بدلها
 */
export const ActionLock = createContext<string | null>(null);

function LockNote({ lock }: { lock: string | null }) {
  return lock ? <span className="muted small-text" role="status">{lock}</span> : null;
}

/** زر أيقونة ينسخ نصاً؛ يتحول لعلامة صح لحظة بعد النسخ */
export function CopyIconButton({ text, label = "نسخ" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn small"
      aria-label={done ? "تم النسخ" : label}
      title={done ? "تم النسخ" : label}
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
      {done ? <IconCheck size={14} /> : <IconCopy size={14} />}
    </button>
  );
}

/** خطوات الأدوات المتتالية في سطر مطوي واحد */
function ToolsGroup({ items }: { items: ToolItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="tools">
      <button type="button" className="tools-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>{summarizeTools(items)}</span>
        {open ? <IconChevron size={14} /> : <IconChevronStart size={14} />}
      </button>
      {open && (
        <ol className="tools-list">
          {items.map((t) => (
            <li key={t.key}>
              {isSearchTool(t.tool) ? <IconSearch size={13} /> : isReadTool(t.tool) ? <IconFile size={13} /> : <IconTerminal size={13} />}
              {isReadTool(t.tool) ? "قراءة" : isSearchTool(t.tool) ? "بحث عن" : <span className="mono">{t.tool}</span>}
              {t.summary && (
                <bdi dir="ltr" className="mono tools-sum">
                  {t.summary}
                </bdi>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function editTitle(f: EditFile | PendingEdit): string {
  if (f.tool === "Delete") return "حذف ملف";
  if (f.movePath) return "نقل ملف";
  if (f.raw !== undefined) return "تعديل ملف";
  return (f.truncated ? !f.truncated.newFile : f.before) ? "تعديل ملف" : "ملف جديد";
}

const filePathLabel = (f: EditFile) => (f.movePath ? `${f.filePath} → ${f.movePath}` : f.filePath);

/** مسار ملف التعديل؛ في Kecode زر يفتحه في لوحة الكود */
function EditPath({ file, className = "" }: { file: EditFile; className?: string }) {
  const open = useContext(OpenFileContext);
  if (!open || file.tool === "Delete")
    return (
      <bdi dir="ltr" className={`mono ${className}`}>
        {filePathLabel(file)}
      </bdi>
    );
  return (
    <button type="button" className={`mono kc-open ${className}`} title="فتح في لوحة الكود" onClick={() => open(file.movePath ?? file.filePath)}>
      <bdi dir="ltr">{filePathLabel(file)}</bdi>
    </button>
  );
}

/** نقرة على رأس بطاقة تعديل (برا أزرارها، وبدون تحديد نص) تفتح ملفها في لوحة الكود؛ undefined = ما فيه لوحة */
function useOpenEdit(files: EditFile[]): ((e: React.MouseEvent) => void) | undefined {
  const open = useContext(OpenFileContext);
  const f = files.find((x) => x.tool !== "Delete");
  if (!open || !f) return undefined;
  return (e) => {
    if ((e.target as HTMLElement).closest("button, a, input") || !window.getSelection()?.isCollapsed) return;
    open(f.movePath ?? f.filePath);
  };
}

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
function EditBody({ file }: { file: EditFile }) {
  const cut = file.truncated;
  if (cut) {
    return (
      <div className="card-note">
        التعديل كبير، فانحفظ ملخصه بس بدون المحتوى: <bdi dir="ltr">+{num(cut.added)} / −{num(cut.removed)}</bdi> سطر (تقريبي).
      </div>
    );
  }
  if (file.raw !== undefined) {
    return (
      <>
        <div className="card-note">تعذّر تطبيق هذا التغيير على الملف الحالي، فهذا التغيير كما أرسله المحرّك. راجعه قبل ما تقرر.</div>
        <pre className="tool-input" dir="ltr">
          {file.raw}
        </pre>
      </>
    );
  }
  return <DiffView before={file.before} after={file.after} />;
}

const STATE_TEXT: Record<Decision, string> = { pending: "ينتظر موافقتك", approved: "تمت الموافقة", rejected: "مرفوض", cancelled: "أُلغي", restart: "أُلغي بسبب إعادة التشغيل" };

/** أسباب رفض جاهزة تحت حقل السبب: ضغطة وحدة ترفض بها */
export const QUICK_REJECT_REASONS = ["مو هذا المطلوب", "اسألني قبل", "لا تحذف شي"];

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
        {num(nav.index + 1)} من {num(nav.total)}
      </span>
      <button type="button" className="btn small" onClick={() => focusCard(nav.nextKey)}>
        التالي
      </button>
    </span>
  );
}

/** البطاقة المعلّقة تاخذ التركيز لما توصل، بس لو المستخدم مو داخل شي ثاني (ما نسرق التركيز من مربع الكتابة) */
function useFocusWhenIdle(ref: React.RefObject<HTMLElement | null>, pending: boolean) {
  useEffect(() => {
    if (pending && (!document.activeElement || document.activeElement === document.body)) ref.current?.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Y/N على البطاقة المحددة؛ ما يشتغل داخل حقل كتابة ولا الطرفية */
function onCardKey(e: React.KeyboardEvent, enabled: boolean, approve: () => void, askReject: () => void, danger = false) {
  if (!enabled) return;
  const action = cardKeyAction(e, danger);
  if (!action) return;
  e.preventDefault();
  if (action === "approve") approve();
  else askReject();
}

/** حقل سبب الرفض مع أسباب جاهزة (Enter يرفض، Escape يرجع) */
function RejectForm(props: { onReject: (reason?: string) => void; onBack: () => void }) {
  const [reason, setReason] = useState("");
  const lock = useContext(ActionLock);
  return (
    <>
      <input
        autoFocus
        aria-label="سبب الرفض (اختياري)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !lock) props.onReject(reason);
          else if (e.key === "Escape") props.onBack();
        }}
        placeholder="وش تبيه يسوي بدلاً من ذلك؟ (اختياري)"
        dir="auto"
      />
      <button type="button" className="btn danger" disabled={!!lock} onClick={() => props.onReject(reason)}>
        رفض
      </button>
      <button type="button" className="btn" onClick={props.onBack}>
        رجوع
      </button>
      <div className="quick-reasons" role="group" aria-label="أسباب جاهزة">
        {QUICK_REJECT_REASONS.map((r) => (
          <button key={r} type="button" className="btn small" disabled={!!lock} onClick={() => props.onReject(r)}>
            {r}
          </button>
        ))}
      </div>
      <LockNote lock={lock} />
    </>
  );
}

/** تنبيه «خارج المشروع» (لون signal، مو أحمر): المسار في الشارة، وباقي المسارات في الـ title */
function OutsideBadge({ paths }: { paths: string[] }) {
  const first = paths[0];
  return (
    <span className="risk-badge outside" title={paths.length ? `خارج مجلد الجلسة:\n${paths.join("\n")}` : "خارج مجلد الجلسة"}>
      <IconInfo size={13} />
      <span>خارج المشروع</span>
      {first && (
        <bdi dir="ltr" className="mono risk-path">
          {first}
        </bdi>
      )}
      {paths.length > 1 && <span>+{num(paths.length - 1)}</span>}
    </span>
  );
}

/**
 * إطار بطاقة الموافقة (شكل كتلة كود): رأس، محتوى، ثم الموافقة والرفض داخل البطاقة.
 * البطاقة المحددة (فيها التركيز): Y موافقة وN رفض مع سبب. لو فيه مخاطر: شارة خطر، والرفض هو الزر الأساسي.
 */
function ApprovalFrame(props: {
  cardKey: string;
  state: Decision;
  /** وافق عليه وضع «محمي» تلقائياً */
  auto?: boolean;
  head: React.ReactNode;
  icon?: React.ReactNode;
  copyText?: string;
  worktree: boolean;
  risks?: CommandRisk[];
  nav?: PendingNav;
  /** نقرة على رأس البطاقة (بطاقات التعديل: فتح الملف) */
  onHead?: (e: React.MouseEvent) => void;
  onApprove: () => void;
  onReject: (reason?: string) => void;
  children: React.ReactNode;
}) {
  const [askReason, setAskReason] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const lock = useContext(ActionLock);
  const pending = props.state === "pending";
  const level = riskLevel(props.risks ?? []);
  const danger = level === "danger";
  const outsidePaths = level === "outside" ? props.risks!.flatMap((r) => (r.path ? [r.path] : [])) : [];
  useFocusWhenIdle(ref, pending);
  return (
    <article
      ref={ref}
      id={`card-${props.cardKey}`}
      className={`edit-card ${props.state} ${danger ? "danger" : ""}`}
      tabIndex={pending ? 0 : undefined}
      aria-keyshortcuts={pending ? (danger ? "N" : "Y N") : undefined}
      onKeyDown={(e) => onCardKey(e, pending && !askReason && !lock, props.onApprove, () => setAskReason(true), danger)}
    >
      <header className={`edit-head ${props.onHead ? "kc-openable" : ""}`} onClick={props.onHead}>
        <span className="muted">{props.icon ?? <IconFile size={14} />}</span>
        {props.head}
        {danger && (
          <span className="risk-badge" title={props.risks!.map((r) => r.label).join("\n")}>
            <IconWarn size={13} />
            خطر
          </span>
        )}
        {level === "outside" && <OutsideBadge paths={outsidePaths} />}
        <span className={`edit-state ${props.state}`}>{props.auto && props.state === "approved" ? "موافقة تلقائية (محمي)" : STATE_TEXT[props.state]}</span>
        {props.copyText ? <CopyIconButton text={props.copyText} /> : null}
      </header>
      {danger && pending && (
        <ul className="risk-list" aria-label="ليش هذا الأمر خطر">
          {props.risks!.map((r) => (
            <li key={r.kind + r.label} dir="auto">
              {r.label}
            </li>
          ))}
        </ul>
      )}
      {props.children}
      {pending && (
        <footer className="edit-foot">
          {askReason ? (
            <RejectForm
              onReject={props.onReject}
              onBack={() => {
                setAskReason(false);
                ref.current?.focus();
              }}
            />
          ) : danger ? (
            <>
              <button type="button" className="decide-btn no solid" disabled={!!lock} aria-label="رفض" title="رفض (N)" onClick={() => setAskReason(true)}>
                <IconClose size={18} />
              </button>
              <button type="button" className="decide-btn yes risky" disabled={!!lock} aria-label="موافقة رغم الخطر" title="موافقة رغم الخطر (بالزر فقط)" onClick={props.onApprove}>
                <IconCheck size={18} />
              </button>
              {lock ? <LockNote lock={lock} /> : <KeyHint approve={false} />}
              <NextPending nav={props.nav} />
            </>
          ) : (
            <>
              <button type="button" className="decide-btn yes" disabled={!!lock} aria-label="موافقة" title="موافقة (Y)" onClick={props.onApprove}>
                <IconCheck size={18} />
              </button>
              <button type="button" className="decide-btn no" disabled={!!lock} aria-label="رفض" title="رفض (N)" onClick={() => setAskReason(true)}>
                <IconClose size={18} />
              </button>
              {lock ? <LockNote lock={lock} /> : <KeyHint />}
              {props.worktree && !props.nav && <span className="muted small-text push">في النسخة، مشروعك الأصلي ما يتغيّر</span>}
              <NextPending nav={props.nav} />
            </>
          )}
        </footer>
      )}
    </article>
  );
}

/** تلميح الاختصارات؛ يظهر بس والبطاقة محددة (CSS) */
function KeyHint({ approve = true }: { approve?: boolean }) {
  return (
    <span className="kbd-hint muted small-text" aria-hidden="true">
      {approve && (
        <>
          <kbd>Y</kbd> موافقة ·{" "}
        </>
      )}
      <kbd>N</kbd> رفض
    </span>
  );
}

function EditCard(props: { item: Extract<FeedItem, { kind: "edit" }>; worktree: boolean; sessionId: string; nav?: PendingNav; send: Send }) {
  const { item } = props;
  const files: EditFile[] = [item.edit, ...(item.edit.more ?? [])];
  const single = files.length === 1;
  const onHead = useOpenEdit(files);
  const stats = useMemo(() => files.map(editStats), [item.edit]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = useMemo(() => {
    const s = stats.filter((x): x is { added: number; removed: number } => !!x);
    return s.length ? { added: s.reduce((a, b) => a + b.added, 0), removed: s.reduce((a, b) => a + b.removed, 0) } : null;
  }, [stats]);
  const copyText = single ? editCopyText(files[0]) : files.map((f) => `${filePathLabel(f)}\n${editCopyText(f)}`).join("\n\n");
  return (
    <ApprovalFrame
      cardKey={item.key}
      state={item.state}
      auto={item.auto}
      worktree={props.worktree}
      nav={props.nav}
      copyText={copyText}
      onHead={onHead}
      head={
        single ? (
          <>
            <EditPath file={files[0]} className="edit-path" />
            <span className="muted small-text">{editTitle(files[0])}</span>
            {total && <DiffStats {...total} />}
          </>
        ) : (
          <>
            <strong className="edit-path">تعديل {num(files.length)} ملفات</strong>
            {total && <DiffStats {...total} />}
          </>
        )
      }
      onApprove={() => props.send({ type: "approve", sessionId: props.sessionId, id: item.key })}
      onReject={(reason) => props.send({ type: "reject", sessionId: props.sessionId, id: item.key, reason })}
    >
      {single ? (
        <EditBody file={files[0]} />
      ) : (
        <>
          <p className="card-note muted">طلب واحد: الموافقة أو الرفض يشمل كل الملفات</p>
          {files.map((f, i) => (
            <section key={i} className="edit-file">
              <div className="edit-file-head">
                <EditPath file={f} />
                <span className="muted small-text">{editTitle(f)}</span>
                {stats[i] && <DiffStats {...stats[i]!} />}
              </div>
              <EditBody file={f} />
            </section>
          ))}
        </>
      )}
    </ApprovalFrame>
  );
}

function RequestCard(props: { item: Extract<FeedItem, { kind: "request" }>; worktree: boolean; sessionId: string; cwd: string; nav?: PendingNav; send: Send }) {
  const { item } = props;
  const command = requestCommand(item.request) ?? JSON.stringify(item.request.input, null, 2);
  const desc = String(item.request.input.description ?? "");
  const risks = useMemo(() => requestRisks(item.request, props.cwd), [item.request, props.cwd]);
  return (
    <ApprovalFrame
      cardKey={item.key}
      state={item.state}
      auto={item.auto}
      worktree={props.worktree}
      risks={risks}
      nav={props.nav}
      icon={<IconTerminal size={14} />}
      copyText={command}
      head={
        <>
          <strong className="edit-path">يطلب تشغيل {item.request.tool}</strong>
          {desc && (
            <span className="muted small-text" dir="auto">
              {desc}
            </span>
          )}
        </>
      }
      onApprove={() => props.send({ type: "approve", sessionId: props.sessionId, id: item.key })}
      onReject={(reason) => props.send({ type: "reject", sessionId: props.sessionId, id: item.key, reason })}
    >
      <pre className="tool-input" dir="ltr">
        {command}
      </pre>
    </ApprovalFrame>
  );
}

/** هدف طلب قراءة بكلمات قصيرة: المسار، أو النمط، أو الأمر */
function readTarget(r: RequestItem["request"]): string {
  const v = requestPath(r) ?? (typeof r.input.pattern === "string" ? r.input.pattern : null) ?? requestCommand(r) ?? "";
  return v;
}

/**
 * طلبات قراءة متتالية في نفس الدور (Read/Grep/Glob/LS وأوامر القراءة) في بطاقة وحدة:
 * قائمة الطلبات مع «موافقة على الكل» و«رفض»، وكل طلب يتفتح لحاله (تفاصيله وموافقته ورفضه).
 */
function ReadsCard(props: { items: RequestItem[]; sessionId: string; cwd: string; nav?: PendingNav; send: Send }) {
  const { items } = props;
  const firstKey = items[0].key;
  const pendingItems = items.filter((i) => i.state === "pending");
  const pending = pendingItems.length > 0;
  const [open, setOpen] = useState<string | null>(null);
  const [askReason, setAskReason] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const lock = useContext(ActionLock);
  useFocusWhenIdle(ref, pending);
  const risks = useMemo(() => items.map((i) => requestRisks(i.request, props.cwd)), [items, props.cwd]);
  const outside = risks.filter((r) => riskLevel(r) === "outside").length;

  const approve = (list: RequestItem[]) => list.forEach((i) => props.send({ type: "approve", sessionId: props.sessionId, id: i.key }));
  const reject = (list: RequestItem[], reason?: string) => list.forEach((i) => props.send({ type: "reject", sessionId: props.sessionId, id: i.key, reason }));
  const approveAll = () => approve(pendingItems);

  const agg: Decision = pending ? "pending" : items.every((i) => i.state === "approved") ? "approved" : items.every((i) => i.state === "rejected") ? "rejected" : "cancelled";
  const label = pending ? `${num(pendingItems.length)} من ${num(items.length)} تنتظر` : agg === "approved" ? "تمت الموافقة" : agg === "rejected" ? "مرفوض" : "انحسمت";

  return (
    <article ref={ref} id={`card-${firstKey}`} className={`edit-card reads ${agg}`} tabIndex={pending ? 0 : undefined} aria-keyshortcuts={pending ? "Y N" : undefined} onKeyDown={(e) => onCardKey(e, pending && !askReason && !lock, approveAll, () => setAskReason(true))}>
      <header className="edit-head">
        <span className="muted">
          <IconSearch size={14} />
        </span>
        <strong className="edit-path">{num(items.length)} طلبات قراءة</strong>
        {outside > 0 && (
          <span className="risk-badge outside" title="بعض الطلبات على مسارات برا مجلد الجلسة">
            <IconInfo size={13} />
            <span>خارج المشروع{outside < items.length ? ` (${num(outside)})` : ""}</span>
          </span>
        )}
        <span className={`edit-state ${agg}`}>{label}</span>
      </header>
      <ul className="reads-list">
        {items.map((it, i) => {
          const isOpen = open === it.key;
          const target = readTarget(it.request);
          const paths = risks[i].flatMap((r) => (r.path ? [r.path] : []));
          return (
            <li key={it.key} className={`reads-row ${it.state}`}>
              <button type="button" className="reads-head" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : it.key)}>
                {isOpen ? <IconChevron size={13} /> : <IconChevronStart size={13} />}
                <span className="mono reads-tool">{it.request.tool}</span>
                <bdi dir="ltr" className="mono reads-target">
                  {target}
                </bdi>
                {paths.length > 0 && riskLevel(risks[i]) === "outside" && <span className="reads-out">خارج المشروع</span>}
                {it.state !== "pending" && <span className={`edit-state ${it.state}`}>{it.auto && it.state === "approved" ? "تلقائي (محمي)" : STATE_TEXT[it.state]}</span>}
              </button>
              {isOpen && (
                <div className="reads-detail">
                  <pre className="tool-input" dir="ltr">
                    {requestCommand(it.request) ?? JSON.stringify(it.request.input, null, 2)}
                  </pre>
                  {it.state === "pending" && (
                    <div className="edit-foot">
                      <button type="button" className="decide-btn yes small" disabled={!!lock} aria-label="موافقة" title="موافقة" onClick={() => approve([it])}>
                        <IconCheck size={15} />
                      </button>
                      <button type="button" className="decide-btn no small" disabled={!!lock} aria-label="رفض" title="رفض" onClick={() => reject([it])}>
                        <IconClose size={15} />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {pending && (
        <footer className="edit-foot">
          {askReason ? (
            <RejectForm
              onReject={(r) => reject(pendingItems, r)}
              onBack={() => {
                setAskReason(false);
                ref.current?.focus();
              }}
            />
          ) : (
            <>
              <button type="button" className="btn primary" disabled={!!lock} onClick={approveAll}>
                موافقة على الكل{pendingItems.length < items.length ? ` (${num(pendingItems.length)})` : ""}
              </button>
              <button type="button" className="btn" disabled={!!lock} onClick={() => setAskReason(true)}>
                رفض…
              </button>
              {lock ? <LockNote lock={lock} /> : <KeyHint />}
              <NextPending nav={props.nav} />
            </>
          )}
        </footer>
      )}
    </article>
  );
}

const QUESTION_STATE_TEXT: Record<Decision, string> = { pending: "ينتظر إجابتك", approved: "تمت الإجابة", rejected: "لم تُجب", cancelled: "أُلغي", restart: "أُلغي بسبب إعادة التشغيل" };

/**
 * بطاقة سؤال من الوكيل (AskUserQuestion): كل الأسئلة في بطاقة وحدة. سؤال واحد باختيار واحد يُرسل بضغطة الخيار،
 * وغيره (متعدد، أو أكثر من سؤال، أو إجابة أخرى) بزر «إرسال». بعد الإجابة تنقفل وتعلّم المختار.
 */
function QuestionCard(props: { item: Extract<FeedItem, { kind: "question" }>; sessionId: string; nav?: PendingNav; send: Send }) {
  const { item } = props;
  const pending = item.state === "pending";
  const ref = useRef<HTMLElement>(null);
  const lock = useContext(ActionLock);
  useFocusWhenIdle(ref, pending);
  const [drafts, setDrafts] = useState<Draft[]>(() => item.questions.map(emptyDraft));
  const shown = pending ? drafts : item.questions.map((q) => parseAnswer(q, item.answers?.[q.question]));
  const instant = item.questions.length === 1 && !item.questions[0].multiSelect;
  const ready = buildAnswers(item.questions, drafts);

  const submit = (ds: Draft[]) => {
    const answers = buildAnswers(item.questions, ds);
    if (answers && !lock) props.send({ type: "answer", sessionId: props.sessionId, id: item.key, answers });
  };
  const update = (qi: number, next: Draft, send = false) => {
    const all = drafts.map((d, i) => (i === qi ? next : d));
    setDrafts(all);
    if (send) submit(all);
  };

  return (
    <article ref={ref} id={`card-${item.key}`} tabIndex={pending ? 0 : undefined} className={`edit-card q-card ${item.state}`}>
      <header className="edit-head">
        <span className="muted">
          <IconInfo size={14} />
        </span>
        <strong className="edit-path">{item.questions.length > 1 ? `${num(item.questions.length)} أسئلة من الوكيل` : "سؤال من الوكيل"}</strong>
        <span className={`edit-state ${item.state}`}>{QUESTION_STATE_TEXT[item.state]}</span>
      </header>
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
          {q.multiSelect && pending && <span className="muted small-text">تقدر تختار أكثر من خيار</span>}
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
                  {on && <IconCheck size={14} />}
                  {text}
                </button>
              );
            })}
          </div>
          {pending ? (
            <input
              className="q-other"
              aria-label={`إجابة أخرى: ${q.question}`}
              placeholder="إجابة أخرى…"
              dir="auto"
              value={drafts[qi].other}
              onChange={(e) => update(qi, setOther(q, drafts[qi], e.target.value))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && ready) {
                  e.preventDefault();
                  submit(drafts);
                }
              }}
            />
          ) : (
            shown[qi].other && (
              <p className="q-other-answer">
                <span className="muted">إجابة أخرى: </span>
                <span dir="auto">{shown[qi].other}</span>
              </p>
            )
          )}
        </fieldset>
      ))}
      {pending && (!instant || drafts[0].other.trim() || (props.nav?.total ?? 0) > 1 || lock) && (
        <footer className="edit-foot">
          {(!instant || drafts[0].other.trim()) && (
            <button type="button" className="btn primary" disabled={!ready || !!lock} onClick={() => submit(drafts)}>
              إرسال
            </button>
          )}
          <LockNote lock={lock} />
          {!ready && item.questions.length > 1 && <span className="muted small-text">جاوب على كل الأسئلة</span>}
          <NextPending nav={props.nav} />
        </footer>
      )}
    </article>
  );
}

/** كيف تنعرض بطاقة أمر shell: كاملة، أو سطر صغير (not-git بعد أول مرة)، أو ما تنعرض (أمر يقرأ بس) */
export type ShellMode = "full" | "compact" | "hidden";

export function FeedEntry(props: { item: FeedItem; sessionId: string; cwd?: string; engine?: Engine; worktree?: boolean; nav?: PendingNav; shellMode?: ShellMode; /** أول رد للمساعد بعد رسالة المستخدم: يظهر معه الأفاتار والاسم */ lead?: boolean; /** نهاية الدور اللي ينتهي بهذا الرد: نسخ وإعادة المحاولة والنموذج والتكلفة (تظهر بالمرور) */ turn?: TurnInfo; send: Send }) {
  const { item, sessionId, send } = props;
  const worktree = !!props.worktree;
  switch (item.kind) {
    case "user":
      return (
        <div className="msg user">
          <div dir="auto">{item.text}</div>
          {item.files?.length ? (
            <div className="msg-files">
              {item.files.map((f, i) => (
                <span key={i} className={`attach-chip static ${f.missing ? "missing" : ""}`} dir="auto" title={f.missing ? "المرفق غير متوفر" : undefined}>
                  <IconPaperclip size={13} />
                  {f.name}
                  {f.missing && <small className="attach-missing"> · المرفق غير متوفر</small>}
                </span>
              ))}
            </div>
          ) : null}
          {item.at && (
            <time className="msg-time" dateTime={new Date(item.at).toISOString()}>
              {timeLabel(item.at)}
            </time>
          )}
        </div>
      );
    case "assistant":
      return (
        <div className={`msg assistant ${props.lead ? "lead" : ""} ${props.turn ? "has-turn" : ""}`}>
          <span className="msg-avatar" aria-hidden="true">
            {props.lead && props.engine && <EngineLogo engine={props.engine} size={16} />}
          </span>
          <div className="msg-body">
            {props.lead && props.engine && (
              <span className="msg-who">
                {ENGINES.find((e) => e.id === props.engine)?.label ?? props.engine}
                {item.at && (
                  <time className="msg-who-time" dateTime={new Date(item.at).toISOString()}>
                    {timeLabel(item.at)}
                  </time>
                )}
              </span>
            )}
            <RichText text={item.text} />
            {props.turn && props.engine && <TurnActions {...props.turn} engine={props.engine} />}
          </div>
        </div>
      );
    case "tool":
      return <ToolsGroup items={[item]} />;
    case "turn":
    case "command": // تُعرض في اللوحة السفلية (الاختبارات والأخطاء)، لا في المحادثة
      return null;
    case "error":
      return (
        <div className="msg error" role="alert">
          {item.text}
        </div>
      );
    case "notice":
      return <div className="msg notice">{item.text}</div>;
    case "edit":
      return <EditCard item={item} worktree={worktree} sessionId={sessionId} nav={props.nav} send={send} />;
    case "install":
      return <InstallCard item={item} />;
    case "shell":
      if (props.shellMode === "hidden") return null;
      return <ShellCard item={item} compact={props.shellMode === "compact"} onUndo={() => send({ type: "undo-shell", sessionId, id: item.key.replace(/^shell-/, "") })} />;
    case "request":
      return <RequestCard item={item} worktree={worktree} sessionId={sessionId} cwd={props.cwd ?? ""} nav={props.nav} send={send} />;
    case "question":
      return <QuestionCard item={item} sessionId={sessionId} nav={props.nav} send={send} />;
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
  // طلبات القراءة المجمّعة بطاقة وحدة: تنحسب مرة، ومفتاحها مفتاح أول طلب فيها
  const groupOf = new Map<string, string>();
  for (const [first, members] of readGroups(feed)) for (const k of members) groupOf.set(k, first);
  const keys: string[] = [];
  for (const it of feed) {
    if (!((it.kind === "edit" || it.kind === "request" || it.kind === "question") && it.state === "pending")) continue;
    const k = groupOf.get(it.key) ?? it.key;
    if (!keys.includes(k)) keys.push(k);
  }
  const out: Record<string, PendingNav> = {};
  keys.forEach((k, i) => (out[k] = { index: i, total: keys.length, nextKey: keys[(i + 1) % keys.length] }));
  return out;
}

/** نهاية دور مربوطة بآخر رد فيه */
interface TurnInfo {
  item: Extract<FeedItem, { kind: "turn" }>;
  reply: string;
  /** إعادة إرسال آخر رسالة لك (آخر دور بس، والجلسة واقفة) */
  onRetry?: () => void;
}

/** إجراءات الرد (بالمرور أو التركيز): نسخ، إعادة المحاولة، وجنبها النموذج والتكلفة بخفوت */
function TurnActions(props: TurnInfo & { engine: Engine }) {
  const { item } = props;
  return (
    <div className="turn-actions">
      {props.reply && <CopyIconButton text={props.reply} label="نسخ الرد" />}
      {props.onRetry && (
        <button type="button" className="icon-btn small" aria-label="إعادة المحاولة" title="إعادة المحاولة: يرسل آخر رسالة لك من جديد" onClick={props.onRetry}>
          <IconRetry size={14} />
        </button>
      )}
      <span className="turn-meta muted small-text">
        {item.models?.length ? <span title="النموذج اللي اشتغل فعلاً في هذا الرد">{item.models.map((m) => modelLabel(m)).join(" + ")} · </span> : null}
        <span className="mono" dir="ltr" title={usdFull(item.costUsd)}>
          {costLabel(item.costUsd, props.engine)}
        </span>
      </span>
    </div>
  );
}

/** حالة خطوة منحسمة في صف النشاط */
const stepState = (e: { state: Decision; auto?: true }) => (e.auto && e.state === "approved" ? "تلقائي (محمي)" : STATE_TEXT[e.state]);

/** خطوة واحدة داخل صف النشاط المفتوح: أيقونة حسب النوع، والملفات بـ +/− و«عرض الفرق» */
function ActivityStep(props: { entry: ActivityEntry; shellMode?: ShellMode; sessionId: string; send: Send; /** الوكيل يشتغل الحين: الفرق مفتوح تلقائياً */ live?: boolean }) {
  const e = props.entry;
  const [diffManual, setDiffManual] = useState<boolean | null>(null);
  useEffect(() => {
    if (!props.live) setDiffManual(null);
  }, [props.live]);
  const diff = diffManual ?? !!props.live;
  const setDiff = (f: (v: boolean) => boolean) => setDiffManual(f(diff));
  const onRow = useOpenEdit(e.kind === "edit" ? [e.edit, ...(e.edit.more ?? [])] : []);
  switch (e.kind) {
    case "tool":
      return (
        <li className="fold-step">
          {isSearchTool(e.tool) ? <IconSearch size={13} /> : isReadTool(e.tool) ? <IconFile size={13} /> : <IconTerminal size={13} />}
          {isReadTool(e.tool) ? "قراءة" : isSearchTool(e.tool) ? "بحث عن" : <span className="mono">{e.tool}</span>}
          {e.summary && (
            <bdi dir="ltr" className="mono fold-sum">
              {e.summary}
            </bdi>
          )}
        </li>
      );
    case "request": {
      const cmd = requestCommand(e.request);
      return (
        <li className={`fold-step ${e.state}`}>
          {cmd ? <IconTerminal size={13} /> : <IconSearch size={13} />}
          {!cmd && <span className="mono">{e.request.tool}</span>}
          <bdi dir="ltr" className="mono fold-sum">
            {cmd ?? readTarget(e.request)}
          </bdi>
          <span className={`edit-state ${e.state}`}>{stepState(e)}</span>
        </li>
      );
    }
    case "command":
      return (
        <li className={`fold-step ${e.failed ? "failed" : ""}`}>
          <IconTerminal size={13} />
          <bdi dir="ltr" className="mono fold-sum" title={e.output || undefined}>
            {e.command}
          </bdi>
          <span className={`fold-exit mono ${e.failed ? "bad" : ""}`} dir="ltr" title="رمز الخروج · المدة">
            {e.exitCode ?? "?"} · {(e.durationMs / 1000).toFixed(1)}s
          </span>
        </li>
      );
    case "shell":
      if (props.shellMode === "hidden") return null;
      return (
        <li className="fold-step fold-block">
          <ShellCard item={e} compact={props.shellMode === "compact"} onUndo={() => props.send({ type: "undo-shell", sessionId: props.sessionId, id: e.key.replace(/^shell-/, "") })} />
        </li>
      );
    case "edit": {
      const files: EditFile[] = [e.edit, ...(e.edit.more ?? [])];
      const single = files.length === 1 ? editStats(files[0]) : null;
      return (
        <li className={`fold-step fold-edit ${e.state}`}>
          <div className={`fold-edit-row ${onRow ? "kc-openable" : ""}`} onClick={onRow}>
            <IconFile size={13} />
            {files.length === 1 ? (
              <EditPath file={files[0]} className="fold-sum" />
            ) : (
              <bdi dir="ltr" className="mono fold-sum">
                {files.map((f) => f.filePath).join(", ")}
              </bdi>
            )}
            {single && <DiffStats {...single} />}
            <span className={`edit-state ${e.state}`}>{stepState(e)}</span>
            <button type="button" className="link-btn fold-diff-btn" aria-expanded={diff} onClick={() => setDiff((v) => !v)}>
              {diff ? "إخفاء الفرق" : "عرض الفرق"}
            </button>
          </div>
          {diff &&
            files.map((f, i) => {
              const st = editStats(f);
              return (
                <section key={i} className="edit-file">
                  {files.length > 1 && (
                    <div className="edit-file-head">
                      <EditPath file={f} />
                      {st && <DiffStats {...st} />}
                    </div>
                  )}
                  <EditBody file={f} />
                </section>
              );
            })}
        </li>
      );
    }
  }
}

/** خطوات الأدوات المتتالية في صف واحد «▸ استخدم 3 أدوات · عدّل ملفين · شغّل أمراً» يتفتح للتفاصيل */
function ActivityGroup(props: { entries: ActivityEntry[]; shells: Record<string, ShellMode>; sessionId: string; send: Send; /** آخر مجموعة والوكيل يشتغل: مفتوحة ببث مباشر، وتنطوي لما يخلص */ live?: boolean }) {
  const [manual, setManual] = useState<boolean | null>(null);
  useEffect(() => {
    if (!props.live) setManual(null);
  }, [props.live]);
  const open = manual ?? !!props.live;
  const setOpen = (f: (v: boolean) => boolean) => setManual(f(open));
  const total = useMemo(() => {
    if (!activityCounts(props.entries).files) return null;
    let added = 0;
    let removed = 0;
    for (const e of props.entries) {
      // أثناء العمل نحسب اللي ينكتب الحين بعد (ينتظر موافقة)، وبعدها الموافَق عليه بس
      if (e.kind !== "edit" || !(e.state === "approved" || (props.live && e.state === "pending"))) continue;
      for (const f of [e.edit, ...(e.edit.more ?? [])]) {
        const st = editStats(f);
        if (!st) continue;
        added += st.added;
        removed += st.removed;
      }
    }
    return { added, removed };
  }, [props.entries, props.live]);
  const failed = props.entries.some((e) => e.kind === "command" && e.failed);
  return (
    <div className={`fold${props.live ? " live" : ""}`}>
      <button type="button" className="fold-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {props.live && <span className="fold-live" aria-hidden="true" />}
        {open ? <IconChevron size={14} /> : <IconChevronStart size={14} />}
        <span>{summarizeActivity(props.entries)}</span>
        {total && <DiffStats {...total} />}
        {failed && <span className="fold-bad">فشل أمر</span>}
      </button>
      {open && (
        <ol className="fold-steps">
          {props.entries.map((e) => (
            <ActivityStep key={e.key} entry={e} shellMode={props.shells[e.key]} sessionId={props.sessionId} send={props.send} live={props.live} />
          ))}
        </ol>
      )}
    </div>
  );
}

type View = ReturnType<typeof foldActivity>[number];

/** وقت كتلة العرض (أول عنصر فيها له وقت) */
function blockAt(b: View): number | undefined {
  if (b.kind === "item" || b.kind === "turn") return b.item.at;
  if (b.kind === "activity") return b.entries[0]?.at;
  return b.items[0]?.at;
}

/** «Claude يفكر… 12 ث»: الثواني من آخر رسالة لك (أو من لحظة ظهوره لو ما نعرف وقتها) */
function Working(props: { label: string; since?: number }) {
  const [start] = useState(() => props.since ?? Date.now());
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const sec = Math.max(0, Math.floor((now - start) / 1000));
  const elapsed = sec < 60 ? `${num(sec)} ث` : `${num(Math.floor(sec / 60))} د ${num(sec % 60)} ث`;
  return (
    <div className="working" role="status">
      <span className="working-bars" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="working-text">{props.label} يفكر…</span>
      <span className="working-time mono" aria-hidden="true">
        {elapsed}
      </span>
    </div>
  );
}

/**
 * المحادثة: رسائل المستخدم فقاعات، وردود المساعد نص مفتوح بإجراءات بالمرور، وخطوات الأدوات المتتالية صف واحد مطوي
 * (بطاقات الموافقة المعلّقة والأسئلة ما تنطوي أبداً)، وفاصل لكل يوم جديد.
 */
export function Feed(props: { feed: FeedItem[]; sessionId: string; cwd: string; engine: Engine; worktree: boolean; running: boolean; send: Send; /** إعادة إرسال آخر رسالة لك (تظهر على آخر رد) */ onRetry?: () => void }) {
  const blocks = useMemo(() => foldActivity(buildBlocks(props.feed)), [props.feed]);
  const shells = useMemo(() => shellModes(props.feed), [props.feed]);
  const navs = useMemo(() => pendingNav(props.feed), [props.feed]);
  const label = ENGINES.find((e) => e.id === props.engine)?.label ?? "المحرّك";
  // كل نهاية دور تنربط بآخر رد قبلها في نفس الدور (إجراءاتها تظهر معه بالمرور)
  const { turnOf, attached, lastTurnKey } = useMemo(() => {
    const turnOf = new Map<string, Extract<View, { kind: "turn" }>>();
    const attached = new Set<string>();
    let lastAssistant: string | null = null;
    let lastTurnKey: string | null = null;
    for (const b of blocks) {
      if (b.kind === "item" && b.item.kind === "user") {
        lastAssistant = null;
        lastTurnKey = null;
      } else if (b.kind === "item" && b.item.kind === "assistant") lastAssistant = b.item.key;
      else if (b.kind === "turn") {
        lastTurnKey = b.item.key;
        if (lastAssistant) {
          turnOf.set(lastAssistant, b);
          attached.add(b.item.key);
        }
        lastAssistant = null;
      }
    }
    return { turnOf, attached, lastTurnKey };
  }, [blocks]);
  const lastUserAt = useMemo(() => {
    for (let i = props.feed.length - 1; i >= 0; i--) if (props.feed[i].kind === "user") return props.feed[i].at;
    return undefined;
  }, [props.feed]);
  const retryFor = (turnKey: string) => (!props.running && props.onRetry && turnKey === lastTurnKey ? props.onRetry : undefined);
  // الأفاتار والاسم مع أول رد للمساعد بعد رسالة المستخدم بس
  let lead = true;
  let lastDay: number | undefined;
  const out: React.ReactNode[] = [];
  // المجموعة الحية: آخر مجموعة أدوات بعد آخر رسالة منك، والجلسة شغّالة
  let lastAct = -1;
  let lastUser = -1;
  blocks.forEach((b, i) => {
    if (b.kind === "activity") lastAct = i;
    else if (b.kind === "item" && b.item.kind === "user") lastUser = i;
  });
  const liveAt = props.running && lastAct > lastUser ? lastAct : -1;
  for (const [bi, b] of blocks.entries()) {
    const at = blockAt(b);
    if (at && (lastDay === undefined || !sameDay(at, lastDay))) {
      out.push(
        <div key={`day-${at}`} className="day-sep" role="separator">
          <span>{dayLabel(at)}</span>
        </div>,
      );
    }
    if (at) lastDay = at;
    if (b.kind === "activity") {
      out.push(<ActivityGroup key={b.key} entries={b.entries} shells={shells} sessionId={props.sessionId} send={props.send} live={bi === liveAt} />);
      continue;
    }
    if (b.kind === "tools") {
      out.push(<ToolsGroup key={b.key} items={b.items} />);
      continue;
    }
    if (b.kind === "turn") {
      if (!attached.has(b.item.key))
        out.push(
          <div key={b.item.key} className="turn-solo">
            <TurnActions item={b.item} reply={b.reply} onRetry={retryFor(b.item.key)} engine={props.engine} />
          </div>,
        );
      continue;
    }
    if (b.kind === "reads") {
      out.push(<ReadsCard key={b.key} items={b.items} sessionId={props.sessionId} cwd={props.cwd} nav={navs[b.key]} send={props.send} />);
      continue;
    }
    if (b.item.kind === "user") lead = true;
    const isLead = b.item.kind === "assistant" && lead;
    if (isLead) lead = false;
    const t = b.item.kind === "assistant" ? turnOf.get(b.item.key) : undefined;
    out.push(
      <FeedEntry
        key={b.item.key}
        item={b.item}
        sessionId={props.sessionId}
        cwd={props.cwd}
        engine={props.engine}
        worktree={props.worktree}
        nav={navs[b.item.key]}
        shellMode={shells[b.item.key]}
        lead={isLead}
        turn={t ? { item: t.item, reply: t.reply, onRetry: retryFor(t.item.key) } : undefined}
        send={props.send}
      />,
    );
  }
  return (
    <>
      {out}
      {props.running && <Working key={`w-${lastUserAt ?? 0}`} label={label} since={lastUserAt} />}
    </>
  );
}
