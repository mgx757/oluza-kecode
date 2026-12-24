/**
 * هيكل ARTK2: بدون قائمة جانبية. فوق تبويبات المحادثات المفتوحة (مثل المتصفح)، وعلى الجنب (اليمين بالعربي) شريط عائم
 * فيه الصفحات وأدوات المحادثة، والباقي كله للمحتوى. لوحة البيئة ورقة عائمة جنب المحادثة.
 * الألوان والخط والزوايا في artk2.css، والبيانات والأفعال نفسها من ShellProps.
 */
import { useEffect, useRef, useState, type ReactNode, type WheelEvent } from "react";
import type { SessionInfo } from "@kecode/shared";
import { engineLabel, folderName, isScratch, projectDir } from "../sidebarModel";
import { Ms } from "./Ms";
import type { MsName } from "./icons.gen";
import { L } from "./strings";
import { InspectorSlot } from "./inspectorSlot";
import { ArtkUi } from "./design";
import { ArtkQuickSearch } from "./ArtkShell";
import { bridge, navOn, WindowControls, type ShellProps } from "./Shell";
import { ARTK_NAV, ChatMenu, fmtTokens, HOVER, INK, LINE, MoreMenu, MUTED, NoticeBell, RenameField, ThemeButton, useSearchKey } from "./artkShared";
import { closeTab, openTab, readTabs, saveTabs, startTabs } from "./artk2Tabs";
import { chatState, type ChatState } from "./chatState";

const ROUND = `inline-flex size-9 shrink-0 items-center justify-center rounded-full ${MUTED} ${HOVER} disabled:opacity-40 disabled:pointer-events-none`;
const ROUND_ON = "inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container";
const DOT: Record<ChatState, string> = {
  // هالة حولها: لونها قريب من «يعمل» في ألوان Mocha، فما يكفي اللون لحاله
  waiting: "bg-warning shadow-[0_0_0_3px_rgb(var(--sw-warning)/0.35)]",
  running: "bg-light-primary dark:bg-dark-primary motion-safe:animate-pulse",
  error: "bg-light-error dark:bg-dark-error",
  unmerged: "border-2 border-success",
  idle: "bg-light-outline-variant dark:bg-dark-outline-variant",
};
const stateLabel = (s: ChatState) => ({ waiting: L.waitingYou, running: L.running, error: L.failedTurn, unmerged: L.notMerged, idle: L.ready })[s];

export function Artk2Shell(props: ShellProps) {
  const [searchOpen, setSearchOpen] = useSearchKey();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const onChat = props.page === "chat";
  const active = props.sessions.find((s) => s.id === props.activeId);
  const inspector = onChat && !!active && !!props.chatTools?.changes;
  return (
    <div className="sw-root">
      <div data-sw-canvas="" data-artk2="" className={`fixed inset-0 z-0 flex flex-col overflow-hidden bg-light-surface dark:bg-dark-surface ${INK} font-body`}>
        <TabBar {...props} active={active} inspector={inspector} />
        <div className="flex-1 flex min-h-0">
          <Dock {...props} onSearch={() => setSearchOpen(true)} />
          <main data-artk2-main="" className="flex-1 min-w-0 flex flex-col overflow-hidden">
            <ArtkUi.Provider value={true}>
              <InspectorSlot.Provider value={inspector ? slot : null}>{props.children}</InspectorSlot.Provider>
            </ArtkUi.Provider>
          </main>
          {inspector && <EnvSheet session={active} onClose={props.chatTools!.onChanges} slotRef={setSlot} />}
        </div>
        {searchOpen && <ArtkQuickSearch {...props} onClose={() => setSearchOpen(false)} />}
      </div>
    </div>
  );
}

/** التبويب الضيق: زر الإقفال فوق آخر الاسم بخلفية صلبة، فما ياخذ من عرضه */
const TAB_CLOSE = "absolute inset-y-0 my-auto end-1.5 bg-light-surface-container-highest dark:bg-dark-surface-container-highest opacity-0 group-hover:opacity-100 focus:opacity-100";

