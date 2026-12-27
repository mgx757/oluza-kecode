import { useSyncExternalStore } from "react";
import { lsGet, lsSet } from "../sessionUi";

/**
 * أنماط ألوان ARTK2. الاختيار ينكتب data-palette على الجذر، وما يأثر على باقي التصاميم.
 * ألوان Mocha في artk2.css، والباقي في artk2-palettes.css.
 */
export type Artk2Palette = "mocha" | "ocean" | "amber" | "indigo";
export const ARTK2_PALETTE_KEY = "seework.artk2.palette";
export const DEFAULT_ARTK2_PALETTE: Artk2Palette = "mocha";
/** swatch = تدرّج النمط الداكن (--a2-grad)، للدائرة في قوائم الاختيار */
export const ARTK2_PALETTES: readonly { id: Artk2Palette; name: string; swatch: readonly [string, string, string] }[] = [
  { id: "mocha", name: "Mocha", swatch: ["#91745f", "#b49a80", "#d8c6ae"] },
  { id: "ocean", name: "Deep Ocean", swatch: ["#4584c2", "#49bae1", "#70e0d9"] },
  { id: "amber", name: "Graphite Amber", swatch: ["#d46b21", "#f5a32f", "#fed260"] },
  { id: "indigo", name: "Indigo Night", swatch: ["#5577c4", "#9a9af0", "#e0aef6"] },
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
