import { useEffect, useState } from "react";
import { composerText as tx } from "../composerLocale";
import { captureShortcuts, comboLabel, comboOf, DEFAULT_SHORTCUTS, resetShortcuts, saveShortcut, SHORTCUT_IDS, shortcutName, shortcutProblem, useShortcuts, type ShortcutId } from "../shortcuts";
import { Ms } from "./Ms";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const ROW = "px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-md";
const KBD = `rounded-sm border ${BOV} bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-gutter-xs font-mono text-mono-sm`;
const ICON = `inline-flex size-8 items-center justify-center rounded-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`;

/** اختصارات لوحة المفاتيح: اضغط الاختصار ثم المفاتيح الجديدة. Esc ثابت لأن كل النوافذ تنقفل به */
export function ShortcutsPanel() {
  const now = useShortcuts();
  const [edit, setEdit] = useState<ShortcutId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = (id: ShortcutId | null) => {
    setEdit(id);
    setError(null);
  };
  useEffect(() => {
    if (!edit) return;
    captureShortcuts(true);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code === "Escape") return start(null);
      const combo = e.repeat ? null : comboOf(e);
      if (!combo) return;
      const problem = shortcutProblem(edit, combo);
      if (problem) return setError(`${comboLabel(combo)}: ${problem}`);
      saveShortcut(edit, combo);
      start(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      captureShortcuts(false);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [edit]);
  const changed = SHORTCUT_IDS.some((id) => now[id] !== DEFAULT_SHORTCUTS[id]);
  return (
    <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
      {SHORTCUT_IDS.map((id) => (
        <div key={id} className={ROW}>
          <span className={`font-body text-body-sm ${TS}`}>
            {shortcutName(id)}
            {edit === id && error && <small role="alert" className="block font-label text-label-sm text-light-error dark:text-dark-error">{error}</small>}
          </span>
          <button type="button" aria-label={tx(`غيّر اختصار: ${shortcutName(id)}`, `Change shortcut: ${shortcutName(id)}`)} aria-pressed={edit === id} onClick={() => start(edit === id ? null : id)} onBlur={() => edit === id && start(null)} className={`${KBD} ${edit === id ? `${TS} border-light-primary dark:border-dark-primary` : `${TV} hover:text-light-on-surface dark:hover:text-dark-on-surface`}`}>
            {edit === id ? <span className="font-label">{tx("اضغط المفاتيح…", "Press the keys…")}</span> : <kbd dir="ltr">{comboLabel(now[id])}</kbd>}
          </button>
        </div>
      ))}
      <div className={ROW}>
        <span className={`font-body text-body-sm ${TS}`}>{L.keyEscape}</span>
        <kbd dir="ltr" className={`px-gutter-sm font-mono text-mono-sm ${TV}`}>Esc</kbd>
      </div>
      {changed && (
        <div className="px-gutter-md py-gutter-xs flex justify-end">
          <button type="button" title={tx("استعادة الاختصارات الأصلية", "Restore the default shortcuts")} aria-label={tx("استعادة الاختصارات الأصلية", "Restore the default shortcuts")} onClick={() => { start(null); resetShortcuts(); }} className={ICON}><Ms n="undo" className="text-icon-md" /></button>
        </div>
      )}
    </div>
  );
}
