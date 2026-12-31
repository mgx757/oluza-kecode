/**
 * هيكل ARTK3 (كان معرّفه artk4 لين 0.4.0-beta.32، والمحفوظ القديم يترحّل في design.ts وpalettes.ts): إطار ملوّن في الوضعين حول ورقة المحتوى. على الجنب شريط مشاريعك (صورة لكل مشروع بحالته) وتحته الصفحات،
 * وفوق الورقة سطر واحد: محادثات المشروع المفتوح بطاقات، ومقابلها الأدوات، والمفتوحة منها ملتصقة بالورقة مثل فاصل الملفات.
 * الألوان والخط في artk3.css، والبيانات والأفعال نفسها من ShellProps.
 */
import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import { relTime } from "../sidebarModel";
import { Ms } from "./Ms";
import { IconGlobe, SeeWorkIcon } from "../icons";
import { L } from "./strings";
import { ariaShortcut, shortcutLabel } from "../shortcuts";
import { InspectorSlot } from "./inspectorSlot";
import { ArtkUi } from "./design";
import { ArtkQuickSearch } from "./ArtkQuickSearch";
import { bridge, navOn, useTreeModel, WindowControls, type ShellProps } from "./Shell";
import { ARTK_NAV, MoreMenu, NoticeBell, RenameField, UpdateButton, useChatMenu, useSearchKey } from "./artkShared";
import { IconButton, iconLook } from "./artkUi";
import { HOVER, INK, LINE, MUTED } from "./artkClasses";
import { chatState, type ChatState } from "./chatState";
import { RailHover } from "./RailHover";
import { UsageButton } from "./UsageButton";
import { ScrollStrip, tabWidth } from "./ScrollStrip";
import { avatarColors, entryChat, initials, railGroups, type RailGroup } from "./artk3Projects";

/** الإطار غامق دائماً، فألوانه متغيّرات في artk3.css بدل light/dark */
const ON_FRAME = "text-[color:var(--a3-ink)]";
const OFF_FRAME = "text-[color:var(--a3-muted)]";
/** أزرار الإطار: المفعّل أفتح بدرجة */
const FRAME = iconLook("size-9 rounded-md", `${OFF_FRAME} hover:bg-white/10 hover:text-[color:var(--a3-ink)] transition-colors`, `bg-white/20 ${ON_FRAME}`);
/** فوق الإطار الغامق: ألوان فاتحة ثابتة (--a3-waiting… في artk3.css) */
const STATE_BG: Record<ChatState, string> = { waiting: "bg-[var(--a3-waiting)]", running: "bg-[var(--a3-running)] motion-safe:animate-pulse", error: "bg-[var(--a3-error)]", unmerged: "bg-[var(--a3-unmerged)]", idle: "bg-white/30" };
/** داخل بطاقة المحادثة المفتوحة: خلفيتها الورقة، فألوان الثيم */
const STATE_ON: Record<ChatState, string> = { waiting: "bg-warning", running: "bg-light-primary dark:bg-dark-primary motion-safe:animate-pulse", error: "bg-light-error dark:bg-dark-error", unmerged: "bg-success", idle: "bg-light-outline-variant dark:bg-dark-outline-variant" };
const stateLabel = (s: ChatState) => ({ waiting: L.waitingYou, running: L.running, error: L.failedTurn, unmerged: L.notMerged, idle: L.ready })[s];
const groupName = (g: RailGroup, shell: ShellProps) => (g.project ? shell.projectPreferences[g.key]?.name ?? g.project.name : L.looseChats);

