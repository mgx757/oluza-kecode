/**
 * هيكل SeeWork للجوال (docs: design/stitch-phone/seework_1 و seework_2): شريط علوي، وشريط تبويبات سفلي (الرئيسية، المحادثات، الطرفية)،
 * ودرج جانبي فيه باقي الصفحات. يتحمّل تحت 760px بس (mobile.ts)؛ سطح المكتب يبقى على SeeworkShell.
 * - عناصر اللمس 44px على الأقل (التصميم 36px: هذا الفرق الوحيد في المقاسات).
 * - مناطق الأمان (الحاجز وشريط الصفحة الرئيسية) بـ env(safe-area-inset-*)، والارتفاع الديناميكي بـ dvh، والكيبورد بـ --kb (mobile.ts).
 */
import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import { groupProjects } from "../sidebarModel";
import { hasUnmerged, UnmergedMark } from "../UnmergedBar";
import { Ms } from "./Ms";
import type { MsName } from "./icons.gen";
import { HOME_PAGE, navOn, Notifications, openNotice, QuickSearch, type ShellProps, type SwPage } from "./Shell";
import { L } from "./strings";

const ICON_BTN = "inline-flex size-11 shrink-0 items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface";
const DRAWER_ROW = "w-full h-11 px-gutter-sm rounded flex items-center gap-gutter-sm text-start text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface";
const DRAWER_ROW_ON = "w-full h-11 px-gutter-sm rounded flex items-center gap-gutter-sm text-start bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface";
const TAB = "h-11 rounded flex flex-col items-center justify-center gap-0.5 transition-colors duration-state-change";
const TAB_ON = `${TAB} text-light-on-surface dark:text-dark-on-surface bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant`;
const TAB_OFF = `${TAB} text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface`;

const PAGES: Array<{ page: SwPage; icon: MsName; label: () => string }> = [
  { page: "chats", icon: "forum", label: () => L.allChats },
  { page: "projects", icon: "folder_open", label: () => L.projects },
  { page: "workspace", icon: "view_quilt", label: () => L.workspace },
  { page: "tasks", icon: "checklist", label: () => L.tasks },
  { page: "git", icon: "commit", label: () => L.reviewGit },
  { page: "agents", icon: "smart_toy", label: () => L.agents },
  { page: "toolkit", icon: "tune", label: () => L.toolkit },
  { page: "about", icon: "info", label: () => L.about },
  { page: "activity", icon: "history", label: () => L.activityLog },
];
const PAGES_BOTTOM: Array<{ page: SwPage; icon: MsName; label: () => string }> = [
  { page: "usage", icon: "data_usage", label: () => L.usage },
  { page: "settings", icon: "settings", label: () => L.settings },
];
const PAGE_TITLE: Partial<Record<SwPage, () => string>> = {
  overview: () => L.overview,
  chats: () => L.allChats,
  projects: () => L.projects,
  project: () => L.projects,
  workspace: () => L.workspace,
  tasks: () => L.tasks,
  git: () => L.reviewGit,
  agents: () => L.agents,
  settings: () => L.settings,
  activity: () => L.activityLog,
  about: () => L.about,
};

