/**
 * هيكل ARTK2: بدون قائمة جانبية. فوق تبويبات المحادثات المفتوحة (مثل المتصفح)، وعلى الجنب (اليمين بالعربي) شريط عائم
 * فيه الصفحات وأدوات المحادثة، والباقي كله للمحتوى. لوحة البيئة ورقة عائمة جنب المحادثة.
 * الألوان والخط والزوايا في artk2.css، والبيانات والأفعال نفسها من ShellProps.
 */
import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import { Ms } from "./Ms";
import { IconGlobe, SeeWorkIcon } from "../icons";
import { L } from "./strings";
import { ariaShortcut, shortcutLabel } from "../shortcuts";
import { InspectorSlot } from "./inspectorSlot";
import { ArtkUi } from "./design";
import { ArtkQuickSearch } from "./ArtkQuickSearch";
import { bridge, navOn, WindowControls, type ShellProps } from "./Shell";
import { ARTK_NAV, HOVER, INK, LINE, MoreMenu, MUTED, NoticeBell, RenameField, UpdateButton, useChatMenu, useSearchKey } from "./artkShared";
import { IconButton, iconLook } from "./artkUi";
import { closeTab, openTab, readTabs, saveTabs, startTabs } from "./artk2Tabs";
import { chatState, type ChatState } from "./chatState";
import { RailHover } from "./RailHover";
import { UsageButton } from "./UsageButton";
import { ScrollStrip, tabWidth } from "./ScrollStrip";

/** أزرار الشريط العلوي دائرية */
const ROUND = iconLook("size-9 rounded-full", `${MUTED} ${HOVER}`, "bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container");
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

function TabBar(props: ShellProps & { active?: SessionInfo; inspector: boolean }) {
  const frameless = !!bridge()?.frameless;
  const onChat = props.page === "chat";
  const pinned = (id: string) => !!props.sessionPreferences[id]?.pinned;
  const { activeId } = props;
  // null = ما انحفظ شي بعد: المثبّتة والأحدث
  const [saved, setSaved] = useState(readTabs);
  const tabs = saved ?? startTabs(props.sessions, pinned, onChat ? activeId : null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const chatMenu = useChatMenu(props, setRenaming);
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
  useEffect(() => setRenaming(null), [activeId]);
  const strip = useRef<HTMLDivElement>(null);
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
    <header data-sw-glass="bar" className={`relative z-bar h-14 shrink-0 px-gutter-md flex items-center gap-gutter-sm${frameless ? " sw-drag" : ""}`}>
      <button type="button" aria-label={L.allProjects} title={L.allProjects} data-artk2-logo="" onClick={() => props.onPage("projects")} className="size-9 shrink-0 inline-flex items-center justify-center"><SeeWorkIcon size={34} label="" /></button>
      <div className="flex items-center" role="group" aria-label={L.navHistory}>
        <IconButton look={ROUND} label={L.back} disabled={!props.canBack} onClick={props.onBack}><Ms n="chevron_right" className="text-icon-lg ms-flip" /></IconButton>
        <IconButton look={ROUND} label={L.forward} disabled={!props.canForward} onClick={props.onForward}><Ms n="chevron_left" className="text-icon-lg ms-flip" /></IconButton>
      </div>
      <div className="flex-1 min-w-0 flex items-center gap-gutter-xs [container-type:inline-size]">
      <ScrollStrip strip={strip} label={L.openChats} mark="data-artk2-tabs" buttonClass={ROUND.off} className="flex items-center gap-gutter-xs">
        {shown.map((s) => {
          const on = onChat && s.id === activeId;
          const title = props.titleOf(s);
          const state = chatState(s);
          return (
            <div key={s.id} onAuxClick={(e) => e.button === 1 && close(s.id)} onContextMenu={chatMenu.on(s)} style={{ width: tabWidth(shown.length, 4, 40) }} className={`group relative h-9 flex items-center rounded-full ps-gutter-sm xl:ps-gutter-md shrink-0 ${renaming === s.id && !on ? "pe-gutter-md" : on ? "pe-gutter-sm bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container" : `pe-1 ${MUTED} ${HOVER}`}`}>
              {renaming === s.id ? (
                <RenameField title={title} onSave={(name) => props.onSessionPreference(s.id, { name })} onDone={() => setRenaming(null)} className={`flex-1 min-w-0 h-7 rounded-full border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-sm font-label text-label-lg ${INK} focus:outline-none`} />
              ) : (
                <button type="button" data-session={s.id} aria-current={on ? "page" : undefined} title={title} onClick={() => props.onSelectSession(s.id)} onDoubleClick={() => on && setRenaming(s.id)} className="h-full flex-1 min-w-0 flex items-center gap-gutter-sm">
                  <span className={`size-2 shrink-0 rounded-full ${DOT[state]}`} aria-hidden="true" />
                  <span dir="auto" className="truncate font-label text-label-lg">{title}</span>
                  {state !== "idle" && <span className="sr-only">{stateLabel(state)}</span>}
                </button>
              )}
              <button type="button" title={L.closeTab(title)} aria-label={L.closeTab(title)} onClick={() => close(s.id)} className={`size-6 shrink-0 inline-flex items-center justify-center rounded-full ${TAB_CLOSE}`}>
                <Ms n="close" className="text-icon-sm" />
              </button>
            </div>
          );
        })}
      </ScrollStrip>
      {chatMenu.menu}
      <IconButton look={ROUND} label={L.newChat} onClick={props.onNewChat}><Ms n="add" className="text-icon-xl" /></IconButton>
      </div>
      <ChatTools {...props} />
      <NoticeBell {...props} className={ROUND.off} />
      <WindowControls bare />
    </header>
  );
}

