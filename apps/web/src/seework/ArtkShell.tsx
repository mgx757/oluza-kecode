/**
 * هيكل ARTK1 (تصميم «الإطار المُدمج»): شريط نافذة موحّد بدون حدود، وتحته ثلاث ألواح عائمة بزوايا مدوّرة
 * فوق خلفية أغمق: القائمة الجانبية الموحّدة (التنقل والمثبّتة والمحادثات والمستخدم)، وسطح العمل في الوسط،
 * ولوحة البيئة يسار المحادثة (المشروع والفرع والاستهلاك وتعديلات الوكيل).
 * نفس بيانات هيكل SeeWork (Shell.tsx) ونفس الألوان؛ الاختلاف في الترتيب والأشكال بس.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ENGINES, type SessionInfo } from "@kecode/shared";
import { activeLang, selectLang } from "../locale";
import { lsGet, lsSet } from "../sessionUi";
import { relTime } from "../sidebarModel";
import { hasUnmerged, UnmergedMark } from "../UnmergedBar";
import { taskStatus } from "../Tasks";
import { Ms } from "./Ms";
import type { MsName } from "./icons.gen";
import { L } from "./strings";
import { InspectorSlot } from "./inspectorSlot";
import { ArtkUi, DEFAULT_DESIGN } from "./design";
import { DesignRow } from "./DesignRow";
import { bridge, HIDDEN_PAGES, MENU_ROW, navOn, Notifications, openNotice, ProjectNode, searchPages, useRowMenu, useTreeModel, WindowControls, type ShellProps, type SwPage } from "./Shell";
import { groupProjects } from "../sidebarModel";
import { serverText } from "../composerLocale";
import { ChatMenu, RenameField } from "./artkShared";

/* ===== كلاسات التصميم (ARTK1) ===== */
const HDR_BTN = "inline-flex size-8 items-center justify-center rounded-lg text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface";
const PILL_BTN = "inline-flex size-7 items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent";
const PILL_BTN_ON = "inline-flex size-7 items-center justify-center rounded-md bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface transition-colors duration-state-change";
const HIST_BTN = "inline-flex size-6 items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface";
const PILL_GROUP = "flex items-center gap-0.5 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low p-0.5";
const NAV_BTN = "w-full h-9 inline-flex items-center justify-between gap-gutter-sm rounded-lg border border-transparent px-gutter-sm text-light-on-surface dark:text-dark-on-surface transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container";
const NAV_BTN_ON = "w-full h-9 inline-flex items-center justify-between gap-gutter-sm rounded-lg px-gutter-sm bg-light-surface dark:bg-dark-surface border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface shadow-sm";
const PANEL = "rounded-xl bg-light-surface-container-low/70 dark:bg-dark-surface-container-low/60 border border-light-outline-variant/60 dark:border-dark-outline-variant/60 flex flex-col overflow-hidden";
const HAIR = "border-light-outline-variant/60 dark:border-dark-outline-variant/60";
const ROW = "w-full flex items-center gap-gutter-sm rounded-lg px-gutter-sm py-1.5 text-start text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors";
const ROW_ON = "w-full flex items-center gap-gutter-sm rounded-lg bg-light-surface dark:bg-dark-surface border border-light-outline-variant dark:border-dark-outline-variant px-gutter-sm py-1 text-start shadow-sm";
const MENU_ITEM = "w-full px-gutter-sm py-1.5 flex items-center justify-between gap-gutter-sm text-start text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high focus:bg-light-surface-container-high dark:focus:bg-dark-surface-container-high focus:outline-none transition-colors";
const SECTION_LABEL = "font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";
const SEP = "h-4 w-px bg-light-outline-variant dark:bg-dark-outline-variant";

const INSPECTOR_KEY = "artk1.inspector";

/**
 * أقسام مخفية مؤقتاً من ARTK1 (المحادثات، ومساحة العمل، والمراجعة وGit): الصفحات نفسها باقية،
 * تشيلها من هنا وترجع للقائمة والبحث. المحادثة نفسها تنفتح من المثبّتة والمحادثات والبحث.
 */
export const ARTK_HIDDEN_PAGES: readonly SwPage[] = ["chat", "workspace", "git"];
/** ظاهرة في ARTK1: مو مخفية هنا ولا مخفية مؤقتاً في كل الواجهات (HIDDEN_PAGES). دالة مو ثابت: Shell وArtkShell يستوردون بعض */
const artkShown = (page: SwPage) => !ARTK_HIDDEN_PAGES.includes(page) && !HIDDEN_PAGES.includes(page);
/** شجرة المشاريع في القائمة الجانبية: مخفية، والمثبّتة مكانها (المشاريع من صفحة المشاريع) */
const SHOW_PROJECT_TREE = false;
/** عدد المشاريع اللي تطلع لو ما فيه شي مثبّت */
const RECENT_PROJECTS = 5;

const NAV: Array<{ page: SwPage; icon: MsName; label: string }> = [
  { page: "overview", icon: "home", get label() { return L.overview; } },
  { page: "today", icon: "analytics", get label() { return L.today; } },
  { page: "projects", icon: "folder_open", get label() { return L.projects; } },
  { page: "chat", icon: "chat_bubble_outline", get label() { return L.chats; } },
  { page: "workspace", icon: "view_quilt", get label() { return L.workspace; } },
  { page: "tasks", icon: "checklist", get label() { return L.tasks; } },
  { page: "git", icon: "commit", get label() { return L.reviewGit; } },
];

