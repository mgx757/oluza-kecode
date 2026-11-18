import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { NAV, type PageId, type Route } from "../src/nav";
import { NavIcon } from "../src/icons";
import { lsGet, lsSet } from "../src/sessionUi";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export const DOCK_KEY = "kecode.lab.dock";

/** "1" = مطوي؛ أي شي ثاني = ظاهر */
export const readDockCollapsed = (saved: string | null) => saved === "1";
export const badgeText = (n: number) => (n > 9 ? "9+" : String(n));

interface Tip {
  id: PageId;
  label: string;
  x: number;
  y: number;
  rtl: boolean;
}

/** شريط تنقّل سفلي عائم (تجربة): نفس NAV والمسارات والشارات */
export function DockNav(props: { route: Route; onNavigate: (r: Route) => void; waiting: number }) {
  const [collapsed, setCollapsedState] = useState(() => readDockCollapsed(lsGet(DOCK_KEY)));
  const setCollapsed = (v: boolean) => {
    setCollapsedState(v);
    lsSet(DOCK_KEY, v ? "1" : "0");
  };
  const trackRef = useRef<HTMLDivElement>(null);
  const [slide, setSlide] = useState<{ x: number; w: number; ready: boolean } | null>(null);

  // المؤشر المشترك: يُقاس من الزر النشط (يعمل في RTL و LTR)
  const measure = useCallback(() => {
    const track = trackRef.current;
    const el = track?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!track || !el) return setSlide(null);
    const t = track.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const rtl = getComputedStyle(track).direction === "rtl";
    const dist = rtl ? t.right - r.right : r.left - t.left;
    setSlide((p) => ({ x: rtl ? -dist : dist, w: r.width, ready: p !== null }));
  }, []);
  useIsoLayoutEffect(measure, [measure, props.route.page, props.waiting]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    const ro = typeof ResizeObserver === "function" && trackRef.current ? new ResizeObserver(measure) : null;
    if (ro && trackRef.current) ro.observe(trackRef.current);
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [measure]);

  // التلميح: تأخير 120ms، وفوري عند الانتقال بين العناصر
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<number>();
  const showTip = (el: HTMLElement, id: PageId, label: string) => {
    window.clearTimeout(timer.current);
    const r = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === "rtl";
    const cx = r.left + r.width / 2;
    const next: Tip = { id, label, x: rtl ? window.innerWidth - cx : cx, y: window.innerHeight - r.top + 8, rtl };
    if (tip) setTip(next);
    else timer.current = window.setTimeout(() => setTip(next), 120);
  };
  const hideTip = () => {
    window.clearTimeout(timer.current);
    setTip(null);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!tip) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hideTip();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tip]);
  useEffect(() => {
    if (collapsed) hideTip();
  }, [collapsed]);

  const hidden = collapsed ? ({ inert: "", "aria-hidden": true } as Record<string, unknown>) : {};

  return (
    <>
      <nav className={`dock ${collapsed ? "is-collapsed" : ""}`} aria-label="التنقل" data-collapsed={collapsed ? "true" : "false"} {...hidden}>
        <button type="button" className="dock-chev" aria-label="إخفاء الشريط" aria-expanded={!collapsed} data-action="collapse-dock" onClick={() => setCollapsed(true)}>
          <NavIcon name="chevronDown" size={16} />
        </button>
        <span className="dock-sep" role="separator" aria-hidden="true" />
        <div className="dock-track" ref={trackRef}>
          {slide && <span className="dock-active-bg" aria-hidden="true" data-ready={slide.ready ? "true" : "false"} style={{ width: slide.w, transform: `translateX(${slide.x}px)` }} />}
          {NAV.map((g, gi) => (
            <div key={g.group} className="dock-group" role="group" aria-label={g.group}>
              {gi > 0 && <span className="dock-sep" role="separator" aria-hidden="true" />}
              {g.items.map((i) => {
                const active = props.route.page === i.id;
                const count = i.id === "workspace" ? props.waiting : 0;
                return (
                  <button
                    key={i.id}
                    type="button"
                    className="dock-btn"
                    data-nav={i.id}
                    aria-label={count > 0 ? `${i.label}، ${count} تنتظر قرارك` : i.label}
                    aria-describedby={tip?.id === i.id ? "dock-tip" : undefined}
                    {...(active ? { "aria-current": "page" as const } : {})}
                    onClick={() => props.onNavigate({ page: i.id, ...(i.id === "workspace" ? { tab: "parallel" as const } : {}) })}
                    onMouseEnter={(e) => showTip(e.currentTarget, i.id, i.label)}
                    onMouseLeave={hideTip}
                    onFocus={(e) => e.currentTarget.matches(":focus-visible") && showTip(e.currentTarget, i.id, i.label)}
                    onBlur={hideTip}
                  >
                    <NavIcon name={i.id} size={20} />
                    {count > 0 && (
                      <b className="dock-badge" aria-hidden="true">
                        {badgeText(count)}
                      </b>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </nav>

      <button type="button" className={`dock-expand ${collapsed ? "is-shown" : ""}`} aria-label="إظهار شريط التنقل" tabIndex={collapsed ? 0 : -1} data-action="expand-dock" onClick={() => setCollapsed(false)}>
        <NavIcon name="chevronDown" size={18} />
      </button>

      {tip &&
        typeof document !== "undefined" &&
        createPortal(
          <div id="dock-tip" role="tooltip" className="dock-tip" data-rtl={tip.rtl ? "true" : "false"} style={{ insetInlineStart: tip.x, insetBlockEnd: tip.y }}>
            {tip.label}
          </div>,
          document.body,
        )}
    </>
  );
}
