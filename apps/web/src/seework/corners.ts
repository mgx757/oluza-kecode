import { useSyncExternalStore } from "react";
import { lsGet, lsSet } from "../sessionUi";
import type { Design } from "./design";

/** حدّة الزوايا لكل تصميم: 0 = حادة، و100 = زوايا التصميم نفسه. تنكتب --corner على الجذر، وكل الزوايا مضروبة فيها */
const DEFAULTS: Readonly<Record<Design, number>> = { artk1: 0, artk2: 100, artk3: 100 };
export const cornersKey = (design: Design) => `seework.${design}.corners`;

export function storedCorners(design: Design): number {
  const saved = lsGet(cornersKey(design));
  const n = saved === null || saved.trim() === "" ? NaN : Number(saved);
  return n >= 0 && n <= 100 ? n : DEFAULTS[design];
}

type Root = { style?: { setProperty(name: string, value: string): void } };
export function applyCorners(design: Design, root: Root = document.documentElement) {
  root.style?.setProperty("--corner", String(storedCorners(design) / 100));
}

const listeners = new Set<() => void>();
export function setCorners(design: Design, value: number) {
  lsSet(cornersKey(design), String(Math.min(100, Math.max(0, Math.round(value)))));
  applyCorners(design);
  for (const l of listeners) l();
}
export function useCorners(design: Design): number {
  const read = () => storedCorners(design);
  return useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), read, read);
}
