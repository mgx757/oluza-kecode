import { useSyncExternalStore } from "react";
import { lsGet, lsSet } from "../sessionUi";
import type { Design } from "./design";
import spec from "./palettes.json";

/**
 * أنماط ألوان التصاميم الثلاثة. الألوان في palettes.json، وpalettes.css يتولّد منها (scripts/gen-palettes.mjs).
 * لكل تصميم اختياره المحفوظ، وينكتب data-palette على الجذر مع التصميم.
 * أول نمط في قائمة كل تصميم ألوانه الأصلية وله بس: «seework» لـ ARTK1 (skin-seework.css) و«purple» لـ ARTK3 (artk3.css)،
 * وARTK2 أساسيه Deep Ocean من الأنماط المشتركة.
 */
export type PaletteId = "seework" | "purple" | (typeof spec.palettes)[number]["id"];
export type PaletteDesign = Design;
type Palette = { id: PaletteId; name: string; swatch: readonly [string, string, string] };

const hex = (t: string) => "#" + t.split(" ").map((n) => Number(n).toString(16).padStart(2, "0")).join("");
/** swatch = تدرّج النمط الداكن (--a2-grad)، للدائرة في قوائم الاختيار */
const SHARED: readonly Palette[] = spec.palettes.map((p) => ({ id: p.id, name: p.name, swatch: [p.grad.dark[0]!, hex(p.dark.primary), p.grad.dark[1]!] }));
/** أول واحد في القائمة هو الأساسي */
export const PALETTES: Record<PaletteDesign, readonly Palette[]> = {
  artk1: [{ id: "seework", name: "SeeWork", swatch: ["#57534e", "#a8a29e", "#eae8e6"] }, ...SHARED],
  artk2: SHARED,
  artk3: [{ id: "purple", name: "Royal Purple", swatch: ["#3a1c71", "#6d28d9", "#c0a1ff"] }, ...SHARED],
};
export const PALETTE_KEYS: Record<PaletteDesign, string> = { artk1: "seework.artk1.palette", artk2: "seework.artk2.palette", artk3: "seework.artk3.palette" };
/** كل تصاميم الكمبيوتر لها أنماط؛ الجوال (بدون تصميم) ما له */
export const hasPalettes = (design: Design | undefined): design is PaletteDesign => design !== undefined && design in PALETTES;

/** مفاتيح الاختيار قبل تغيير المعرّف: ARTK3 كان artk4 لين 0.4.0-beta.32 */
const OLD_KEYS: Partial<Record<PaletteDesign, string>> = { artk3: "seework.artk4.palette" };

/** نمط محذوف أو مجهول يرجع للأساسي. الاختيار المحفوظ بالمفتاح القديم ينتقل للجديد مرة وحدة */
export function storedPalette(design: PaletteDesign): PaletteId {
  let saved = lsGet(PALETTE_KEYS[design]);
  const old = OLD_KEYS[design];
  if (saved === null && old) {
    saved = lsGet(old);
    if (saved !== null) lsSet(PALETTE_KEYS[design], saved);
  }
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
