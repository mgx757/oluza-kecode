import { useEffect, useState } from "react";
import { NAV, hashFor, type PageId, type Route } from "../nav";
import type { Theme } from "../theme";
import { VxIcon, type VxIconName } from "./shellIcons";
import { SeeWorkMark } from "../icons";
import type { ShellProps } from "./AppShell";

/** أيقونات الشريط الجانبي = مجموعتا «الكود» و«النظام» */
/** الأقسام الرئيسية (كانت في الشريط العلوي) أعلى الشريط الجانبي */
export const PRIMARY_ITEMS = NAV.find((g) => g.group === "العمل")!.items;
const PRIMARY_ICON: Partial<Record<PageId, VxIconName>> = { overview: "grid", projects: "folder", workspace: "code", team: "chat", tasks: "tasks" };
const WIDE_KEY = "seework.side.wide";

export const SIDE_ITEMS = NAV.filter((g) => g.group === "الكود" || g.group === "النظام").flatMap((g) => g.items);

const ICON: Partial<Record<PageId, VxIconName>> = { review: "branch", brain: "brain", skills: "skills", agents: "users", activity: "pulse", settings: "settings" };

/** زر المظهر الواحد: الأيقونة تعرض الوضع الحالي، والتلميح يصف ما سيحدث عند النقر */
export function themeToggle(theme: Theme): { next: Theme; label: string } {
  return theme === "dark" ? { next: "light", label: "التبديل إلى الفاتح" } : { next: "dark", label: "التبديل إلى الداكن" };
}

/** زر الشمس/القمر نفسه، يُستخدم في الشريط الجانبي وفي الإعداد الأول (tip = تلميح الشريط الجانبي، وإلا title) */
export function ThemeToggle(props: { theme: Theme; onTheme: (t: Theme) => void; animate?: boolean; tip?: boolean }) {
  const t = themeToggle(props.theme);
  const icon = (name: VxIconName, on: boolean) => <VxIcon name={name} className={`vx-theme-icon${on ? " on" : ""}`} />;
  return (
    <div className="vx-theme-buttons">
      <button
        type="button"
        className={`vx-side-button${props.tip ? " vx-tip" : ""} theme-selected vx-theme-toggle`}
        {...(props.tip ? { "data-tip": t.label } : { title: t.label })}
        data-anim={props.animate ? "true" : "false"}
        aria-label={t.label}
        aria-pressed={props.theme === "dark"}
        onClick={() => props.onTheme(t.next)}
      >
        {icon("sun", props.theme === "light")}
        {icon("moon", props.theme === "dark")}
      </button>
    </div>
  );
}

export function Sidebar(props: { waiting?: number; teamUnread?: number; route: Route; onNavigate: (r: Route) => void; theme: Theme; onTheme: (t: Theme) => void; onHelp: () => void; helpOpen: boolean; pending?: Partial<Record<PageId, string>>; animate?: boolean; auth?: ShellProps["claudeAuth"]; connected?: boolean; send?: ShellProps["send"] }) {
  // الشريط يتّسع ويعرض الأسماء جنب الأيقونات (اختيارك ينحفظ)
  const [wide, setWide] = useState(() => {
    try {
      return localStorage.getItem(WIDE_KEY) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (wide) root.setAttribute("data-side-wide", "");
    else root.removeAttribute("data-side-wide");
    try {
      localStorage.setItem(WIDE_KEY, wide ? "1" : "0");
    } catch {
      /* التخزين ممنوع */
    }
  }, [wide]);
  const count: Partial<Record<PageId, number>> = { workspace: props.waiting ?? 0, team: props.teamUnread ?? 0 };
  const link = (id: PageId, label: string, icon: VxIconName, sub?: string, n = 0) => {
    const cur = props.route.page === id;
    return (
      <a
        key={id}
        href={hashFor({ page: id })}
        className={`vx-side-button vx-tip${cur ? " active" : ""}`}
        data-nav={id}
        data-tip={label}
        aria-label={sub ? `${label}، ${sub}` : n ? `${label}، ${n}` : label}
        {...(cur ? { "aria-current": "page" as const } : {})}
        onClick={(e) => (e.preventDefault(), props.onNavigate({ page: id }))}
      >
        <VxIcon name={icon} />
        <span className="vx-side-label">{label}</span>
        {n > 0 && <span className="vx-side-count" aria-hidden="true">{n > 99 ? "99+" : n}</span>}
        {(sub || n > 0) && <i className="vx-badge" aria-hidden="true" />}
      </a>
    );
  };
  return (
    <aside className="vx-sidebar" aria-label="التنقّل">
      {/* شعار SeeWork أعلى الشريط (الكلمة تبقى في الشريط العلوي) */}
      <a className="vx-side-logo" href={hashFor({ page: "overview" })} aria-label="SeeWork — نظرة عامة" title="نظرة عامة" onClick={(e) => (e.preventDefault(), props.onNavigate({ page: "overview" }))}>
        <SeeWorkMark size={30} />
      </a>
      <nav className="vx-sidebar-primary" aria-label="العمل">
        {PRIMARY_ITEMS.map((i) => link(i.id, i.label, PRIMARY_ICON[i.id] ?? "grid", undefined, count[i.id] ?? 0))}
      </nav>
      <span className="vx-side-spacer" aria-hidden="true" />
      <nav className="vx-sidebar-main" aria-label="الكود والنظام">
        {SIDE_ITEMS.map((i) => link(i.id, i.label, ICON[i.id] ?? "grid", props.pending?.[i.id]))}
      </nav>
      <button type="button" className="vx-side-button vx-tip vx-side-wide-btn" data-tip={wide ? "إخفاء الأسماء" : "إظهار الأسماء"} aria-label={wide ? "إخفاء أسماء الأقسام" : "إظهار أسماء الأقسام"} aria-expanded={wide} onClick={() => setWide((v) => !v)}>
        <VxIcon name="sidePanel" />
        <span className="vx-side-label">{wide ? "إخفاء الأسماء" : "إظهار الأسماء"}</span>
      </button>
    </aside>
  );
}
