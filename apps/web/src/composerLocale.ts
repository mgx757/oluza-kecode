import { toEnglish } from "@seework/shared";

/** الواجهة إنجليزية لما lang في <html> يبدأ بـ en (تضبطه initLocale في locale.ts) */
export function isEnglish(): boolean {
  return typeof document !== "undefined" && /^en(?:-|$)/i.test(document.documentElement.lang);
}

/** لغة Intl للتواريخ والأوقات حسب لغة الواجهة: أرقام غربية وتقويم ميلادي في اللغتين */
export const dateLocale = () => (isEnglish() ? "en-US" : "ar-SA-u-ca-gregory-nu-latn");

export function composerText(arabic: string, english: string): string {
  return isEnglish() ? english : arabic;
}

/** مثل composerText لأي قيمة (نص فيه عناصر JSX مثلاً) */
export function pick<T>(arabic: T, english: T): T {
  return isEnglish() ? english : arabic;
}

/** رسالة من الخادم (خطأ، تنبيه، نتيجة git…) بلغة الواجهة: الخادم يكتب بالعربي، والإنجليزي يترجم عبر الكتالوج المشترك */
export function serverText(text: string): string;
export function serverText(text: string | null | undefined): string | null | undefined;
export function serverText(text: string | null | undefined): string | null | undefined {
  return typeof text === "string" && isEnglish() ? toEnglish(text) : text;
}
