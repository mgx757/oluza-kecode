import { useLayoutEffect, useRef, type HTMLAttributes } from "react";

type Span = { left: number; right: number };
/** كم تتحرك القائمة بالعرض عشان تبقى داخل مربع الكتابة */
export const popoverShift = (pop: Span, box: Span) =>
  pop.left < box.left ? box.left - pop.left : pop.right > box.right ? Math.max(box.left - pop.left, box.right - pop.right) : 0;

/**
 * قائمة من شريط مربع الكتابة: تنفتح فوق زرها (CSS)، وهنا نرجّعها لو طلعت برا المربع ونحد طولها بالمساحة اللي فوقها.
 * على الجوال ورقة ثابتة من تحت، فما نلمسها.
 */
export function ComposerPopover({ className = "", ...rest }: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const box = el?.closest(".command-composer");
    if (!el || !box) return;
    const fit = () => {
      el.style.translate = el.style.maxBlockSize = "";
      if (getComputedStyle(el).position !== "absolute") return;
      const pop = el.getBoundingClientRect();
      const top = el.closest(".chat")?.getBoundingClientRect().top ?? 0;
      el.style.translate = `${popoverShift(pop, box.getBoundingClientRect())}px`;
      el.style.maxBlockSize = `${Math.max(160, Math.min(440, pop.bottom - top - 8))}px`;
    };
    fit();
    const seen = new ResizeObserver(fit);
    seen.observe(box);
    return () => seen.disconnect();
  }, []);
  return <div ref={ref} className={`composer-popover ${className}`.trim()} {...rest} />;
}