export function SeeworkMobileShell(props: ShellProps) {
  const [drawer, setDrawer] = useState(false);
  const [search, setSearch] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [readIds, setReadIds] = useState<string[]>([]);
  const unread = props.notices.some((n) => !readIds.includes(n.id));
  const chat = props.page === "chat";
  const tools = props.chatTools;
  const term = props.phoneTerminal;
  const go = (page: SwPage) => {
    setDrawer(false);
    props.onPage(page);
  };

  return (
    <div className="sw-root sw-phone">
      <div data-sw-canvas="" className="fixed inset-x-0 top-0 bottom-[var(--kb,0px)] z-0 flex flex-col overflow-hidden bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface font-body" style={{ maxHeight: "100dvh" }}>
        <header className="shrink-0 border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container pt-[env(safe-area-inset-top)] ps-[max(0.5rem,env(safe-area-inset-right))] pe-[max(0.5rem,env(safe-area-inset-left))]" data-sw-topbar="" data-sw-glass="bar">
          <div className="h-12 flex items-center justify-between gap-gutter-xs">
            <div className="flex items-center min-w-0">
              <button type="button" title={L.menu} aria-label={L.menu} aria-expanded={drawer} className={ICON_BTN} onClick={() => setDrawer(true)}>
                <Ms n="menu" className="text-[18px]" />
              </button>
              {chat ? (
                <p className="min-w-0 truncate font-title text-title-md text-light-on-surface dark:text-dark-on-surface" dir="auto">{props.chatTitle ?? L.chats}</p>
              ) : (
                <>
                  <span className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">SeeWork</span>
                  <span className="ms-gutter-xs min-w-0 truncate rounded-sm bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant px-gutter-xs py-0.5 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{PAGE_TITLE[props.page]?.() ?? ""}</span>
                </>
              )}
            </div>
            <div className="flex items-center shrink-0">
              <span ref={props.connSlot} className="flex items-center px-gutter-xs empty:hidden" />
              {chat ? (
                props.changeCount !== undefined && tools && (
                  <button type="button" title={L.agentChanges} aria-label={L.agentChanges} aria-pressed={tools.changes} onClick={tools.onChanges} className={`inline-flex h-11 min-w-11 items-center justify-center gap-gutter-xs rounded-sm border px-gutter-sm font-label text-label-sm text-light-on-surface dark:text-dark-on-surface ${tools.changes ? "border-light-outline dark:border-dark-outline bg-light-surface-container-high dark:bg-dark-surface-container-high" : "border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low"}`}>
                    <Ms n="difference" className="text-[15px] text-success" />
                    <span className="tabular-nums">{props.changeCount}</span>
                  </button>
                )
              ) : (
                <>
                  <button type="button" title={L.search} aria-label={L.search} className={ICON_BTN} onClick={() => setSearch(true)}>
                    <Ms n="search" className="text-[18px]" />
                  </button>
                  <button type="button" title={L.usage} aria-label={L.usage} className={ICON_BTN} onClick={() => props.onPage("usage")}>
                    <Ms n="data_usage" className="text-[18px]" />
                  </button>
                  <div>
                    <button type="button" title={L.notifications} aria-label={L.notifications} aria-expanded={notifOpen} className={`relative ${ICON_BTN}`} onClick={() => setNotifOpen((v) => !v)}>
                      <Ms n="notifications" className="text-[18px]" />
                      {unread && <span className="absolute top-2.5 end-2.5 size-1.5 rounded-full bg-warning" aria-hidden="true" />}
                    </button>
                    {notifOpen && (
                      <Notifications
                        phone
                        notices={props.notices}
                        readIds={readIds}
                        onReadAll={() => setReadIds(props.notices.map((n) => n.id))}
                        onOpen={(n) => {
                          setNotifOpen(false);
                          setReadIds((ids) => [...ids, n.id]);
                          openNotice(props, n);
                          props.onPage("chat");
                        }}
                        onActivity={() => {
                          setNotifOpen(false);
                          props.onPage("activity");
                        }}
                        onClose={() => setNotifOpen(false)}
                      />
                    )}
                  </div>
                </>
              )}
              <button type="button" title={L.toggleTheme} aria-label={L.toggleTheme} className={ICON_BTN} onClick={() => props.onTheme(props.theme === "dark" ? "light" : "dark")}>
                <Ms n={props.theme === "dark" ? "light_mode" : "dark_mode"} className="text-[18px]" />
              </button>
            </div>
          </div>
        </header>

        <div className="flex-1 min-h-0 min-w-0 flex flex-col">{props.children}</div>

        <nav aria-label={L.mobileNav} data-sw-tabbar="" data-sw-glass="bar" className="sw-tabbar shrink-0 border-t border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container pt-gutter-xs pb-[max(0.25rem,env(safe-area-inset-bottom))] px-gutter-sm grid grid-cols-3 gap-gutter-xs items-center">
          <button type="button" aria-current={navOn(props.page, HOME_PAGE) ? "page" : undefined} className={navOn(props.page, HOME_PAGE) ? TAB_ON : TAB_OFF} onClick={() => go(HOME_PAGE)}>
            <Ms n={HOME_PAGE === "overview" ? "home" : "folder_open"} className="text-[18px]" />
            <span className="font-label text-label-sm">{HOME_PAGE === "overview" ? L.home : L.projects}</span>
          </button>
          <button type="button" aria-current={chat ? "page" : undefined} className={chat ? TAB_ON : TAB_OFF} onClick={() => go("chat")}>
            <Ms n="chat_bubble" className="text-[18px]" />
            <span className="font-label text-label-sm">{L.chats}</span>
          </button>
          <button type="button" aria-pressed={!!term?.open} disabled={!term || (!!term.disabled && !term.open)} title={term?.disabled ?? undefined} className={`${term?.open ? TAB_ON : TAB_OFF} disabled:opacity-40`} onClick={term?.onToggle}>
            <Ms n="terminal" className="text-[18px]" />
            <span className="font-label text-label-sm">{L.terminal}</span>
          </button>
        </nav>

        {drawer && <MobileDrawer {...props} onClose={() => setDrawer(false)} onGo={go} />}
        {search && <QuickSearch phone sessions={props.sessions} titleOf={props.titleOf} onPage={props.onPage} onSelectSession={props.onSelectSession} onClose={() => setSearch(false)} />}
      </div>
    </div>
  );
}