export function ArtkShell(props: ShellProps) {
  const [sideOpen, setSideOpen] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const active = props.sessions.find((s) => s.id === props.activeId);
  // لوحة البيئة: في المحادثة تتبع زر «التعديلات» (عشان صندوق التعديلات ينطلب)، وفي باقي الصفحات اختيار محفوظ
  const [pageInspector, setPageInspector] = useState(() => lsGet(INSPECTOR_KEY) !== "0");
  const togglePageInspector = () => {
    setPageInspector((v) => {
      lsSet(INSPECTOR_KEY, v ? "0" : "1");
      return !v;
    });
  };
  const onChat = props.page === "chat";
  const inspector = onChat ? !!props.chatTools?.changes && !!active : pageInspector;
  const toggleInspector = onChat ? props.chatTools?.onChanges : togglePageInspector;

  return (
    <div className="sw-root">
      <div data-sw-canvas="" data-artk1="" className="fixed inset-0 z-0 flex flex-col overflow-hidden bg-light-surface-container dark:bg-dark-surface-container-lowest text-light-on-surface dark:text-dark-on-surface font-body">
        <ArtkTitleBar {...props} sideOpen={sideOpen} onToggleSide={() => setSideOpen((v) => !v)} inspector={inspector} onToggleInspector={toggleInspector} />
        <div className="flex-1 flex min-h-0 px-gutter-sm pb-gutter-sm gap-gutter-sm">
          {sideOpen && <ArtkSidebar {...props} onSearch={() => setSearchOpen(true)} />}
          <main data-artk1-main="" className="flex-1 min-w-0 flex flex-col rounded-xl border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface shadow-sm overflow-hidden">
            <ArtkUi.Provider value={true}>
              <InspectorSlot.Provider value={inspector && onChat ? slot : null}>{props.children}</InspectorSlot.Provider>
            </ArtkUi.Provider>
          </main>
          {inspector && onChat && active && <ArtkInspector session={active} onClose={props.chatTools!.onChanges} slotRef={setSlot} />}
          {inspector && !onChat && <ArtkPageInspector {...props} active={active} onClose={togglePageInspector} />}
        </div>
        {searchOpen && <ArtkQuickSearch {...props} onClose={() => setSearchOpen(false)} />}
      </div>
    </div>
  );
}

