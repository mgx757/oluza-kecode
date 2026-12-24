/**
 * هيكل ARTK4: إطار بنفسجي في الوضعين حول ورقة المحتوى. على الجنب شريط مشاريعك (صورة لكل مشروع بحالته) وتحته الصفحات،
 * وفوق الورقة محادثات المشروع المفتوح بطاقات، والمفتوحة منها ملتصقة بالورقة مثل فاصل الملفات.
 * الألوان والخط في artk4.css، والبيانات والأفعال نفسها من ShellProps.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SessionInfo } from "@kecode/shared";
import { engineLabel, folderName, isScratch, projectDir, relTime } from "../sidebarModel";
import { Ms } from "./Ms";
import type { MsName } from "./icons.gen";
import { L } from "./strings";
import { InspectorSlot } from "./inspectorSlot";
import { ArtkUi } from "./design";
import { ArtkQuickSearch } from "./ArtkShell";
import { bridge, navOn, useTreeModel, WindowControls, type ShellProps } from "./Shell";
import { ARTK_NAV, ChatMenu, fmtTokens, MoreMenu, NoticeBell, RenameField, ThemeButton, useSearchKey } from "./artkShared";
import { HOVER, INK, LINE, MUTED } from "./artkClasses";
import { chatState, type ChatState } from "./chatState";
import { avatarColors, entryChat, initials, railGroups, type RailGroup } from "./artk4Projects";

/** الإطار بنفسجي دائماً، فألوانه متغيّرات في artk4.css بدل light/dark */
const ON_FRAME = "text-[color:var(--a4-ink)]";
const OFF_FRAME = "text-[color:var(--a4-muted)]";
const FRAME_BTN = `inline-flex size-9 shrink-0 items-center justify-center rounded-md ${OFF_FRAME} hover:bg-white/10 hover:text-[color:var(--a4-ink)] transition-colors disabled:opacity-40 disabled:pointer-events-none`;
const FRAME_BTN_ON = `inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-white/20 ${ON_FRAME}`;
const STATE_BG: Record<ChatState, string> = { waiting: "bg-[#ffc66b]", running: "bg-[#7cc4ff] motion-safe:animate-pulse", error: "bg-[#ff7b8f]", unmerged: "bg-[#57d9a3]", idle: "bg-white/30" };
/** داخل بطاقة المحادثة المفتوحة: خلفيتها الورقة، فألوان الثيم */
const STATE_ON: Record<ChatState, string> = { waiting: "bg-warning", running: "bg-light-primary dark:bg-dark-primary motion-safe:animate-pulse", error: "bg-light-error dark:bg-dark-error", unmerged: "bg-success", idle: "bg-light-outline-variant dark:bg-dark-outline-variant" };
const stateLabel = (s: ChatState) => ({ waiting: L.waitingYou, running: L.running, error: L.failedTurn, unmerged: L.notMerged, idle: L.ready })[s];
const groupName = (g: RailGroup, shell: ShellProps) => (g.project ? shell.projectPreferences[g.key]?.name ?? g.project.name : L.looseChats);