/** المتصفح ولوحة البيئة، جنب التنبيهات. تطلع مع المحادثة بس */
function ChatTools(props: ShellProps & { inspector: boolean }) {
  const tools = props.chatTools;
  if (!tools) return null;
  return (
    <div role="group" aria-label={L.chatTools} data-artk2-tools="" className="flex shrink-0 items-center gap-gutter-xs">
      {tools.onBrowser && (
        <IconButton look={ROUND} kind="toggle" label={L.browser} on={!!tools.browser} onClick={tools.onBrowser}>
          <IconGlobe size={18} />
        </IconButton>
      )}
      <IconButton look={ROUND} kind="toggle" label={L.environmentPanel} on={props.inspector} disabled={!tools.onChanges} onClick={tools.onChanges}>
        <Ms n="difference" className="text-icon-lg" />
      </IconButton>
    </div>
  );
}

/** أزرار الشريط العائم: دائرة 40px، وتتمدّد لو فيها نص (الاستهلاك والتحديث) */
const DOCK = iconLook("h-10 min-w-10 gap-gutter-sm rounded-full px-2.5 font-label text-label-lg", `${MUTED} ${HOVER}`, "bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary");

/** الشريط العائم على الجنب: كل المحادثات والبحث، والصفحات (أيقونات، والاسم في التلميح)، وتحت الاستهلاك والمزيد */
function Dock(props: ShellProps & { onSearch: () => void }) {
  const sep = <span className="my-gutter-xs w-5 h-px bg-light-outline-variant dark:bg-dark-outline-variant" aria-hidden="true" />;
  const page = (n: (typeof ARTK_NAV)[number]) => {
    const on = navOn(props.page, n.page);
    return (
      <IconButton key={n.page} look={DOCK} kind="page" label={n.label} on={on} onClick={() => props.onPage(n.page)}>
        <Ms n={n.icon} className="text-icon-lg" />
      </IconButton>
    );
  };
  return (
    <RailHover className="relative z-raised shrink-0 ps-gutter-md pe-gutter-xs pb-gutter-md flex items-center">
      <nav aria-label={L.sections} data-artk2-dock="" className={`flex flex-col items-center gap-0.5 rounded-full border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container p-1.5`}>
        <IconButton look={DOCK} label={L.allChats} title={`${L.allChats} (${shortcutLabel("search")})`} aria-haspopup="dialog" aria-keyshortcuts={ariaShortcut("search")} data-artk2-search="" onClick={props.onSearch}>
          <Ms n="search" className="text-icon-lg" />
        </IconButton>
        {sep}
        {ARTK_NAV.filter((n) => n.page !== "usage").map(page)}
        {sep}
        <UsageButton plans={props.plans} current={navOn(props.page, "usage")} className={navOn(props.page, "usage") ? DOCK.on : DOCK.off} onClick={() => props.onPage("usage")} />
        <UpdateButton update={props.update} className={DOCK.off} />
        <MoreMenu {...props} beside className={DOCK.off}><Ms n="menu" className="text-icon-lg" /></MoreMenu>
      </nav>
    </RailHover>
  );
}

const SHEET_CLOSE = iconLook("size-7 rounded-full", `${MUTED} ${HOVER}`, "");

/** ورقة البيئة: الاستهلاك والمشروع والفرع، وتحتها ملخص الدور وتعديلات الوكيل */
function EnvSheet(props: { session: SessionInfo; onClose: () => void; slotRef: (el: HTMLElement | null) => void }) {
  return (
    <aside aria-label={L.environmentPanel} data-sw-glass="tree" className={`w-72 shrink-0 me-gutter-md mb-gutter-md rounded-xl border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container-low flex flex-col overflow-hidden`}>
      <div className="flex-1 min-h-0 flex flex-col gap-gutter-md overflow-y-auto p-gutter-md">
        <div className="shrink-0 flex items-center justify-between">
          <h2 className={`m-0 font-title text-title-md ${INK}`}>{L.envTitle}</h2>
          <IconButton look={SHEET_CLOSE} label={L.closeEnvironment} onClick={props.onClose}><Ms n="close" className="text-icon-md" /></IconButton>
        </div>
        <div ref={props.slotRef} className="env-live peer empty:hidden" />
        {/* لوحة فاضية (محادثة جديدة): جملة تشرح وش بيطلع هنا بدل لوحة بيضاء */}
        <p data-env-empty="" className={`m-0 hidden peer-empty:block font-body text-body-sm ${MUTED}`}>{L.envEmpty}</p>
      </div>
    </aside>
  );
}
