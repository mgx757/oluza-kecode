import { createPortal } from "react-dom";
import { createContext, useContext, useEffect, useState } from "react";
import { composerText as tx } from "./composerLocale";
import type { OutboxItem } from "./outbox";
import type { ConnectionState } from "./reconnect";

/** صندوق الصادر للجلسة المفتوحة: البطاقات تعرض منه قرارها المنتظر وزر «تراجع» */
export const OutboxContext = createContext<{ items: readonly OutboxItem[]; drop: (id: string) => void } | null>(null);

/** قرار البطاقة اللي ينتظر الاتصال (واحد لكل بطاقة) */
export function useQueuedDecision(requestId: string): OutboxItem | undefined {
  const ctx = useContext(OutboxContext);
  return ctx?.items.find((i) => i.requestId === requestId && i.state === "waiting");
}

export function queuedDecisionText(item: OutboxItem): string {
  return item.kind === "approve" ? tx("موافقة: ينتظر الاتصال", "Approve: waiting for connection")
    : item.kind === "reject" ? tx("رفض: ينتظر الاتصال", "Reject: waiting for connection")
    : tx("الجواب ينتظر الاتصال", "Answer waiting for connection");
}

/** «تراجع» عن قرار ما انرسل بعد؛ اللي انرسل (ممكن وصل الخادم) ما يتراجع عنه */
export function UndoDecision(props: { item: OutboxItem }) {
  const ctx = useContext(OutboxContext);
  if (!ctx || props.item.sent) return null;
  return (
    <button type="button" className="btn small" onClick={() => ctx.drop(props.item.id)}>
      {tx("تراجع", "Undo")}
    </button>
  );
}

const kindLabel = (item: OutboxItem) =>
  item.kind === "approve" ? tx("الموافقة", "Approval") : item.kind === "reject" ? tx("الرفض", "Rejection") : item.kind === "answer" ? tx("الجواب", "Answer") : "";

/**
 * فقاعات الصندوق في آخر المحادثة: رسائل تنتظر الاتصال أو التأكيد أو فشلت، وقرارات فشلت
 * (القرارات المنتظرة تنعرض على بطاقاتها)
 */
export function OutboxBubbles(props: { sessionId: string; onRestore: (item: OutboxItem) => void }) {
  const ctx = useContext(OutboxContext);
  const items = ctx?.items.filter((i) => i.sessionId === props.sessionId && (i.kind === "prompt" || i.state === "failed" || i.kind === "answer")) ?? [];
  if (!ctx || !items.length) return null;
  return (
    <ul className="outbox-list" aria-label={tx("رسائل تنتظر الإرسال", "Messages waiting to send")}>
      {items.map((item) => (
        <li key={item.id} className={`outbox-item ${item.state}`}>
          {item.kind === "prompt" ? (
            <p className="outbox-text" dir="auto">
              {item.text}
              {item.attachments?.length ? <span className="muted"> {tx(`(+${item.attachments.length} مرفق)`, `(+${item.attachments.length} attachments)`)}</span> : null}
            </p>
          ) : (
            <p className="outbox-text">{kindLabel(item)}</p>
          )}
          <div className="outbox-status" role="status">
            {item.state === "waiting" && <span>{tx("تنتظر الاتصال", "Waiting for connection")}</span>}
            {item.state === "sending" && <span>{tx("جارٍ الإرسال…", "Sending…")}</span>}
            {item.state === "failed" && <span className="outbox-error">{item.error || tx("لم تُرسل.", "Not sent.")}</span>}
            {item.kind === "prompt" && item.state !== "sending" && (!item.sent || item.state === "failed") && (
              <button type="button" className="btn small" onClick={() => props.onRestore(item)}>
                {tx("أعدها إلى المربع", "Back to the box")}
              </button>
            )}
            {item.kind === "answer" && item.state === "waiting" && <UndoDecision item={item} />}
            {item.kind !== "prompt" && item.state === "failed" && (
              <button type="button" className="btn small" onClick={() => ctx.drop(item.id)}>
                {tx("إخفاء", "Dismiss")}
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** مؤشر حالة الاتصال: متصل (نقطة صغيرة)، يعيد الاتصال (مع العدّ وزر الحين)، منقطع (بدون شبكة) */
/** inline: على الجوال نقطة «متصل» داخل الشريط العلوي (slot من MobileShell) بدل ما تلصق بزاوية الشاشة؛ ما ترسم لين يجهز المكان */
/** inline: نقطة «متصل» داخل مكانها في الهيكل (slot من connSlot)، والهيكل اللي ما يعطي مكان ما تطلع فيه. بدونه: ثابتة في زاوية الشاشة (قبل الإعداد الأول) */
export function ConnectionStatus(props: { connection: ConnectionState; onRetryNow: () => void; onRelink?: () => void; inline?: boolean; slot?: HTMLElement | null }) {
  const { connection } = props;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (connection.state !== "reconnecting") return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [connection]);
  if (connection.state === "connected") {
    const dot = <span className={`conn-status connected${props.inline ? " inline" : ""}`} role="status" title={tx("متصل بالخادم", "Connected to the server")} aria-label={tx("متصل", "Connected")} />;
    if (!props.inline) return dot;
    return props.slot ? createPortal(dot, props.slot) : null;
  }
  // نفس الرسالة للجهاز المسحوب وللتوقيع الغلط: الجوال ما يعرف الفرق
  if (connection.state === "unverified") {
    return (
      <p className="conn-status unverified notice-bar" role="alert">
        {tx("تعذّر التحقق من هذا الجهاز، ربما سُحبت صلاحيته.", "Couldn't verify this device; its access may have been revoked.")}
        {props.onRelink && <button type="button" className="btn small primary" onClick={props.onRelink}>{tx("ربط من جديد", "Link again")}</button>}
        <button type="button" className="btn small" onClick={props.onRetryNow}>{tx("أعد المحاولة", "Try again")}</button>
      </p>
    );
  }
  if (connection.state === "offline") {
    return (
      <p className="conn-status offline notice-bar" role="status">
        {tx("منقطع: الجهاز بدون شبكة. تنتظر رسائلك وقراراتك وتُرسل عند عودة الاتصال.", "Disconnected: the device is offline. Your messages and decisions wait and are sent once the connection is back.")}
        <button type="button" className="btn small" onClick={props.onRetryNow}>{tx("أعد المحاولة الآن", "Retry now")}</button>
      </p>
    );
  }
  const secs = Math.max(0, Math.ceil((connection.retryAt - now) / 1000));
  return (
    <p className="conn-status reconnecting notice-bar" role="status">
      {secs > 0 ? tx(`جارٍ إعادة الاتصال… (بعد ${secs} ث)`, `Reconnecting… (in ${secs}s)`) : tx("جارٍ إعادة الاتصال…", "Reconnecting…")}
      <button type="button" className="btn small" onClick={props.onRetryNow}>{tx("أعد المحاولة الآن", "Retry now")}</button>
    </p>
  );
}
