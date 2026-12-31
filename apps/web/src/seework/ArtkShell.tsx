/**
 * هيكل ARTK1: مسطّح وهادئ. القائمة الجانبية بطول النافذة (التنقل والمثبّتة والمحادثات والمستخدم)، وجنبها سطح واحد
 * فيه شريط المحادثة والمحادثة، والقائمة اليسار (ArtkPanel.tsx) بعد خط رفيع. الألوان الأساسية نمط «clay» في palettes.json.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ENGINES, isMerged, type SessionInfo } from "@seework/shared";
import { activeLang, selectLang } from "../locale";
import { lsGet, lsSet } from "../sessionUi";
import { groupProjects, relTime } from "../sidebarModel";
import { hasUnmerged, UnmergedMark } from "../UnmergedBar";
import { taskStatus } from "../Tasks";
import { Ms } from "./Ms";
import { SeeWorkIcon } from "../icons";
import type { MsName } from "./icons.gen";
import { UsageMini } from "./UsageButton";
import { shareChat } from "../shareChat";
import { L } from "./strings";
import { ariaShortcut, isSearchKey, shortcutLabel } from "../shortcuts";
import { DEFAULT_DESIGN } from "./design";
import { activeTitle, ArtkPanelDock, ArtkPanelScope, useArtkPanel } from "./ArtkPanel";
import { DesignRow } from "./DesignRow";
import { bridge, MENU_ROW, navOn, useRowMenu, useTreeModel, WindowControls, type ShellProps, type SwPage } from "./Shell";
import { useMediaQuery } from "../mobile";
import { ARTK_HIDDEN_PAGES, artkShown, HOVER, INK, MUTED, NoticeBell, UpdateButton, terminalButton } from "./artkShared";
import { IconButton, iconLook } from "./artkUi";
import { ArtkQuickSearch } from "./ArtkQuickSearch";

/* ===== كلاسات التصميم (ARTK1) ===== */
/** تحويم ARTK1: الغامق يرتفع درجة واحدة بس (surface-container) */
const A1_HOVER = "transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface";
/** أزرار الشريط العلوي: شكلها ما يتغيّر لما تنضغط (القائمة الجانبية ظاهرة قدامك) */
const HDR = (() => { const l = iconLook("size-8 rounded-lg", `${MUTED} ${A1_HOVER}`, ""); return { off: l.off, on: l.off }; })();
/** أدوات المحادثة */
const PILL = iconLook("size-8 rounded-lg", `${MUTED} ${HOVER}`, `bg-light-surface-container-high dark:bg-dark-surface-container-high ${INK} transition-colors duration-state-change`);
const PILL_GROUP = "flex items-center gap-0.5";
/** التنقل أيقونات بس، والاسم في التلميح ولقارئ الشاشة */
/** المفتوح في القائمة: خلفية أغمق درجة، بدون حد ولا ظل */
const ROW_ON = "bg-light-surface-container-highest dark:bg-dark-surface-container text-light-on-surface dark:text-dark-on-surface";
const NAV_ROW = "w-full h-8 px-gutter-sm flex items-center gap-gutter-sm rounded-lg font-label text-label-lg text-start transition-colors duration-state-change";
const NAV_ROW_OFF = `${NAV_ROW} text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface`;
const NAV_ROW_ON = `${NAV_ROW} ${ROW_ON}`;
const HAIR = "border-light-outline-variant/60 dark:border-dark-outline-variant/60";
const MENU_ITEM = "w-full px-gutter-sm py-1.5 flex items-center justify-between gap-gutter-sm text-start text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high focus:bg-light-surface-container-high dark:focus:bg-dark-surface-container-high focus:outline-none transition-colors";
const SECTION_LABEL = "font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";
const SEP = "h-4 w-px bg-light-outline-variant dark:bg-dark-outline-variant";

