import { useCallback, useState } from "react";

export type Theme = "dark" | "light";
const KEY = "seework.theme";

function stored(): Theme {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/** الوضع الداكن هو الافتراضي؛ الفاتح عبر data-theme="light" على الجذر */
export function applyTheme(theme: Theme) {
  if (theme === "light") document.documentElement.setAttribute("data-theme", "light");
  else document.documentElement.removeAttribute("data-theme");
}

/** نطبّق الوضع المحفوظ قبل أول رسم حتى ما يومض الوضع الخطأ */
export function initTheme() {
  applyTheme(stored());
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(stored);
  const set = useCallback((t: Theme) => {
    setTheme(t);
    applyTheme(t);
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* المتصفح يمنع التخزين */
    }
  }, []);
  return [theme, set];
}

/* ── المظهر الزجاجي: مفعّل افتراضياً، ويُحفظ مثل الوضع. data-glass="on|off" على الجذر يشغّل glass.css،
   وطلب النظام «تقليل الشفافية» يطفّيه ويضيف .glass-reduced (أسطح صلبة) مهما كان الاختيار ── */
const GLASS_KEY = "seework.glass";
type GlassStore = Pick<Storage, "getItem" | "setItem">;
type MatchMedia = (q: string) => { matches: boolean };

function store(): GlassStore | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function loadGlass(s: GlassStore | undefined = store()): boolean {
  try {
    return s?.getItem(GLASS_KEY) !== "off";
  } catch {
    return true;
  }
}

export function saveGlass(on: boolean, s: GlassStore | undefined = store()) {
  try {
    s?.setItem(GLASS_KEY, on ? "on" : "off");
  } catch {
    /* المتصفح يمنع التخزين */
  }
}

export const REDUCED_TRANSPARENCY = "(prefers-reduced-transparency: reduce)";
export function prefersReducedTransparency(mm: MatchMedia | undefined = globalThis.matchMedia?.bind(globalThis)): boolean {
  return !!mm?.(REDUCED_TRANSPARENCY).matches;
}

export function applyGlass(on: boolean, root: Pick<HTMLElement, "setAttribute" | "classList"> = document.documentElement, reduced = prefersReducedTransparency()) {
  root.setAttribute("data-glass", on && !reduced ? "on" : "off");
  root.classList.toggle("glass-reduced", reduced);
}

export function initGlass() {
  applyGlass(loadGlass());
  // لو غيّر المستخدم إعداد النظام والتطبيق مفتوح
  globalThis.matchMedia?.(REDUCED_TRANSPARENCY).addEventListener?.("change", () => applyGlass(loadGlass()));
}

export function useGlass(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState<boolean>(() => loadGlass());
  const set = useCallback((v: boolean) => {
    setOn(v);
    applyGlass(v);
    saveGlass(v);
  }, []);
  return [on, set];
}
