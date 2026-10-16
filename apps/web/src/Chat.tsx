import { useEffect, useMemo, useRef, useState } from "react";
import { ENGINES, isReadOnlyCommand, modelLabel, type ClientCommand, type CommandRisk, type EditFile, type Engine, type PendingEdit } from "@kecode/shared";
import { buildBlocks, isReadTool, isSearchTool, summarizeTools, type ToolItem } from "./chatModel";
import { costLabel, usdFull } from "./cost";
import { DiffStats, DiffView, diffCounts, diffText } from "./DiffView";
import { IconCheck, IconChevron, IconChevronStart, IconCopy, IconFile, IconInfo, IconPaperclip, IconSearch, IconTerminal, IconWarn, Logo } from "./icons";
import { cardShortcut, focusCard, requestCommand, requestRisks } from "./risk";
import { buildAnswers, emptyDraft, parseAnswer, setOther, toggleOption, type Draft } from "./questionModel";
import { RichText } from "./RichText";
import { num } from "./sessionUi";
import type { Decision, FeedItem } from "./useServer";
import { InstallCard, ShellCard } from "./Workspace";

type Send = (cmd: ClientCommand) => void;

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
      {done ? <IconCheck size={16} /> : <IconCopy size={16} />}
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
        {open ? <IconChevron size={16} /> : <IconChevronStart size={16} />}
      </button>
      {open && (
        <ol className="tools-list">
          {items.map((t) => (
            <li key={t.key}>
              {isSearchTool(t.tool) ? <IconSearch size={14} /> : isReadTool(t.tool) ? <IconFile size={14} /> : <IconTerminal size={14} />}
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

/**
 * إطار بطاقة الموافقة (شكل كتلة كود): رأس، محتوى، ثم الموافقة والرفض داخل البطاقة.
 * البطاقة المحددة (فيها التركيز): Y موافقة وN رفض مع سبب. لو فيه مخاطر: شارة خطر، والرفض هو الزر الأساسي.
 */
function ApprovalFrame(props: {
  cardKey: string;
  state: Decision;
  head: React.ReactNode;
  icon?: React.ReactNode;
  copyText?: string;
  worktree: boolean;
  risks?: CommandRisk[];
  nav?: PendingNav;
  onApprove: () => void;
  onReject: (reason?: string) => void;
  children: React.ReactNode;
}) {
  const [reason, setReason] = useState("");
  const [askReason, setAskReason] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const pending = props.state === "pending";
  const danger = !!props.risks?.length;
  useFocusWhenIdle(ref, pending);
  return (
    <article
      ref={ref}
      id={`card-${props.cardKey}`}
      className={`edit-card ${props.state} ${danger ? "danger" : ""}`}
      tabIndex={pending ? 0 : undefined}
      aria-keyshortcuts={pending ? "Y N" : undefined}
      onKeyDown={(e) => {
        if (!pending || askReason) return;
        const t = e.target as HTMLElement;
        const action = cardShortcut({ code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, editable: !!t.closest("input, textarea, select, [contenteditable='true']") });
        if (!action) return;
        e.preventDefault();
        if (action === "approve") props.onApprove();
        else setAskReason(true);
      }}
    >
      <header className="edit-head">
        <span className="muted">{props.icon ?? <IconFile size={16} />}</span>
        {props.head}
        {danger && (
          <span className="risk-badge" title={props.risks!.map((r) => r.label).join("\n")}>
            <IconWarn size={14} />
            خطر
          </span>
        )}
        <span className={`edit-state ${props.state}`}>{STATE_TEXT[props.state]}</span>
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
            <>
              <input
                autoFocus
                aria-label="سبب الرفض (اختياري)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") props.onReject(reason);
                  else if (e.key === "Escape") {
                    setAskReason(false);
                    ref.current?.focus();
                  }
                }}
                placeholder="وش تبيه يسوي بدلاً من ذلك؟ (اختياري)"
                dir="auto"
              />
              <button type="button" className="btn danger" onClick={() => props.onReject(reason)}>
                رفض
              </button>
              <button type="button" className="btn" onClick={() => setAskReason(false)}>
                رجوع
              </button>
              <div className="quick-reasons" role="group" aria-label="أسباب جاهزة">
                {QUICK_REJECT_REASONS.map((r) => (
                  <button key={r} type="button" className="btn small" onClick={() => props.onReject(r)}>
                    {r}
                  </button>
                ))}
              </div>
            </>
          ) : danger ? (
            <>
              <button type="button" className="btn danger-solid" onClick={() => setAskReason(true)}>
                رفض…
              </button>
              <button type="button" className="btn" onClick={props.onApprove}>
                موافقة رغم الخطر
              </button>
              <KeyHint />
              <NextPending nav={props.nav} />
            </>
          ) : (
            <>
              <button type="button" className="btn primary" onClick={props.onApprove}>
                موافقة
              </button>
              <button type="button" className="btn" onClick={() => setAskReason(true)}>
                رفض مع سبب…
              </button>
              <KeyHint />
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
function KeyHint() {
  return (
    <span className="kbd-hint muted small-text" aria-hidden="true">
      <kbd>Y</kbd> موافقة · <kbd>N</kbd> رفض
    </span>
  );
}

function EditCard(props: { item: Extract<FeedItem, { kind: "edit" }>; worktree: boolean; sessionId: string; nav?: PendingNav; send: Send }) {
  const { item } = props;
  const files: EditFile[] = [item.edit, ...(item.edit.more ?? [])];
  const single = files.length === 1;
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
      worktree={props.worktree}
      nav={props.nav}
      copyText={copyText}
      head={
        single ? (
          <>
            <bdi dir="ltr" className="mono edit-path">
              {filePathLabel(files[0])}
            </bdi>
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
                <bdi dir="ltr" className="mono">
                  {filePathLabel(f)}
                </bdi>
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
      worktree={props.worktree}
      risks={risks}
      nav={props.nav}
      icon={<IconTerminal size={16} />}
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

const QUESTION_STATE_TEXT: Record<Decision, string> = { pending: "ينتظر إجابتك", approved: "تمت الإجابة", rejected: "لم تُجب", cancelled: "أُلغي", restart: "أُلغي بسبب إعادة التشغيل" };

/**
 * بطاقة سؤال من الوكيل (AskUserQuestion): كل الأسئلة في بطاقة وحدة. سؤال واحد باختيار واحد يُرسل بضغطة الخيار،
 * وغيره (متعدد، أو أكثر من سؤال، أو إجابة أخرى) بزر «إرسال». بعد الإجابة تنقفل وتعلّم المختار.
 */
function QuestionCard(props: { item: Extract<FeedItem, { kind: "question" }>; sessionId: string; nav?: PendingNav; send: Send }) {
  const { item } = props;
  const pending = item.state === "pending";
  const ref = useRef<HTMLElement>(null);
  useFocusWhenIdle(ref, pending);
  const [drafts, setDrafts] = useState<Draft[]>(() => item.questions.map(emptyDraft));
  const shown = pending ? drafts : item.questions.map((q) => parseAnswer(q, item.answers?.[q.question]));
  const instant = item.questions.length === 1 && !item.questions[0].multiSelect;
  const ready = buildAnswers(item.questions, drafts);

  const submit = (ds: Draft[]) => {
    const answers = buildAnswers(item.questions, ds);
    if (answers) props.send({ type: "answer", sessionId: props.sessionId, id: item.key, answers });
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
          <IconInfo size={16} />
        </span>
        <strong className="edit-path">{item.questions.length > 1 ? `${num(item.questions.length)} أسئلة من الوكيل` : "سؤال من الوكيل"}</strong>
        <span className={`edit-state ${item.state}`}>{QUESTION_STATE_TEXT[item.state]}</span>
      </header>
      {item.questions.map((q, qi) => (
        <fieldset key={qi} className="q-block" disabled={!pending}>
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
                  {on && <IconCheck size={16} />}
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
      {pending && (!instant || drafts[0].other.trim() || (props.nav?.total ?? 0) > 1) && (
        <footer className="edit-foot">
          {(!instant || drafts[0].other.trim()) && (
            <button type="button" className="btn primary" disabled={!ready} onClick={() => submit(drafts)}>
              إرسال
            </button>
          )}
          {!ready && item.questions.length > 1 && <span className="muted small-text">جاوب على كل الأسئلة</span>}
          <NextPending nav={props.nav} />
        </footer>
      )}
    </article>
  );
}

/** كيف تنعرض بطاقة أمر shell: كاملة، أو سطر صغير (not-git بعد أول مرة)، أو ما تنعرض (أمر يقرأ بس) */
export type ShellMode = "full" | "compact" | "hidden";

export function FeedEntry(props: { item: FeedItem; sessionId: string; cwd?: string; engine?: Engine; worktree?: boolean; nav?: PendingNav; shellMode?: ShellMode; send: Send }) {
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
                  <IconPaperclip size={14} />
                  {f.name}
                  {f.missing && <small className="attach-missing"> · المرفق غير متوفر</small>}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      );
    case "assistant":
      return (
        <div className="msg assistant">
          <RichText text={item.text} />
        </div>
      );
    case "tool":
      return <ToolsGroup items={[item]} />;
    case "turn":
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
  const keys = feed.filter((it) => (it.kind === "edit" || it.kind === "request" || it.kind === "question") && it.state === "pending").map((it) => it.key);
  const out: Record<string, PendingNav> = {};
  keys.forEach((k, i) => (out[k] = { index: i, total: keys.length, nextKey: keys[(i + 1) % keys.length] }));
  return out;
}

/** المحادثة: رسائل المستخدم فقاعات، ردود المساعد نص مفتوح، وتحت كل رد مكتمل نسخ */
export function Feed(props: { feed: FeedItem[]; sessionId: string; cwd: string; engine: Engine; worktree: boolean; running: boolean; send: Send }) {
  const blocks = useMemo(() => buildBlocks(props.feed), [props.feed]);
  const shells = useMemo(() => shellModes(props.feed), [props.feed]);
  const navs = useMemo(() => pendingNav(props.feed), [props.feed]);
  const label = ENGINES.find((e) => e.id === props.engine)?.label ?? "المحرّك";
  return (
    <>
      {blocks.map((b) => {
        if (b.kind === "tools") return <ToolsGroup key={b.key} items={b.items} />;
        if (b.kind === "turn") {
          return (
            <div key={b.item.key} className="turn-actions">
              {/* إعادة المحاولة غير مدعومة في البروتوكول الحالي، فنعرض النسخ فقط */}
              {b.reply && <CopyIconButton text={b.reply} label="نسخ الرد" />}
              {b.item.models?.length ? (
                <span className="muted small-text" title="النموذج اللي اشتغل فعلاً في هذا الرد">
                  {b.item.models.map((m) => modelLabel(m)).join(" + ")} ·
                </span>
              ) : null}
              <span className="mono muted small-text" dir="ltr" title={usdFull(b.item.costUsd)}>
                {costLabel(b.item.costUsd, props.engine)}
              </span>
            </div>
          );
        }
        return (
          <FeedEntry
            key={b.item.key}
            item={b.item}
            sessionId={props.sessionId}
            cwd={props.cwd}
            engine={props.engine}
            worktree={props.worktree}
            nav={navs[b.item.key]}
            shellMode={shells[b.item.key]}
            send={props.send}
          />
        );
      })}
      {props.running && (
        <div className="working" role="status">
          <span className="working-logo">
            <Logo size={20} />
          </span>
          <span>{label} يعمل…</span>
        </div>
      )}
    </>
  );
}