export function Artk3Shell(props: ShellProps) {
  const [searchOpen, setSearchOpen] = useSearchKey();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const groups = railGroups(useTreeModel(props));
  const onChat = props.page === "chat";
  const active = props.sessions.find((s) => s.id === props.activeId);
  // المحادثات تبقى فوق في كل الصفحات؛ علامة المفتوح في صفحة المحادثة بس
  const group = groups.find((g) => g.sessions.some((s) => s.id === props.activeId));
  const inspector = onChat && !!active && !!props.chatTools?.changes;
  return (
    <div className="sw-root">
      <div data-sw-canvas="" data-artk3="" className={`fixed inset-0 z-0 flex overflow-hidden bg-[var(--a3-frame)] ${INK} font-body`}>
        <ProjectRail {...props} groups={groups} current={onChat ? group : undefined} />
        <div className="flex-1 min-w-0 flex flex-col">
          <Head {...props} group={group} inspector={inspector} onSearch={() => setSearchOpen(true)} />
          <div data-artk3-sheet="" className="relative flex-1 min-h-0 flex overflow-hidden rounded-ss-[22px] bg-light-surface dark:bg-dark-surface">
            <main data-artk3-main="" className="flex-1 min-w-0 flex flex-col overflow-hidden">
              <ArtkUi.Provider value={true}>
                <InspectorSlot.Provider value={inspector ? slot : null}>{props.children}</InspectorSlot.Provider>
              </ArtkUi.Provider>
            </main>
            {inspector && <EnvPanel session={active} onClose={props.chatTools!.onChanges} slotRef={setSlot} />}
          </div>
        </div>
        {searchOpen && <ArtkQuickSearch {...props} onClose={() => setSearchOpen(false)} />}
      </div>
    </div>
  );
}

