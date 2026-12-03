import { useState } from "react";
import { ApprovalActionButton } from "./Chat";
import { isPendingApproval, pendingCardKeys } from "./chatModel";
import { IconChevron, IconUp } from "./icons";
import { focusCard, splitBulk } from "./risk";
import { num } from "./sessionUi";
import type { FeedItem } from "./useServer";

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
  if (!pending.length) return null;

  const keys = pendingCardKeys(feed, isPendingApproval);
  const { bulk, risky } = splitBulk(pending, cwd);
  const nextLabel = keys.length === 1 ? "الانتقال إلى الموافقة المعلّقة" : "الموافقة المعلّقة التالية";
  const navigate = (direction: -1 | 1) => {
    const key = adjacentApproval(keys, selected, direction);
    if (key === undefined) return;
    setSelected(key);
    focusCard(key);
  };

  return (
    <div className="bulk pending-approval-bar" role="group" aria-label="الموافقات المعلّقة">
      <div className="pending-approval-count" role="status">
        <strong>{num(pending.length)}</strong> الموافقات المعلّقة
        {risky.length > 0 && <small className="muted"> · {num(risky.length)} تحتاج قراراً منفرداً</small>}
      </div>
      <div className="pending-approval-actions">
        {keys.length > 1 && (
          <button type="button" className="icon-btn small" aria-label="الموافقة المعلّقة السابقة" title="الموافقة المعلّقة السابقة" onClick={() => navigate(-1)}>
            <IconUp size={16} />
          </button>
        )}
        <button type="button" className="icon-btn small" aria-label={nextLabel} title={nextLabel} onClick={() => navigate(1)}>
          <IconChevron size={16} />
        </button>
        {bulk.length > 1 && (
          <ApprovalActionButton action="approve" label={risky.length ? `موافقة على ${num(bulk.length)} من الطلبات غير الخطرة` : "موافقة على كل الطلبات المتاحة"} disabled={!!lock} lock={lock} onClick={() => bulk.forEach((item) => onApprove(item.key))} />
        )}
      </div>
    </div>
  );
}
