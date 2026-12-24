import { Ms } from "./Ms";
import { L } from "./strings";
import { ARTK_DESIGNS, DESIGN_NAMES, type Design } from "./design";
import { INK, LINE, MUTED } from "./artkClasses";

/** «التصميم» داخل قوائم ARTK: زر لكل تصميم، فالتبديل بضغطة وحدة. SeeWork من الإعدادات بس */
export function DesignRow(props: { design: Design; onDesign: (d: Design) => void }) {
  return (
    <div role="group" aria-label={L.design} className="px-gutter-sm py-gutter-xs">
      <span className={`flex items-center gap-gutter-sm font-label text-label-lg ${INK}`}>
        <Ms n="view_quilt" className={`text-[15px] ${MUTED}`} /> {L.design}
        <span className={`ms-auto text-label-sm ${MUTED}`}>{DESIGN_NAMES[props.design]}</span>
      </span>
      <span className="mt-gutter-xs grid grid-cols-3 gap-1">
        {ARTK_DESIGNS.map((d) => {
          const on = d === props.design;
          return (
            <button key={d} type="button" role="menuitemradio" aria-checked={on} aria-label={DESIGN_NAMES[d]} title={L.designName(d)} onClick={() => props.onDesign(d)} className={`h-7 rounded-sm border font-label text-label-lg ${on ? "border-transparent bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary" : `${LINE} ${INK} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}`}>{DESIGN_NAMES[d].replace("ARTK", "")}</button>
          );
        })}
      </span>
    </div>
  );
}
