/** يضيف .is-scrolling على الحاوية 800ms أثناء التمرير: الشريط يوضح وقتها ثم يخفت */
export function installScrollingFlag(): void {
  const timers = new WeakMap<Element, number>();
  document.addEventListener(
    "scroll",
    (e) => {
      const t = e.target;
      const el = t instanceof Element ? t : document.documentElement;
      el.classList.add("is-scrolling");
      window.clearTimeout(timers.get(el));
      timers.set(el, window.setTimeout(() => el.classList.remove("is-scrolling"), 800));
    },
    { capture: true, passive: true },
  );
}