/** عجلة الماوس تمرر التبويبات بالعرض */
const scrollTabs = (e: WheelEvent<HTMLElement>) => {
  if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
  e.currentTarget.scrollBy({ left: rtl ? -e.deltaY : e.deltaY });
};

function TabBar(props: ShellProps & { active?: SessionInfo; inspector: boolean }) {
  const frameless = !!bridge()?.frameless;
  const onChat = props.page === "chat";
  const pinned = (id: string) => !!props.sessionPreferences[id]?.pinned;
  const { activeId } = props;
  // null = ما انحفظ شي بعد: المثبّتة والأحدث
  const [saved, setSaved] = useState(readTabs);
  const tabs = saved ?? startTabs(props.sessions, pinned, onChat ? activeId : null);
  const [renaming, setRenaming] = useState(false);
  const change = (next: string[]) => {
    setSaved(next);
    saveTabs(next);
  };
  const count = props.sessions.length;
  const known = count > 0;
  const fresh = saved === null;
  useEffect(() => {
    // نثبّتها أول ما تهدا القائمة (المحادثات توصل وحدة وحدة). بدون التثبيت يبقى العدد 4: كل محادثة جديدة تطرد الأقدم
    if (!fresh || !known) return;
    const settle = setTimeout(() => change(tabs), 600);
    return () => clearTimeout(settle);
  }, [fresh, count, activeId, onChat]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (fresh || !onChat || !activeId || !known) return;
    const next = openTab(tabs, activeId, pinned, (id) => props.sessions.some((s) => s.id === id));
    if (next !== tabs) change(next);
    // المحادثة المفتوحة بس هي اللي تضيف تبويب؛ إقفاله ما يرجّعه
  }, [activeId, onChat, known, fresh]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setRenaming(false), [activeId]);
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    // المفتوح يبقى ظاهراً. وقت فتح التطبيق توصل الأسماء والخط بعد التبويبات فتتوسّع، فنتابع عرضها
    const seen = new ResizeObserver(() => el.querySelector("[aria-current=page]")?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    for (const box of [el, ...el.children]) seen.observe(box);
    return () => seen.disconnect();
  }, [activeId, onChat, saved, known]);
  const close = (id: string) => {
    const r = closeTab(tabs, id);
    change(r.tabs);
    if (!onChat || id !== activeId) return;
    if (r.neighbor) props.onSelectSession(r.neighbor);
    else props.onPage("projects");
  };
  const shown = tabs.flatMap((id) => props.sessions.find((s) => s.id === id) ?? []);
  return (
    <header data-sw-glass="bar" className={`relative z-20 h-14 shrink-0 px-gutter-md flex items-center gap-gutter-sm${frameless ? " sw-drag" : ""}`}>
      <button type="button" aria-label={L.allProjects} title={L.allProjects} data-artk2-logo="" onClick={() => props.onPage("projects")} className="size-9 shrink-0 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-display text-title-md inline-flex items-center justify-center">K</button>
      <div className="flex items-center" role="group" aria-label={L.navHistory}>
        <button type="button" title={L.back} aria-label={L.back} disabled={!props.canBack} className={ROUND} onClick={props.onBack}><Ms n="chevron_right" className="text-[18px] ms-flip" /></button>
        <button type="button" title={L.forward} aria-label={L.forward} disabled={!props.canForward} className={ROUND} onClick={props.onForward}><Ms n="chevron_left" className="text-[18px] ms-flip" /></button>
      </div>
      <nav ref={strip} aria-label={L.openChats} data-artk2-tabs="" onWheel={scrollTabs} className="min-w-0 flex items-center gap-gutter-xs overflow-x-auto">
        {shown.map((s) => {
          const on = onChat && s.id === activeId;
          const title = props.titleOf(s);
          const state = chatState(s);
          return (
            <div key={s.id} onAuxClick={(e) => e.button === 1 && close(s.id)} className={`group relative h-9 flex items-center rounded-full ps-gutter-md ${on ? "shrink-0 pe-1 bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container" : `min-w-[6.5rem] pe-gutter-md ${MUTED} ${HOVER}`}`}>
              {on && renaming ? (
                <RenameField title={title} onSave={(name) => props.onSessionPreference(s.id, { name })} onDone={() => setRenaming(false)} className={`w-40 h-7 rounded-full border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-sm font-label text-label-lg ${INK} focus:outline-none`} />
              ) : (
                <button type="button" data-session={s.id} aria-current={on ? "page" : undefined} title={title} onClick={() => props.onSelectSession(s.id)} onDoubleClick={() => on && setRenaming(true)} className="h-full min-w-0 max-w-[13rem] flex items-center gap-gutter-sm">
                  <span className={`size-2 shrink-0 rounded-full ${DOT[state]}`} aria-hidden="true" />
                  <span className="truncate font-label text-label-lg"><bdi>{title}</bdi></span>
                  {state !== "idle" && <span className="sr-only">{stateLabel(state)}</span>}
                </button>
              )}
              <button type="button" title={L.closeTab(title)} aria-label={L.closeTab(title)} onClick={() => close(s.id)} className={`size-6 shrink-0 inline-flex items-center justify-center rounded-full ${on ? "ms-1 hover:bg-black/10 dark:hover:bg-white/10" : TAB_CLOSE}`}>
                <Ms n="close" className="text-[13px]" />
              </button>
            </div>
          );
        })}
      </nav>
      {/* برّا الشريط المتمرّر عشان ما تنقص قائمته */}
      {onChat && props.active && <ChatMenu {...props} session={props.active} className={ROUND} onRename={() => { if (tabs.includes(props.active!.id)) setRenaming(true); }} />}
      <button type="button" title={L.newChat} aria-label={L.newChat} className={ROUND} onClick={props.onNewChat}><Ms n="add" className="text-[19px]" /></button>
      <div className="flex-1" />
      <ChatTools {...props} />
      <NoticeBell {...props} className={ROUND} />
      <ThemeButton theme={props.theme} onTheme={props.onTheme} className={ROUND} />
      <WindowControls bare />
    </header>
  );
}