export function Artk4Shell(props: ShellProps) {
  const [searchOpen, setSearchOpen] = useSearchKey();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const groups = railGroups(useTreeModel(props));
  const onChat = props.page === "chat";
  const active = props.sessions.find((s) => s.id === props.activeId);
  const group = onChat ? groups.find((g) => g.sessions.some((s) => s.id === props.activeId)) : undefined;
  const inspector = onChat && !!active && !!props.chatTools?.changes;
  return (
    <div className="sw-root">
      <div data-sw-canvas="" data-artk4="" className={`fixed inset-0 z-0 flex overflow-hidden bg-[var(--a4-frame)] ${INK} font-body`}>
        <ProjectRail {...props} groups={groups} current={group} />
        <div className="flex-1 min-w-0 flex flex-col">
          <Head {...props} group={group} active={onChat ? active : undefined} inspector={inspector} onSearch={() => setSearchOpen(true)} />
          {onChat && <Cards {...props} group={group} />}
          <div data-artk4-sheet="" className="relative flex-1 min-h-0 flex overflow-hidden rounded-ss-[22px] bg-light-surface dark:bg-dark-surface">
            <main data-artk4-main="" className="flex-1 min-w-0 flex flex-col overflow-hidden">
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
    <div className="w-[68px] shrink-0 flex flex-col items-center">
      <button type="button" title={L.allProjects} aria-label={L.allProjects} onClick={() => props.onPage("projects")} className={`h-14 w-full shrink-0 inline-flex items-center justify-center font-display text-headline-md ${ON_FRAME}`}>K</button>
      <nav aria-label={L.projectRail} data-artk4-rail="" className="flex-1 min-h-0 w-full overflow-y-auto flex flex-col items-center gap-gutter-sm py-1">
        {props.groups.map((g) => {
          const on = g === current;
          const name = groupName(g, props);
          const target = () => entryChat(g, last.current[g.key]);
          return (
            <button key={g.key} type="button" title={g.state === "idle" ? name : `${name} · ${stateLabel(g.state)}`} aria-label={name} aria-current={on ? "true" : undefined} onClick={() => { const id = target(); if (id) props.onSelectSession(id); }} className="group relative w-full shrink-0 flex justify-center">
              <span className={`absolute start-0 top-1/2 -translate-y-1/2 w-1 rounded-e-full bg-[var(--a4-ink)] transition-all ${on ? "h-8" : "h-0 group-hover:h-4"}`} aria-hidden="true" />
              <span className={`relative size-11 inline-flex items-center justify-center font-title text-title-md text-white transition-[border-radius] ${on ? "rounded-xl" : "rounded-[22px] group-hover:rounded-xl"} ${g.project ? "" : "bg-white/15"}`} style={g.project ? { background: colors[g.key] } : undefined}>
                {g.project ? <bdi>{initials(name)}</bdi> : <Ms n="forum" className="text-[19px]" />}
                {g.state !== "idle" && <span className={`absolute -bottom-0.5 -end-0.5 size-3.5 rounded-full border-[3px] border-[color:var(--a4-frame)] ${STATE_BG[g.state]}`} aria-hidden="true" />}
              </span>
              {g.state !== "idle" && <span className="sr-only">{stateLabel(g.state)}</span>}
            </button>
          );
        })}
        <button type="button" title={L.newProject} aria-label={L.newProject} onClick={props.onNewProject} className={`size-11 shrink-0 inline-flex items-center justify-center rounded-[22px] border border-dashed border-white/30 ${OFF_FRAME} hover:text-[color:var(--a4-ink)] hover:border-white/60 transition-colors`}><Ms n="add" className="text-[19px]" /></button>
      </nav>
      <nav aria-label={L.sections} className="shrink-0 w-full flex flex-col items-center gap-0.5 py-gutter-sm border-t border-white/15">
        {ARTK_NAV.map((n) => {
          const on = navOn(props.page, n.page);
          return <button key={n.page} type="button" title={n.label} aria-label={n.label} aria-current={on ? "page" : undefined} className={on ? FRAME_BTN_ON : FRAME_BTN} onClick={() => props.onPage(n.page)}><Ms n={n.icon} className="text-[18px]" /></button>;
        })}
      </nav>
    </div>
  );
}

const pageTitle = (page: ShellProps["page"]) => ARTK_NAV.find((n) => navOn(page, n.page))?.label ?? (page === "activity" ? L.activityLog : L.chats);

