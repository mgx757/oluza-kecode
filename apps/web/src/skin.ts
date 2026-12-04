import { lsGet, lsSet } from "./sessionUi";

export type Skin = "classic" | "v2";
const KEY = "kecode.skin";

function applySkin(skin: Skin) {
  if (skin === "v2") document.documentElement.dataset.skin = skin;
  else delete document.documentElement.dataset.skin;
}

/** A preview applies to this URL. Only an explicit choice in Settings is saved. */
export function initSkin() {
  const preview = new URLSearchParams(window.location.search).get("skin") === "v2";
  applySkin(preview || lsGet(KEY) === "v2" ? "v2" : "classic");
}

export function activeSkin(): Skin {
  return typeof document !== "undefined" && document.documentElement.dataset.skin === "v2" ? "v2" : "classic";
}

export function selectSkin(skin: Skin) {
  applySkin(skin);
  lsSet(KEY, skin);
  const url = new URL(window.location.href);
  if (url.searchParams.get("skin") === "v2") {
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
