import { L } from "./strings";
import { INK, MUTED } from "./artkClasses";
import { ARTK2_PALETTES, setPalette, useArtk2Palette } from "./artk2Palettes";

const gradient = (swatch: readonly string[]) => ({ background: `linear-gradient(135deg, ${swatch.join(", ")})` });

/** دوائر أنماط ARTK2: كل دائرة بتدرّج نمطها. في الإعدادات اسم كل لون تحته؛ menu = داخل قائمة (نفس أدوار بنودها) */
export function PaletteSwatches(props: { menu?: boolean }) {
  const palette = useArtk2Palette();
  return (
    <span role={props.menu ? undefined : "radiogroup"} aria-label={props.menu ? undefined : L.palette} className={props.menu ? "flex flex-wrap items-center gap-2" : "grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-gutter-sm"}>
      {ARTK2_PALETTES.map((p) => {
        const on = p.id === palette;
        if (!props.menu) {
          return (
            <button key={p.id} type="button" role="radio" aria-checked={on} data-palette-option={p.id} onClick={() => setPalette(p.id)} className={`flex min-w-0 flex-col items-center gap-1.5 rounded-sm border px-1 py-2 transition-colors ${on ? "border-light-primary dark:border-dark-primary" : "border-transparent hover:border-light-outline dark:hover:border-dark-outline"}`}>
              <span className="size-8 shrink-0 rounded-full" style={gradient(p.swatch)} />
              <span className={`max-w-full text-center text-label-sm ${on ? INK : MUTED}`} dir="ltr">{p.name}</span>
            </button>
          );
        }
        return (
          <button key={p.id} type="button" role="menuitemradio" aria-checked={on} aria-label={p.name} title={p.name} data-palette-option={p.id} onClick={() => setPalette(p.id)} className={`size-7 shrink-0 rounded-full border-2 p-0.5 transition-colors ${on ? "border-light-primary dark:border-dark-primary" : "border-transparent hover:border-light-outline dark:hover:border-dark-outline"}`}>
            <span className="block size-full rounded-full" style={gradient(p.swatch)} />
          </button>
        );
      })}
    </span>
  );
}

/** «الألوان» داخل «التصميم» في قائمة ARTK2 */
export function PaletteRow() {
  const palette = useArtk2Palette();
  const on = ARTK2_PALETTES.find((p) => p.id === palette)!;
  return (
    <div role="group" aria-label={L.palette}>
      <span className={`flex items-center gap-gutter-sm font-label text-label-lg ${INK}`}>
        <span className="size-[15px] shrink-0 rounded-full" style={gradient(on.swatch)} /> {L.palette}
        <span className={`ms-auto text-label-sm ${MUTED}`} dir="ltr">{on.name}</span>
      </span>
      <span className="mt-gutter-xs block"><PaletteSwatches menu /></span>
    </div>
  );
}
