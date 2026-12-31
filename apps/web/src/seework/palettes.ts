import { useSyncExternalStore } from "react";
import { lsGet, lsSet } from "../sessionUi";
import type { Design } from "./design";
import spec from "./palettes.json";

/**
 * ألوان الواجهة: اختيار واحد للتصاميم الثلاثة، فتبديل التصميم يغيّر الشكل بس. ينكتب data-palette على الجذر.
 * الألوان في palettes.json، وpalettes.css يتولّد منها (scripts/gen-palettes.mjs).
 */
export type PaletteId = (typeof spec.palettes)[number]["id"];
type Palette = { id: PaletteId; name: string; swatch: readonly [string, string, string] };

const hex = (t: string) => "#" + t.split(" ").map((n) => Number(n).toString(16).padStart(2, "0")).join("");
/** أول واحد هو الأساسي. swatch = الدائرة في قوائم الاختيار: تدرّج النمط الداكن (--a2-grad)، إلا اللي كتب دائرته بنفسه */
export const PALETTES: readonly Palette[] = spec.palettes.map((p) => ({ id: p.id, name: p.name, swatch: ("swatch" in p ? p.swatch : [p.grad.dark[0]!, hex(p.dark.primary), p.grad.dark[1]!]) as [string, string, string] }));
export const PALETTE_KEY = "seework.palette";
/** كل تصاميم الكمبيوتر لها ألوان؛ الجوال (بدون تصميم) ما له */
export const hasPalettes = (design: Design | undefined): design is Design => design !== undefined;

const known = (id: string | null) => PALETTES.find((p) => p.id === id)?.id;

/**
 * لين 0.4.0-beta.33 كان لكل تصميم لونه: لون التصميم المفتوح يصير لون الكل مرة وحدة، فما يتغيّر شي على اللي يحدّث.
 * artk4 معرّف ARTK3 القديم. بدون اختيار: اللون الأساسي للتصميم وقتها.
 */
function fromOldChoice(): PaletteId | undefined {
  const design = lsGet("seework.design");
  const keys = design === "artk3" || design === "artk4" ? ["artk3", "artk4"] : [design === "artk2" ? "artk2" : "artk1"];
  for (const k of keys) {
    const old = known(lsGet(`seework.${k}.palette`));
    if (old) return old;
  }
  return design === "artk2" ? "ocean" : design === "artk3" || design === "artk4" ? "purple" : undefined;
}

/** نمط محذوف أو مجهول يرجع للأساسي */
export function storedPalette(): PaletteId {
  const saved = lsGet(PALETTE_KEY);
  if (saved !== null) return known(saved) ?? PALETTES[0]!.id;
  // ينحفظ حتى لو ما اختار شي: وإلا يتغيّر اللون بعد إعادة الفتح لو بدّل التصميم
  const first = fromOldChoice() ?? PALETTES[0]!.id;
  lsSet(PALETTE_KEY, first);
  return first;
}

let current: PaletteId | null = null;
const listeners = new Set<() => void>();
const read = () => (current ??= storedPalette());

export function applyPalette(root: { dataset: DOMStringMap } = document.documentElement) {
  root.dataset.palette = read();
}

export function setPalette(next: PaletteId) {
  current = next;
  lsSet(PALETTE_KEY, next);
  applyPalette();
  for (const fn of listeners) fn();
}

/** قائمة التطبيق والإعدادات يعرضون نفس الاختيار */
export function usePalette(): PaletteId {
  return useSyncExternalStore((fn) => (listeners.add(fn), () => listeners.delete(fn)), read, read);
}
