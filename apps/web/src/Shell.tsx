import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { NAV, type PageId, type Route } from "./nav";
import { IconFolder, KecodeMark, NavIcon } from "./icons";
import { inTerminal } from "./keys";
import type { Project } from "./sidebarModel";

const modKey = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";
const MENU_ID = "app-menu";

/** تثبيت القائمة (محفوظ): "1" مثبّتة */
export const NAV_PIN_KEY = "kecode.nav.pinned";
type Store = Pick<Storage, "getItem" | "setItem">;
const defaultStore = (): Store | undefined => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};
export function loadNavPinned(store: Store | undefined = defaultStore()): boolean {
  try {
    return store?.getItem(NAV_PIN_KEY) === "1";
  } catch {
    return false;
  }
}
export function saveNavPinned(v: boolean, store: Store | undefined = defaultStore()): void {
  try {
    store?.setItem(NAV_PIN_KEY, v ? "1" : "0");
  } catch {
    /* التخزين غير متاح: التثبيت للجلسة فقط */
  }
}

/** حالة قائمة الأيقونات (غير المثبّتة): hover (بالمؤشر) وpinned (بالنقر). مفتوحة إن كان أي منهما صحيحاً */
export interface MenuState {
  hover: boolean;
  pinned: boolean;
}
export type MenuEvent = "enter" | "leave" | "toggle" | "pin" | "close";
export const MENU_CLOSED: MenuState = { hover: false, pinned: false };
export const isMenuOpen = (s: MenuState) => s.hover || s.pinned;
export function menuReduce(s: MenuState, e: MenuEvent): MenuState {
  switch (e) {
    case "enter":
      return s.hover ? s : { ...s, hover: true };
    case "leave": // انتهت مهلة الإغلاق بعد خروج المؤشر: فتح النقر يبقى
      return s.hover ? { ...s, hover: false } : s;
    case "toggle": // نقر على الزر: يفتح، والنقر على المفتوح بالنقر يغلق
      return s.pinned ? MENU_CLOSED : { hover: true, pinned: true };
    case "pin":
      return { ...s, pinned: true };
    case "close":
      return MENU_CLOSED;
  }
}

