import { useState } from "react";
import { useArmed } from "./armDelay";
import { ApprovalActionButton } from "./Chat";
import { isPendingApproval, pendingCardKeys } from "./chatModel";
import { IconChevron, IconUp } from "./icons";
import { focusCard, splitBulk } from "./risk";
import { num } from "./sessionUi";
import type { FeedItem } from "./useServer";
import { composerText as tx } from "./composerLocale";

export function adjacentApproval(keys: readonly string[], selected: string | null, direction: -1 | 1) {
  if (!keys.length) return undefined;
  const index = selected === null ? -1 : keys.indexOf(selected);
  if (index < 0) return direction === 1 ? keys[0] : keys.at(-1);
  return keys[(index + direction + keys.length) % keys.length];
}

export function PendingApprovalBar({ feed, cwd, lock, onApprove }: {
  feed: FeedItem[];
  cwd: string;
  lock: string | null;
  onApprove: (id: string) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const pending = feed.filter(isPendingApproval);
  const { bulk, risky } = splitBulk(pending, cwd);
  // «موافقة على الكل» تتعطل 500ms من جديد كل ما انضاف طلب: ما توافق على شي ما شفته
  const armed = useArmed(bulk.length > 1, bulk.map((item) => item.key).join("\n"));
  if (!pending.length) return null;

  const keys = pendingCardKeys(feed, isPendingApproval);
  const nextLabel = keys.length === 1 ? tx("الانتقال إلى الموافقة المعلّقة", "Go to the pending approval") : tx("الموافقة المعلّقة التالية", "Next pending approval");
  const navigate = (direction: -1 | 1) => {
    const key = adjacentApproval(keys, selected, direction);
    if (key === undefined) return;
    setSelected(key);
    focusCard(key);
  };

  return (
    <div className="bulk pending-approval-bar" role="group" aria-label={tx("الموافقات المعلّقة", "Pending approvals")}>
      <div className="pending-approval-count" role="status">
        <strong>{num(pending.length)}</strong> {tx("الموافقات المعلّقة", "pending approvals")}
        {risky.length > 0 && <small className="muted"> · {tx(`${num(risky.length)} تحتاج قراراً منفرداً`, `${risky.length} need a separate decision`)}</small>}
      </div>
      <div className="pending-approval-actions">
        {keys.length > 1 && (
          <button type="button" className="icon-btn small" aria-label={tx("الموافقة المعلّقة السابقة", "Previous pending approval")} title={tx("الموافقة المعلّقة السابقة", "Previous pending approval")} onClick={() => navigate(-1)}>
            <IconUp size={16} />
          </button>
        )}
        <button type="button" className="icon-btn small" aria-label={nextLabel} title={nextLabel} onClick={() => navigate(1)}>
          <IconChevron size={16} />
        </button>
        {bulk.length > 1 && (
          <ApprovalActionButton action="approve" label={risky.length ? tx(`موافقة على ${num(bulk.length)} من الطلبات غير الخطرة`, `Approve ${bulk.length} non-risky requests`) : tx("موافقة على كل الطلبات المتاحة", "Approve all available requests")} text={tx("موافقة على الكل", "Approve all")} armed={armed} disabled={!!lock} lock={lock} onClick={() => bulk.forEach((item) => onApprove(item.key))} />
        )}
      </div>
    </div>
  );
}
