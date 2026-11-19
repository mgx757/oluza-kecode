import { NAV, hashFor, type PageId, type Route } from "../src/nav";
import type { Theme } from "../src/theme";
import { VxIcon, type VxIconName } from "./vertix-icons";

/** أيقونات الشريط الجانبي = مجموعتا «الكود» و«النظام» */
export const SIDE_ITEMS = NAV.filter((g) => g.group === "الكود" || g.group === "النظام").flatMap((g) => g.items);

const ICON: Partial<Record<PageId, VxIconName>> = { review: "branch", brain: "brain", agents: "users", activity: "pulse", settings: "settings" };

export function VertixSidebar(props: { route: Route; onNavigate: (r: Route) => void; theme: Theme; onTheme: (t: Theme) => void; onHelp: () => void; helpOpen: boolean; pending?: Partial<Record<PageId, string>> }) {
  const themes: { id: Theme; label: string; icon: VxIconName }[] = [
    { id: "light", label: "الوضع الفاتح", icon: "sun" },
    { id: "dark", label: "الوضع الداكن", icon: "moon" },
  ];
  return (
    <aside className="vx-sidebar" aria-label="تنقّل سريع">
      <div className="vx-theme-buttons" role="group" aria-label="المظهر">
        {themes.map((t) => (
          <button key={t.id} type="button" className={`vx-side-button vx-tip${props.theme === t.id ? " theme-selected" : ""}`} data-tip={t.label} aria-label={t.label} aria-pressed={props.theme === t.id} onClick={() => props.onTheme(t.id)}>
            <VxIcon name={t.icon} />
          </button>
        ))}
      </div>
      <nav className="vx-sidebar-main" aria-label="الكود والنظام">
        {SIDE_ITEMS.map((i) => {
          const cur = props.route.page === i.id;
          const sub = props.pending?.[i.id];
          return (
            <a
              key={i.id}
              href={hashFor({ page: i.id })}
              className={`vx-side-button vx-tip${cur ? " active" : ""}`}
              data-nav={i.id}
              data-tip={i.label}
              aria-label={sub ? `${i.label}، ${sub}` : i.label}
              {...(cur ? { "aria-current": "page" as const } : {})}
              onClick={(e) => (e.preventDefault(), props.onNavigate({ page: i.id }))}
            >
              <VxIcon name={ICON[i.id] ?? "grid"} />
              {sub && <i className="vx-badge" aria-hidden="true" />}
            </a>
          );
        })}
      </nav>
      <div className="vx-sidebar-bottom">
        <button type="button" className="vx-side-button vx-tip" data-about-trigger="" data-tip="المساعدة وحول Kecode" aria-label="المساعدة وحول Kecode" aria-haspopup="dialog" aria-expanded={props.helpOpen} onClick={props.onHelp}>
          <VxIcon name="info" />
        </button>
      </div>
    </aside>
  );
}
