import { useContext, useEffect, useState } from "react";
import type { ClientCommand } from "@seework/shared";
import { ActionLock } from "./Chat";
import { composerText as tx } from "./composerLocale";
import { kindLabel } from "./MemoryDialog";
import type { FeedItem } from "./useServer";

/**
 * الوكيل يقترح إضافة أو تعديل أو حذف في الذاكرة (أداة memory_propose): ما يتغيّر شي إلا بموافقة المستخدم.
 * البطاقة تقول أي ذاكرة، والتعديل يعرض النص قبل وبعد.
 * الوكيل ما ينتظر القرار، فالبطاقة تبقى مفتوحة حتى بعد نهاية الدور.
 */
export function MemoryProposalCard({ item, sessionId, send }: { item: Extract<FeedItem, { kind: "memory-proposal" }>; sessionId: string; send: (cmd: ClientCommand) => boolean | void }) {
  const lock = useContext(ActionLock);
  const [sent, setSent] = useState<"accept" | "dismiss" | null>(null);
  const pending = item.state === "pending";
  // الخادم رفض (المدخل تغيّر مثلاً): السبب يطلع في المحادثة، والأزرار ترجع
  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(null), 5000);
    return () => clearTimeout(t);
  }, [sent]);
  const decide = (accept: boolean) => {
    if (send({ type: "resolve-memory-proposal", sessionId, id: item.id, accept }) !== false) setSent(accept ? "accept" : "dismiss");
  };
  const { action } = item;
  const where = item.general ? tx("كل محادثاتك", "All your chats") : item.chat ? tx("هذه المحادثة", "This chat") : tx("هذا المشروع", "This project");
  const stateText = item.state === "accepted" ? (action === "delete" ? tx("حُذفت", "Deleted") : tx("حُفظت", "Saved")) : item.state === "dismissed" ? tx("تم تجاهلها", "Dismissed") : tx("بانتظارك", "Waiting for you");
  return (
    <article className={`edit-card memory-proposal ${item.state === "accepted" ? "approved" : item.state === "dismissed" ? "rejected" : "pending"}`}>
      <header className="edit-head">
        <strong className="edit-path">{action === "edit" ? tx("الوكيل يقترح تعديلاً في الذاكرة", "The agent suggests a memory edit") : action === "delete" ? tx("الوكيل يقترح حذفاً من الذاكرة", "The agent suggests removing a memory entry") : tx("الوكيل يقترح ملاحظة للذاكرة", "The agent suggests a memory entry")}</strong>
        <span className="muted small-text">{kindLabel(item.memoryKind)} · {where}</span>
        <span className={`edit-state ${item.state === "accepted" ? "approved" : item.state === "dismissed" ? "rejected" : "pending"}`}>{stateText}</span>
      </header>
      {action === "edit" && item.before !== undefined && (
        <blockquote className="memory-proposal-text old">
          <small>{tx("الحالي", "Now")}</small>
          <del><bdi>{item.before}</bdi></del>
        </blockquote>
      )}
      <blockquote className={`memory-proposal-text${action === "delete" ? " old" : ""}`}>
        {action === "edit" && <small>{tx("يصبح", "Becomes")}</small>}
        {action === "delete" ? <del><bdi>{item.text}</bdi></del> : <bdi>{item.text}</bdi>}
      </blockquote>
      {item.reason && (
        <p className="memory-proposal-why muted small-text">
          <bdi>{item.reason}</bdi>
        </p>
      )}
      {pending && (
        <footer className="checks-foot memory-proposal-foot">
          <button type="button" className="btn small" disabled={!!lock || !!sent} title={lock ?? undefined} onClick={() => decide(false)}>
            {tx("تجاهل", "Dismiss")}
          </button>
          <button type="button" className="btn small primary" disabled={!!lock || !!sent} title={lock ?? undefined} onClick={() => decide(true)}>
            {action === "delete" ? (sent === "accept" ? tx("جارٍ الحذف…", "Deleting…") : tx("احذفها", "Delete it")) : sent === "accept" ? tx("جارٍ الحفظ…", "Saving…") : action === "edit" ? tx("احفظ التعديل", "Save the edit") : tx("احفظ في الذاكرة", "Save to memory")}
          </button>
        </footer>
      )}
    </article>
  );
}
