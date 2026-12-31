import { createContext, useContext, useState } from "react";
import { ENGINES, type ClientCommand, type DelegationRunning, type Engine } from "@seework/shared";
import { ActionLock, ApprovalFrame } from "./Chat";
import { buildBlocks, foldActivity, isPendingDecision, type Block, type DelegationItem } from "./chatModel";
import { Markdown } from "./Markdown";
import { RichText } from "./RichText";
import { EngineIcon, IconChevron, IconChevronStart, IconClose } from "./icons";
import { formatElapsed } from "./turnTimer";
import { num } from "./sessionUi";
import type { FeedItem } from "./useServer";
import { PrReviewFoot } from "./PrReview";
import { composerText as tx, serverText } from "./composerLocale";
import { useSeework } from "./seework/ui";
import { HiddenCharsWarning } from "./hiddenChars";
import { Ms } from "./seework/Ms";
import { SW_BADGE, SW_BODY_MUTED, SW_CARD, SW_CHIP, SW_ICON_BTN, SW_INSET, SW_LABEL, SW_TITLE } from "./seework/cardUi";

const engineLabel = (engine: Engine) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

/** محرّك الوكيل الفرعي للبطاقات اللي جوّا كتلة التفويض (وسم «Grok · فرعي»)؛ null = وكيل الجلسة نفسه */
export const SubAgent = createContext<Engine | null>(null);

/** وسم «Grok · فرعي» على بطاقات الوكيل الفرعي */
export function SubAgentTag({ engine }: { engine: Engine }) {
  return (
    <span className="approval-provider sub-agent-tag">
      <EngineIcon engine={engine} size={13} />
      <bdi>{engineLabel(engine)}</bdi> · {tx("فرعي", "sub-agent")}
    </span>
  );
}

/** الملفات اللي لمسها الوكيل الفرعي بأسمائها. السطر من الخادم: «- a.ts (edit): approved» */
function TouchedFiles({ files }: { files: readonly string[] }) {
  return (
    <details>
      <summary className="cursor-pointer select-none">{tx(`${num(files.length)} ملف تغيّر`, `${files.length} file${files.length === 1 ? "" : "s"} changed`)}</summary>
      <ul className="delegation-files" dir="ltr">
        {files.map((f, i) => <li key={i} className="mono">{f.replace(/^- /, "")}</li>)}
      </ul>
    </details>
  );
}

/** حالة التفويض بكلمات: شغّال، أو نتيجته */
export function delegationStatus(item: DelegationItem, running: boolean): { text: string; tone: "running" | "approved" | "rejected" | "cancelled" } {
  const r = item.result;
  const who = engineLabel(item.engine);
  const review = item.mode === "review";
  if (!r) {
    return running
      ? { text: review ? tx(`يراجع ${who}…`, `${who} is reviewing…`) : tx(`ينفّذ ${who}…`, `${who} is working…`), tone: "running" }
      : { text: tx("انقطع", "Interrupted"), tone: "cancelled" };
  }
  if (r.ok) return { text: review ? tx(`مراجعة ${who}`, `Review by ${who}`) : tx(`نفّذ ${who} المهمة`, `${who} finished the task`), tone: "approved" };
  if (r.interrupted) return { text: tx(`انقطع تفويض ${who} (أُعيد تشغيل الخادم)`, `${who} delegation was interrupted (server restarted)`), tone: "cancelled" };
  if (r.cancelled) return { text: tx(`أُلغي تفويض ${who}`, `${who} delegation cancelled`), tone: "cancelled" };
  if (r.timedOut) return { text: tx(`انتهت مهلة ${who}`, `${who} timed out`), tone: "rejected" };
  return { text: tx(`تعذّر تفويض ${who}`, `${who} delegation failed`), tone: "rejected" };
}

/**
 * كتلة تفويض: المهمة، وأحداث الوكيل الفرعي مطوية (تنفتح وهو شغّال أو لما فيه طلب ينتظر قرار)، والنتيجة.
 * طلبات الوكيل الفرعي بطاقات عادية بوسم «X · فرعي» وبنفس أزرار الموافقة
 */