function ArtkTitleBar(props: ShellProps & { sideOpen: boolean; onToggleSide: () => void; inspector: boolean; onToggleInspector?: () => void }) {
  const frameless = !!bridge()?.frameless;
  const [notifOpen, setNotifOpen] = useState(false);
  const [readIds, setReadIds] = useState<string[]>([]);
  const unread = props.notices.some((n) => !readIds.includes(n.id));
  const tools = props.chatTools;
  return (
    <header data-sw-glass="bar" className={`h-12 shrink-0 px-gutter-md flex items-center justify-between gap-gutter-md${frameless ? " sw-drag" : ""}`}>
      {/* يمين: طي القائمة الجانبية، وسجل التنقل */}
      <div className="flex items-center gap-gutter-xs">
        <button type="button" aria-label={L.toggleSidebar} aria-pressed={props.sideOpen} className={HDR_BTN} onClick={props.onToggleSide}>
          <Ms n="dock_to_right" className="text-[16px] ms-flip" />
        </button>
        <div className="flex items-center gap-0.5 rounded-lg bg-light-surface-container-low/70 dark:bg-dark-surface-container-low/70 p-0.5 border border-light-outline-variant/60 dark:border-dark-outline-variant/60" aria-label={L.navHistory}>
          <button type="button" aria-label={L.back} disabled={!props.canBack} className={props.canBack ? HIST_BTN : `${HIST_BTN} opacity-40 cursor-not-allowed`} onClick={props.onBack}>
            <Ms n="chevron_right" className="text-[15px] ms-flip" />
          </button>
          <button type="button" aria-label={L.forward} disabled={!props.canForward} className={props.canForward ? HIST_BTN : `${HIST_BTN} opacity-40 cursor-not-allowed`} onClick={props.onForward}>
            <Ms n="chevron_left" className="text-[15px] ms-flip" />
          </button>
        </div>
      </div>
      {/* يسار: مجموعة أدوات المحادثة، والتنبيهات، والمظهر، وأزرار النافذة */}
      <div className="flex items-center gap-gutter-sm">
        <div className={PILL_GROUP} role="group" aria-label={L.chatTools}>
          {!ARTK_HIDDEN_PAGES.includes("git") && (
            <button type="button" title={L.reviewGit} aria-label={L.reviewGit} aria-pressed={props.page === "git"} className={props.page === "git" ? PILL_BTN_ON : PILL_BTN} onClick={() => props.onPage("git")}>
              <Ms n="commit" className="text-[15px]" />
            </button>
          )}
          <button type="button" title={tools?.terminalDisabled ?? L.terminal} aria-label={L.terminal} aria-pressed={!!tools?.terminal} className={tools?.terminal ? PILL_BTN_ON : PILL_BTN} disabled={!tools || (!!tools.terminalDisabled && !tools.terminal)} onClick={tools?.onTerminal}>
            <Ms n="terminal" className="text-[15px]" />
          </button>
          <button type="button" title={L.environmentPanel} aria-label={L.environmentPanel} aria-pressed={props.inspector} className={props.inspector ? PILL_BTN_ON : PILL_BTN} disabled={!props.onToggleInspector} onClick={props.onToggleInspector}>
            <Ms n="dock_to_right" className="text-[15px]" />
          </button>
        </div>
        <div className="flex items-center gap-0.5">
          <div className="relative">
            <button type="button" aria-label={L.notifications} aria-expanded={notifOpen} className={`relative ${HDR_BTN}`} onClick={() => setNotifOpen((v) => !v)}>
              <Ms n="notifications" className="text-[16px]" />
              {unread && <span className="absolute top-1.5 start-1.5 size-1.5 rounded-full bg-warning" aria-hidden="true" />}
            </button>
            {notifOpen && (
              <Notifications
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
          <button type="button" aria-label={L.toggleTheme} className={HDR_BTN} onClick={() => props.onTheme(props.theme === "dark" ? "light" : "dark")}>
            <Ms n={props.theme === "dark" ? "light_mode" : "dark_mode"} className="text-[16px]" />
          </button>
        </div>
        {frameless && <div className={SEP} />}
        <WindowControls bare />
      </div>
    </header>
  );
}

const MENU_ICON = "text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant";

/** صف محادثة في القائمة الجانبية: زر ⋯ يفتح قائمة (تثبيت، إعادة تسمية، حذف). الحذف يمر بنافذة التأكيد المعتادة */
function ChatRow(props: {
  session: SessionInfo;
  icon: MsName;
  title: string;
  on: boolean;
  pinned: boolean;
  onOpen: () => void;
  onPin: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const { menu, setMenu, wrap, trigger, choose } = useRowMenu();
  const [renaming, setRenaming] = useState(false);
  const { on, icon, title } = props;
  // ما ينحذف وهو يبدّل محرّكه أو فيه عملية على نسخته (نفس شرط القائمة القديمة)
  const deleteDisabled = !!props.session.workspaceOp || !!props.session.switchingEngine;
  return (
    <div ref={wrap} className={`group relative flex items-center gap-1 rounded-lg ${on ? "bg-light-surface dark:bg-dark-surface border border-light-outline-variant dark:border-dark-outline-variant shadow-sm" : "text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors"} ps-gutter-sm pe-1 py-1`}>
      {renaming ? (
        <form
          className="flex-1 min-w-0 flex items-center gap-gutter-sm"
          onSubmit={(e) => {
            e.preventDefault();
            const v = new FormData(e.currentTarget).get("name")?.toString().trim();
            if (v) props.onRename(v);
            setRenaming(false);
          }}
        >
          <Ms n={icon} className="text-[13px] shrink-0" />
          <input
            name="name"
            aria-label={L.chatName(title)}
            defaultValue={title}
            maxLength={96}
            dir="auto"
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onBlur={() => setRenaming(false)}
            onKeyDown={(e) => e.key === "Escape" && setRenaming(false)}
            className="min-w-0 flex-1 h-6 rounded-md border border-light-outline dark:border-dark-outline bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-xs font-body text-body-sm text-light-on-surface dark:text-dark-on-surface focus:outline-none"
          />
        </form>
      ) : (
        <button type="button" data-session={props.session.id} aria-current={on ? "page" : undefined} className="flex-1 min-w-0 flex items-center gap-gutter-sm py-0.5 text-start" onClick={props.onOpen}>
          {on ? <span className="size-1.5 rounded-full bg-light-primary dark:bg-dark-primary shrink-0" aria-hidden="true" /> : <Ms n={icon} className={`text-[13px] shrink-0${icon === "push_pin" ? " text-light-primary dark:text-dark-primary" : ""}`} />}
          <span className={on ? "flex-1 truncate font-body text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface" : "flex-1 truncate font-body text-body-sm"}>{title}</span>
          {hasUnmerged(props.session) && <UnmergedMark />}
        </button>
      )}
      {!renaming && (
        <button ref={trigger} type="button" title={L.optionsFor(title)} aria-label={L.optionsFor(title)} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} className={`${menu ? "opacity-100 bg-light-surface-container-high dark:bg-dark-surface-container-high" : "opacity-0 group-hover:opacity-100 focus:opacity-100"} shrink-0 inline-flex size-6 items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-all`}>
          <Ms n="more_horiz" className="text-[14px]" />
        </button>
      )}
      {menu && (
        <div role="menu" aria-label={L.optionsFor(title)} className="absolute top-full end-0 mt-gutter-xs z-50 w-48 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-lg p-gutter-xs">
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onPin)}>
            <Ms n="push_pin" className={MENU_ICON} /> {props.pinned ? L.unpin : L.pinChat}
          </button>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => setRenaming(true))}>
            <Ms n="edit" className={MENU_ICON} /> {L.rename}
          </button>
          <button type="button" role="menuitem" disabled={deleteDisabled} className={`${MENU_ROW} !text-light-error dark:!text-dark-error disabled:opacity-50 disabled:cursor-not-allowed`} onClick={() => choose(props.onDelete)}>
            <Ms n="delete" className="text-[14px]" /> {L.deleteChat}
          </button>
        </div>
      )}
    </div>
  );
}

