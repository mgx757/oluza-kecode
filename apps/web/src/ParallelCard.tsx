import { useEffect, useRef, useState } from "react";
import { APPROVAL_MODE_LABEL, type ClientCommand, type SessionInfo } from "@kecode/shared";
import { QUICK_REJECT_REASONS } from "./Chat";
import { costLabel } from "./cost";
import { IconPencil, IconTrash, IconUsage } from "./icons";
import { InlineRename, ItemMenu, KebabButton, useItemMenu } from "./SessionMenu";
import { EngineLogo } from "./engineLogos";
import { IconWarn } from "./icons";
import { Modal } from "./Modal";
import { CARD_STATUS_LABEL, CARD_STATUS_TONE, changedCount, duration, lastEvents, pendingItems, pendingSummary, truncateMiddle, type CardStatus, type EventRow, type PendingItem } from "./parallelModel";
import { cardKeyAction } from "./risk";
import { engineName, isBusy, num, workspaceOpLabel } from "./sessionUi";
import { folderName, projectDir } from "./sidebarModel";
import type { FeedItem } from "./useServer";

type Send = (cmd: ClientCommand) => void;

// ---------------------------------------------------------------- الشريط الحي

const ROW_ICON: Record<EventRow["type"], string> = { edit: "✎", command: "▶", read: "👁", tool: "•", question: "?", text: "💬" };