const INSPECTOR_KEY = "artk1.inspector";
/** تحت هالعرض القائمة ولوحة البيئة ما يتسعون مع المحادثة (288 + 260 + المحادثة)، فيطلع واحد منهم بس */
const ONE_PANEL_QUERY = "(max-width: 1099px)";

/** أحدث المحادثات في القائمة، والباقي في صفحة المحادثات */
const SIDEBAR_CHATS = 40;

const NAV: Array<{ page: SwPage; icon: MsName; label: string }> = [
  { page: "overview", icon: "home", get label() { return L.overview; } },
  { page: "chats", icon: "forum", get label() { return L.chats; } },
  { page: "projects", icon: "folder_open", get label() { return L.projects; } },
  { page: "chat", icon: "chat_bubble_outline", get label() { return L.chats; } },
  { page: "workspace", icon: "view_quilt", get label() { return L.workspace; } },
  { page: "tasks", icon: "checklist", get label() { return L.tasks; } },
  { page: "git", icon: "commit", get label() { return L.reviewGit; } },
];

export function ArtkShell(props: ShellProps) {
  const [sideOpen, setSideOpen] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isSearchKey(e)) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const panel = useArtkPanel(props);
  const { active, onChat } = panel;
  // لوحة البيئة: في المحادثة تتبع زر «التعديلات» (عشان صندوق التعديلات ينطلب)، وفي باقي الصفحات مقفولة لين يفتحها، واختياره محفوظ
  const [pageInspector, setPageInspector] = useState(() => lsGet(INSPECTOR_KEY) === "1");
  const togglePageInspector = () => {
    setPageInspector((v) => {
      lsSet(INSPECTOR_KEY, v ? "0" : "1");
      return !v;
    });
  };
  const inspector = onChat ? panel.open : pageInspector;
  const toggleInspector = onChat ? props.chatTools?.onChanges : togglePageInspector;
  // النافذة الضيقة: لوح جانبي واحد. لوحة البيئة المفتوحة تخفي القائمة (وترجع لما تنقفل)، وفتح القائمة يقفل اللوحة،
  // عشان المحادثة ما تنضغط لعمود ضيق حرف بسطر
  const narrow = useMediaQuery(ONE_PANEL_QUERY);
  const showSide = sideOpen && !(narrow && inspector);
  const toggleSide = () => {
    if (!showSide && narrow && inspector) {
      toggleInspector?.();
      setSideOpen(true);
    } else setSideOpen((v) => !v);
  };

  return (
    <div className="sw-root">
      {/* مسطّح: القائمة بطول النافذة بلون أغمق درجة، والمحادثة سطح واحد معها شريطها، والحدود خطوط رفيعة */}
      <div data-sw-canvas="" data-artk1="" className="fixed inset-0 z-0 flex overflow-hidden bg-light-surface-container dark:bg-dark-surface-container-lowest text-light-on-surface dark:text-dark-on-surface font-body">
        {showSide && <ArtkSidebar {...props} onSearch={() => setSearchOpen(true)} head={<SideControls {...props} sideOpen onToggleSide={toggleSide} />} />}
        <div className="flex-1 min-w-0 flex flex-col bg-light-surface dark:bg-dark-surface">
          <ArtkTitleBar {...props} title={activeTitle(props, active)} sideOpen={showSide} onToggleSide={toggleSide} inspector={inspector} onToggleInspector={toggleInspector} />
          <div className="flex-1 flex min-h-0">
            <main data-artk1-main="" className="flex-1 min-w-0 flex flex-col overflow-hidden">
              <ArtkPanelScope panel={panel}>{props.children}</ArtkPanelScope>
            </main>
            <ArtkPanelDock panel={panel} look={`border-s ${HAIR} bg-light-surface dark:bg-dark-surface`} />
            {inspector && !onChat && <ArtkPageInspector {...props} active={active} onClose={togglePageInspector} />}
          </div>
        </div>
        {searchOpen && <ArtkQuickSearch {...props} onClose={() => setSearchOpen(false)} />}
      </div>
    </div>
  );
}

