/**
 * رابط خارجي نقدر نحطه في href: http أو https أو mailto بس. javascript: وfile: وdata: وغيرها (أو رابط ما ينقرأ) = undefined،
 * فالرابط ما ينرسم. الروابط من الخادم (طلب الدمج، رابط تسجيل الدخول) أصلها أدوات خارجية، فما نثق بشكلها.
 */
export function externalHref(url: unknown): string | undefined {
  if (typeof url !== "string" || !url.trim()) return undefined;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** rel لكل رابط يفتح في نافذة ثانية */
export const EXTERNAL_REL = "noopener noreferrer";