/** اسم المكان اللي أنت فيه، وأدوات المحادثة، وأدوات التطبيق */
function Head(props: ShellProps & { group?: RailGroup; active?: SessionInfo; inspector: boolean; onSearch: () => void }) {
  const frameless = !!bridge()?.frameless;
  const { group: g, chatTools: tools } = props;
  const title = props.page !== "chat" ? pageTitle(props.page) : g ? groupName(g, props) : L.recentChats;
  const branch = props.active?.workspace?.branch ?? props.active?.workspace?.baseBranch;
  const tool = (icon: MsName, label: string, on: boolean, run: () => void, off?: string | null) => (
    <button type="button" title={off ?? label} aria-label={label} aria-pressed={on} disabled={!!off && !on} className={on ? FRAME_BTN_ON : FRAME_BTN} onClick={run}><Ms n={icon} className="text-[17px]" /></button>
  );
  return (
    <header data-artk4-head="" className={`relative z-20 h-14 shrink-0 ps-gutter-md pe-gutter-md flex items-center gap-gutter-xs${frameless ? " sw-drag" : ""}`}>
      <button type="button" title={L.back} aria-label={L.back} disabled={!props.canBack} className={FRAME_BTN} onClick={props.onBack}><Ms n="chevron_right" className="text-[18px] ms-flip" /></button>
      <button type="button" title={L.forward} aria-label={L.forward} disabled={!props.canForward} className={FRAME_BTN} onClick={props.onForward}><Ms n="chevron_left" className="text-[18px] ms-flip" /></button>
      {g?.project && props.onOpenProject ? (
        <button type="button" title={g.project.dir} onClick={() => props.onOpenProject!(g.project!.dir)} className={`min-w-0 truncate font-display text-headline-md ${ON_FRAME} hover:underline underline-offset-4`}><bdi>{title}</bdi></button>
      ) : (
        <span className={`min-w-0 truncate font-display text-headline-md ${ON_FRAME}`}><bdi>{title}</bdi></span>
      )}
      {branch && <span className={`hidden xl:inline-flex min-w-0 items-center gap-1 ms-gutter-sm rounded-full bg-white/10 px-2.5 py-1 font-label text-label-sm ${OFF_FRAME}`}><Ms n="call_split" className="text-[13px]" /><span className="truncate" dir="ltr">{branch}</span></span>}
      <span className="flex-1" />
      {tools && props.page === "chat" && tool("terminal", L.terminal, tools.terminal, tools.onTerminal, tools.terminalDisabled)}
      {tools && props.page === "chat" && tool("difference", L.environmentPanel, props.inspector, tools.onChanges)}
      {tools && props.page === "chat" && <span className="mx-1 h-5 w-px bg-white/20" aria-hidden="true" />}
      <span ref={props.connSlot} className="inline-flex shrink-0 px-1 empty:hidden" />
      <button type="button" title={`${L.quickSearch} (Ctrl+K)`} aria-label={L.quickSearch} className={FRAME_BTN} onClick={props.onSearch}><Ms n="search" className="text-[17px]" /></button>
      <NoticeBell {...props} className={FRAME_BTN} />
      <ThemeButton theme={props.theme} onTheme={props.onTheme} className={FRAME_BTN} />
      <MoreMenu {...props} className={FRAME_BTN}><Ms n="menu" className="text-[17px]" /></MoreMenu>
      <span data-artk4-window="" className="inline-flex"><WindowControls bare /></span>
    </header>
  );
}

const RECENT = 8;

/** محادثات المشروع بطاقات؛ بدون مشروع مفتوح: آخر محادثاتك من كل المشاريع */
function Cards(props: ShellProps & { group?: RailGroup }) {
  const { group: g, activeId } = props;
  const [renaming, setRenaming] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setRenaming(false);
    strip.current?.querySelector("[aria-current=page]")?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, g?.key]);
  const list = g?.sessions ?? [...props.sessions].sort((a, b) => b.lastActivity - a.lastActivity).slice(0, RECENT);
  const active = g?.sessions.find((s) => s.id === activeId);
  const newChat = () => (g?.project ? props.onNewSessionIn(g.project.dir) : props.onNewChat());
  const newLabel = g?.project ? L.newChatIn(groupName(g, props)) : L.newChat;
  return (
    <div className="relative z-10 shrink-0 ps-gutter-xl pe-gutter-md flex items-end gap-gutter-sm">
      <div ref={strip} role="group" aria-label={g ? L.chatsOf(groupName(g, props)) : L.recentChats} data-artk4-cards="" className="min-w-0 flex items-end gap-1.5 overflow-x-auto">
        {list.map((s) => {
          const on = s.id === activeId;
          const state = chatState(s);
          const title = props.titleOf(s);
          return (
            <div key={s.id} className={`shrink-0 w-48 h-[58px] rounded-t-xl flex ${on ? "bg-light-surface dark:bg-dark-surface" : "bg-white/[0.08] hover:bg-white/[0.15] transition-colors"}`} data-artk4-card={on ? "on" : "off"}>
              {on && renaming ? (
                <span className="flex-1 min-w-0 self-center px-gutter-sm flex"><RenameField title={title} onSave={(name) => props.onSessionPreference(s.id, { name })} onDone={() => setRenaming(false)} className={`w-full h-8 rounded-md border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-sm font-label text-label-lg ${INK} focus:outline-none`} /></span>
              ) : (
                <button type="button" data-session={s.id} aria-current={on ? "page" : undefined} title={title} onClick={() => props.onSelectSession(s.id)} onDoubleClick={() => on && setRenaming(true)} className="flex-1 min-w-0 px-gutter-md flex flex-col justify-center gap-0.5 text-start">
                  <span className={`block w-full truncate font-label text-label-lg ${on ? `${INK} font-semibold` : ON_FRAME}`}><bdi>{title}</bdi></span>
                  <span className={`flex items-center gap-1.5 font-label text-label-sm ${on ? MUTED : OFF_FRAME}`}>
                    <span className={`size-2 shrink-0 rounded-full ${(on ? STATE_ON : STATE_BG)[state]}`} aria-hidden="true" />
                    <span className="truncate">{state === "idle" ? engineLabel(s) : stateLabel(state)}</span>
                    <span className="ms-auto shrink-0">{relTime(s.lastActivity)}</span>
                  </span>
                </button>
              )}
            </div>
          );
        })}
      </div>
      {/* برّا الشريط المتمرّر عشان ما تنقص القائمة */}
      <span className="shrink-0 h-[58px] inline-flex items-center">
        {active && <ChatMenu {...props} session={active} className={FRAME_BTN} onRename={() => setRenaming(true)} />}
        <button type="button" title={newLabel} aria-label={newLabel} className={FRAME_BTN} onClick={newChat}><Ms n="add" className="text-[19px]" /></button>
      </span>
    </div>
  );
}

