import { L } from "./strings";
import { INK, MUTED } from "./artkClasses";
import { ARTK2_PALETTES, setPalette, useArtk2Palette } from "./artk2Palettes";

const gradient = (swatch: readonly string[]) => ({ background: `linear-gradient(135deg, ${swatch.join(", ")})` });

/** دوائر أنماط ARTK2: كل دائرة بتدرّج نمطها. menu = داخل قائمة (نفس أدوار بنودها) */
export function PaletteSwatches(props: { menu?: boolean }) {
  const palette = useArtk2Palette();
  return (
    <span role={props.menu ? undefined : "radiogroup"} aria-label={props.menu ? undefined : L.palette} className="flex items-center gap-2">
      {ARTK2_PALETTES.map((p) => {
        const on = p.id === palette;
        return (
          <button key={p.id} type="button" role={props.menu ? "menuitemradio" : "radio"} aria-checked={on} aria-label={p.name} title={p.name} data-palette-option={p.id} onClick={() => setPalette(p.id)} className={`size-7 shrink-0 rounded-full border-2 p-0.5 transition-colors ${on ? "border-light-primary dark:border-dark-primary" : "border-transparent hover:border-light-outline dark:hover:border-dark-outline"}`}>
            <span className="block size-full rounded-full" style={gradient(p.swatch)} />
          </button>
        );
      })}
    </span>
  );
}

/** «الألوان» تحت «التصميم» في قائمة ARTK2 */
export function PaletteRow() {
  const palette = useArtk2Palette();
  const on = ARTK2_PALETTES.find((p) => p.id === palette)!;
  return (
    <div role="group" aria-label={L.palette} className="px-gutter-sm py-gutter-xs">
      <span className={`flex items-center gap-gutter-sm font-label text-label-lg ${INK}`}>
        <span className="size-[15px] shrink-0 rounded-full" style={gradient(on.swatch)} /> {L.palette}
        <span className={`ms-auto text-label-sm ${MUTED}`} dir="ltr">{on.name}</span>
      </span>
      <span className="mt-gutter-xs block"><PaletteSwatches menu /></span>
    </div>
  );
}
