import { createContext, useCallback, useState } from "react";
import { lsGet, lsSet } from "../sessionUi";
import { applyCorners } from "./corners";
import { applyPalette } from "./palettes";

/**
 * تصميم الواجهة على الكمبيوتر. كل واحد له هيكله، والصفحات والبيانات نفسها:
 * - ARTK1 (الأساسي، ArtkShell.tsx): ألواح عائمة، وقائمة جانبية موحّدة، ولوحة البيئة. نفس ألوان SeeWork.
 * - ARTK2 (Artk2Shell.tsx): بدون قائمة جانبية؛ المحادثات تبويبات فوق، والبحث والصفحات في شريط عائم على الجنب. زوايا دائرية.
 * - ARTK3 (Artk3Shell.tsx): إطار ملوّن، وشريط مشاريع على الجنب، ومحادثات المشروع بطاقات فوق ورقة المحتوى.
 * ينكتب data-design على الجذر، وألوان وخطوط ARTK2 وARTK3 في artk2.css وartk3.css. أنماط ألوانهم في palettes.ts.
 */
export type Design = "artk1" | "artk2" | "artk3";
export const DESIGN_KEY = "seework.design";
/** الترتيب نفسه في كل القوائم: الأساسي أول */
export const DESIGNS: readonly Design[] = ["artk1", "artk2", "artk3"];
export const DEFAULT_DESIGN: Design = "artk1";
export const DESIGN_NAMES: Record<Design, string> = { artk1: "ARTK1", artk2: "ARTK2", artk3: "ARTK3" };

/** معرّفات قديمة لتصاميم باقية: ARTK3 كان artk4 لين 0.4.0-beta.32 */
const RENAMED: Readonly<Record<string, Design>> = { artk4: "artk3" };

export function storedDesign(): Design {
  // معرّف قديم: يتبدّل بالجديد مرة وحدة. بدون اختيار، أو تصميم محذوف: الأساسي
  let saved = lsGet(DESIGN_KEY);
  const renamed = saved === null ? undefined : RENAMED[saved];
  if (renamed) {
    lsSet(DESIGN_KEY, renamed);
    saved = renamed;
  }
  return DESIGNS.find((d) => d === saved) ?? DEFAULT_DESIGN;
}

export function applyDesign(design: Design, root: { dataset: DOMStringMap; style?: CSSStyleDeclaration } = document.documentElement) {
  root.dataset.design = design;
  applyPalette(root);
  applyCorners(design, root);
}

/** قبل أول رسم حتى ما يومض التصميم الثاني */
export function initDesign() {
  applyDesign(storedDesign());
}

export function useDesign(): [Design, (d: Design) => void] {
  const [design, setDesign] = useState<Design>(storedDesign);
  const set = useCallback((next: Design) => {
    setDesign(next);
    lsSet(DESIGN_KEY, next);
    applyDesign(next);
  }, []);
  return [design, set];
}

/** الصفحات داخل هياكل ARTK (ArtkShell وArtk2Shell وArtk3Shell تعطيها true): نفس البيانات بتخطيط ARTK */
export const ArtkUi = createContext(false);
