import { useContext, useState } from "react";
import type { ClientCommand } from "@seework/shared";
import { ActionLock } from "./Chat";
import { composerText as tx } from "./composerLocale";
import { kindLabel } from "./MemoryDialog";
import type { FeedItem } from "./useServer";

/**
 * الوكيل يقترح ملاحظة لذاكرة المشروع (أداة memory_propose): ما تنحفظ إلا لو ضغط المستخدم «احفظ في الذاكرة».
 * الوكيل ما ينتظر القرار، فالبطاقة تبقى مفتوحة حتى بعد نهاية الدور.
 */
export function MemoryProposalCard({ item, sessionId, send }: { item: Extract<FeedItem, { kind: "memory-proposal" }>; sessionId: string; send: (cmd: ClientCommand) => boolean | void }) {
  const lock = useContext(ActionLock);
  const [sent, setSent] = useState<"accept" | "dismiss" | null>(null);
  const pending = item.state === "pending";
  const decide = (accept: boolean) => {
    if (send({ type: "resolve-memory-proposal", sessionId, id: item.id, accept }) !== false) setSent(accept ? "accept" : "dismiss");
  };
  const stateText = item.state === "accepted" ? tx("انحفظت", "Saved") : item.state === "dismissed" ? tx("تجاهلتها", "Dismissed") : tx("بانتظارك", "Waiting for you");
  return (
    <article className={`edit-card memory-proposal ${item.state === "accepted" ? "approved" : item.state === "dismissed" ? "rejected" : "pending"}`}>
      <header className="edit-head">
        <strong className="edit-path">{tx("الوكيل يقترح ملاحظة للذاكرة", "The agent suggests a memory entry")}</strong>
        <span className="muted small-text">{kindLabel(item.memoryKind)}</span>
        <span className={`edit-state ${item.state === "accepted" ? "approved" : item.state === "dismissed" ? "rejected" : "pending"}`}>{stateText}</span>
      </header>
      <blockquote className="memory-proposal-text">
        <bdi>{item.text}</bdi>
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
            {sent === "accept" ? tx("يحفظ…", "Saving…") : tx("احفظ في الذاكرة", "Save to memory")}
          </button>
        </footer>
      )}
    </article>
  );
}