/** مشروع في القائمة الجانبية (مثبّت، أو من آخر المشاريع): الضغط يفتح صفحة المشروع، وزر ⋯ فيه محادثة جديدة والتثبيت والإعدادات */
function ProjectRow(props: { name: string; dir: string; pinned: boolean; onOpen: () => void; onNewChat: () => void; onPin: () => void; onSettings: () => void }) {
  const { menu, setMenu, wrap, trigger, choose } = useRowMenu();
  return (
    <div ref={wrap} className="group relative flex items-center gap-1 rounded-lg text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors ps-gutter-sm pe-1 py-1">
      <button type="button" title={props.dir} className="flex-1 min-w-0 flex items-center gap-gutter-sm py-0.5 text-start" onClick={props.onOpen}>
        <Ms n="folder" className="text-[13px] shrink-0 text-light-primary dark:text-dark-primary" />
        <span className="flex-1 truncate font-body text-body-sm"><bdi>{props.name}</bdi></span>
      </button>
      <button ref={trigger} type="button" title={L.optionsFor(props.name)} aria-label={L.optionsFor(props.name)} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} className={`${menu ? "opacity-100 bg-light-surface-container-high dark:bg-dark-surface-container-high" : "opacity-0 group-hover:opacity-100 focus:opacity-100"} shrink-0 inline-flex size-6 items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-all`}>
        <Ms n="more_horiz" className="text-[14px]" />
      </button>
      {menu && (
        <div role="menu" aria-label={L.optionsFor(props.name)} className="absolute top-full end-0 mt-gutter-xs z-50 w-48 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-lg p-gutter-xs">
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onNewChat)}>
            <Ms n="add" className={MENU_ICON} /> {L.newChatInProject}
          </button>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onPin)}>
            <Ms n="push_pin" className={MENU_ICON} /> {props.pinned ? L.unpinProject : L.pinProject}
          </button>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onSettings)}>
            <Ms n="settings" className={MENU_ICON} /> {L.projectSettings}
          </button>
        </div>
      )}
    </div>
  );
}

export function ArtkSidebar(props: ShellProps & { onSearch: () => void }) {
  const { projects, pinnedList, chats, isOpen, toggle, removeProject } = useTreeModel(props);
  const pinnedProjects = groupProjects(props.sessions)
    .filter((p) => props.projectPreferences[p.key]?.pinned)
    .map((p) => ({ ...p, name: props.projectPreferences[p.key]?.name ?? p.name }));
  const recentProjects = SHOW_PROJECT_TREE || pinnedProjects.length > 0 || pinnedList.length > 0 ? [] : projects.slice(0, RECENT_PROJECTS);
  const projectRow = (p: (typeof projects)[number], pinned: boolean) => (
    <ProjectRow
      key={p.key}
      name={p.name}
      dir={p.dir}
      pinned={pinned}
      onOpen={() => (props.onOpenProject ? props.onOpenProject(p.dir) : props.onPage("projects"))}
      onNewChat={() => props.onNewSessionIn(p.dir)}
      onPin={() => props.onProjectPreference(p.key, { pinned: !pinned })}
      onSettings={() => props.onProjectSettings(p.dir)}
    />
  );
  const nav = (item: { page: SwPage; icon: MsName; label: string }) => {
    const on = navOn(props.page, item.page);
    return (
      <button key={item.page} type="button" aria-current={on ? "page" : undefined} className={on ? NAV_BTN_ON : NAV_BTN} onClick={() => props.onPage(item.page)}>
        <span className="inline-flex items-center gap-gutter-sm min-w-0">
          <Ms n={item.icon} className={`text-[16px] ${on ? "text-light-on-surface dark:text-dark-on-surface" : "text-light-on-surface-variant dark:text-dark-on-surface-variant"}`} />
          <span className="font-label text-label-lg truncate">{item.label}</span>
        </span>
      </button>
    );
  };
  const row = (s: SessionInfo, icon: MsName) => (
    <ChatRow
      key={s.id}
      session={s}
      icon={icon}
      title={props.titleOf(s)}
      on={s.id === props.activeId && props.page === "chat"}
      pinned={!!props.sessionPreferences[s.id]?.pinned}
      onOpen={() => props.onSelectSession(s.id)}
      onPin={() => props.onSessionPreference(s.id, { pinned: !props.sessionPreferences[s.id]?.pinned })}
      onRename={(name) => props.onSessionPreference(s.id, { name })}
      onDelete={() => props.onDeleteSession(s)}
    />
  );
  return (
    <aside aria-label={L.unifiedSidebar} data-sw-glass="tree" className={`w-60 shrink-0 ${PANEL}`}>
      <nav aria-label={L.sections} className={`p-gutter-sm space-y-1 border-b ${HAIR}`}>
        <button type="button" onClick={props.onNewChat} className={NAV_BTN}>
          <span className="inline-flex items-center gap-gutter-sm">
            <Ms n="add_comment" className="text-[16px] text-light-primary dark:text-dark-primary" />
            <span className="font-label text-label-lg">{L.newChat}</span>
          </span>
        </button>
        <button type="button" onClick={props.onSearch} className={NAV_BTN}>
          <span className="inline-flex items-center gap-gutter-sm">
            <Ms n="search" className="text-[16px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
            <span className="font-label text-label-lg">{L.search}</span>
          </span>
          <kbd className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant" dir="ltr">Ctrl+K</kbd>
        </button>
        {NAV.filter((n) => artkShown(n.page)).map(nav)}
      </nav>
      <div className="flex-1 overflow-y-auto p-gutter-sm space-y-gutter-md">
        {(pinnedProjects.length > 0 || pinnedList.length > 0) && (
          <section aria-label={L.pinnedChats} className="space-y-gutter-xs">
            <div className="px-gutter-xs flex items-center gap-gutter-xs text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <Ms n="push_pin" className="text-[12px]" />
              <span className="font-label text-label-sm">{L.pinned}</span>
            </div>
            {/* المشاريع المثبّتة أولاً (من زر الدبوس في صفحة المشاريع)، بعدها المحادثات المثبّتة */}
            {pinnedProjects.length > 0 && (
              <div className="space-y-gutter-xs">{pinnedProjects.map((p) => projectRow(p, true))}</div>
            )}
            {pinnedList.length > 0 && <div className="space-y-gutter-xs">{pinnedList.map((s) => row(s, "push_pin"))}</div>}
          </section>
        )}
        {/* ما فيه شي مثبّت: آخر المشاريع بدل قائمة فاضية */}
        {recentProjects.length > 0 && (
          <section aria-label={L.recentProjects} className="space-y-gutter-xs">
            <div className="px-gutter-xs flex items-center gap-gutter-xs text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <Ms n="history" className="text-[12px]" />
              <span className="font-label text-label-sm">{L.recentProjects}</span>
            </div>
            <div className="space-y-gutter-xs">{recentProjects.map((p) => projectRow(p, false))}</div>
          </section>
        )}
        {SHOW_PROJECT_TREE && <div className={`border-t ${HAIR}`} />}
        {SHOW_PROJECT_TREE && <section aria-label={L.projects} className="space-y-gutter-xs">
          <div className="px-gutter-xs flex items-center justify-between">
            <span className={SECTION_LABEL}>{L.projects}</span>
            <button type="button" title={L.newProject} aria-label={L.addProject} onClick={props.onNewProject} className="inline-flex size-6 items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface">
              <Ms n="create_new_folder" className="text-[13px]" />
            </button>
          </div>
          <div className="space-y-1">
            {projects.map((p) => (
              <ProjectNode
                key={p.key}
                project={p}
                open={isOpen(p)}
                pinned={!!props.projectPreferences[p.key]?.pinned}
                onToggle={() => toggle(p)}
                onNew={() => props.onNewSessionIn(p.dir)}
                onRename={(name) => props.onProjectPreference(p.key, { name })}
                onPin={() => props.onProjectPreference(p.key, { pinned: !props.projectPreferences[p.key]?.pinned })}
                onSettings={() => props.onProjectSettings(p.dir)}
                onRemove={() => removeProject(p)}
              >
                {p.sessions.map((s) => row(s, "chat_bubble_outline"))}
              </ProjectNode>
            ))}
          </div>
        </section>}
        {chats.length > 0 && (
          <>
            <div className={`border-t ${HAIR}`} />
            <section aria-label={L.standaloneChats} className="space-y-gutter-xs">
              <div className="px-gutter-xs">
                <span className={SECTION_LABEL}>{L.chats}</span>
              </div>
              <div className="space-y-1">{chats.map((s) => row(s, "chat_bubble_outline"))}</div>
            </section>
          </>
        )}
      </div>
      <UserMenu {...props} />
    </aside>
  );
}

