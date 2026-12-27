import { useSyncExternalStore } from "react";
import { lsGet, lsSet } from "../sessionUi";
import type { Design } from "./design";

/**
 * أنماط ألوان ARTK2 وARTK4 (palettes.css). لكل تصميم اختياره المحفوظ، وينكتب data-palette على الجذر مع التصميم.
 * «purple» ألوان ARTK4 الأصلية (artk4.css)، وله بس.
 */
export type PaletteId = "purple" | "ocean" | "amber" | "indigo" | "teal" | "sapphire" | "violet" | "orchid" | "gold" | "silver";
export type PaletteDesign = "artk2" | "artk4";
type Palette = { id: PaletteId; name: string; swatch: readonly [string, string, string] };

/** swatch = تدرّج النمط الداكن (--a2-grad)، للدائرة في قوائم الاختيار */
const SHARED: readonly Palette[] = [
  { id: "ocean", name: "Deep Ocean", swatch: ["#4584c2", "#49bae1", "#70e0d9"] },
  { id: "amber", name: "Graphite Amber", swatch: ["#d46b21", "#f5a32f", "#fed260"] },
  { id: "indigo", name: "Indigo Night", swatch: ["#5577c4", "#9a9af0", "#e0aef6"] },
  { id: "teal", name: "Arctic Teal", swatch: ["#108d9f", "#29c1b7", "#76e2b6"] },
  { id: "sapphire", name: "Royal Sapphire", swatch: ["#6379e1", "#7baffd", "#7bdaff"] },
  { id: "violet", name: "Velvet Violet", swatch: ["#826fe3", "#c998fe", "#ffb7f7"] },
  { id: "orchid", name: "Orchid Bloom", swatch: ["#ac61cc", "#f487df", "#febcd4"] },
  { id: "gold", name: "Golden Sand", swatch: ["#b17318", "#cdaa2d", "#dad25b"] },
  { id: "silver", name: "Silver Mono", swatch: ["#808080", "#adadad", "#cecece"] },
];
/** أول واحد في القائمة هو الأساسي */
export const PALETTES: Record<PaletteDesign, readonly Palette[]> = {
  artk2: SHARED,
  artk4: [{ id: "purple", name: "Royal Purple", swatch: ["#3a1c71", "#6d28d9", "#c0a1ff"] }, ...SHARED],
};
export const PALETTE_KEYS: Record<PaletteDesign, string> = { artk2: "seework.artk2.palette", artk4: "seework.artk4.palette" };
export const hasPalettes = (design: Design | undefined): design is PaletteDesign => design === "artk2" || design === "artk4";

/** نمط محذوف أو مجهول يرجع للأساسي */
export function storedPalette(design: PaletteDesign): PaletteId {
  const saved = lsGet(PALETTE_KEYS[design]);
  return (PALETTES[design].find((p) => p.id === saved) ?? PALETTES[design][0]!).id;
}

const current: Partial<Record<PaletteDesign, PaletteId>> = {};
const listeners = new Set<() => void>();
const read = (design: PaletteDesign) => (current[design] ??= storedPalette(design));

/** مع كل تصميم نمطه؛ اللي ما له أنماط ينشال عنه data-palette */
export function applyPalette(design: Design, root: { dataset: DOMStringMap } = document.documentElement) {
  if (hasPalettes(design)) root.dataset.palette = read(design);
  else delete root.dataset.palette;
}

/** الاختيار يصير من التصميم المفتوح نفسه، فينطبق على طول */
export function setPalette(design: PaletteDesign, next: PaletteId) {
  current[design] = next;
  lsSet(PALETTE_KEYS[design], next);
  applyPalette(design);
  for (const fn of listeners) fn();
}

/** قائمة التطبيق والإعدادات يعرضون نفس الاختيار */
export function usePalette(design: PaletteDesign): PaletteId {
  const get = () => read(design);
  return useSyncExternalStore((fn) => (listeners.add(fn), () => listeners.delete(fn)), get, get);
}
