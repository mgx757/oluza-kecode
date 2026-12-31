import { useRef, useState } from "react";
import type { ReasoningEffort } from "@seework/shared";
import { IconCheck } from "./icons";
import { composerText as tx } from "./composerLocale";
import { ComposerPopover } from "./ComposerPopover";
import { useDismiss } from "./useDismiss";
import { Ms } from "./seework/Ms";

const LABELS: Record<ReasoningEffort, string> = {
  low: "منخفض",
  medium: "متوسط",
  high: "مرتفع",
  xhigh: "مرتفع جدًا",
  max: "أقصى",
  ultra: "فائق",
};
export const effortLabel = (value: ReasoningEffort | null) => value ? tx(LABELS[value], value[0].toUpperCase() + value.slice(1)) : tx("افتراضي", "Default");

export function EffortOptions({ levels, value, disabled, onPick }: {
  levels: readonly ReasoningEffort[];
  value?: ReasoningEffort | null;
  disabled: boolean;
  onPick: (effort: ReasoningEffort | null) => void;
}) {
  const current = value && levels.includes(value) ? value : null;
  return <div className="composer-menu-list" role="menu" aria-label={tx("مستوى الاستدلال", "Reasoning effort")}>
    {[null, ...levels].map((level) => (
      <button key={level ?? "default"} type="button" role="menuitemradio" aria-checked={level === current} className="menu-row" disabled={disabled} onClick={() => onPick(level)}>
        <span>{effortLabel(level)}</span>
        <span className="menu-check">{level === current ? <IconCheck size={14} /> : null}</span>
      </button>
    ))}
  </div>;
}

/** زر الاستدلال في الشريط وقائمته (تصاميم SeeWork). levels فاضية = المحرّك ما يدعمه */
export function EffortPicker({ levels, value, disabled, onLoad, onPick }: Parameters<typeof EffortSelector>[0]) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  if (levels?.length === 0) return null;
  const label = tx("مستوى الاستدلال", "Reasoning effort");
  const selected = effortLabel(value ?? null);
  return (
    <div className="composer-anchor composer-effort-pick" ref={ref}>
      <button type="button" className="composer-selector sw-effort" aria-haspopup="menu" aria-expanded={open && !disabled} aria-label={`${label}: ${selected}`} title={label} disabled={disabled} onClick={() => {
        if (!open && !levels) onLoad();
        setOpen(!open);
      }}>
        <Ms n="psychology" className="text-icon-md" />
        <span className="composer-selector-label">{tx(`الاستدلال: ${selected}`, `Effort: ${selected}`)}</span>
      </button>
      {open && !disabled && (
        <ComposerPopover className="composer-popover-end">
          <div className="composer-menu-title">{label}</div>
          {levels
            ? <EffortOptions levels={levels} value={value} disabled={disabled} onPick={(effort) => {
                setOpen(false);
                onPick(effort);
              }} />
            : <p className="composer-menu-title" role="status">{tx("جارٍ تحميل مستويات الاستدلال…", "Loading reasoning effort levels…")}</p>}
        </ComposerPopover>
      )}
    </div>
  );
}

export function EffortSelector({ levels, value, disabled, onLoad, onPick }: {
  levels?: readonly ReasoningEffort[];
  value?: ReasoningEffort | null;
  disabled: boolean;
  onLoad: () => void;
  onPick: (effort: ReasoningEffort | null) => void;
}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  if (levels?.length === 0) return null;
  const selected = effortLabel(value && levels?.includes(value) ? value : null);
  return <details ref={disclosure} className="composer-effort" onToggle={(event) => {
    if (event.currentTarget.open && !levels && !disabled) onLoad();
  }}>
    <summary>{tx("مستوى الاستدلال", "Reasoning effort")}{levels && <small>{selected}</small>}</summary>
    {levels
      ? <EffortOptions levels={levels} value={value} disabled={disabled} onPick={(effort) => {
          onPick(effort);
          if (disclosure.current) {
            disclosure.current.open = false;
            disclosure.current.querySelector("summary")?.focus();
          }
        }} />
      : <p className="composer-menu-title" role="status">{disabled
        ? tx("تغيير الاستدلال غير متاح الآن.", "Reasoning effort can’t be changed right now.")
        : tx("جارٍ تحميل مستويات الاستدلال…", "Loading reasoning effort levels…")}</p>}
  </details>;
}