/** أسفل القائمة: زر المستخدم وقائمة تطلع لفوق (الإعدادات، والاستهلاك، والتصميم، واللغة) */
function UserMenu(props: ShellProps) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const items = Array.from(wrap.current?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]") ?? []);
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", keys);
    wrap.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", keys);
    };
  }, [open]);
  const choose = (run: () => void) => {
    setOpen(false);
    run();
  };
  const lang = activeLang();
  const item = (icon: MsName, label: string, run: () => void, side?: ReactNode) => (
    <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => choose(run)}>
      <span className="inline-flex items-center gap-gutter-sm">
        <Ms n={icon} className="text-[15px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
        <span className="font-label text-label-lg">{label}</span>
      </span>
      {side}
    </button>
  );
  const sideText = (text: string) => <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{text}</span>;
  return (
    <div ref={wrap} className={`relative p-gutter-xs border-t ${HAIR}`}>
      {open && (
        <div role="menu" aria-label={L.userMenu} className="absolute bottom-full inset-x-gutter-xs mb-1.5 z-40 rounded-xl border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container shadow-xl py-1 space-y-0.5">
          {item("smart_toy", L.agents, () => props.onPage("agents"))}
          {item("settings", L.settings, () => props.onPage("settings"))}
          {item("data_usage", L.usage, () => props.onPage("usage"))}
          {item("history", L.activityLog, () => props.onPage("activity"))}
          {props.onDesign && <DesignRow design={props.design ?? DEFAULT_DESIGN} onDesign={(d) => choose(() => props.onDesign!(d))} />}
          {item("forum", L.interfaceLanguage, () => selectLang(lang === "ar" ? "en" : "ar"), sideText(L.langName))}
        </div>
      )}
      <button ref={trigger} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="w-full px-gutter-sm py-1.5 rounded-lg flex items-center justify-between gap-gutter-sm text-start hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container transition-colors duration-state-change">
        <span className="inline-flex items-center gap-gutter-sm min-w-0">
          <span className="size-7 shrink-0 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary inline-flex items-center justify-center font-label text-label-sm" aria-hidden="true">K</span>
          <span className="min-w-0 flex flex-col">
            <span className="truncate font-label text-label-lg text-light-on-surface dark:text-dark-on-surface" dir="ltr">Kecode</span>
            <span className="truncate font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.userMenuSub}</span>
          </span>
        </span>
        <Ms n="expand_less" className="text-[15px] text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0" />
      </button>
    </div>
  );
}

/** لوحة البيئة يسار المحادثة: المشروع والفرع والمحرّك، والاستهلاك، وتعديلات الوكيل (المحادثة ترسمها في المكان المخصص) */
/** قيمة مترجمة: خط الواجهة، لأن الخط الثابت يفكّك الحروف العربية */
const words = (text: string) => <span className="font-label text-label-md">{text}</span>;