/** المشاريع فوق (تتمرّر لو كثرت)، والصفحات تحت */
function ProjectRail(props: ShellProps & { groups: RailGroup[]; current?: RailGroup }) {
  const last = useRef<Record<string, string>>({});
  const { current, activeId } = props;
  const colors = avatarColors(props.groups.map((g) => g.key));
  useEffect(() => {
    if (current && activeId) last.current[current.key] = activeId;
  }, [current?.key, activeId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <RailHover className="w-[68px] shrink-0 flex flex-col items-center">
      <button type="button" title={L.allProjects} aria-label={L.allProjects} onClick={() => props.onPage("projects")} className={`h-14 w-full shrink-0 inline-flex items-center justify-center`} data-sw-logo=""><SeeWorkIcon size={36} label="" /></button>
      <nav aria-label={L.projectRail} data-artk3-rail="" className="flex-1 min-h-0 w-full overflow-y-auto flex flex-col items-center gap-gutter-sm py-1">
        {props.groups.map((g) => {
          const on = g === current;
          const name = groupName(g, props);
          const target = () => entryChat(g, last.current[g.key]);
          return (
            <button key={g.key} type="button" title={g.state === "idle" ? name : `${name} · ${stateLabel(g.state)}`} aria-label={name} aria-current={on ? "true" : undefined} onClick={() => { const id = target(); if (id) props.onSelectSession(id); }} className="group relative w-full shrink-0 flex justify-center">
              <span className={`absolute start-0 top-1/2 -translate-y-1/2 w-1 rounded-e-full bg-[var(--a3-ink)] transition-all ${on ? "h-8" : "h-0 group-hover:h-4"}`} aria-hidden="true" />
              <span className={`relative size-11 inline-flex items-center justify-center font-title text-title-md text-white transition-[border-radius] ${on ? "rounded-xl" : "rounded-[22px] group-hover:rounded-xl"} ${g.project ? "" : "bg-white/15"}`} style={g.project ? { background: colors[g.key] } : undefined}>
                {/* بدون مشروع: فقاعة محادثة، مو أيقونة صفحة «المحادثات» اللي تحت */}
                {g.project ? <bdi>{initials(name)}</bdi> : <Ms n="chat_bubble" className="text-icon-xl" />}
                {g.state !== "idle" && <span className={`absolute -bottom-0.5 -end-0.5 size-3.5 rounded-full border-[3px] border-[color:var(--a3-frame)] ${STATE_BG[g.state]}`} aria-hidden="true" />}
              </span>
              {g.state !== "idle" && <span className="sr-only">{stateLabel(g.state)}</span>}
            </button>
          );
        })}
        <button type="button" title={L.newProject} aria-label={L.newProject} onClick={props.onNewProject} className={`size-11 shrink-0 inline-flex items-center justify-center rounded-[22px] border border-dashed border-white/30 ${OFF_FRAME} hover:text-[color:var(--a3-ink)] hover:border-white/60 transition-colors`}><Ms n="add" className="text-icon-xl" /></button>
      </nav>
      <nav aria-label={L.sections} className="shrink-0 w-full flex flex-col items-center gap-0.5 py-gutter-sm border-t border-white/15">
        {ARTK_NAV.map((n) => {
          const on = navOn(props.page, n.page);
          if (n.page === "usage") return <UsageButton key={n.page} plans={props.plans} current={on} className={on ? FRAME.on : FRAME.off} onClick={() => props.onPage(n.page)} />;
          return <IconButton key={n.page} look={FRAME} kind="page" label={n.label} on={on} onClick={() => props.onPage(n.page)}><Ms n={n.icon} className="text-icon-lg" /></IconButton>;
        })}
        <UpdateButton update={props.update} className={FRAME.off} />
        <MoreMenu {...props} beside className={FRAME.off}><Ms n="menu" className="text-icon-lg" /></MoreMenu>
      </nav>
    </RailHover>
  );
}

const pageTitle = (page: ShellProps["page"]) => ARTK_NAV.find((n) => navOn(page, n.page))?.label ?? (page === "activity" ? L.activityLog : L.chats);

/** سطر واحد: المحادثات، ثم أدوات المحادثة وأدوات التطبيق. اسم الصفحة لقارئ الشاشة بس */
function Head(props: ShellProps & { group?: RailGroup; inspector: boolean; onSearch: () => void }) {
  const frameless = !!bridge()?.frameless;
  const { group: g, chatTools: tools } = props;
  const title = props.page !== "chat" ? pageTitle(props.page) : g ? groupName(g, props) : L.recentChats;
  return (
    <header data-artk3-head="" className={`relative z-bar h-12 shrink-0 ps-gutter-md pe-gutter-md flex items-center gap-gutter-xs${frameless ? " sw-drag" : ""}`}>
      <IconButton look={FRAME} label={L.back} disabled={!props.canBack} onClick={props.onBack}><Ms n="chevron_right" className="text-icon-lg ms-flip" /></IconButton>
      <IconButton look={FRAME} label={L.forward} disabled={!props.canForward} onClick={props.onForward}><Ms n="chevron_left" className="text-icon-lg ms-flip" /></IconButton>
      <h1 className="sr-only">{title}</h1>
      <Cards {...props} group={g} />
      {tools?.onBrowser && props.page === "chat" && (
        <IconButton look={FRAME} kind="toggle" label={L.browser} on={!!tools.browser} onClick={tools.onBrowser}>
          <IconGlobe size={18} />
        </IconButton>
      )}
      {tools && props.page === "chat" && (
        <IconButton look={FRAME} kind="toggle" label={L.environmentPanel} on={props.inspector} onClick={tools.onChanges}><Ms n="difference" className="text-icon-lg" /></IconButton>
      )}
      {tools && props.page === "chat" && <span className="mx-1 h-5 w-px bg-white/20" aria-hidden="true" />}
      <IconButton look={FRAME} label={L.quickSearch} title={`${L.quickSearch} (${shortcutLabel("search")})`} aria-haspopup="dialog" aria-keyshortcuts={ariaShortcut("search")} onClick={props.onSearch}><Ms n="search" className="text-icon-lg" /></IconButton>
      <NoticeBell {...props} className={FRAME.off} />
      <span data-artk3-window="" className="inline-flex"><WindowControls bare /></span>
    </header>
  );
}

/** محادثات المشروع بطاقات ملتصقة بالورقة؛ بدون مشروع مفتوح: محادثاتك من كل المشاريع، الأحدث أول */
function Cards(props: ShellProps & { group?: RailGroup }) {
  const { group: g, activeId } = props;
  const [renaming, setRenaming] = useState<string | null>(null);
  const chatMenu = useChatMenu(props, setRenaming);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setRenaming(null);
    strip.current?.querySelector("[aria-current=page]")?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, g?.key]);
  const list = g?.sessions ?? [...props.sessions].sort((a, b) => b.lastActivity - a.lastActivity);
  const newChat = () => (g?.project ? props.onNewSessionIn(g.project.dir) : props.onNewChat());
  const newLabel = g?.project ? L.newChatIn(groupName(g, props)) : L.newChat;
  return (
    <div className="self-end flex-1 min-w-0 flex items-end gap-gutter-xs [container-type:inline-size]">
      <ScrollStrip strip={strip} label={g ? L.chatsOf(groupName(g, props)) : L.recentChats} mark="data-artk3-cards" buttonClass={FRAME.off} className="flex items-end gap-1.5">
        {list.map((s) => {
          const on = props.page === "chat" && s.id === activeId;
          const branch = s.workspace?.branch ?? s.workspace?.baseBranch;
          const state = chatState(s);
          const title = props.titleOf(s);
          return (
            <div key={s.id} onContextMenu={chatMenu.on(s)} style={{ width: tabWidth(list.length, 6, 44) }} className={`shrink-0 h-9 rounded-t-xl flex ${on ? "bg-light-surface dark:bg-dark-surface" : "bg-white/[0.08] hover:bg-white/[0.15] transition-colors"}`} data-artk3-card={on ? "on" : "off"}>
              {renaming === s.id ? (
                <span className="flex-1 min-w-0 self-center px-gutter-sm flex"><RenameField title={title} onSave={(name) => props.onSessionPreference(s.id, { name })} onDone={() => setRenaming(null)} className={`w-full h-7 rounded-md border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-sm font-label text-label-lg ${INK} focus:outline-none`} /></span>
              ) : (
                <button type="button" data-session={s.id} aria-current={on ? "page" : undefined} title={[title, branch, state !== "idle" && stateLabel(state)].filter(Boolean).join(" · ")} onClick={() => props.onSelectSession(s.id)} onDoubleClick={() => on && setRenaming(s.id)} className="flex-1 min-w-0 px-gutter-sm 2xl:px-gutter-md flex items-center gap-gutter-sm text-start">
                  <span className={`size-2 shrink-0 rounded-full ${(on ? STATE_ON : STATE_BG)[state]}`} aria-hidden="true" />
                  <span dir="auto" className={`flex-1 min-w-0 truncate font-label text-label-lg ${on ? `${INK} font-semibold` : ON_FRAME}`}>{title}</span>
                  {state !== "idle" && <span className="sr-only">{stateLabel(state)}</span>}
                  <span className={`hidden 2xl:inline shrink-0 font-label text-label-sm ${on ? MUTED : OFF_FRAME}`}>{relTime(s.lastActivity)}</span>
                </button>
              )}
            </div>
          );
        })}
      </ScrollStrip>
      <span className="shrink-0 h-9 inline-flex items-center">
        <IconButton look={FRAME} label={newLabel} onClick={newChat}><Ms n="add" className="text-icon-xl" /></IconButton>
      </span>
      {chatMenu.menu}
    </div>
  );
}

