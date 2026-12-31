import { useEffect, useState } from "react";

/**
 * حدّ الجوال: نفس 760px المستخدم في CSS (styles.css, skin-v2.css, mobile.css).
 * 768 (آيباد عمودي) يبقى بتخطيط سطح المكتب.
 */
export const MOBILE_MAX_WIDTH = 760;
export const MOBILE_QUERY = `(max-width: ${MOBILE_MAX_WIDTH}px)`;

export function isMobileWidth(width: number): boolean {
  return width > 0 && width <= MOBILE_MAX_WIDTH;
}

function currentMobile(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") return window.matchMedia(MOBILE_QUERY).matches;
  return isMobileWidth(window.innerWidth);
}

/** true تحت حد الجوال؛ يتحدّث مع تغيّر العرض (تدوير الجهاز، تغيير حجم النافذة) */
export function useMobile(): boolean {
  const [mobile, setMobile] = useState(currentMobile);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(MOBILE_QUERY);
    const on = () => setMobile(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return mobile;
}

/**
 * ارتفاع لوحة المفاتيح تقريباً: الفرق بين النافذة والجزء الظاهر (visualViewport).
 * أقل من 80px نعتبره صفر (شريط عنوان المتصفح يتحرك، مو كيبورد).
 */
export function keyboardInset(innerHeight: number, viewport: { height: number; offsetTop: number } | null | undefined): number {
  if (!viewport) return 0;
  const inset = Math.round(innerHeight - viewport.height - viewport.offsetTop);
  return inset >= 80 ? inset : 0;
}

/**
 * يكتب --kb على الجذر (بكسل) لما تطلع لوحة المفاتيح، عشان mobile.css يرفع مربع الكتابة فوقها.
 * يشتغل على الجوال بس؛ على سطح المكتب ما يلمس شي.
 */
export function useKeyboardInset(enabled: boolean) {
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    if (!enabled || !vv) return;
    const update = () => {
      const kb = keyboardInset(window.innerHeight, vv);
      root.style.setProperty("--kb", `${kb}px`);
      root.classList.toggle("kb-open", kb > 0);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      root.style.removeProperty("--kb");
      root.classList.remove("kb-open");
    };
  }, [enabled]);
}

/** true لما ينطبق الاستعلام (مثل "(max-width: 1099px)")، ويتحدّث مع تغيير حجم النافذة */
export function useMediaQuery(query: string): boolean {
  const read = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [on, setOn] = useState(read);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const change = () => setOn(mq.matches);
    change();
    mq.addEventListener("change", change);
    return () => mq.removeEventListener("change", change);
  }, [query]);
  return on;
}
