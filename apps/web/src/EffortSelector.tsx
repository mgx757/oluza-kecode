import { useCallback, useRef, useState } from "react";
import type { ReasoningEffort } from "@kecode/shared";
import { IconCheck, IconChevron } from "./icons";
import { useDismiss } from "./useDismiss";
import { composerText as tx } from "./composerLocale";

const LABELS: Record<ReasoningEffort, string> = {
  low: "منخفض",
  medium: "متوسط",
  high: "مرتفع",
  xhigh: "مرتفع جدًا",
  max: "أقصى",
  ultra: "فائق",
};
const effortLabel = (value: ReasoningEffort | null) => value ? tx(LABELS[value], value[0].toUpperCase() + value.slice(1)) : tx("افتراضي", "Default");

export function EffortOptions({ levels, value, disabled, onPick }: {
  levels: readonly ReasoningEffort[];
  value?: ReasoningEffort | null;
  disabled: boolean;
  onPick: (effort: ReasoningEffort | null) => void;
}) {
  const current = value && levels.includes(value) ? value : null;
  return <div className="composer-popover composer-popover-end" role="menu" aria-label={tx("مستوى الاستدلال", "Reasoning effort")}>
    <div className="composer-menu-title">{tx("مستوى الاستدلال", "Reasoning effort")}</div>
    {[null, ...levels].map((level) => (
      <button key={level ?? "default"} type="button" role="menuitemradio" aria-checked={level === current} className="menu-row" disabled={disabled} onClick={() => onPick(level)}>
        <span>{effortLabel(level)}</span>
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
  const selected = effortLabel(value && levels?.includes(value) ? value : null);
  return <div className="composer-anchor" ref={ref}>
    <button ref={trigger} type="button" className="composer-selector" aria-haspopup="menu" aria-expanded={open} aria-label={tx(`مستوى الاستدلال · ${selected}`, `Reasoning effort: ${selected}`)} title={tx("مستوى الاستدلال للرسالة القادمة", "Reasoning effort for the next message")} disabled={disabled} onClick={() => {
      if (!open && !levels) onLoad();
      setOpen(!open);
    }}>
      <span className="composer-selector-label">{levels ? selected : tx("الاستدلال", "Effort")}</span>
      <IconChevron size={14} />
    </button>
    {open ? levels
      ? <EffortOptions levels={levels} value={value} disabled={disabled} onPick={(effort) => {
          onPick(effort);
          close();
          trigger.current?.focus();
        }} />
      : <div className="composer-popover composer-popover-end" role="status"><p className="composer-menu-title">{tx("بانتظار مستويات النموذج", "Loading model effort levels…")}</p></div>
      : null}
  </div>;
}
