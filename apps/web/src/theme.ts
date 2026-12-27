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
/** لون شريط النظام في الجوال والتطبيق المثبّت (نفس --surface) */
export const THEME_COLORS: Record<Theme, string> = { dark: "#0a0f14", light: "#f6f8f7" };

export function applyTheme(theme: Theme) {
  if (theme === "light") document.documentElement.setAttribute("data-theme", "light");
  else document.documentElement.removeAttribute("data-theme");
  // شريط النظام يتبع وضع الواجهة المختار، مو وضع الجهاز
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    m.removeAttribute("media");
    m.content = THEME_COLORS[theme];
  });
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