/** سطر حدث مختصر: أيقونة ثم الهدف (المسارات والأوامر LTR مقصوصة من الوسط) */
export function EventLine({ row, max = 44 }: { row: EventRow; max?: number }) {
  const ltr = (t: string) => (
    <bdi dir="ltr" className="mono pr-ev-target" title={t}>
      {truncateMiddle(t, max)}
    </bdi>
  );
  return (
    <li className={`pr-ev pr-ev-${row.type}`}>
      <span className="pr-ev-icon" aria-hidden="true">
        {ROW_ICON[row.type]}
      </span>
      {row.type === "edit" ? (
        <>
          <span className="sr-only">تعديل</span>
          {ltr(row.path)}
          {row.added !== undefined && (
            <span className="pr-ev-stats mono" dir="ltr">
              <span className="add">+{num(row.added)}</span> <span className="del">−{num(row.removed ?? 0)}</span>
            </span>
          )}
        </>
      ) : row.type === "command" ? (
        <>
          <span className="sr-only">أمر</span>
          {ltr(row.command)}
          {row.ok !== undefined && (
            <span className={`pr-ev-res ${row.ok ? "ok" : "bad"}`} aria-label={row.ok ? "نجح" : "فشل"}>
              {row.ok ? "✓" : "✗"}
            </span>
          )}
        </>
      ) : row.type === "read" ? (
        <>
          <span className="sr-only">قراءة</span>
          {ltr(row.text)}
        </>
      ) : (
        <span className="pr-ev-text" dir="auto" title={row.text}>
          {row.text}
        </span>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- الطلب المعلّق داخل البطاقة

/**
 * نسخة مختصرة من بطاقة الموافقة: الأداة والهدف ولون الخطر، و«رفض N» / «موافقة Y» (نفس قواعد اليوم:
 * الخطر الأحمر Y معطّل والموافقة بالزر فقط)، أو خيارات السؤال. الأوامر نفسها: approve / reject / answer.
 */
export function InlineRequest(props: { session: SessionInfo; item: PendingItem; more: number; lock: string | null; send: Send; rejecting: boolean; onRejecting: (v: boolean) => void; onOpen: () => void }) {
  const { item, session, lock } = props;
  const sid = session.id;
  const [reason, setReason] = useState("");
  const reject = (r?: string) => {
    props.send({ type: "reject", sessionId: sid, id: item.key, ...(r?.trim() ? { reason: r.trim() } : {}) });
    props.onRejecting(false);
  };
  const more = props.more > 0 && <span className="muted small-text">+{num(props.more)} طلبات أخرى</span>;

  if (item.kind === "question") {
    const q = item.questions[0];
    // سؤال واحد باختيار واحد يُجاب بضغطة؛ غيره يكمّل في المحادثة
    const instant = item.questions.length === 1 && !!q && !q.multiSelect;
    return (
      <div className="pr-req tone-question" role="group" aria-label="سؤال من الوكيل">
        <div className="pr-req-head">
          <span className="badge tone-warning">سؤال</span>
          <span className="pr-req-q" dir="auto" title={q?.question}>
            {q?.question}
          </span>
        </div>
        <div className="pr-req-actions">
          {instant ? (
            q.options.map((o) => (
              <button key={o.label} type="button" className="btn small" title={o.description} disabled={!!lock} onClick={() => props.send({ type: "answer", sessionId: sid, id: item.key, answers: { [q.question]: o.label } })}>
                {o.label}
              </button>
            ))
          ) : (
            <button type="button" className="btn small primary" onClick={props.onOpen}>
              أجب ({num(item.questions.length)} {item.questions.length === 1 ? "سؤال" : "أسئلة"})
            </button>
          )}
          {more}
        </div>
      </div>
    );
  }

  const sum = pendingSummary(item, session.cwd);
  const danger = sum.risk === "danger";
  return (
    <div className={`pr-req ${danger ? "tone-danger" : sum.risk === "outside" ? "tone-outside" : ""}`} role="group" aria-label="طلب موافقة">
      <div className="pr-req-head">
        <span className={`badge ${danger ? "tone-danger" : sum.risk === "outside" ? "tone-accent" : "tone-neutral"}`}>
          {danger && <IconWarn size={12} />}
          {sum.tool}
        </span>
        <bdi dir="ltr" className="mono pr-req-target" title={sum.target}>
          {truncateMiddle(sum.target, 48)}
        </bdi>
        {danger && <span className="pr-req-risk">خطر</span>}
        {sum.risk === "outside" && <span className="pr-req-risk outside">خارج المشروع</span>}
      </div>
      {props.rejecting ? (
        <div className="pr-req-actions">
          <input
            autoFocus
            className="input pr-req-reason"
            aria-label="سبب الرفض (اختياري)"
            placeholder="السبب (اختياري)"
            dir="auto"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !lock) reject(reason);
              else if (e.key === "Escape") props.onRejecting(false);
            }}
          />
          <button type="button" className="btn small danger" disabled={!!lock} onClick={() => reject(reason)}>
            رفض
          </button>
          {QUICK_REJECT_REASONS.map((r) => (
            <button key={r} type="button" className="btn small" disabled={!!lock} onClick={() => reject(r)}>
              {r}
            </button>
          ))}
          <button type="button" className="btn small" onClick={() => props.onRejecting(false)}>
            رجوع
          </button>
        </div>
      ) : (
        <div className="pr-req-actions">
          <button type="button" className={`btn small ${danger ? "danger-solid" : ""}`} disabled={!!lock} onClick={() => props.onRejecting(true)}>
            رفض <kbd>N</kbd>
          </button>
          {danger ? (
            <button type="button" className="btn small" disabled={!!lock} onClick={() => props.send({ type: "approve", sessionId: sid, id: item.key })}>
              موافقة رغم الخطر
            </button>
          ) : (
            <button type="button" className="btn small primary" disabled={!!lock} onClick={() => props.send({ type: "approve", sessionId: sid, id: item.key })}>
              موافقة <kbd>Y</kbd>
            </button>
          )}
          {more}
          {lock && <span className="muted small-text">{lock}</span>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- البطاقة

export const statusBadge = (status: CardStatus) => (
  <span className={`badge pr-status tone-${CARD_STATUS_TONE[status]} st-${status}`}>
    <span className="dot" aria-hidden="true" />
    {CARD_STATUS_LABEL[status]}
  </span>
);

export function SessionCard(props: {
  session: SessionInfo;
  status: CardStatus;
  feed: FeedItem[] | undefined;
  title: string;
  changedFiles?: number;
  connected: boolean;
  now: number;
  send: Send;
  onFocus: () => void;
  onChat: () => void;
  onReview: () => void;
  onStop: () => void;
  onUsage: () => void;
  onDelete: () => void;
  /** خرجت من القائمة وتتحرك للخروج (FLIP) */
  leaving?: boolean;
}) {
  const { session: s, status } = props;
  const pending = pendingItems(props.feed);
  const first = pending[0];
  const [rejecting, setRejecting] = useState(false);
  const lock = workspaceOpLabel(s) ?? (props.connected ? null : "الخادم غير متصل");
  const events = lastEvents(props.feed, 3);
  const running = status === "run" || status === "wait";
  const files = changedCount(props.feed, props.changedFiles);
  const headingId = `pr-card-${s.id}`;
  const menu = useItemMenu();
  const [renaming, setRenaming] = useState(false);
  const danger = !!first && first.kind !== "question" && pendingSummary(first, s.cwd).risk === "danger";

  const onKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest("input, textarea")) return;
    if (menu.handlers.onKeyDown(e)) return;
    const own = e.target === e.currentTarget;
    if (own && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      props.onFocus();
      return;
    }
    // Y/N للبطاقة المحددة فقط، ولطلب موافقة (مو سؤال)
    if (!first || first.kind === "question" || rejecting || lock) return;
    const action = cardKeyAction(e, danger);
    if (!action) return;
    e.preventDefault();
    if (action === "approve") props.send({ type: "approve", sessionId: s.id, id: first.key });
    else setRejecting(true);
  };

  return (
    <article
      className={`pr-card st-${status} ${props.leaving ? "leaving" : ""}`}
      data-flip-id={s.id}
      data-leaving={props.leaving ? "1" : undefined}
      aria-hidden={props.leaving || undefined}
      aria-labelledby={headingId}
      tabIndex={props.leaving ? -1 : 0}
      aria-keyshortcuts={first && first.kind !== "question" ? (danger ? "N" : "Y N") : undefined}
      onKeyDown={onKey}
      onContextMenu={menu.handlers.onContextMenu}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button, a, input, select, textarea, [role='group']")) return;
        props.onFocus();
      }}
    >
      <header className="pr-card-top">
        {statusBadge(status)}
        <span className="pr-engine">
          <EngineLogo engine={s.engine} size={16} />
          {engineName(s.engine)}
        </span>
        <span className={`badge ${s.approvalMode === "protected" ? "tone-success" : "tone-neutral"}`} title="وضع الموافقة">
          {APPROVAL_MODE_LABEL[s.approvalMode ?? "manual"]}
        </span>
        {!renaming && <KebabButton menu={menu} />}
        <ItemMenu
          menu={menu}
          actions={[
            { id: "rename", label: "إعادة تسمية", icon: <IconPencil size={15} />, onSelect: () => setRenaming(true) },
            { id: "usage", label: "الاستهلاك", icon: <IconUsage size={15} />, onSelect: props.onUsage },
            { id: "delete", label: "حذف", icon: <IconTrash size={15} />, danger: true, divider: true, onSelect: props.onDelete },
          ]}
        />
      </header>

      <h3 className="pr-title" id={headingId} title={props.title}>
        {renaming ? (
          <InlineRename
            value={props.title}
            onSave={(title) => {
              setRenaming(false);
              props.send({ type: "rename-session", sessionId: s.id, title, from: props.title });
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          props.title
        )}
      </h3>
      <div className="pr-meta">
        <span className="pr-chip" title={projectDir(s)}>
          {folderName(projectDir(s))}
        </span>
        {s.workspace?.mode === "worktree" && s.workspace.branch && (
          <bdi dir="ltr" className="mono pr-branch" title={s.workspace.branch}>
            {s.workspace.branch}
          </bdi>
        )}
      </div>

      <ul className="pr-feed" aria-label="آخر الأحداث">
        {events.length ? events.map((r) => <EventLine key={r.key} row={r} />) : <li className="pr-ev muted">ما فيه أحداث بعد</li>}
      </ul>

      {first && <InlineRequest session={s} item={first} more={pending.length - 1} lock={lock} send={props.send} rejecting={rejecting} onRejecting={setRejecting} onOpen={props.onFocus} />}

      <footer className="pr-card-foot">
        <span className="pr-stats muted small-text">
          <span title="المدة">{duration((running ? props.now : s.lastActivity) - s.createdAt)}</span>
          <span aria-hidden="true">·</span>
          <span title="التكلفة">{costLabel(s.usage.costUsd, s.engine)}</span>
          <span aria-hidden="true">·</span>
          <span>
            {num(files)} {files === 1 ? "ملف" : "ملفات"}
          </span>
        </span>
        <span className="pr-actions">
          <button type="button" className="btn small" onClick={props.onChat}>
            المحادثة
          </button>
          <button type="button" className="btn small" onClick={props.onReview}>
            مراجعة التغييرات
          </button>
          {isBusy(s.status) && (
            <button type="button" className="btn small danger" disabled={!props.connected} onClick={props.onStop}>
              إيقاف
            </button>
          )}
        </span>
      </footer>
    </article>
  );
}

/** عمود «جنباً إلى جنب»: اختيار الجلسة، ثم مخرجاتها الحية (تلتصق بالأسفل) وطلبها المعلّق تحتها */
export function SplitColumn(props: {
  label: string;
  rows: { session: SessionInfo; status: CardStatus; feed: FeedItem[] | undefined }[];
  id: string | undefined;
  titleOf: (s: SessionInfo) => string;
  connected: boolean;
  send: Send;
  onPick: (id: string) => void;
  onFocus: (id: string) => void;
}) {
  const row = props.rows.find((r) => r.session.id === props.id);
  const pending = pendingItems(row?.feed);
  const [rejecting, setRejecting] = useState(false);
  const events = lastEvents(row?.feed, 80, true);
  const feedRef = useRef<HTMLUListElement>(null);
  const last = events[events.length - 1]?.key;
  // المخرجات تلتصق بالأسفل (بدون تحريك الصفحة نفسها)
  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [last, props.id]);
  const selectId = `pr-split-${props.label}`;
  return (
    <section className="pr-col" aria-labelledby={`${selectId}-h`}>
      <header className="pr-col-head">
        <h3 className="sr-only" id={`${selectId}-h`}>
          {props.label}
          {row ? `: ${props.titleOf(row.session)}` : ""}
        </h3>
        <label className="sr-only" htmlFor={selectId}>
          جلسة {props.label}
        </label>
        <select id={selectId} className="input pr-col-select" value={props.id ?? ""} onChange={(e) => e.target.value && props.onPick(e.target.value)}>
          {!row && <option value="">اختر جلسة…</option>}
          {props.rows.map((r) => (
            <option key={r.session.id} value={r.session.id}>
              {props.titleOf(r.session)} · {CARD_STATUS_LABEL[r.status]}
            </option>
          ))}
        </select>
        {row && statusBadge(row.status)}
        {row && (
          <button type="button" className="btn small" onClick={() => props.onFocus(row.session.id)}>
            تركيز
          </button>
        )}
      </header>
      {row ? (
        <>
          <ul ref={feedRef} className="pr-col-feed" aria-label="المخرجات الحية">
            {events.length ? events.map((r) => <EventLine key={r.key} row={r} max={72} />) : <li className="pr-ev muted">ما فيه أحداث بعد</li>}
          </ul>
          {pending[0] && (
            <InlineRequest
              session={row.session}
              item={pending[0]}
              more={pending.length - 1}
              lock={workspaceOpLabel(row.session) ?? (props.connected ? null : "الخادم غير متصل")}
              send={props.send}
              rejecting={rejecting}
              onRejecting={setRejecting}
              onOpen={() => props.onFocus(row.session.id)}
            />
          )}
        </>
      ) : (
        <p className="muted pr-col-empty">اختر جلسة من القائمة فوق.</p>
      )}
    </section>
  );
}

/** تأكيد «إيقاف»: يرسل interrupt نفسه (الوكيل يوقف دوره الحالي؛ الجلسة تبقى) */
export function StopDialog(props: { title: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title="إيقاف الجلسة" onClose={props.onClose}>
      <div className="modal-body">
        <p>توقف دور الوكيل الحالي في «{props.title}»؟</p>
        <p className="muted">الطلبات المعلّقة تنلغى، والجلسة تبقى وتقدر تكمل منها برسالة جديدة.</p>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          إلغاء
        </button>
        <button type="button" className="btn danger-solid" onClick={props.onConfirm}>
          إيقاف
        </button>
      </footer>
    </Modal>
  );
}
