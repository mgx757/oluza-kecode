import { NAV, hashFor, type PageId, type Route } from "../nav";
import type { Theme } from "../theme";
import { VxIcon, type VxIconName } from "./shellIcons";
import { AccountButton } from "./Account";
import type { ShellProps } from "./AppShell";

/** أيقونات الشريط الجانبي = مجموعتا «الكود» و«النظام» */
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

export function Sidebar(props: { route: Route; onNavigate: (r: Route) => void; theme: Theme; onTheme: (t: Theme) => void; onHelp: () => void; helpOpen: boolean; pending?: Partial<Record<PageId, string>>; animate?: boolean; auth?: ShellProps["claudeAuth"]; connected?: boolean; send?: ShellProps["send"] }) {
  return (
    <aside className="vx-sidebar" aria-label="تنقّل سريع">
      <ThemeToggle theme={props.theme} onTheme={props.onTheme} animate={props.animate} tip />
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
        <button type="button" className="vx-side-button vx-tip" data-about-trigger="" data-tip="المساعدة وحول SeeWork" aria-label="المساعدة وحول SeeWork" aria-haspopup="dialog" aria-expanded={props.helpOpen} onClick={props.onHelp}>
          <VxIcon name="info" />
        </button>
        <AccountButton auth={props.auth ?? null} connected={props.connected ?? false} send={props.send ?? (() => false)} onNavigate={props.onNavigate} />
      </div>
    </aside>
  );
}