/** الطرفية ولوحة البيئة، جنب التنبيهات. تطلع مع المحادثة بس */
function ChatTools(props: ShellProps & { inspector: boolean }) {
  const tools = props.chatTools;
  if (!tools) return null;
  const tool = (icon: MsName, label: string, on: boolean, run: (() => void) | undefined, off?: string | null) => (
    <button type="button" title={off ?? label} aria-label={label} aria-pressed={on} disabled={!run || (!!off && !on)} className={on ? ROUND_ON : ROUND} onClick={run}>
      <Ms n={icon} className="text-[18px]" />
    </button>
  );
  return (
    <div role="group" aria-label={L.chatTools} data-artk2-tools="" className="flex shrink-0 items-center gap-gutter-xs">
      {tool("terminal", L.terminal, tools.terminal, tools.onTerminal, tools.terminalDisabled)}
      {tool("difference", L.environmentPanel, props.inspector, tools.onChanges)}
    </div>
  );
}

const DOCK_BTN = `h-10 min-w-10 inline-flex items-center justify-center gap-gutter-sm rounded-full px-2.5 font-label text-label-lg ${MUTED} ${HOVER} disabled:opacity-40 disabled:pointer-events-none`;
const DOCK_ON = "w-10 inline-flex flex-col items-center justify-center gap-gutter-sm rounded-full py-gutter-lg font-label text-label-lg bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary";