export function ArtkInspector(props: { session: SessionInfo; onClose: () => void; slotRef: (el: HTMLElement | null) => void }) {
  const s = props.session;
  const ws = s.workspace;
  const project = ws?.scratch ? L.chat : (ws?.originalDir ?? s.cwd).split(/[\\/]/).filter(Boolean).pop() ?? s.cwd;
  const engine = ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine;
  const branch = ws?.branch ?? ws?.baseBranch ?? null;
  const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
  const kv = (k: string, v: ReactNode) => (
    <div className="flex items-center justify-between gap-gutter-sm">
      <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0">{k}</span>
      <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface truncate" dir="auto">{v}</span>
    </div>
  );
  const card = "rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface p-gutter-sm space-y-2 shadow-sm";
  return (
    <aside aria-label={L.environmentPanel} data-sw-glass="tree" className={`w-64 shrink-0 ${PANEL}`}>
      <div className="flex-1 overflow-y-auto p-gutter-sm space-y-gutter-md">
        <section aria-label={L.envTitle} className="space-y-gutter-xs">
          <div className="px-gutter-xs flex items-center justify-between">
            <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">{L.envTitle}</span>
            <button type="button" title={L.closeEnvironment} aria-label={L.closeEnvironment} onClick={props.onClose} className="inline-flex size-6 items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors">
              <Ms n="close" className="text-[14px]" />
            </button>
          </div>
          <div className={card}>
            {kv(L.workspace, <span title={ws?.originalDir ?? s.cwd}>{project}</span>)}
            {branch && kv(L.envBranch, <span className="rounded-md bg-light-surface-container dark:bg-dark-surface-container px-1.5 py-0.5 text-[11px]">{branch}</span>)}
            {kv(L.envMode, words(ws?.mode === "worktree" ? L.envModeWorktree : L.envModeDirect))}
            {kv(L.linkEngine, engine)}
            {s.model && kv(L.model, s.model)}
          </div>
        </section>
        <div className={`border-t ${HAIR}`} />
        <section aria-label={L.envUsage} className="space-y-gutter-xs">
          <div className="px-gutter-xs">
            <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">{L.envUsage}</span>
          </div>
          <div className={card}>
            {kv(L.envInput, words(L.envTokens(fmt(s.usage?.inputTokens ?? 0))))}
            {kv(L.envOutput, words(L.envTokens(fmt(s.usage?.outputTokens ?? 0))))}
            {(s.usage?.cacheReadTokens ?? 0) > 0 && kv(L.envCache, words(L.envTokens(fmt(s.usage.cacheReadTokens))))}
            {s.usage?.costUsd !== undefined && kv(L.cost, `$${s.usage.costUsd.toFixed(2)}`)}
          </div>
        </section>
        {/* تعديلات الوكيل: المحادثة ترسمها هنا (portal) لما الجلسة لها نسخة */}
        <div ref={props.slotRef} className="empty:hidden space-y-gutter-xs" />
      </div>
    </aside>
  );
}

