import type { SwPage } from "./seework/Shell";

/** الصفحة المفتوحة، عشان إعادة التحميل لتبديل اللغة ترجع لها بدل المحادثة */
export interface OpenPage {
  page: SwPage;
  /** مجلد المشروع لصفحة «المشروع» */
  dir: string;
}
const KEY = "seework.resume";
let open: OpenPage | null = null;
export const trackPage = (now: OpenPage) => void (open = now);

export function keepPage() {
  try {
    if (open) sessionStorage.setItem(KEY, JSON.stringify(open));
  } catch { /* ما فيه تخزين: ترجع للمحادثة */ }
}
export function keptPage(): OpenPage | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Partial<OpenPage> | null;
    return v && typeof v.page === "string" && typeof v.dir === "string" && (v.page !== "project" || v.dir) ? { page: v.page, dir: v.dir } : null;
  } catch {
    return null;
  }
}
/** لمرة وحدة: فتح التطبيق بعدها يبدأ من المحادثة مثل العادة */
export function dropKeptPage() {
  try {
    sessionStorage.removeItem(KEY);
  } catch { /* نفس الشي */ }
}
