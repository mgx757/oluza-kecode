import { useLayoutEffect, useRef } from "react";

/**
 * فاصل ينسحب بالماوس أو بالأسهم. المقاس متغيّر CSS على الأب (--name)، فما يعيد رسم المحادثة وقت السحب.
 * ضغطتين ترجّعه للأصل. المقاس محفوظ على هذا الجهاز.
 */
export function DragBar(props: { name: string; axis: "x" | "y"; label: string; /** القسم اللي يتغيّر مقاسه: قبل الفاصل أو بعده */ of: "previous" | "next"; min: number; /** أقل مساحة تبقى لباقي الأب */ rest: number }) {
  const { name, axis } = props;
  const ref = useRef<HTMLDivElement>(null);
  const key = `seework.size.${name}`;
  const target = () => (props.of === "previous" ? ref.current?.previousElementSibling : ref.current?.nextElementSibling) ?? null;
  const apply = (px: number | null) => ref.current?.parentElement?.style[px === null ? "removeProperty" : "setProperty"](`--${name}`, px === null ? "" : `0 1 ${px}px`);
  const measure = () => {
    const r = target()?.getBoundingClientRect();
    return r ? (axis === "x" ? r.width : r.height) : 0;
  };
  const resize = (px: number) => {
    const box = ref.current?.parentElement?.getBoundingClientRect();
    if (!box) return;
    const next = Math.round(Math.max(props.min, Math.min(px, (axis === "x" ? box.width : box.height) - props.rest)));
    apply(next);
    ref.current?.setAttribute("aria-valuenow", String(next));
    return next;
  };
  const save = (px: number | null | undefined) => {
    try {
      if (px === null) localStorage.removeItem(key);
      else if (px !== undefined) localStorage.setItem(key, String(px));
    } catch { /* ما فيه تخزين: يبقى لين تنقفل الصفحة */ }
  };
  useLayoutEffect(() => {
    let saved = NaN;
    try { saved = Number(localStorage.getItem(key) ?? NaN); } catch { /* الأصل */ }
    if (saved > 0) apply(saved);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** الجهة اللي يكبر معها القسم: يمين أو يسار حسب اتجاه الصفحة */
  const sign = () => (props.of === "previous" ? 1 : -1) * (axis === "x" && ref.current && getComputedStyle(ref.current).direction === "rtl" ? -1 : 1);
  return (
    <div
      ref={ref}
      className="drag-bar"
      data-axis={axis}
      role="separator"
      tabIndex={0}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={props.label}
      title={props.label}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const bar = e.currentTarget;
        const from = axis === "x" ? e.clientX : e.clientY;
        const size = measure();
        const dir = sign();
        let last: number | undefined;
        const move = (m: PointerEvent) => { last = resize(size + ((axis === "x" ? m.clientX : m.clientY) - from) * dir); };
        const end = () => {
          bar.removeEventListener("pointermove", move);
          bar.removeEventListener("pointerup", end);
          bar.removeEventListener("pointercancel", end);
          bar.removeAttribute("data-on");
          save(last);
        };
        bar.setPointerCapture(e.pointerId);
        bar.dataset.on = "";
        bar.addEventListener("pointermove", move);
        bar.addEventListener("pointerup", end);
        bar.addEventListener("pointercancel", end);
      }}
      onDoubleClick={() => {
        apply(null);
        save(null);
      }}
      onKeyDown={(e) => {
        const step = axis === "x" ? { ArrowRight: 24, ArrowLeft: -24 }[e.key] : { ArrowDown: 24, ArrowUp: -24 }[e.key];
        if (!step) return;
        e.preventDefault();
        save(resize(measure() + step * sign()));
      }}
    />
  );
}
