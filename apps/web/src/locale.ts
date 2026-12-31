import { isEnglish } from "./composerLocale";
import { keepPage } from "./resumePage";
import { lsGet, lsSet } from "./sessionUi";

/** لغة الواجهة: العربية (الافتراضي) أو الإنجليزية. النصوص تختار لغتها بـ composerText (tx) من lang في <html> */
export type Lang = "ar" | "en";
export const LANG_KEY = "seework.lang";

function applyLang(lang: Lang) {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "en" ? "ltr" : "rtl";
}

/** ?lang=en (أو ar) يجرّب اللغة لهذا الرابط فقط؛ الاختيار من الإعدادات هو اللي ينحفظ */
export function initLocale() {
  const preview = new URLSearchParams(window.location.search).get("lang");
  applyLang(preview === "en" || preview === "ar" ? preview : lsGet(LANG_KEY) === "en" ? "en" : "ar");
}

export const activeLang = (): Lang => (isEnglish() ? "en" : "ar");

/** يحفظ اللغة ويعيد تحميل الصفحة: النصوص تنحسب وقت العرض، والتحميل يضمن إن كل الواجهة تبدّلت مع الاتجاه */
export function selectLang(lang: Lang) {
  lsSet(LANG_KEY, lang);
  keepPage();
  const url = new URL(window.location.href);
  url.searchParams.delete("lang");
  window.location.replace(url.pathname + url.search + url.hash);
}