/** طي القائمة وسجل التنقل: فوق القائمة، ولو انقفلت ينتقلون لشريط المحادثة */
function SideControls(props: ShellProps & { sideOpen: boolean; onToggleSide: () => void }) {
  return (
    <div className="flex items-center gap-0.5">
      <IconButton look={HDR} kind="toggle" label={L.toggleSidebar} on={props.sideOpen} onClick={props.onToggleSide}>
        <Ms n="dock_to_right" className="text-icon-lg ms-flip" />
      </IconButton>
      <div className="flex items-center gap-0.5" role="group" aria-label={L.navHistory}>
        <IconButton look={HDR} label={L.back} disabled={!props.canBack} onClick={props.onBack}>
          <Ms n="chevron_right" className="text-icon-lg ms-flip" />
        </IconButton>
        <IconButton look={HDR} label={L.forward} disabled={!props.canForward} onClick={props.onForward}>
          <Ms n="chevron_left" className="text-icon-lg ms-flip" />
        </IconButton>
      </div>
    </div>
  );
}

function ArtkTitleBar(props: ShellProps & { title: string | null; sideOpen: boolean; onToggleSide: () => void; inspector: boolean; onToggleInspector?: () => void }) {
  const frameless = !!bridge()?.frameless;
  const tools = props.chatTools;
  return (
    <header data-sw-glass="bar" className={`h-12 shrink-0 px-gutter-md flex items-center justify-between gap-gutter-md${frameless ? " sw-drag" : ""}`}>
      <div className="min-w-0 flex items-center gap-gutter-sm">
        {!props.sideOpen && <SideControls {...props} />}
        {props.title && <span dir="auto" className="min-w-0 truncate font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">{props.title}</span>}
      </div>
      {/* يسار: مجموعة أدوات المحادثة، والتنبيهات، والمظهر، وأزرار النافذة */}
      <div className="shrink-0 flex items-center gap-gutter-sm">
        <div className={PILL_GROUP} role="group" aria-label={L.chatTools}>
          {!ARTK_HIDDEN_PAGES.includes("git") && (
            <IconButton look={PILL} kind="toggle" label={L.reviewGit} on={props.page === "git"} onClick={() => props.onPage("git")}>
              <Ms n="commit" className="text-icon-md" />
            </IconButton>
          )}
          {tools && (
            <IconButton look={PILL} kind="toggle" {...terminalButton(tools.terminal)}>
              <Ms n="terminal" className="text-icon-lg" />
            </IconButton>
          )}
          <IconButton look={PILL} kind="toggle" label={L.environmentPanel} on={props.inspector} disabled={!props.onToggleInspector} onClick={props.onToggleInspector}>
            <Ms n="dock_to_right" className="text-icon-lg" />
          </IconButton>
        </div>
        {/* نقطة «متصل» هنا بدل زاوية الشاشة (كانت تغطي الجرس وأزرار النافذة). ARTK2 وARTK3 ما يعرضونها */}
        <span ref={props.connSlot} className="inline-flex items-center px-gutter-xs empty:hidden" />
        <NoticeBell {...props} className={HDR.off} iconClass="text-icon-md" />
        {frameless && <div className={SEP} />}
        <WindowControls bare />
      </div>
    </header>
  );
}

const MENU_ICON = "text-icon-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";

/** زر ⋯ في صفوف القائمة */
const ROW_MENU = "shrink-0 inline-flex size-6 items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-opacity";

