import { useSyncExternalStore } from "react";
import { lsGet, lsSet } from "../sessionUi";

/**
 * أنماط ألوان ARTK2. الاختيار ينكتب data-palette على الجذر، وما يأثر على باقي التصاميم.
 * ألوان Mocha في artk2.css، والباقي في artk2-palettes.css.
 */
export type Artk2Palette = "mocha" | "ocean" | "amber" | "indigo" | "emerald" | "teal" | "sapphire" | "violet" | "orchid" | "rose" | "coral" | "gold" | "olive" | "silver";
export const ARTK2_PALETTE_KEY = "seework.artk2.palette";
export const DEFAULT_ARTK2_PALETTE: Artk2Palette = "mocha";
/** swatch = تدرّج النمط الداكن (--a2-grad)، للدائرة في قوائم الاختيار */
export const ARTK2_PALETTES: readonly { id: Artk2Palette; name: string; swatch: readonly [string, string, string] }[] = [
  { id: "mocha", name: "Mocha", swatch: ["#91745f", "#b49a80", "#d8c6ae"] },
  { id: "ocean", name: "Deep Ocean", swatch: ["#4584c2", "#49bae1", "#70e0d9"] },
  { id: "amber", name: "Graphite Amber", swatch: ["#d46b21", "#f5a32f", "#fed260"] },
  { id: "indigo", name: "Indigo Night", swatch: ["#5577c4", "#9a9af0", "#e0aef6"] },
  { id: "emerald", name: "Emerald Forest", swatch: ["#129175", "#3cc483", "#aade70"] },
  { id: "teal", name: "Arctic Teal", swatch: ["#108d9f", "#29c1b7", "#76e2b6"] },
  { id: "sapphire", name: "Royal Sapphire", swatch: ["#6379e1", "#7baffd", "#7bdaff"] },
  { id: "violet", name: "Velvet Violet", swatch: ["#826fe3", "#c998fe", "#ffb7f7"] },
  { id: "orchid", name: "Orchid Bloom", swatch: ["#ac61cc", "#f487df", "#febcd4"] },
  { id: "rose", name: "Rose Quartz", swatch: ["#c55c96", "#fd8aa7", "#fec0af"] },
  { id: "coral", name: "Sunset Coral", swatch: ["#d5565d", "#fd906a", "#fdc474"] },
  { id: "gold", name: "Golden Sand", swatch: ["#b17318", "#cdaa2d", "#dad25b"] },
  { id: "olive", name: "Olive Grove", swatch: ["#4a903a", "#9cb84b", "#e3cf58"] },
  { id: "silver", name: "Silver Mono", swatch: ["#808080", "#adadad", "#cecece"] },
];

export function storedPalette(): Artk2Palette {
  const saved = lsGet(ARTK2_PALETTE_KEY);
  return ARTK2_PALETTES.find((p) => p.id === saved)?.id ?? DEFAULT_ARTK2_PALETTE;
}

export function applyPalette(palette: Artk2Palette, root: { dataset: DOMStringMap } = document.documentElement) {
  root.dataset.palette = palette;
}

let current: Artk2Palette | null = null;
const listeners = new Set<() => void>();
const read = () => (current ??= storedPalette());

export function setPalette(next: Artk2Palette) {
  current = next;
  lsSet(ARTK2_PALETTE_KEY, next);
  applyPalette(next);
  for (const fn of listeners) fn();
}

/** قائمة التطبيق والإعدادات يعرضون نفس الاختيار */
export function useArtk2Palette(): Artk2Palette {
  return useSyncExternalStore((fn) => (listeners.add(fn), () => listeners.delete(fn)), read, read);
}
