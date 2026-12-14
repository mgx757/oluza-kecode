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

/** ظ…ط§ ظٹظˆط§ظپظ‚ ط¹ظ„ظٹظ‡ ط²ط± آ«ظ…ظˆط§ظپظ‚ط© ط¹ظ„ظ‰ ط§ظ„ظ‚ط±ط§ط،ط§طھآ»: ط·ظ„ط¨ط§طھ ط§ظ„ظ‚ط±ط§ط،ط© ط§ظ„ظ…ط¹ظ„ظ‘ظ‚ط© ط¯ط§ط®ظ„ ط§ظ„ظ…ط´ط±ظˆط¹ ط¨ط³ */
export function bulkApprovalIds(feed: FeedItem[], cwd: string): string[] {
  return splitBulk(feed.filter(isPendingApproval), cwd).bulk.map((item) => item.key);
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
  // «موافقة على القراءات» (طلبات القراءة داخل المشروع بس، splitBulk) تتعطل 500ms من جديد كل ما انضاف طلب: ما توافق على شي ما شفته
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
          <ApprovalActionButton action="approve" label={tx(`موافقة على ${num(bulk.length)} طلبات قراءة داخل المشروع`, `Approve ${bulk.length} read-only requests inside the project`)} text={tx("موافقة على القراءات", "Approve reads")} armed={armed} disabled={!!lock} lock={lock} onClick={() => bulkApprovalIds(feed, cwd).forEach(onApprove)} />
        )}
      </div>
    </div>
  );
}
