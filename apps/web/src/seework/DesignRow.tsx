import { useId, useState } from "react";
import { Ms } from "./Ms";
import { L } from "./strings";
import { DESIGN_NAMES, DESIGNS, type Design } from "./design";
import { hasPalettes } from "./palettes";
import { INK, LINE, MUTED } from "./artkClasses";
import { MENU_ROW } from "./Shell";
import { PaletteRow } from "./PaletteRow";

/** «التصميم» داخل قوائم ARTK: ضغطة تفتح تحته أرقام التصاميم وألوان ARTK2. SeeWork من الإعدادات بس */
export function DesignRow(props: { design: Design; onDesign: (d: Design) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" role="menuitem" data-design-row="" aria-expanded={open} aria-controls={open ? id : undefined} className={MENU_ROW} onClick={() => setOpen((v) => !v)}>
        <Ms n="view_quilt" className={`text-icon-md ${MUTED}`} /> {L.design}
        <span className={`ms-auto font-label text-label-sm ${MUTED}`}>{DESIGN_NAMES[props.design]}</span>
        <Ms n={open ? "expand_less" : "expand_more"} className={`text-icon-md ${MUTED}`} />
      </button>
      {open && (
        <div id={id} role="group" aria-label={L.design} className={`my-gutter-xs mx-gutter-xs rounded-sm border ${LINE} p-gutter-sm space-y-gutter-sm`}>
          <span className="grid grid-cols-3 gap-1">
            {DESIGNS.map((d) => {
              const on = d === props.design;
              return (
                <button key={d} type="button" role="menuitemradio" aria-checked={on} aria-label={DESIGN_NAMES[d]} title={DESIGN_NAMES[d]} onClick={() => props.onDesign(d)} className={`h-7 rounded-sm border font-label text-label-lg ${on ? "border-transparent bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary" : `${LINE} ${INK} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}`}>{DESIGN_NAMES[d].replace("ARTK", "")}</button>
              );
            })}
          </span>
          {hasPalettes(props.design) && <PaletteRow design={props.design} />}
        </div>
      )}
    </>
  );
}