/** تنقل الأسهم داخل القائمة: يلتف حول الطرفين؛ Home/End يقفزان */
export function menuNextIndex(cur: number, key: string, len: number): number {
  if (len <= 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return len - 1;
  if (key === "ArrowDown") return (cur + 1 + len) % len;
  if (key === "ArrowUp") return (cur - 1 + len) % len;
  return cur;
}

/** موضع التلميح عمودياً: مركزه يتبع مركز الأيقونة لكن لا يخرج عن الشاشة. dy = إزاحة السهم ليبقى متجهاً للأيقونة */
export function clampTip(center: number, tipH: number, viewportH: number, margin = 8): { center: number; dy: number } {
  const lo = tipH / 2 + margin;
  const hi = Math.max(lo, viewportH - tipH / 2 - margin);
  const c = Math.min(Math.max(center, lo), hi);
  return { center: c, dy: center - c };
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const PIN_KEY = "pin";
type Tip = { key: string; warm: boolean };

/** هيكل Kecode: شريط علوي بعرض الصفحة (قائمة أيقونات عائمة بالتحويم أو مثبّتة، الشعار، المسار، البحث، المشروع)، ومحتوى الصفحة */
export function Shell(props: {
  route: Route;
  onNavigate: (r: Route) => void;
  crumbs: string[];
  projects: Project[];
  /** مفتاح المشروع الحالي (من الجلسة المفتوحة) */
  projectKey: string | null;
  onSelectProject: (key: string) => void;
  connected: boolean;
  /** عدد الجلسات اللي تنتظر قرارك (موافقة أو جواب): نقطة على «مساحة العمل» */
  waiting: number;
  onSearch: () => void;
  banner?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [menu, dispatch] = useReducer(menuReduce, MENU_CLOSED);
  const [navPinned, setNavPinned] = useState(() => loadNavPinned());
  const open = isMenuOpen(menu) || navPinned;
  const [focusIdx, setFocusIdx] = useState(0);
  const [tip, setTip] = useState<Tip | null>(null);
  const [tipPos, setTipPos] = useState({ y: 0, dy: 0 });
  const [hl, setHl] = useState<Tip | null>(null);
  const [hlY, setHlY] = useState(0);
  const [bar, setBar] = useState<{ y: number; slide: boolean } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();
  const tipTimer = useRef<ReturnType<typeof setTimeout>>();
  const wantFocus = useRef(false);
  const flat = NAV.flatMap((g) => g.items);
  const count = flat.length + 1; // + زر التثبيت
  const activeIdx = Math.max(0, flat.findIndex((i) => i.id === props.route.page));
  const mainRef = useRef<HTMLElement>(null);
  const { onSearch } = props;

  // Ctrl/⌘ + K: البحث السريع، وCtrl/⌘ + \ : تثبيت القائمة (داخل الطرفية الاختصارات للصدفة)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || inTerminal(e.target)) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        onSearch();
      } else if (e.key === "\\") {
        e.preventDefault();
        setNavPinned((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSearch]);

  useEffect(() => saveNavPinned(navPinned), [navPinned]);

  // تغيّر الصفحة: التركيز للمحتوى (قارئ الشاشة يعلن الصفحة الجديدة) والتمرير لفوق
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    mainRef.current?.focus({ preventScroll: true });
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [props.route.page]);

  const el = (key: string) => railRef.current?.querySelector<HTMLElement>(`[data-key="${key}"]`) ?? null;

  // شريط الصفحة الحالية ينزلق للعنصر الجديد
  useIsoLayoutEffect(() => {
    const item = el(props.route.page);
    if (item) setBar((b) => ({ y: item.offsetTop + (item.offsetHeight - 18) / 2, slide: b !== null }));
  }, [props.route.page]);

  // التظليل المشترك يتبع العنصر المحوّم/المركّز
  useIsoLayoutEffect(() => {
    const item = hl && el(hl.key);
    if (item) setHlY(item.offsetTop);
  }, [hl?.key]);

  // موضع التلميح: مركزه على مركز الأيقونة مع حصره داخل الشاشة
  useIsoLayoutEffect(() => {
    const rail = railRef.current;
    const item = tip && el(tip.key);
    if (!tip || !rail || !item) return;
    const top = rail.getBoundingClientRect().top + rail.clientTop;
    const mid = item.offsetTop + item.offsetHeight / 2;
    const h = tipRef.current?.offsetHeight || 32;
    const { center, dy } = clampTip(top + mid, h, window.innerHeight);
    setTipPos({ y: center - top, dy });
  }, [tip?.key, navPinned]);

  const clearTimers = () => {
    clearTimeout(closeTimer.current);
    clearTimeout(tipTimer.current);
  };
  const clearHover = () => {
    clearTimeout(tipTimer.current);
    setTip(null);
    setHl(null);
  };
  const closeAll = (returnFocus = false) => {
    clearTimers();
    clearHover();
    dispatch("close");
    if (returnFocus) btnRef.current?.focus();
  };
  useEffect(() => clearTimers, []);

  const onEnter = () => {
    clearTimeout(closeTimer.current);
    dispatch("enter");
  };
  const onLeave = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      dispatch("leave");
      clearHover();
    }, 250);
  };

  // النقر خارج القائمة (المفتوحة بالنقر) يغلقها
  useEffect(() => {
    if (!menu.pinned) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) closeAll();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menu.pinned]);

  const focusHover = (key: string, instant: boolean) => {
    setHl({ key, warm: !!hl });
    clearTimeout(tipTimer.current);
    if (tip || instant) setTip({ key, warm: !!tip });
    else tipTimer.current = setTimeout(() => setTip({ key, warm: false }), 80);
  };

  const focusItem = (i: number) => {
    setFocusIdx(i);
    railRef.current?.querySelectorAll<HTMLElement>("[data-key]")[i]?.focus();
  };

  // فتح بلوحة المفاتيح: التركيز على الصفحة الحالية
  useEffect(() => {
    if (!open || !wantFocus.current) return;
    wantFocus.current = false;
    focusItem(activeIdx);
  }, [open]);

  const openByKeyboard = () => {
    clearTimers();
    if (open) focusItem(activeIdx);
    else {
      wantFocus.current = true;
      setFocusIdx(activeIdx);
      dispatch("pin");
    }
  };

  const onRailKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeAll(true);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      focusItem(menuNextIndex(focusIdx, e.key, count));
    } else if (e.key === "Tab") closeAll();
  };

  const select = (id: PageId) => {
    if (navPinned) clearHover();
    else closeAll();
    props.onNavigate({ page: id, ...(id === "workspace" ? { tab: "parallel" as const } : {}) });
  };

  const current = props.projects.find((p) => p.key === props.projectKey);
  const where = (id: PageId) => (props.route.page === id ? ({ "aria-current": "page" } as const) : {});
  const pending = (id: string) => (id === "workspace" && props.waiting > 0 ? `${props.waiting} تنتظر قرارك` : "");
  const pinLabel = navPinned ? "إلغاء التثبيت" : "تثبيت القائمة";
  const tipLabel = tip ? (tip.key === PIN_KEY ? pinLabel : flat.find((i) => i.id === tip.key)?.label) : undefined;
  const tipSub = tip ? pending(tip.key) : "";
  let idx = -1;
  const stagger = (i: number) => ({ "--i": Math.min(i, 8) }) as React.CSSProperties;

  return (
    <div className={`shell ${navPinned ? "is-nav-pinned" : ""}`} data-nav-pinned={navPinned ? "true" : "false"}>
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        تخطَّ إلى المحتوى
      </a>
      <header className="topbar">
        <div
          className="menu-wrap"
          data-open={open ? "true" : "false"}
          ref={wrapRef}
          onMouseEnter={onEnter}
          onMouseLeave={onLeave}
          onBlur={(e) => {
            if (open && !wrapRef.current?.contains(e.relatedTarget as Node | null)) closeAll();
          }}
        >
          <button
            ref={btnRef}
            type="button"
            className="menu-btn"
            aria-label="القائمة"
            aria-haspopup="menu"
            aria-expanded={menu.pinned || navPinned}
            aria-controls={MENU_ID}
            data-open={open ? "true" : "false"}
            onClick={() => {
              clearTimers();
              clearHover();
              if (navPinned) {
                setNavPinned(false);
                dispatch("close");
              } else dispatch("toggle");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
                e.preventDefault();
                openByKeyboard();
              } else if (e.key === "Escape" && open) closeAll();
            }}
            onKeyUp={(e) => e.key === " " && e.preventDefault()}
          >
            <span className="menu-bars" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </button>

          <div id={MENU_ID} ref={railRef} className="menu-rail" role="menu" aria-label="القائمة" data-open={open ? "true" : "false"} data-pinned={navPinned ? "true" : "false"} onKeyDown={onRailKey} onMouseLeave={clearHover}>
            <span className="menu-bar" aria-hidden="true" data-ready={bar ? "true" : "false"} data-slide={bar?.slide ? "true" : "false"} style={{ "--bar-y": `${bar?.y ?? 0}px` } as React.CSSProperties} />
            <span className="menu-hl" aria-hidden="true" data-show={hl && open ? "true" : "false"} data-warm={hl?.warm ? "true" : "false"} style={{ "--hl-y": `${hlY}px` } as React.CSSProperties} />
            {NAV.map((g, gi) => (
              <div key={g.group} className="menu-group" role="group" aria-label={g.group}>
                {gi > 0 && <div className="menu-sep" role="separator" />}
                {g.items.map((i) => {
                  idx += 1;
                  const mine = idx;
                  const sub = pending(i.id);
                  return (
                    <button
                      key={i.id}
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      data-nav={i.id}
                      data-key={i.id}
                      aria-label={sub ? `${i.label}، ${sub}` : i.label}
                      tabIndex={mine === focusIdx ? 0 : -1}
                      style={stagger(mine)}
                      {...where(i.id)}
                      onMouseEnter={() => focusHover(i.id, false)}
                      onFocus={() => {
                        setFocusIdx(mine);
                        focusHover(i.id, true);
                      }}
                      onClick={() => select(i.id)}
                    >
                      <NavIcon name={i.id} size={20} stroke={1.75} />
                      {sub && <span className="menu-dot" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            ))}
            <div className="menu-group" role="group" aria-label="التثبيت">
              <div className="menu-sep" role="separator" />
              <button
                type="button"
                className="menu-item menu-pin"
                data-key={PIN_KEY}
                aria-label={pinLabel}
                aria-pressed={navPinned}
                tabIndex={flat.length === focusIdx ? 0 : -1}
                style={stagger(flat.length)}
                onMouseEnter={() => focusHover(PIN_KEY, false)}
                onFocus={() => {
                  setFocusIdx(flat.length);
                  focusHover(PIN_KEY, true);
                }}
                onClick={() => {
                  clearHover();
                  setNavPinned((v) => !v);
                }}
              >
                <NavIcon name={navPinned ? "pinOff" : "pin"} size={20} stroke={1.75} />
              </button>
            </div>
            <div ref={tipRef} className="menu-tip" role="presentation" data-show={tip && open ? "true" : "false"} data-warm={tip?.warm ? "true" : "false"} style={{ "--tip-y": `${tipPos.y}px` } as React.CSSProperties}>
              <div className="menu-tip-card" style={{ "--tip-dy": `${tipPos.dy}px` } as React.CSSProperties}>
                {tipLabel && <span className="menu-tip-label">{tipLabel}</span>}
                {tipSub && <span className="menu-tip-sub">{tipSub}</span>}
              </div>
            </div>
          </div>
        </div>

        <div className="brand">
          <KecodeMark size={24} />
          <span className="brand-name">Kecode</span>
        </div>

        <nav className="crumbs" aria-label="المسار">
          <ol>
            {props.crumbs.map((c, i) => (
              <li key={i} {...(i === props.crumbs.length - 1 ? { "aria-current": "page" as const } : {})}>
                <span title={c}>{c}</span>
              </li>
            ))}
          </ol>
        </nav>

        <button type="button" className="search-trigger" aria-label="بحث سريع" aria-keyshortcuts="Control+K Meta+K" onClick={props.onSearch}>
          <NavIcon name="search" />
          <span className="grow">بحث</span>
          <span className="kbd" dir="ltr">
            {modKey} K
          </span>
        </button>

        <div className="switcher" title={current?.dir ?? "لا يوجد مشروع مفتوح"}>
          <IconFolder size={16} />
          <span className="switcher-name">
            {current ? (
              <bdi dir="ltr" className="mono">
                {current.name}
              </bdi>
            ) : (
              "اختر مشروعاً"
            )}
          </span>
          <NavIcon name="chevronDown" size={14} />
          <select className="switcher-select" aria-label="المشروع الحالي" value={current?.key ?? ""} disabled={props.projects.length === 0} onChange={(e) => e.target.value && props.onSelectProject(e.target.value)}>
            {!current && <option value="">{props.projects.length ? "اختر مشروعاً" : "لا توجد مشاريع"}</option>}
            {props.projects.map((p) => (
              <option key={p.key} value={p.key}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <button type="button" className="icon-btn" aria-label="الإعدادات" title="الإعدادات" onClick={() => select("settings")}>
          <NavIcon name="settings" size={18} />
        </button>
        <div className={`connection ${props.connected ? "is-live" : "is-down"}`} role="status" aria-label={props.connected ? "متصل بالخادم" : "غير متصل بالخادم"} title={props.connected ? "متصل بالخادم" : "غير متصل بالخادم: شغّل pnpm dev"}>
          <span className="dot" aria-hidden="true" />
        </div>
      </header>
      <div className="main-col">
        {props.banner}
        <main className="page-host" id="main" tabIndex={-1} ref={mainRef} aria-label={props.crumbs[1] ?? undefined}>
          {props.children}
        </main>
      </div>
    </div>
  );
}
