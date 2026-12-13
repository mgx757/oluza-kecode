import { lsGet, lsSet } from "./sessionUi";

/** classic: الأصلي. v2: الشكل الجديد (تجريبي). seework: تصميم SeeWork (تجريبي، S2) ويرث قواعد v2 */
export type Skin = "classic" | "v2" | "seework";
export const SKINS: readonly Skin[] = ["classic", "v2", "seework"];
const KEY = "kecode.skin";

function isSkin(value: string | null | undefined): value is Skin {
  return value === "classic" || value === "v2" || value === "seework";
}

const listeners = new Set<() => void>();

/** يشترك في تغيّر الثيم (واجهة SeeWork تنرسم بدل الهيكل القديم بدون إعادة تحميل) */
export function onSkinChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** نافذة سطح المكتب: شكل SeeWork بدون إطار (الشريط العلوي وأزرار النافذة من الواجهة)، والباقي بإطار ويندوز */
function syncWindowStyle(skin: Skin) {
  const bridge = typeof window !== "undefined" ? (window as { kecode?: { setWindowStyle?: (style: string) => Promise<boolean> } }).kecode : undefined;
  void bridge?.setWindowStyle?.(skin === "seework" ? "seework" : "native")?.catch(() => {});
}

function applySkin(skin: Skin) {
  if (skin === "classic") delete document.documentElement.dataset.skin;
  else document.documentElement.dataset.skin = skin;
  syncWindowStyle(skin);
  for (const listener of listeners) listener();
}

/** ?skin=v2 أو ?skin=seework معاينة لهذا الرابط بس. الاختيار من الإعدادات بس اللي ينحفظ */
function previewSkin(): Skin | null {
  const value = new URLSearchParams(window.location.search).get("skin");
  return value === "v2" || value === "seework" ? value : null;
}

export function initSkin() {
  const saved = lsGet(KEY);
  applySkin(previewSkin() ?? (isSkin(saved) ? saved : "classic"));
}

export function activeSkin(): Skin {
  const value = typeof document !== "undefined" ? document.documentElement.dataset.skin : undefined;
  return value === "v2" || value === "seework" ? value : "classic";
}

/** الثيمات اللي تستخدم قواعد skin-v2.css (الحركة، والزجاج أو الأسطح الصلبة) */
export function isModernSkin(skin: Skin = activeSkin()): boolean {
  return skin !== "classic";
}

export function selectSkin(skin: Skin) {
  applySkin(skin);
  lsSet(KEY, skin);
  const url = new URL(window.location.href);
  if (url.searchParams.has("skin")) {
    url.searchParams.delete("skin");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }
}

const GLASS_KEY = "kecode.glass";

/** «تقليل الشفافية»: kecode.glass = "off" يرجّع أسطح الشكل الجديد صلبة (الافتراضي: زجاج) */
export function glassOff(): boolean {
  return lsGet(GLASS_KEY) === "off";
}

function applyGlass(off: boolean) {
  if (off) document.documentElement.dataset.glass = "off";
  else delete document.documentElement.dataset.glass;
}

export function initGlass() {
  applyGlass(glassOff());
}

export function setGlassOff(off: boolean) {
  applyGlass(off);
  lsSet(GLASS_KEY, off ? "off" : "on");
}