/** الشريط العائم على الجنب: كل المحادثات والبحث، والصفحات (المفتوحة باسمها بالطول، والباقي أيقونة)، وتحت الاستهلاك والمزيد */
function Dock(props: ShellProps & { onSearch: () => void }) {
  const sep = <span className="my-gutter-xs w-5 h-px bg-light-outline-variant dark:bg-dark-outline-variant" aria-hidden="true" />;
  const page = (n: (typeof ARTK_NAV)[number]) => {
    const on = navOn(props.page, n.page);
    return (
      <button key={n.page} type="button" title={n.label} aria-label={n.label} aria-current={on ? "page" : undefined} className={on ? DOCK_ON : DOCK_BTN} onClick={() => props.onPage(n.page)}>
        <Ms n={n.icon} className="text-[18px]" />
        {on && <span className="whitespace-nowrap [writing-mode:vertical-rl] rtl:rotate-180">{n.label}</span>}
      </button>
    );
  };
  return (
    <div className="relative z-10 shrink-0 ps-gutter-md pe-gutter-xs pb-gutter-md flex items-center">
      <nav aria-label={L.sections} data-artk2-dock="" className={`flex flex-col items-center gap-0.5 rounded-full border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container p-1.5`}>
        <button type="button" title={`${L.allChats} (Ctrl+K)`} aria-label={L.allChats} aria-haspopup="dialog" aria-keyshortcuts="Control+K" data-artk2-search="" className={DOCK_BTN} onClick={props.onSearch}>
          <Ms n="search" className="text-[18px]" />
        </button>
        {sep}
        {ARTK_NAV.filter((n) => n.page !== "usage").map(page)}
        {sep}
        {ARTK_NAV.filter((n) => n.page === "usage").map(page)}
        <MoreMenu {...props} beside className={DOCK_BTN}><Ms n="menu" className="text-[18px]" /></MoreMenu>
      </nav>
    </div>
  );
}

/** ورقة البيئة: أرقام الاستهلاك كبيرة، وتحتها المشروع والفرع، ومكان تعديلات الوكيل */
function EnvSheet(props: { session: SessionInfo; onClose: () => void; slotRef: (el: HTMLElement | null) => void }) {
  const s = props.session;
  const ws = s.workspace;
  const branch = ws?.branch ?? ws?.baseBranch;
  const tile = (label: string, value: string) => (
    <div className="rounded-lg bg-light-surface-container dark:bg-dark-surface-container px-gutter-md py-gutter-sm">
      <p className={`font-label text-label-sm ${MUTED}`}>{label}</p>
      <p className={`font-display text-headline-md tabular-nums ${INK}`} dir="ltr">{value}</p>
    </div>
  );
  const line = (icon: MsName, label: string, value: ReactNode) => (
    <div className="flex items-center gap-gutter-sm" title={label}>
      <Ms n={icon} className={`text-[16px] shrink-0 ${MUTED}`} />
      <span className="sr-only">{label}</span>
      <span className={`min-w-0 truncate font-label text-label-lg ${INK}`}><bdi>{value}</bdi></span>
    </div>
  );
  return (
    <aside aria-label={L.environmentPanel} data-sw-glass="tree" className={`w-72 shrink-0 me-gutter-md mb-gutter-md rounded-xl border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container-low flex flex-col overflow-hidden`}>
      <div className="flex-1 overflow-y-auto p-gutter-lg space-y-gutter-lg">
        <div className="flex items-center justify-between">
          <h2 className={`m-0 font-title text-title-md ${INK}`}>{L.envTitle}</h2>
          <button type="button" title={L.closeEnvironment} aria-label={L.closeEnvironment} onClick={props.onClose} className={`inline-flex size-7 items-center justify-center rounded-full ${MUTED} ${HOVER}`}><Ms n="close" className="text-[15px]" /></button>
        </div>
        <div className="grid grid-cols-2 gap-gutter-sm">
          {tile(L.envInput, fmtTokens(s.usage?.inputTokens ?? 0))}
          {tile(L.envOutput, fmtTokens(s.usage?.outputTokens ?? 0))}
          {(s.usage?.cacheReadTokens ?? 0) > 0 && tile(L.envCache, fmtTokens(s.usage.cacheReadTokens))}
          {s.usage?.costUsd !== undefined && tile(L.cost, `$${s.usage.costUsd.toFixed(2)}`)}
        </div>
        <div className="space-y-gutter-sm">
          {line("folder", L.workspace, isScratch(s) ? L.chat : folderName(projectDir(s)))}
          {branch && line("call_split", L.envBranch, branch)}
          {line("inventory_2", L.envMode, ws?.mode === "worktree" ? L.envModeWorktree : L.envModeDirect)}
          {line("smart_toy", L.linkEngine, s.model ? `${engineLabel(s)} · ${s.model}` : engineLabel(s))}
        </div>
        <div ref={props.slotRef} className="empty:hidden space-y-gutter-xs" />
      </div>
    </aside>
  );
}
