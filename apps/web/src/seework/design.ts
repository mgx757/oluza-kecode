import { createContext, useCallback, useState } from "react";
import { lsGet, lsSet } from "../sessionUi";

/**
 * تصميم الواجهة على الكمبيوتر: ARTK1 (الأساسي) أو SeeWork (خيار في الإعدادات). ARTK1 (الإطار المُدمج: ألواح عائمة بزوايا
 * مدوّرة فوق خلفية أغمق، وقائمة جانبية موحّدة بأسماء الأقسام، ولوحة البيئة يسار المحادثة).
 * نفس ألوان SeeWork وخطوطه، فالاختيار يغيّر الهيكل والأشكال بس. ينكتب data-design على الجذر.
 */
export type Design = "seework" | "artk1";
export const DESIGN_KEY = "kecode.design";
/** الترتيب نفسه في قائمة الإعدادات: الأساسي أول */
export const DESIGNS: readonly Design[] = ["artk1", "seework"];
export const DEFAULT_DESIGN: Design = "artk1";

export function storedDesign(): Design {
  // اللي اختار SeeWork بنفسه يبقى عليه؛ غير كذا (بدون اختيار أو قيمة مجهولة) الأساسي
  const saved = lsGet(DESIGN_KEY);
  return DESIGNS.find((d) => d === saved) ?? DEFAULT_DESIGN;
}

export function applyDesign(design: Design, root: { dataset: DOMStringMap } = document.documentElement) {
  root.dataset.design = design;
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

/** الصفحات داخل هيكل ARTK1 (ArtkShell يعطيها true): نفس البيانات بتخطيط تصميم ARTK1 */
export const ArtkUi = createContext(false);