/** الدرج: صفحات SeeWork الباقية، وتحتها المثبّت (مشاريع ثم محادثات) والمحادثات الأخيرة (على الجوال ما فيه شجرة جانبية) */
export function MobileDrawer(props: ShellProps & { onClose: () => void; onGo: (p: SwPage) => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const row = (item: { page: SwPage; icon: MsName; label: () => string }) => (
    <button key={item.page} type="button" aria-current={navOn(props.page, item.page) ? "page" : undefined} className={navOn(props.page, item.page) ? DRAWER_ROW_ON : DRAWER_ROW} onClick={() => props.onGo(item.page)}>
      <Ms n={item.icon} className="text-[18px]" />
      <span className="font-label text-label-lg">{item.label()}</span>
    </button>
  );
  const isPinned = (s: SessionInfo) => !!props.sessionPreferences[s.id]?.pinned;
  // المثبّت ما يتكرر في «الأخيرة»
  const recent: SessionInfo[] = props.sessions.filter((s) => !isPinned(s)).slice(0, 8);
  const pinnedChats = props.sessions.filter(isPinned);
  const pinnedProjects = groupProjects(props.sessions)
    .filter((p) => props.projectPreferences[p.key]?.pinned)
    .map((p) => ({ ...p, name: props.projectPreferences[p.key]?.name ?? p.name }));
  const chatRow = (s: SessionInfo, icon: MsName) => (
    <button key={s.id} type="button" aria-current={props.page === "chat" && s.id === props.activeId ? "page" : undefined} className={props.page === "chat" && s.id === props.activeId ? DRAWER_ROW_ON : DRAWER_ROW} onClick={() => { props.onClose(); props.onSelectSession(s.id); }}>
      <Ms n={icon} className="text-[15px]" />
      <span className="flex-1 min-w-0 truncate font-body text-body-sm" dir="auto">{props.titleOf(s)}</span>
      {hasUnmerged(s) && <UnmergedMark />}
    </button>
  );
  return (
    <div className="fixed inset-0 z-50 bg-light-scrim/60 dark:bg-dark-scrim/70 flex justify-start" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <aside role="dialog" aria-modal="true" aria-label={L.menu} className="w-72 max-w-[82vw] h-full bg-light-surface-container dark:bg-dark-surface-container border-e border-light-outline-variant dark:border-dark-outline-variant flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <div className="h-12 shrink-0 ps-gutter-md pe-gutter-xs border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between">
          <span className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">{L.sections}</span>
          <button ref={close} type="button" aria-label={L.closeMenu} className={ICON_BTN} onClick={props.onClose}>
            <Ms n="close" className="text-[18px]" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-gutter-sm space-y-gutter-xs">
          {PAGES.map(row)}
          {(pinnedProjects.length > 0 || pinnedChats.length > 0) && (
            <section aria-label={L.pinned} className="pt-gutter-md space-y-gutter-xs">
              <p className="px-gutter-sm pb-gutter-xs font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.pinned}</p>
              {pinnedProjects.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  title={p.dir}
                  className={DRAWER_ROW}
                  onClick={() => {
                    props.onClose();
                    if (props.onOpenProject) props.onOpenProject(p.dir);
                    else props.onPage("projects");
                  }}
                >
                  <Ms n="folder_open" className="text-[15px]" />
                  <span className="flex-1 min-w-0 truncate font-body text-body-sm" dir="auto">{p.name}</span>
                </button>
              ))}
              {pinnedChats.map((s) => chatRow(s, "push_pin"))}
            </section>
          )}
          <div className="pt-gutter-md">
            <div className="px-gutter-sm pb-gutter-xs flex items-center justify-between">
              <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.recentChats}</span>
              <button type="button" onClick={() => { props.onClose(); props.onNewChat(); props.onPage("chat"); }} className="inline-flex h-11 items-center gap-gutter-xs rounded px-gutter-sm font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high">
                <Ms n="add_comment" className="text-[14px]" />
                {L.newChat}
              </button>
            </div>
            {recent.length === 0 && <p className="px-gutter-sm font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.noChats}</p>}
            {recent.map((s) => chatRow(s, "chat_bubble_outline"))}
          </div>
        </div>
        <div className="shrink-0 p-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant space-y-gutter-xs">{PAGES_BOTTOM.map(row)}</div>
      </aside>
    </div>
  );
}