export function DelegationBlock(props: { item: DelegationItem; items: FeedItem[]; running?: DelegationRunning; sessionId: string; send: (cmd: ClientCommand) => boolean | void; renderBlock: (b: Block) => React.ReactNode }) {
  const { item } = props;
  const lock = useContext(ActionLock);
  const running = props.running?.id === item.id && !item.result;
  const pending = props.items.some(isPendingDecision);
  const [open, setOpen] = useState<boolean>();
  const shown = pending || (open ?? running);
  const status = delegationStatus(item, running);
  const r = item.result;
  const bodyId = `dlg-body-${item.id}`;
  const sw = useSeework();
  if (sw) {
    // SeeWork: نفس المحتوى والأزرار بشكل بطاقة الموافقة؛ لون الحالة على الأيقونة والشارة
    const toneIcon = { running: ["hourglass_empty", "text-warning"], approved: ["check_circle", "text-success"], rejected: ["error", "text-light-error dark:text-dark-error"], cancelled: ["block", "text-light-on-surface-variant dark:text-dark-on-surface-variant"] } as const;
    const [icon, iconClass] = toneIcon[status.tone];
    return (
      <section className={`${SW_CARD} sw-bidi`} aria-label={status.text}>
        <header className="flex items-center justify-between gap-gutter-sm">
          <div className="flex items-center gap-gutter-sm min-w-0">
            <Ms n={icon} className={`text-icon-md ${iconClass}`} />
            <EngineIcon engine={item.engine} size={15} />
            <h3 className={`${SW_TITLE} truncate`}>{status.text}</h3>
          </div>
          <div className="flex items-center gap-gutter-xs shrink-0">
            <span className={SW_CHIP}>{item.mode === "review" ? tx("مراجعة · قراءة فقط", "review · read-only") : tx("تنفيذ", "execute")}</span>
            {running && (
              <button type="button" className={SW_ICON_BTN} disabled={!!lock} aria-label={tx("أوقف الوكيل الفرعي", "Stop the sub-agent")} title={lock ?? tx("أوقف الوكيل الفرعي", "Stop the sub-agent")} onClick={() => props.send({ type: "cancel-delegation", sessionId: props.sessionId })}>
                <Ms n="stop" className="text-icon-md" />
              </button>
            )}
            {props.items.length > 0 && (
              <button type="button" className={SW_ICON_BTN} aria-controls={bodyId} aria-expanded={shown} disabled={pending} aria-label={shown ? tx("إخفاء خطوات الوكيل الفرعي", "Hide sub-agent steps") : tx("عرض خطوات الوكيل الفرعي", "Show sub-agent steps")} title={shown ? tx("إخفاء الخطوات", "Hide steps") : tx("عرض الخطوات", "Show steps")} onClick={() => setOpen(!shown)}>
                <Ms n={shown ? "expand_more" : "chevron_left"} className="text-icon-sm ms-flip" />
              </button>
            )}
          </div>
        </header>
        <p className={SW_LABEL} dir="auto">
          {item.source === "tool" ? tx(`طلبها ${engineLabel(item.by)}`, `requested by ${engineLabel(item.by)}`) : tx("منك", "by you")}
          {r ? <> · <bdi dir="ltr">{formatElapsed(r.durationMs)}</bdi></> : null}
        </p>
        {item.task && (
          <details className="group">
            <summary className={`${SW_LABEL} cursor-pointer select-none`}>{tx("المهمة", "Task")}</summary>
            <div className={`${SW_INSET} sw-prose mt-gutter-xs`} dir="auto">
              <RichText text={item.task} lines reveal />
            </div>
          </details>
        )}
        {shown && props.items.length > 0 && (
          <div id={bodyId} className="space-y-gutter-sm border-s-2 border-light-outline-variant dark:border-dark-outline-variant ps-gutter-md">
            <SubAgent.Provider value={item.engine}>{foldActivity(buildBlocks(props.items, true)).map(props.renderBlock)}</SubAgent.Provider>
          </div>
        )}
        {r?.error && !r.cancelled && <div className={`${SW_BADGE.error} block [overflow-wrap:anywhere]`} dir="auto">{serverText(r.error)}</div>}
        {r?.text && (
          <div className="sw-prose min-w-0 [overflow-wrap:anywhere]">
            <Markdown text={r.text} />
          </div>
        )}
        {item.pr && r && <PrReviewFoot sessionId={props.sessionId} id={item.id} url={item.pr} {...(r.ok && r.text ? { text: r.text } : {})} disabled={lock ?? null} send={props.send} />}
        {(r && (r.files.length > 0 || r.commands.length > 0)) || (r && item.source === "ui" && !r.interrupted) ? (
          <footer className={`space-y-gutter-xs pt-gutter-xs ${SW_LABEL}`}>
            {r.files.length > 0 && <TouchedFiles files={r.files} />}
            {r.commands.length > 0 ? (
              <p dir="auto">
                {r.commands.length > 0 && tx(`${num(r.commands.length)} أمر`, `${r.commands.length} command${r.commands.length === 1 ? "" : "s"}`)}
              </p>
            ) : null}
            {item.source === "ui" && !r.interrupted && <p dir="auto">{tx(`تُضاف النتيجة إلى رسالتك التالية لـ${engineLabel(item.by)}.`, `The result is added to your next message to ${engineLabel(item.by)}.`)}</p>}
          </footer>
        ) : null}
      </section>
    );
  }
  return (
    <section className={`edit-card delegation-card ${status.tone}`} aria-label={status.text}>
      <header className="edit-head">
        <span className="muted">
          <EngineIcon engine={item.engine} size={16} />
        </span>
        <strong className="edit-path">{status.text}</strong>
        <span className="muted small-text">
          {item.mode === "review" ? tx("مراجعة · قراءة فقط", "review · read-only") : tx("تنفيذ", "execute")}
          {" · "}
          {item.source === "tool" ? tx(`طلبها ${engineLabel(item.by)}`, `requested by ${engineLabel(item.by)}`) : tx("منك", "by you")}
          {r ? <> · <bdi className="mono" dir="ltr">{formatElapsed(r.durationMs)}</bdi></> : null}
        </span>
        {running && (
          <button type="button" className="icon-btn small" disabled={!!lock} aria-label={tx("أوقف الوكيل الفرعي", "Stop the sub-agent")} title={lock ?? tx("أوقف الوكيل الفرعي", "Stop the sub-agent")} onClick={() => props.send({ type: "cancel-delegation", sessionId: props.sessionId })}>
            <IconClose size={14} />
          </button>
        )}
        {props.items.length > 0 && (
          <button type="button" className="icon-btn small" aria-controls={bodyId} aria-expanded={shown} disabled={pending} aria-label={shown ? tx("إخفاء خطوات الوكيل الفرعي", "Hide sub-agent steps") : tx("عرض خطوات الوكيل الفرعي", "Show sub-agent steps")} title={shown ? tx("إخفاء الخطوات", "Hide steps") : tx("عرض الخطوات", "Show steps")} onClick={() => setOpen(!shown)}>
            {shown ? <IconChevron size={16} /> : <IconChevronStart size={16} />}
          </button>
        )}
      </header>
      {item.task && (
        <details className="delegation-task">
          <summary className="muted small-text">{tx("المهمة", "Task")}</summary>
          <div dir="auto">
            <RichText text={item.task} reveal />
          </div>
        </details>
      )}
      {shown && props.items.length > 0 && (
        <div id={bodyId} className="delegation-sub">
          <SubAgent.Provider value={item.engine}>{foldActivity(buildBlocks(props.items, true)).map(props.renderBlock)}</SubAgent.Provider>
        </div>
      )}
      {r?.error && !r.cancelled && <div className="card-note">{serverText(r.error)}</div>}
      {r?.text && (
        <div className="review-body">
          <Markdown text={r.text} />
        </div>
      )}
      {item.pr && r && <PrReviewFoot sessionId={props.sessionId} id={item.id} url={item.pr} {...(r.ok && r.text ? { text: r.text } : {})} disabled={lock ?? null} send={props.send} />}
      {r && (r.files.length > 0 || r.commands.length > 0) && (
        <p className="muted small-text delegation-stats">
          {r.files.length > 0 && tx(`${num(r.files.length)} ملف تغيّر`, `${r.files.length} file${r.files.length === 1 ? "" : "s"} changed`)}
          {r.files.length > 0 && r.commands.length > 0 && " · "}
          {r.commands.length > 0 && tx(`${num(r.commands.length)} أمر`, `${r.commands.length} command${r.commands.length === 1 ? "" : "s"}`)}
        </p>
      )}
      {r && item.source === "ui" && !r.interrupted && (
        <p className="muted small-text">{tx(`تُضاف النتيجة إلى رسالتك التالية لـ${engineLabel(item.by)}.`, `The result is added to your next message to ${engineLabel(item.by)}.`)}</p>
      )}
    </section>
  );
}