/** لوحة البيئة في باقي الصفحات: المشروع الحالي، والنسخ المستقلة، وآخر النشاط؛ وفي المهام: اللوحة وأعداد الحالات */
export function ArtkPageInspector(props: ShellProps & { active?: SessionInfo; onClose: () => void }) {
  const s = props.active;
  const card = "rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface p-gutter-sm space-y-2 shadow-sm";
  const kv = (k: string, v: ReactNode) => (
    <div className="flex items-center justify-between gap-gutter-sm">
      <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0">{k}</span>
      <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface truncate" dir="auto">{v}</span>
    </div>
  );
  const head = (title: string, side?: ReactNode, close?: boolean) => (
    <div className="px-gutter-xs flex items-center justify-between">
      <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">{title}</span>
      {close ? (
        <button type="button" title={L.closeEnvironment} aria-label={L.closeEnvironment} onClick={props.onClose} className="inline-flex size-6 items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors">
          <Ms n="close" className="text-[14px]" />
        </button>
      ) : side}
    </div>
  );
  const chip = (text: string, tone: "success" | "warning" | "plain" = "plain") => (
    <span className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[11px] ${tone === "success" ? "bg-success-container text-on-success-container" : tone === "warning" ? "bg-warning-container text-on-warning-container" : "bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant"}`}>{text}</span>
  );
  const rowBox = "rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-gutter-sm py-1.5 flex items-center justify-between gap-gutter-xs shadow-sm";
  const hair = <div className={`border-t ${HAIR}`} />;
  const projectName = (x: SessionInfo) => (x.workspace?.scratch ? L.chat : (x.workspace?.originalDir ?? x.cwd).split(/[\\/]/).filter(Boolean).pop() ?? x.cwd);

  if (props.page === "tasks") {
    const byId = Object.fromEntries(props.sessions.map((x) => [x.id, x]));
    const all = Object.values(props.tasks ?? {}).flatMap((t) => t?.tasks ?? []);
    const counts = { done: 0, progress: 0, approval: 0, todo: 0 };
    for (const t of all) {
      const st = taskStatus(t, byId);
      const linked = t.sessionId ? byId[t.sessionId] : undefined;
      if (st === "done") counts.done++;
      else if (st === "todo") counts.todo++;
      else if (st === "waiting" && (linked?.status === "awaiting-approval" || linked?.status === "awaiting-answer")) counts.approval++;
      else counts.progress++;
    }
    const status = (label: string, n: number, tone: "success" | "warning" | "plain") => (
      <div className={rowBox}>
        <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface truncate">{label}</span>
        {chip(String(n), tone)}
      </div>
    );
    return (
      <aside aria-label={L.environmentPanel} data-sw-glass="tree" className={`w-64 shrink-0 ${PANEL}`}>
        <div className="flex-1 overflow-y-auto p-gutter-sm space-y-gutter-md">
          <section aria-label={L.envTitle} className="space-y-gutter-xs">
            {head(L.envTitle, null, true)}
            <div className={card}>
              {kv(L.envBoard, s ? projectName(s) : "—")}
              {kv(L.envTotal, chip(String(all.length)))}
            </div>
          </section>
          {hair}
          <section aria-label={L.envStatus} className="space-y-gutter-xs">
            {head(L.envStatus)}
            <div className="space-y-gutter-xs">
              {status(L.done, counts.done, "success")}
              {status(L.inProgress, counts.progress, "plain")}
              {status(L.needsApproval, counts.approval, "warning")}
              {status(L.notStarted, counts.todo, "plain")}
            </div>
          </section>
        </div>
      </aside>
    );
  }

  const worktrees = props.sessions.filter((x) => x.workspace?.mode === "worktree" && x.workspace.branch);
  const recent = [...props.sessions].sort((a, b) => b.lastActivity - a.lastActivity).slice(0, 3);
  const branch = s?.workspace?.branch ?? s?.workspace?.baseBranch ?? null;
  return (
    <aside aria-label={L.environmentPanel} data-sw-glass="tree" className={`w-64 shrink-0 ${PANEL}`}>
      <div className="flex-1 overflow-y-auto p-gutter-sm space-y-gutter-md">
        <section aria-label={L.envTitle} className="space-y-gutter-xs">
          {head(L.envTitle, null, true)}
          <div className={card}>
            {kv(L.project, s ? projectName(s) : "—")}
            {branch && kv(L.envBranch, <span className="rounded-md bg-light-surface-container dark:bg-dark-surface-container px-1.5 py-0.5 text-[11px]">{branch}</span>)}
            {s && kv(L.linkEngine, ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine)}
          </div>
        </section>
        {hair}
        <section aria-label={L.envWorktrees} className="space-y-gutter-xs">
          {head(L.envWorktrees, <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{worktrees.length}</span>)}
          <div className="space-y-gutter-xs">
            {worktrees.length === 0 && <p className="px-gutter-xs font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.noWorktrees}</p>}
            {worktrees.slice(0, 6).map((x) => (
              <button key={x.id} type="button" onClick={() => props.onSelectSession(x.id)} className={`w-full text-start ${rowBox} hover:border-light-outline dark:hover:border-dark-outline`}>
                <span className="truncate font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface" dir="ltr">{x.workspace.branch}</span>
                {x.workspace.state === "merged" ? chip(L.envMerged) : chip(L.envActive, "success")}
              </button>
            ))}
          </div>
        </section>
        {hair}
        <section aria-label={L.envActivity} className="space-y-gutter-xs">
          {head(L.envActivity, <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.envRecent}</span>)}
          <div className="space-y-gutter-xs">
            {recent.map((x) => (
              <button key={x.id} type="button" onClick={() => props.onSelectSession(x.id)} className="w-full text-start rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-gutter-sm py-1.5 space-y-0.5 shadow-sm hover:border-light-outline dark:hover:border-dark-outline">
                <p className="truncate font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">{props.titleOf(x)}</p>
                <p className="truncate font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{`${ENGINES.find((e) => e.id === x.engine)?.label ?? x.engine} · ${relTime(x.lastActivity)}`}</p>
              </button>
            ))}
          </div>
        </section>
      </div>
    </aside>
  );
}

type SearchKind = "all" | "chat" | "project" | "page";

/** البحث السريع (Ctrl+K) بشكل ARTK1: تصفية حسب النوع، وأيقونة ونوع لكل نتيجة، والأسهم وEnter للاختيار */
export function ArtkQuickSearch(props: ShellProps & { onClose: () => void }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<SearchKind>("all");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** نتيجة نقل محادثة، تحت صفها */
  const [note, setNote] = useState<{ id: string; text: string; bad?: true } | null>(null);
  useEffect(() => input.current?.focus(), []);
  const move = async (s: SessionInfo, dir: string, name: string) => {
    setNote(null);
    const error = await props.onMoveSession?.(s, dir);
    setNote(error ? { id: s.id, text: error, bad: true } : { id: s.id, text: L.movedTo(name) });
  };
  const term = q.trim().toLowerCase();
  const pinned = (s: SessionInfo) => !!props.sessionPreferences[s.id]?.pinned;
  const all = [
    ...props.sessions.map((s) => ({ key: `s:${s.id}`, session: s, kind: "chat" as const, icon: (pinned(s) ? "push_pin" : "chat_bubble") as MsName, title: props.titleOf(s), sub: s.workspace?.scratch ? L.chat : (s.workspace?.originalDir ?? s.cwd).split(/[\\/]/).filter(Boolean).pop() ?? "", ltr: false, run: () => { props.onSelectSession(s.id); props.onPage("chat"); } })),
    ...groupProjects(props.sessions).map((p) => ({ key: `p:${p.key}`, session: null, kind: "project" as const, icon: "folder_open" as MsName, title: props.projectPreferences[p.key]?.name ?? p.name, sub: p.dir, ltr: true, run: () => { const first = p.sessions[0]; if (first) props.onSelectSession(first.id); props.onPage("chat"); } })),
    ...searchPages().filter((p) => artkShown(p.page)).map((p) => ({ key: `g:${p.page}`, session: null, kind: "page" as const, icon: "view_quilt" as MsName, title: p.title, sub: p.sub, ltr: false, run: () => props.onPage(p.page) })),
  ];
  const items = all.filter((i) => (kind === "all" || i.kind === kind) && (!term || i.title.toLowerCase().includes(term) || i.sub.toLowerCase().includes(term))).slice(0, 40);
  const current = Math.min(sel, Math.max(0, items.length - 1));
  const pick = (i: (typeof items)[number] | undefined) => {
    if (!i) return;
    i.run();
    props.onClose();
  };
  const kindLabel = { chat: L.chatKind, project: L.projectKind, page: L.pageKind } as const;
  const filters: Array<[SearchKind, string]> = [["all", L.all], ["chat", L.chats], ["project", L.projects], ["page", L.pagesLabel]];
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center pt-20 p-gutter-md" ref={layer} onMouseDown={(e) => e.target === e.currentTarget && props.onClose()} onKeyDown={(e) => {
      // Esc يقفل القائمة أو حقل الاسم أول، وبعدها النافذة
      if (e.key === "Escape" && !renaming && !e.currentTarget.querySelector("[data-chat-menu]")) props.onClose();
    }}>
      <div role="dialog" aria-modal="true" aria-label={L.quickSearch} className="w-full max-w-xl max-h-[min(804px,calc(100dvh-6rem))] flex flex-col rounded-xl border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low overflow-hidden shadow-xl">
        <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center gap-gutter-sm bg-light-surface dark:bg-dark-surface">
          <Ms n="search" className="text-[18px] text-light-primary dark:text-dark-primary shrink-0" />
          <input
            ref={input}
            type="text"
            value={q}
            onChange={(e) => { setQ(e.target.value); setSel(0); setNote(null); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") pick(items[current]);
              else if (e.key === "ArrowDown") { e.preventDefault(); setSel((current + 1) % Math.max(1, items.length)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel((current - 1 + items.length) % Math.max(1, items.length)); }
            }}
            placeholder={L.searchPlaceholder}
            aria-label={L.quickSearch}
            style={{ outline: "none" }}
            className="flex-1 bg-transparent border-0 p-0 font-body text-body-md text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:outline-none"
          />
          <button type="button" onClick={props.onClose} className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant px-2 py-0.5 font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container" dir="ltr">ESC</button>
        </div>
        <div className={`px-gutter-md py-gutter-xs border-b ${HAIR} flex items-center gap-1 flex-wrap`}>
          {filters.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setSel(0); input.current?.focus(); }} className={kind === k ? "rounded-md bg-light-surface dark:bg-dark-surface border border-light-outline-variant dark:border-dark-outline-variant px-2.5 py-1 font-label text-label-sm text-light-on-surface dark:text-dark-on-surface shadow-sm" : "rounded-md border border-transparent px-2.5 py-1 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface"}>{label}</button>
          ))}
        </div>
        <div className="flex-1 min-h-0 p-gutter-sm space-y-1 overflow-y-auto">
          {items.length === 0 && <p className="px-gutter-sm py-2 font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.noResults}</p>}
          {items.map((i, n) => {
            const s = i.session;
            const icon = <Ms n={i.icon} className={`text-[16px] shrink-0 ${i.kind === "chat" && i.icon === "chat_bubble" ? "text-light-primary dark:text-dark-primary" : "text-light-on-surface-variant dark:text-dark-on-surface-variant"}`} />;
            return (
              <div key={i.key} onMouseEnter={() => setSel(n)} className={`rounded-lg transition-colors ${n === current ? "bg-light-surface-container-high dark:bg-dark-surface-container" : ""}`}>
                <div className="flex items-center">
                  {s && renaming === s.id ? (
                    <span className="flex-1 min-w-0 flex items-center gap-gutter-sm px-gutter-sm py-2">
                      {icon}
                      <RenameField title={i.title} onSave={(name) => props.onSessionPreference(s.id, { name })} onDone={() => { setRenaming(null); input.current?.focus(); }} className="w-full h-8 rounded-md border border-light-primary dark:border-dark-primary bg-light-surface dark:bg-dark-surface px-gutter-sm font-label text-label-lg text-light-on-surface dark:text-dark-on-surface focus:outline-none" />
                    </span>
                  ) : (
                    <button type="button" onClick={() => pick(i)} className="flex-1 min-w-0 text-start flex items-center justify-between gap-gutter-sm rounded-lg px-gutter-sm py-2">
                      <span className="flex items-center gap-gutter-sm min-w-0">
                        {icon}
                        <span className="min-w-0">
                          <span className="block truncate font-label text-label-lg text-light-on-surface dark:text-dark-on-surface" dir="auto">{i.title}</span>
                          <span className={`block truncate ${i.ltr ? "font-mono text-mono-sm" : "font-body text-body-sm"} text-light-on-surface-variant dark:text-dark-on-surface-variant`} dir={i.ltr ? "ltr" : "auto"}>{s?.workspaceOp === "moving" ? L.movingChat : i.sub}</span>
                        </span>
                      </span>
                      <span className="rounded-md bg-light-surface-container dark:bg-dark-surface-container px-2 py-0.5 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0">{kindLabel[i.kind]}</span>
                    </button>
                  )}
                  {s && <ChatMenu {...props} session={s} layer={layer} onRename={() => setRenaming(s.id)} onMove={(dir, name) => void move(s, dir, name)} className="me-gutter-xs size-8 inline-flex items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-highest dark:hover:bg-dark-surface-container-highest hover:text-light-on-surface dark:hover:text-dark-on-surface" />}
                </div>
                {s && note?.id === s.id && <p role={note.bad ? "alert" : "status"} className={`ps-8 pe-gutter-sm pb-2 font-body text-body-sm ${note.bad ? "text-light-error dark:text-dark-error" : "text-light-on-surface-variant dark:text-dark-on-surface-variant"}`}>{note.bad ? serverText(note.text) : note.text}</p>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
