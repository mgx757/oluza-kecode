import { useEffect, useRef, useState } from "react";
import { NAV, type PageId, type Route } from "./nav";
import { IconFolder, NavIcon } from "./icons";
import { inTerminal } from "./keys";
import { lsGet, lsSet } from "./sessionUi";
import type { Project } from "./sidebarModel";

export const SIDEBAR_KEY = "keycode.sidebar";
const modKey = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";

/** الطي المحفوظ ("1" مطوية، "0" مفتوحة)؛ بدون حفظ: مطوية في الشاشة الضيقة */
export function initialCollapsed(saved: string | null, narrow: boolean): boolean {
  return saved === "1" ? true : saved === "0" ? false : narrow;
}

/** هيكل KeyCode: القائمة الجانبية (تنطوي لشريط أيقونات)، الشريط العلوي (المسار، البحث، المشروع)، ومحتوى الصفحة */
export function Shell(props: {
  route: Route;
  onNavigate: (r: Route) => void;
  crumbs: string[];
  projects: Project[];
  /** مفتاح المشروع الحالي (من الجلسة المفتوحة) */
  projectKey: string | null;
  onSelectProject: (key: string) => void;
  connected: boolean;
  /** عدد الجلسات اللي تنتظر قرارك (موافقة أو جواب): شارة على «مساحة العمل» */
  waiting: number;
  onSearch: () => void;
  banner?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsedState] = useState(() => initialCollapsed(lsGet(SIDEBAR_KEY), typeof matchMedia === "function" && matchMedia("(max-width: 1024px)").matches));
  const setCollapsed = (v: boolean) => {
    setCollapsedState(v);
    lsSet(SIDEBAR_KEY, v ? "1" : "0");
  };
  const mainRef = useRef<HTMLElement>(null);
  const { onSearch } = props;

  // Ctrl/⌘ + K: البحث السريع (داخل الطرفية Ctrl+K للصدفة)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !inTerminal(e.target)) {
        e.preventDefault();
        onSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSearch]);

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

  const current = props.projects.find((p) => p.key === props.projectKey);
  const where = (id: PageId) => (props.route.page === id ? ({ "aria-current": "page" } as const) : {});

  return (
    <div className={`shell ${collapsed ? "is-collapsed" : ""}`} data-collapsed={collapsed ? "true" : "false"}>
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
      <aside className="sidebar" aria-label="القائمة الجانبية">
        <div className="sidebar-brand">
          <img src="/icon.svg" alt="" width={24} height={24} />
          <span className="collapsible brand-name">KeyCode</span>
        </div>

        <nav className="nav" aria-label="التنقل الرئيسي">
          {NAV.map((g) => (
            <div key={g.group} className="nav-group" role="group" aria-label={g.group}>
              <span className="nav-label collapsible">{g.group}</span>
              {g.items.map((i) => (
                <button key={i.id} type="button" className="nav-item" title={i.label} data-nav={i.id} {...where(i.id)} onClick={() => props.onNavigate({ page: i.id, ...(i.id === "workspace" ? { tab: "parallel" as const } : {}) })}>
                  <NavIcon name={i.id} />
                  <span className="nav-text collapsible">{i.label}</span>
                  {i.id === "workspace" && props.waiting > 0 && (
                    <b className="nav-count" aria-label={`${props.waiting} تنتظر قرارك`}>
                      {props.waiting}
                    </b>
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className={`connection ${props.connected ? "is-live" : "is-down"}`} role="status" title={props.connected ? "متصل بالخادم" : "غير متصل بالخادم"}>
            <span className="dot" aria-hidden="true" />
            <span className="collapsible">
              <strong>{props.connected ? "متصل" : "غير متصل"}</strong>
              {props.connected ? "الخادم المحلي شغّال" : "شغّل pnpm dev"}
            </span>
          </div>
          <button type="button" className="nav-item" aria-expanded={!collapsed} title={collapsed ? "توسيع القائمة" : "طي القائمة"} data-action="toggle-sidebar" onClick={() => setCollapsed(!collapsed)}>
            <NavIcon name="panelLeft" />
            <span className="nav-text collapsible">طي القائمة</span>
          </button>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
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
        </header>
        {props.banner}
        <main className="page-host" id="main" tabIndex={-1} ref={mainRef} aria-label={props.crumbs[1] ?? undefined}>
          {props.children}
        </main>
      </div>
    </div>
  );
}
