import { useCallback, useState } from "react";
import { lsGet, lsSet } from "../sessionUi";

/**
 * تأثير الزجاج (glass.css): الاختيار ينحفظ في المتصفح، وdata-glass="on" ينكتب على الجذر بس لو النظام والمتصفح يسمحون.
 * الشروط تنفحص هنا مو بـ @media not (…): متصفح ما يعرف prefers-reduced-transparency (Safari مثلاً) يعتبر النفي غير صحيح،
 * فالزجاج ما كان يطلع فيه أبداً. matchMedia يرجّع false للتفضيل المجهول، وهذا المطلوب.
 */
const KEY = "seework.glass";
export const SOLID_QUERIES = ["(prefers-reduced-transparency: reduce)", "(prefers-contrast: more)", "(forced-colors: active)"] as const;

export interface GlassEnv {
  matches: (query: string) => boolean;
  supports: (condition: string) => boolean;
}
const browserEnv: GlassEnv = {
  matches: (query) => window.matchMedia(query).matches,
  supports: (condition) => CSS.supports(condition),
};

export const glassChosen = () => lsGet(KEY) === "on";

/** يرسم الزجاج؟ الاختيار شغّال، وما فيه تفضيل يطلب أسطح صلبة، والمتصفح يدعم backdrop-filter */
export function glassActive(chosen: boolean, env: GlassEnv): boolean {
  return chosen && !SOLID_QUERIES.some(env.matches) && (env.supports("(backdrop-filter: blur(1px))") || env.supports("(-webkit-backdrop-filter: blur(1px))"));
}

export function applyGlass(chosen: boolean, env: GlassEnv = browserEnv, root: { dataset: DOMStringMap } = document.documentElement) {
  if (glassActive(chosen, env)) root.dataset.glass = "on";
  else delete root.dataset.glass;
}

/** قبل أول رسم، ويتابع تفضيلات النظام لو تغيّرت والواجهة مفتوحة */
export function initGlass() {
  applyGlass(glassChosen());
  for (const query of SOLID_QUERIES) window.matchMedia(query).addEventListener("change", () => applyGlass(glassChosen()));
}

export function useGlass(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(glassChosen);
  const set = useCallback((next: boolean) => {
    setOn(next);
    lsSet(KEY, next ? "on" : "off");
    applyGlass(next);
  }, []);
  return [on, set];
}