const PANEL_CLOSE = iconLook("size-8 rounded-md", `${MUTED} ${HOVER}`, "");

/** لوحة البيئة داخل الورقة: الاستهلاك والمشروع والفرع، وتحتها ملخص الدور وتعديلات الوكيل */
function EnvPanel(props: { session: SessionInfo; onClose: () => void; slotRef: (el: HTMLElement | null) => void }) {
  return (
    <aside aria-label={L.environmentPanel} data-sw-glass="tree" className={`w-64 xl:w-80 shrink-0 border-s ${LINE} bg-light-surface-container-low dark:bg-dark-surface-container-low flex flex-col`}>
      <div className="shrink-0 h-12 ps-gutter-lg pe-gutter-sm flex items-center justify-between">
        <h2 className={`m-0 font-title text-title-md ${INK}`}>{L.envTitle}</h2>
        <IconButton look={PANEL_CLOSE} label={L.closeEnvironment} onClick={props.onClose}><Ms n="close" className="text-icon-md" /></IconButton>
      </div>
      <div className="flex-1 min-h-0 flex flex-col gap-gutter-md overflow-y-auto px-gutter-md pb-gutter-md">
        <div ref={props.slotRef} className="env-live peer empty:hidden" />
        {/* لوحة فاضية (محادثة جديدة): جملة تشرح وش بيطلع هنا بدل لوحة بيضاء */}
        <p data-env-empty="" className={`m-0 hidden peer-empty:block font-body text-body-sm ${MUTED}`}>{L.envEmpty}</p>
      </div>
    </aside>
  );
}