/** صف محادثة في القائمة الجانبية: زر ⋯ أو الزر الأيمن (أو Shift+F10) يفتح قائمة (تثبيت، إعادة تسمية، حذف). الحذف يمر بنافذة التأكيد المعتادة */
function ChatRow(props: {
  session: SessionInfo;
  icon: MsName;
  title: string;
  /** اسم مشروعها، بخط أخف في آخر الصف */
  project?: string | undefined;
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
    <div ref={wrap} onContextMenu={(e) => { if (renaming) return; e.preventDefault(); setMenu(true); }} className={`group relative flex items-center gap-1 rounded-lg ${on ? ROW_ON : "text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors"} ps-gutter-sm pe-1 py-1`}>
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
          <Ms n={icon} className="text-icon-sm shrink-0" />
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
          {icon === "push_pin" && <Ms n={icon} className="text-icon-sm shrink-0" />}
          <span className={on ? "flex-1 truncate font-body text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface" : "flex-1 truncate font-body text-body-sm"}>{title}</span>
          {props.project && <span className="shrink-0 max-w-[72px] truncate font-label text-label-sm opacity-70"><bdi>{props.project}</bdi></span>}
          {hasUnmerged(props.session) && <UnmergedMark />}
        </button>
      )}
      {!renaming && (
        <button ref={trigger} type="button" title={L.optionsFor(title)} aria-label={L.optionsFor(title)} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} className={`${ROW_MENU} ${menu ? "opacity-100" : on ? "opacity-70 hover:opacity-100 focus:opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100"}`}>
          <Ms n="more_horiz" className="text-icon-md" />
        </button>
      )}
      {menu && (
        <div role="menu" aria-label={L.optionsFor(title)} className="absolute top-full end-0 mt-gutter-xs z-modal w-48 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-lg p-gutter-xs">
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onPin)}>
            <Ms n="push_pin" className={MENU_ICON} /> {props.pinned ? L.unpin : L.pinChat}
          </button>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => setRenaming(true))}>
            <Ms n="edit" className={MENU_ICON} /> {L.rename}
          </button>
          <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => shareChat(props.session.id))}>
            <Ms n="send" className={MENU_ICON} /> {L.shareChat}
          </button>
          <button type="button" role="menuitem" disabled={deleteDisabled} className={`${MENU_ROW} !text-light-error dark:!text-dark-error disabled:opacity-50 disabled:cursor-not-allowed`} onClick={() => choose(props.onDelete)}>
            <Ms n="delete" className="text-icon-sm" /> {L.deleteChat}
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
        <Ms n="folder" className="text-icon-sm shrink-0" />
        <span className="flex-1 truncate font-body text-body-sm"><bdi>{props.name}</bdi></span>
      </button>
      <button ref={trigger} type="button" title={L.optionsFor(props.name)} aria-label={L.optionsFor(props.name)} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} className={`${menu ? "opacity-100 bg-light-surface-container-high dark:bg-dark-surface-container-high" : "opacity-0 group-hover:opacity-100 focus:opacity-100"} shrink-0 inline-flex size-6 items-center justify-center rounded-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-all`}>
        <Ms n="more_horiz" className="text-icon-sm" />
      </button>
      {menu && (
        <div role="menu" aria-label={L.optionsFor(props.name)} className="absolute top-full end-0 mt-gutter-xs z-modal w-48 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-lg p-gutter-xs">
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

/** القائمة اليمين: محادثة جديدة والبحث والمشاريع والمهام، ثم المثبّتة، ثم أحدث المحادثات */
export function ArtkSidebar(props: ShellProps & { onSearch: () => void; head?: ReactNode }) {
  const frameless = !!bridge()?.frameless;
  const { projects, pinnedList, chats } = useTreeModel(props);
  const pinnedProjects = groupProjects(props.sessions)
    .filter((p) => props.projectPreferences[p.key]?.pinned)
    .map((p) => ({ ...p, name: props.projectPreferences[p.key]?.name ?? p.name }));
  const recent = [...chats.map((s) => ({ s, project: undefined as string | undefined })), ...projects.flatMap((p) => p.sessions.map((s) => ({ s, project: p.name as string | undefined })))].sort((a, b) => b.s.lastActivity - a.s.lastActivity);
  const nav = (key: string, icon: MsName, label: string, run: () => void, on = false, search?: true) => (
    <button key={key} type="button" aria-current={on ? "page" : undefined} {...(search ? { "aria-keyshortcuts": ariaShortcut("search") } : {})} className={on ? NAV_ROW_ON : NAV_ROW_OFF} onClick={run}>
      <span className="size-5 shrink-0 inline-flex items-center justify-center"><Ms n={icon} className="text-icon-lg" /></span>
      <span className="flex-1 min-w-0 truncate">{label}</span>
      {search && <kbd dir="ltr" className="shrink-0 font-mono text-mono-xs opacity-60">{shortcutLabel("search")}</kbd>}
    </button>
  );
  const row = (s: SessionInfo, icon: MsName, project?: string) => (
    <ChatRow
      key={s.id}
      session={s}
      icon={icon}
      title={props.titleOf(s)}
      project={project}
      on={s.id === props.activeId && props.page === "chat"}
      pinned={!!props.sessionPreferences[s.id]?.pinned}
      onOpen={() => props.onSelectSession(s.id)}
      onPin={() => props.onSessionPreference(s.id, { pinned: !props.sessionPreferences[s.id]?.pinned })}
      onRename={(name) => props.onSessionPreference(s.id, { name })}
      onDelete={() => props.onDeleteSession(s)}
    />
  );
  return (
    <aside aria-label={L.unifiedSidebar} data-sw-glass="tree" className={`w-72 shrink-0 flex flex-col overflow-hidden border-e ${HAIR}`}>
      {props.head && <div className={`h-12 shrink-0 px-gutter-sm flex items-center${frameless ? " sw-drag" : ""}`}>{props.head}</div>}
      <nav aria-label={L.sections} className="shrink-0 px-gutter-sm pb-gutter-sm space-y-0.5">
        {nav("new", "add_comment", L.newChat, props.onNewChat)}
        {nav("search", "search", L.search, props.onSearch, false, true)}
        {NAV.filter((n) => n.page !== "chats" && artkShown(n.page)).map((n) => nav(n.page, n.icon, n.label, () => props.onPage(n.page), navOn(props.page, n.page)))}
      </nav>
      <div className="flex-1 min-h-0 overflow-y-auto p-gutter-sm space-y-gutter-sm">
        {(pinnedProjects.length > 0 || pinnedList.length > 0) && (
          <>
            <section aria-label={L.pinnedChats} className="space-y-gutter-xs">
              <h2 className={`m-0 px-gutter-sm ${SECTION_LABEL}`}>{L.pinned}</h2>
              {/* المشاريع المثبّتة أولاً (من زر الدبوس في صفحة المشاريع)، بعدها المحادثات المثبّتة */}
              <div className="space-y-0.5">
                {pinnedProjects.map((p) => (
                  <ProjectRow
                    key={p.key}
                    name={p.name}
                    dir={p.dir}
                    pinned
                    onOpen={() => (props.onOpenProject ? props.onOpenProject(p.dir) : props.onPage("projects"))}
                    onNewChat={() => props.onNewSessionIn(p.dir)}
                    onPin={() => props.onProjectPreference(p.key, { pinned: false })}
                    onSettings={() => props.onProjectSettings(p.dir)}
                  />
                ))}
                {pinnedList.map((s) => row(s, "push_pin"))}
              </div>
            </section>
          </>
        )}
        <section aria-label={L.chats} className="space-y-gutter-xs">
          <div className="px-gutter-sm flex items-center justify-between">
            <h2 className={`m-0 ${SECTION_LABEL}`}>{L.chats}</h2>
            {recent.length > 0 && <button type="button" className={`${SECTION_LABEL} rounded-md px-1 hover:text-light-on-surface dark:hover:text-dark-on-surface`} onClick={() => props.onPage("chats")}>{L.viewAll}</button>}
          </div>
          {recent.length === 0 && <p className="m-0 px-gutter-sm font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.noChatsYet}</p>}
          <div className="space-y-0.5">{recent.slice(0, SIDEBAR_CHATS).map((x) => row(x.s, "chat_bubble_outline", x.project))}</div>
        </section>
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
        <Ms n={icon} className="text-icon-md text-light-on-surface-variant dark:text-dark-on-surface-variant" />
        <span className="font-label text-label-lg">{label}</span>
      </span>
      {side}
    </button>
  );
  const sideText = (text: string) => <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{text}</span>;
  return (
    <div ref={wrap} className={`relative p-gutter-xs border-t ${HAIR}`}>
      {open && (
        <div role="menu" aria-label={L.userMenu} className="absolute bottom-full inset-x-gutter-xs mb-1.5 z-overlay rounded-xl border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container shadow-xl py-1 space-y-0.5">
          {item("tune", L.toolkit, () => props.onPage("toolkit"))}
          {item("settings", L.settings, () => props.onPage("settings"))}
          {item("data_usage", L.usage, () => props.onPage("usage"), <UsageMini plans={props.plans} />)}
          {!props.update && item("download", L.updatesRow, () => props.onPage("about"))}
          {item("info", L.about, () => props.onPage("about"))}
          {item("history", L.activityLog, () => props.onPage("activity"))}
          {props.onDesign && <DesignRow design={props.design ?? DEFAULT_DESIGN} onDesign={(d) => choose(() => props.onDesign!(d))} />}
          {item("forum", L.interfaceLanguage, () => selectLang(lang === "ar" ? "en" : "ar"), sideText(L.langName))}
        </div>
      )}
      <UpdateButton update={props.update} wide className="mb-1 w-full h-9 px-gutter-sm rounded-lg inline-flex items-center gap-gutter-sm" />
      <button ref={trigger} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="w-full px-gutter-sm py-1.5 rounded-lg flex items-center justify-between gap-gutter-sm text-start hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container transition-colors duration-state-change">
        <span className="inline-flex items-center gap-gutter-sm min-w-0">
          <span className="shrink-0 inline-flex" aria-hidden="true"><SeeWorkIcon size={28} label="" /></span>
          <span className="min-w-0 flex flex-col">
            <span className="truncate font-label text-label-lg text-light-on-surface dark:text-dark-on-surface" dir="ltr">SeeWork</span>
            <span className="truncate font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.userMenuSub}</span>
          </span>
        </span>
        <Ms n="expand_less" className="text-icon-md text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0" />
      </button>
    </div>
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
          <Ms n="close" className="text-icon-sm" />
        </button>
      ) : side}
    </div>
  );
  const chip = (text: string, tone: "success" | "warning" | "plain" = "plain") => (
    <span className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-mono-xs ${tone === "success" ? "bg-success-container text-on-success-container" : tone === "warning" ? "bg-warning-container text-on-warning-container" : "bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant"}`}>{text}</span>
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
      <aside aria-label={L.environmentPanel} data-sw-glass="tree" className={`w-64 shrink-0 flex flex-col overflow-hidden border-s ${HAIR}`}>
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
  return (
    <aside aria-label={L.environmentPanel} data-sw-glass="tree" className={`w-64 shrink-0 flex flex-col overflow-hidden border-s ${HAIR}`}>
      <div className="flex-1 overflow-y-auto p-gutter-sm space-y-gutter-md">
        <section aria-label={L.envTitle} className="space-y-gutter-xs">
          {head(L.envTitle, null, true)}
        </section>
        <section aria-label={L.envWorktrees} className="space-y-gutter-xs">
          {head(L.envWorktrees, <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{worktrees.length}</span>)}
          <div className="space-y-gutter-xs">
            {worktrees.length === 0 && <p className="px-gutter-xs font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.noWorktrees}</p>}
            {worktrees.slice(0, 6).map((x) => (
              <button key={x.id} type="button" onClick={() => props.onSelectSession(x.id)} className={`w-full text-start ${rowBox} hover:border-light-outline dark:hover:border-dark-outline`}>
                <span className="truncate font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface" dir="ltr">{x.workspace.branch}</span>
                {isMerged(x.workspace) ? chip(L.envMerged) : chip(L.envActive, "success")}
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
