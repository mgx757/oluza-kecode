import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PROJECTS_TABS } from "../nav";

/** عنصر الخانة في الشريط العلوي (null قبل التركيب). الصفحات تسجّل تبويباتها فيها عبر <TopbarTabs> */
export const TopbarSlotContext = createContext<HTMLElement | null>(null);

export interface TopbarTab<T extends string> {
  id: T;
  label: ReactNode;
  /** معرّف اللوحة التي يتحكم فيها التبويب (aria-controls) */
  controls: string;
  /** معرّف عنصر التبويب (لـ aria-labelledby في اللوحة) */
  domId: string;
}

/** خانة التبويبات بين قرص التنقل ومجموعة الأيقونات: فارغة = لا تُعرض ولا فراغ */
export function TopbarSlot(props: { onNode: (el: HTMLElement | null) => void }) {
  const cb = useCallback((el: HTMLDivElement | null) => props.onNode(el), [props.onNode]);
  const probe = useRef<HTMLDivElement>(null);
  // عرض مجموعة تبويبات المشاريع يُقاس مرة، ويُعاد فقط عند تغيّر الحجم أو تحميل الخطوط
  useLayoutEffect(() => {
    const el = probe.current;
    const bar = el?.closest<HTMLElement>(".vx-topbar");
    if (!el || !bar) return;
    const measure = () => bar.style.setProperty("--tabs-slot-w", `${Math.ceil(el.scrollWidth)}px`);
    measure();
    window.addEventListener("resize", measure);
    void document.fonts?.ready.then(measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  return (
    <>
      <div ref={cb} className="vx-page-tabs" />
      <div ref={probe} className="vx-tabs-probe" aria-hidden="true">
        {PROJECTS_TABS.map((t) => (
          <span key={t.id} className="vx-tab">
            {t.label} <span className="muted">(00)</span>
          </span>
        ))}
      </div>
    </>
  );
}

export function TopbarTabs<T extends string>(props: { label: string; tabs: TopbarTab<T>[]; active: T; onChange: (id: T) => void }) {
  const slot = useContext(TopbarSlotContext);
  const list = useRef<HTMLDivElement>(null);
  const [bar, setBar] = useState<{ x: number; w: number } | null>(null);
  const [ready, setReady] = useState(false);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => {
      const on = el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!on) return setBar(null);
      setBar({ x: on.offsetLeft, w: on.offsetWidth });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.querySelectorAll("[role=tab]").forEach((t) => ro.observe(t));
    const raf = requestAnimationFrame(() => setReady(true));
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [props.active, props.tabs.map((t) => t.id).join("|"), slot]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!slot) return null;

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const ids = props.tabs.map((t) => t.id);
    const i = ids.indexOf(props.active);
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    let n = i;
    if (e.key === "ArrowRight") n = i + (rtl ? -1 : 1);
    else if (e.key === "ArrowLeft") n = i + (rtl ? 1 : -1);
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = ids.length - 1;
    else return;
    e.preventDefault();
    n = (n + ids.length) % ids.length;
    props.onChange(ids[n]);
    requestAnimationFrame(() => document.getElementById(props.tabs[n].domId)?.focus());
  };

  return createPortal(
    <div ref={list} className="vx-tabs" role="tablist" aria-label={props.label} onKeyDown={onKey}>
      {props.tabs.map((t) => (
        <button key={t.id} type="button" role="tab" id={t.domId} aria-selected={props.active === t.id} aria-controls={t.controls} tabIndex={props.active === t.id ? 0 : -1} className="vx-tab" onClick={() => props.onChange(t.id)}>
          {t.label}
        </button>
      ))}
      {bar && <i className="vx-tab-bar" data-ready={ready || undefined} style={{ width: Math.max(0, bar.w - 32), transform: `translateX(${bar.x + 16}px)` }} aria-hidden="true" />}
    </div>,
    slot,
  );
}
