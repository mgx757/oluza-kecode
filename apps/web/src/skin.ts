import { lsGet, lsSet } from "./sessionUi";

/**
 * SeeWork هو الشكل الوحيد. على الكمبيوتر يرسم واجهة SeeWork، وعلى الجوال (بدون تخطيط SeeWork بعد)
 * الهيكل القديم بألوان SeeWork وقواعد skin-v2.css.
 */
const KEY = "seework.skin";

/** نافذة سطح المكتب بدون إطار: الشريط العلوي وأزرار النافذة من واجهة SeeWork */
function syncWindowStyle() {
  const bridge = typeof window !== "undefined" ? (window as { seework?: { setWindowStyle?: (style: string) => Promise<boolean> } }).seework : undefined;
  void bridge?.setWindowStyle?.("seework")?.catch(() => {});
}

export function initSkin() {
  document.documentElement.dataset.skin = "seework";
  syncWindowStyle();
  // ترحيل: اختيار محفوظ قديم (classic أو v2) يصير seework
  if (lsGet(KEY) !== "seework") lsSet(KEY, "seework");
}
