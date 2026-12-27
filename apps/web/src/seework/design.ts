import { createContext, useCallback, useState } from "react";
import { lsGet, lsSet } from "../sessionUi";
import { applyPalette, storedPalette } from "./artk2Palettes";

/**
 * تصميم الواجهة على الكمبيوتر. كل واحد له هيكله، والصفحات والبيانات نفسها:
 * - ARTK1 (الأساسي، ArtkShell.tsx): ألواح عائمة، وقائمة جانبية موحّدة، ولوحة البيئة. نفس ألوان SeeWork.
 * - ARTK2 (Artk2Shell.tsx): بدون قائمة جانبية؛ المحادثات تبويبات فوق، والبحث والصفحات في شريط عائم على الجنب. ألوان Mocha ودائري.
 * - ARTK4 (Artk4Shell.tsx): إطار بنفسجي، وشريط مشاريع على الجنب، ومحادثات المشروع بطاقات فوق ورقة المحتوى.
 * - ARTK3 (Shell.tsx، واسمه المحفوظ seework): الشكل السابق، من الإعدادات بس.
 * ينكتب data-design على الجذر، وألوان وخطوط ARTK2 وARTK4 في artk2.css وartk4.css. أنماط ألوان ARTK2 في artk2Palettes.ts.
 */
export type Design = "seework" | "artk1" | "artk2" | "artk4";
export const DESIGN_KEY = "seework.design";
/** التصاميم في قوائم التبديل السريع (DesignRow)؛ SeeWork من الإعدادات بس */
export const ARTK_DESIGNS: readonly Design[] = ["artk1", "artk2", "artk4"];
/** الترتيب نفسه في قائمة الإعدادات: الأساسي أول */
export const DESIGNS: readonly Design[] = ["artk1", "artk2", "seework", "artk4"];
export const DEFAULT_DESIGN: Design = "artk1";
export const DESIGN_NAMES: Record<Design, string> = { artk1: "ARTK1", artk2: "ARTK2", artk4: "ARTK4", seework: "ARTK3" };
/** ما تعرض نقطة «متصل» الخضراء. الانقطاع يطلع شريطه المعتاد في كل التصاميم */
export const hidesConnDot = (d: Design) => d !== "artk1" && d !== "seework";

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
  applyPalette(storedPalette());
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

/** الصفحات داخل هياكل ARTK (ArtkShell وArtk2Shell وArtk4Shell تعطيها true): نفس البيانات بتخطيط ARTK */
export const ArtkUi = createContext(false);
