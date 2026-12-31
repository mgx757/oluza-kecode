/**
 * شريط محادثات يتمرّر بالعرض (تبويبات ARTK2 وبطاقات ARTK3). لو زادت عن العرض يطلع سهمين على طرفيه،
 * ويتمرّر بعد بعجلة الماوس وبالسحب. scrollLeft في العربي سالب، فنحسب المسافة بقيمته المطلقة.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Ms } from "./Ms";
import { L } from "./strings";

/** أقل من كذا ضغطة مو سحب */
const DRAG_PX = 6;

/** ثمان تبويبات تعبّي العرض، ومن التاسع يبدأ التمرير. الأقل من ثمان بنفس العرض */
export const TABS_ON_SCREEN = 8;
/** عرض التبويب من عرض الشريط (cqi)؛ gap بين التبويبات، وafter = اللي جنبها في نفس الشريط (زر محادثة جديدة) */
export const tabWidth = (count: number, gap: number, after: number): string => {
  const arrows = count > TABS_ON_SCREEN ? 2 * 36 : 0;
  return `max(88px, calc((100cqi - ${gap * (TABS_ON_SCREEN - 1) + after + arrows}px) / ${TABS_ON_SCREEN}))`;
};

export function edges(el: { scrollLeft: number; scrollWidth: number; clientWidth: number }): { over: boolean; start: boolean; end: boolean } {
  const at = Math.abs(el.scrollLeft);
  const max = el.scrollWidth - el.clientWidth;
  return { over: max > 1, start: at <= 1, end: at >= max - 1 };
}

export function ScrollStrip(props: {
  strip: RefObject<HTMLDivElement>;
  label: string;
  className: string;
  buttonClass: string;
  /** اسم خاصية data للأنماط */
  mark: "data-artk2-tabs" | "data-artk3-cards";
  children: ReactNode;
}) {
  const { strip } = props;
  const [at, setAt] = useState({ over: false, start: true, end: true });
  const measure = useCallback(() => {
    const el = strip.current;
    if (!el) return;
    const next = edges(el);
    setAt((cur) => (cur.over === next.over && cur.start === next.start && cur.end === next.end ? cur : next));
  }, [strip]);
  // عدد التبويبات وأسماؤها يتغيّرون مع كل رسم
  useEffect(measure);
  useEffect(() => {
    const el = strip.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // الأسهم تطلع بعد ما ينفتح التبويب فتضيّق الشريط: المفتوح يبقى ظاهر كامل
    const seen = new ResizeObserver(() => {
      measure();
      el.querySelector('[aria-current="page"], [aria-current="true"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [strip, measure]);
  // React يسجّل العجلة passive، فما ينفع preventDefault منه
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!edges(el).over || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      el.scrollLeft += getComputedStyle(el).direction === "rtl" ? -e.deltaY : e.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [strip]);

  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const step = (dir: 1 | -1) => {
    const el = strip.current;
    if (!el) return;
    const rtl = getComputedStyle(el).direction === "rtl";
    el.scrollBy({ left: dir * (rtl ? -1 : 1) * el.clientWidth * 0.7, behavior: "smooth" });
  };
  const arrow = (dir: 1 | -1, label: string, off: boolean) => (
    <button type="button" title={label} aria-label={label} disabled={off} className={props.buttonClass} onClick={() => step(dir)}>
      <Ms n={dir === 1 ? "chevron_left" : "chevron_right"} className="text-icon-md ms-flip" />
    </button>
  );
  return (
    <div className="sw-nodrag min-w-0 flex items-center [&>button]:shrink-0">
      {at.over && arrow(-1, L.tabsBefore, at.start)}
      <div
        ref={strip}
        role="group"
        aria-label={props.label}
        {...{ [props.mark]: "" }}
        className={`${props.className} min-w-0 overflow-x-auto`}
        onScroll={measure}
        onPointerDown={(e) => {
          dragged.current = false;
          if (e.button === 0 && e.pointerType === "mouse" && !(e.target instanceof HTMLInputElement)) drag.current = { x: e.clientX, left: e.currentTarget.scrollLeft, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          // انفكّ الزر برّا الشريط
          if (!(e.buttons & 1)) return void (drag.current = null);
          const dx = e.clientX - d.x;
          if (!d.moved && Math.abs(dx) < DRAG_PX) return;
          if (!d.moved) {
            d.moved = dragged.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          e.currentTarget.scrollLeft = d.left - dx;
        }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
        // بعد السحب: الضغطة ما تفتح التبويب اللي تحت الماوس
        onClickCapture={(e) => {
          if (!dragged.current) return;
          dragged.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {props.children}
      </div>
      {at.over && arrow(1, L.tabsAfter, at.end)}
    </div>
  );
}