/** بطاقة «وكيل الجلسة يبي يفوّض مهمة»: ما تنقبل تلقائياً أبداً */
export function DelegationRequestCard(props: { item: Extract<FeedItem, { kind: "delegation-request" }>; sessionId: string; nav?: { index: number; total: number; nextKey: string }; send: (cmd: ClientCommand) => boolean | void }) {
  const { item } = props;
  const to = engineLabel(item.engine);
  const sw = useSeework();
  return (
    <ApprovalFrame
      cardKey={item.key}
      state={item.state}
      submitted={item.submitted}
      engine={item.from}
      nav={props.nav}
      icon={<EngineIcon engine={item.engine} size={16} />}
      copyText={item.task}
      head={item.mode === "review" ? tx(`مراجعة بـ${to} (قراءة فقط)`, `Review with ${to} (read-only)`) : tx(`تفويض مهمة لـ${to}`, `Delegate a task to ${to}`)}
      onApprove={() => props.send({ type: "approve", sessionId: props.sessionId, id: item.key })}
      onReject={() => props.send({ type: "reject", sessionId: props.sessionId, id: item.key })}
    >
      <HiddenCharsWarning texts={[item.task]} />
      {sw ? (
        // SeeWork: قبل الموافقة يبان بوضوح مين يستلم المهمة (ومين طلبها، ونوعها) ونص المهمة كامل
        <div className="space-y-gutter-sm sw-bidi">
          <dl className={`grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-gutter-md gap-y-gutter-xs ${SW_INSET}`}>
            <dt className={SW_LABEL}>{tx("يستلم المهمة", "Receives the task")}</dt>
            <dd className="flex min-w-0 flex-wrap items-center gap-gutter-sm">
              <span className="inline-flex items-center gap-gutter-xs font-title text-title-md text-light-on-surface dark:text-dark-on-surface" data-delegate-to={item.engine}>
                <EngineIcon engine={item.engine} size={15} />
                <bdi>{to}</bdi>
              </span>
              <span className={SW_CHIP}>{item.mode === "review" ? tx("مراجعة · قراءة فقط", "Review · read-only") : tx("تنفيذ", "Execute")}</span>
            </dd>
            <dt className={SW_LABEL}>{tx("طلبها", "Requested by")}</dt>
            <dd className="inline-flex min-w-0 items-center gap-gutter-xs font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
              <EngineIcon engine={item.from} size={13} />
              <bdi>{engineLabel(item.from)}</bdi>
            </dd>
          </dl>
          <div className="space-y-gutter-xs">
            <p className={SW_LABEL}>{tx("المهمة", "Task")}</p>
            <div className={`${SW_INSET} sw-prose`} dir="auto" data-delegate-task="">
              <RichText text={item.task} lines reveal />
            </div>
          </div>
          <p className={SW_BODY_MUTED} dir="auto">
            {tx(`${to} يعمل في المجلد نفسه، وتظهر لك طلباته بالموافقات نفسها.`, `${to} works in the same folder; its requests come to you with the same approvals.`)}
          </p>
        </div>
      ) : (
      <>
      <p className="approval-description muted">
        {tx(
          `${engineLabel(item.from)} يريد تسليم هذه المهمة إلى ${to} في المجلد نفسه. تظهر لك طلبات ${to} بالموافقات نفسها.`,
          `${engineLabel(item.from)} wants to hand this task to ${to} in the same folder. ${to}'s requests come to you with the same approvals.`,
        )}
      </p>
      <div className="delegation-task-text" dir="auto">
        <RichText text={item.task} reveal />
      </div>
      </>
      )}
    </ApprovalFrame>
  );
}