/** لوحة البيئة داخل الورقة: شرائح صغيرة فوق، وتعديلات الوكيل تحتها */
function EnvPanel(props: { session: SessionInfo; onClose: () => void; slotRef: (el: HTMLElement | null) => void }) {
  const s = props.session;
  const ws = s.workspace;
  const branch = ws?.branch ?? ws?.baseBranch;
  const chip = (label: string, value: ReactNode, strong = false) => (
    <span className={`max-w-full inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-label text-label-sm ${strong ? "bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container" : `bg-light-surface-container dark:bg-dark-surface-container ${INK}`}`}>
      <span className={strong ? "" : MUTED}>{label}</span> <bdi className="min-w-0 truncate font-semibold">{value}</bdi>
    </span>
  );
  return (
    <aside aria-label={L.environmentPanel} data-sw-glass="tree" className={`w-64 xl:w-80 shrink-0 border-s ${LINE} bg-light-surface-container-low dark:bg-dark-surface-container-low flex flex-col`}>
      <div className="shrink-0 h-12 ps-gutter-lg pe-gutter-sm flex items-center justify-between">
        <h2 className={`m-0 font-title text-title-md ${INK}`}>{L.envTitle}</h2>
        <button type="button" title={L.closeEnvironment} aria-label={L.closeEnvironment} onClick={props.onClose} className={`inline-flex size-8 items-center justify-center rounded-md ${MUTED} ${HOVER}`}><Ms n="close" className="text-[16px]" /></button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-gutter-lg pb-gutter-lg space-y-gutter-lg">
        <div className="flex flex-wrap gap-1.5">
          {s.usage?.costUsd !== undefined && chip(L.cost, `$${s.usage.costUsd.toFixed(2)}`, true)}
          {chip(L.envInput, fmtTokens(s.usage?.inputTokens ?? 0), true)}
          {chip(L.envOutput, fmtTokens(s.usage?.outputTokens ?? 0), true)}
          {(s.usage?.cacheReadTokens ?? 0) > 0 && chip(L.envCache, fmtTokens(s.usage.cacheReadTokens), true)}
          {chip(L.workspace, isScratch(s) ? L.chat : folderName(projectDir(s)))}
          {branch && chip(L.envBranch, branch)}
          {chip(L.envMode, ws?.mode === "worktree" ? L.envModeWorktree : L.envModeDirect)}
          {chip(L.linkEngine, s.model ? `${engineLabel(s)} · ${s.model}` : engineLabel(s))}
        </div>
        <div ref={props.slotRef} className="empty:hidden space-y-gutter-xs" />
      </div>
    </aside>
  );
}
