import { useCallback, useRef, useState } from "react";
import type { ReasoningEffort } from "@kecode/shared";
import { IconCheck, IconChevron } from "./icons";
import { useDismiss } from "./useDismiss";

const LABELS: Record<ReasoningEffort, string> = {
  low: "منخفض",
  medium: "متوسط",
  high: "مرتفع",
  xhigh: "مرتفع جدًا",
  max: "أقصى",
  ultra: "فائق",
};
const DEFAULT_LABEL = "افتراضي";

export function EffortOptions({ levels, value, disabled, onPick }: {
  levels: readonly ReasoningEffort[];
  value?: ReasoningEffort | null;
  disabled: boolean;
  onPick: (effort: ReasoningEffort | null) => void;
}) {
  const current = value && levels.includes(value) ? value : null;
  return <div className="menu mode-pop effort-pop" role="menu" aria-label="مستوى الاستدلال">
    {[null, ...levels].map((level) => (
      <button key={level ?? "default"} type="button" role="menuitemradio" aria-checked={level === current} className="menu-row" disabled={disabled} onClick={() => onPick(level)}>
        <span>{level === null ? DEFAULT_LABEL : LABELS[level]}</span>
        <span className="menu-check">{level === current ? <IconCheck size={14} /> : null}</span>
      </button>
    ))}
  </div>;
}

export function EffortSelector({ levels, value, disabled, onLoad, onPick }: {
  levels?: readonly ReasoningEffort[];
  value?: ReasoningEffort | null;
  disabled: boolean;
  onLoad: () => void;
  onPick: (effort: ReasoningEffort | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  if (levels?.length === 0) return null;
  const selected = value && levels?.includes(value) ? LABELS[value] : DEFAULT_LABEL;
  return <div className="engine-menu mode-menu" ref={ref}>
    <button ref={trigger} type="button" className="tool-btn mode-pill effort-pill" aria-haspopup="menu" aria-expanded={open} aria-label={`مستوى الاستدلال · ${selected}`} title="مستوى الاستدلال للرسالة القادمة" disabled={disabled} onClick={() => {
      if (!open && !levels) onLoad();
      setOpen(!open);
    }}>
      <span>{levels ? selected : "الاستدلال"}</span>
      <IconChevron />
    </button>
    {open ? levels
      ? <EffortOptions levels={levels} value={value} disabled={disabled} onPick={(effort) => {
          onPick(effort);
          close();
          trigger.current?.focus();
        }} />
      : <div className="menu mode-pop effort-pop effort-wait muted" role="status">بانتظار مستويات النموذج</div>
      : null}
  </div>;
}
