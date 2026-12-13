/**
 * هيكل واجهة SeeWork (docs/seework-design/stitch/seework_1): الشريط العلوي، وشريط الأقسام، وشجرة المشاريع والمحادثات.
 * markup منقول من التصميم كما هو (نفس كلاسات Tailwind)، مربوط ببيانات Kecode الحقيقية.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ENGINES, type SessionInfo } from "@kecode/shared";
import type { FeedItem } from "../useServer";
import type { ListEntryPreference, ListPreferences } from "../titles";
import { groupProjects, isScratch, relTime, type Project } from "../sidebarModel";
import type { Theme } from "../theme";
import { Ms } from "./Ms";
import type { MsName } from "./icons.gen";

export type SwPage = "overview" | "projects" | "chat" | "workspace" | "tasks" | "git" | "agents" | "usage" | "settings" | "activity";

type Bridge = { frameless?: boolean; windowControl?: (action: string) => Promise<boolean> };
const bridge = (): Bridge | undefined => (typeof window === "undefined" ? undefined : (window as { kecode?: Bridge }).kecode);

/* ===== كلاسات مكررة في التصميم (نفس النص حرفياً) ===== */
const TOP_BTN = "inline-flex size-7 items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface";
const TOP_BTN_ON = "inline-flex size-7 items-center justify-center rounded bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface transition-colors duration-state-change";
const RAIL_BTN = "size-8 rounded flex items-center justify-center text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors duration-state-change";
const RAIL_BTN_ON = "size-8 rounded bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-center text-light-on-surface dark:text-dark-on-surface";
const TREE_ROW = "w-full flex items-center gap-gutter-sm rounded px-gutter-sm py-gutter-xs text-start text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface";
const TREE_ROW_ON = "w-full flex items-center gap-gutter-sm rounded bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-sm py-gutter-xs text-start";
const SEP = "h-4 w-px bg-light-outline-variant dark:bg-dark-outline-variant";

const RAIL_TOP: Array<{ page: SwPage; icon: MsName; label: string }> = [
  { page: "overview", icon: "home", label: "نظرة عامة" },
  { page: "projects", icon: "folder_open", label: "المشاريع" },
  { page: "chat", icon: "chat_bubble", label: "المحادثات" },
  { page: "workspace", icon: "view_quilt", label: "مساحة العمل" },
  { page: "tasks", icon: "checklist", label: "المهام" },
  { page: "git", icon: "commit", label: "المراجعة وGit" },
  { page: "agents", icon: "smart_toy", label: "الوكلاء" },
];
const RAIL_BOTTOM: Array<{ page: SwPage; icon: MsName; label: string }> = [
  { page: "usage", icon: "data_usage", label: "استهلاك خطط الوكلاء" },
  { page: "settings", icon: "settings", label: "الإعدادات" },
];

export interface SwNotice {
  id: string;
  sessionId: string;
  tone: "warning" | "success";
  title: string;
  detail: string;
}

/** تنبيهات حقيقية: كل جلسة فيها طلب ينتظر قرارك */
export function pendingNotices(sessions: SessionInfo[], feeds: Record<string, FeedItem[]>, lost: Record<string, true>, titleOf: (s: SessionInfo) => string, now = Date.now()): SwNotice[] {
  const out: SwNotice[] = [];
  for (const s of sessions) {
    if (lost[s.id]) continue;
    const pending = (feeds[s.id] ?? []).filter((it) => (it.kind === "edit" || it.kind === "request" || it.kind === "question" || it.kind === "delegation-request") && it.state === "pending").length;
    const waiting = s.status === "awaiting-approval" || s.status === "awaiting-answer";
    if (!pending && !waiting) continue;
    const engine = ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine;
    out.push({ id: s.id, sessionId: s.id, tone: "warning", title: `موافقة مطلوبة: ${engine}`, detail: `${titleOf(s)} · ${relTime(s.lastActivity, now)}` });
  }
  return out;
}

export interface ShellProps {
  page: SwPage;
  onPage: (page: SwPage) => void;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  sessions: SessionInfo[];
  activeId: string | null;
  titleOf: (s: SessionInfo) => string;
  sessionPreferences: ListPreferences;
  projectPreferences: ListPreferences;
  onSessionPreference: (id: string, change: Partial<ListEntryPreference>) => void;
  onSelectSession: (id: string) => void;
  onNewChat: () => void;
  onNewProject: () => void;
  onNewSessionIn: (dir: string) => void;
  onDeleteSession: (s: SessionInfo) => void;
  theme: Theme;
  onTheme: (t: Theme) => void;
  notices: SwNotice[];
  /** أدوات المحادثة في الشريط العلوي (الكود، التغييرات، الطرفية)؛ undefined = ما فيه جلسة مفتوحة */
  chatTools?: { code?: () => void; changes: boolean; onChanges: () => void; terminal: boolean; onTerminal: () => void; terminalDisabled?: string | null };
  children: ReactNode;
}

export function SeeworkShell(props: ShellProps) {
  const [treeOpen, setTreeOpen] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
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
  const showTree = props.page === "chat" && treeOpen;

  return (
    // .sw-root على غلاف خارجي: أدوات Tailwind محصورة بـ «.sw-root .x»، فما تنطبق على الجذر نفسه
    <div className="sw-root" dir="rtl">
    <div className="fixed inset-0 z-0 flex flex-col overflow-hidden bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface font-body">
      <TitleBar {...props} treeOpen={treeOpen} onToggleTree={() => setTreeOpen((v) => !v)} onSearch={() => setSearchOpen(true)} />
      <div className="flex-1 flex min-h-0">
        <Rail page={props.page} onPage={props.onPage} />
        {showTree && <Tree {...props} />}
        <div className="flex-1 min-w-0 flex flex-col">{props.children}</div>
      </div>
      {searchOpen && <QuickSearch sessions={props.sessions} titleOf={props.titleOf} onPage={props.onPage} onSelectSession={props.onSelectSession} onClose={() => setSearchOpen(false)} />}
    </div>
    </div>
  );
}

function TitleBar(props: ShellProps & { treeOpen: boolean; onToggleTree: () => void; onSearch: () => void }) {
  const frameless = !!bridge()?.frameless;
  const [notifOpen, setNotifOpen] = useState(false);
  const [readIds, setReadIds] = useState<string[]>([]);
  const unread = props.notices.some((n) => !readIds.includes(n.id));
  const tools = props.chatTools;
  return (
    <header className={`h-11 shrink-0 border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-md flex items-center justify-between gap-gutter-lg${frameless ? " sw-drag" : ""}`}>
      {/* يمين: طي القائمة، والتنقل، واسم التطبيق */}
      <div className="flex items-center gap-gutter-sm">
        <button type="button" aria-label="طي أو فتح القائمة الجانبية" aria-pressed={props.treeOpen} className={TOP_BTN} onClick={props.onToggleTree}>
          <Ms n="dock_to_right" className="text-[15px]" />
        </button>
        <div className="flex items-center gap-gutter-xs" aria-label="سجل التنقل">
          <button type="button" aria-label="السابق" disabled={!props.canBack} className={props.canBack ? TOP_BTN : `${TOP_BTN} opacity-40 cursor-not-allowed`} onClick={props.onBack}>
            <Ms n="chevron_right" className="text-[15px]" />
          </button>
          <button type="button" aria-label="التالي" disabled={!props.canForward} className={props.canForward ? TOP_BTN : `${TOP_BTN} opacity-40 cursor-not-allowed`} onClick={props.onForward}>
            <Ms n="chevron_left" className="text-[15px]" />
          </button>
        </div>
        <div className={`${SEP} mx-gutter-xs`} />
        <div className="flex items-center gap-gutter-sm">
          <span className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">SeeWork</span>
        </div>
      </div>
      {/* الوسط: البحث السريع */}
      <div className="flex-1 max-w-md">
        <button type="button" onClick={props.onSearch} className="w-full h-7 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low px-gutter-sm flex items-center justify-between gap-gutter-sm text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:border-light-outline dark:hover:border-dark-outline hover:text-light-on-surface dark:hover:text-dark-on-surface">
          <span className="flex items-center gap-gutter-sm">
            <Ms n="search" className="text-[14px]" />
            <span className="font-body text-body-sm">بحث سريع في المشاريع والمحادثات…</span>
          </span>
          <kbd className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-xs rounded-sm" dir="ltr">Ctrl+K</kbd>
        </button>
      </div>
      {/* يسار: أدوات المحادثة، والتنبيهات، والمظهر، وأزرار النافذة */}
      <div className="flex items-center gap-gutter-sm">
        <div className="flex items-center gap-gutter-xs" role="group" aria-label="أدوات المحادثة">
          <button type="button" title="الكود" aria-label="الكود" className={TOP_BTN} disabled={!tools?.code} onClick={tools?.code}>
            <Ms n="code" className="text-[15px]" />
          </button>
          <button type="button" title="التغييرات" aria-label="التغييرات" aria-pressed={!!tools?.changes} className={tools?.changes ? TOP_BTN_ON : TOP_BTN} disabled={!tools} onClick={tools?.onChanges}>
            <Ms n="difference" className="text-[15px]" />
          </button>
          <button type="button" title={tools?.terminalDisabled ?? "الطرفية"} aria-label="الطرفية" aria-pressed={!!tools?.terminal} className={tools?.terminal ? TOP_BTN_ON : TOP_BTN} disabled={!tools || (!!tools.terminalDisabled && !tools.terminal)} onClick={tools?.onTerminal}>
            <Ms n="terminal" className="text-[15px]" />
          </button>
        </div>
        <div className={SEP} />
        <div className="relative">
          <button type="button" aria-label="التنبيهات" aria-expanded={notifOpen} className={`relative ${TOP_BTN}`} onClick={() => setNotifOpen((v) => !v)}>
            <Ms n="notifications" className="text-[15px]" />
            {unread && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-warning" aria-hidden="true" />}
          </button>
          {notifOpen && (
            <Notifications
              notices={props.notices}
              readIds={readIds}
              onReadAll={() => setReadIds(props.notices.map((n) => n.id))}
              onOpen={(n) => {
                setNotifOpen(false);
                setReadIds((ids) => [...ids, n.id]);
                props.onSelectSession(n.sessionId);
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
        <button type="button" aria-label="تبديل المظهر" className={TOP_BTN} onClick={() => props.onTheme(props.theme === "dark" ? "light" : "dark")}>
          <Ms n={props.theme === "dark" ? "light_mode" : "dark_mode"} className="text-[15px]" />
        </button>
        <WindowControls />
      </div>
    </header>
  );
}

/** أزرار النافذة (تصغير، تكبير، إغلاق) في نافذة Electron بدون إطار بس */
function WindowControls() {
  if (!bridge()?.frameless) return null;
  return (
    <>
    <div className={SEP} />
    <div className="flex items-center gap-gutter-xs" aria-label="أزرار النافذة">
      <button type="button" title="تصغير" aria-label="تصغير" className={TOP_BTN} onClick={() => void bridge()?.windowControl?.("minimize")}>
        <Ms n="remove" className="text-[15px]" />
      </button>
      <button type="button" title="تكبير" aria-label="تكبير" className={TOP_BTN} onClick={() => void bridge()?.windowControl?.("toggle-maximize")}>
        <Ms n="crop_square" className="text-[14px]" />
      </button>
      <button type="button" title="إغلاق" aria-label="إغلاق" className="inline-flex size-7 items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:bg-light-error-container dark:hover:bg-dark-error-container hover:text-light-on-error-container dark:hover:text-dark-on-error-container" onClick={() => void bridge()?.windowControl?.("close")}>
        <Ms n="close" className="text-[15px]" />
      </button>
    </div>
    </>
  );
}

/** غلاف بدون شريط الأقسام ولا الشجرة: للتهيئة الأولى (seework_8) */
export function SeeworkBare(props: { theme: Theme; onTheme: (t: Theme) => void; children: ReactNode }) {
  const frameless = !!bridge()?.frameless;
  return (
    <div className="sw-root" dir="rtl">
      <div className="fixed inset-0 z-0 flex flex-col overflow-hidden bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface font-body">
        <header className={`h-11 shrink-0 border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-md flex items-center justify-between gap-gutter-lg${frameless ? " sw-drag" : ""}`}>
          <span className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">SeeWork</span>
          <div className="flex items-center gap-gutter-sm">
            <button type="button" aria-label="تبديل المظهر" className={TOP_BTN} onClick={() => props.onTheme(props.theme === "dark" ? "light" : "dark")}>
              <Ms n={props.theme === "dark" ? "light_mode" : "dark_mode"} className="text-[15px]" />
            </button>
            <WindowControls />
          </div>
        </header>
        <div className="flex-1 flex min-h-0">{props.children}</div>
      </div>
    </div>
  );
}

function Rail(props: { page: SwPage; onPage: (p: SwPage) => void }) {
  const btn = (item: { page: SwPage; icon: MsName; label: string }) => (
    <button key={item.page} type="button" title={item.label} aria-label={item.label} aria-current={props.page === item.page ? "page" : undefined} className={props.page === item.page ? RAIL_BTN_ON : RAIL_BTN} onClick={() => props.onPage(item.page)}>
      <Ms n={item.icon} className="text-[15px]" />
    </button>
  );
  return (
    <nav aria-label="أقسام SeeWork" className="w-12 shrink-0 border-l border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container py-gutter-sm flex flex-col items-center justify-between">
      <div className="flex flex-col items-center gap-gutter-xs w-full px-gutter-xs">{RAIL_TOP.map(btn)}</div>
      <div className="flex flex-col items-center gap-gutter-xs w-full px-gutter-xs">{RAIL_BOTTOM.map(btn)}</div>
    </nav>
  );
}

const OPEN_KEY = "seework.treeOpen";
function readOpen(): Record<string, boolean> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function Tree(props: ShellProps) {
  const [open, setOpen] = useState(readOpen);
  const pinned = (s: SessionInfo) => !!props.sessionPreferences[s.id]?.pinned;
  const projects = useMemo(
    () => groupProjects(props.sessions.filter((s) => !pinned(s))).map((p) => ({ ...p, name: props.projectPreferences[p.key]?.name ?? p.name })),
    [props.sessions, props.sessionPreferences, props.projectPreferences], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const pinnedList = props.sessions.filter(pinned);
  const chats = props.sessions.filter((s) => isScratch(s) && !pinned(s));
  const activeProject = projects.find((p) => p.sessions.some((s) => s.id === props.activeId));
  const isOpen = (p: Project) => open[p.key] ?? p === activeProject;
  const toggle = (p: Project) => {
    const next = { ...open, [p.key]: !isOpen(p) };
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(next));
    } catch {
      /* التخزين ممنوع */
    }
  };
  const row = (s: SessionInfo, icon: MsName) => {
    const active = s.id === props.activeId;
    return (
      <button key={s.id} type="button" data-session={s.id} aria-current={active ? "page" : undefined} className={active ? TREE_ROW_ON : TREE_ROW} onClick={() => props.onSelectSession(s.id)}>
        <Ms n={icon} className={active ? "text-[13px] text-light-on-surface dark:text-dark-on-surface shrink-0" : "text-[13px] shrink-0"} />
        <span className={active ? "flex-1 truncate font-body text-body-sm text-light-on-surface dark:text-dark-on-surface" : "flex-1 truncate font-body text-body-sm"}>{props.titleOf(s)}</span>
      </button>
    );
  };
  return (
    <aside aria-label="المشاريع والمحادثات" className="w-56 shrink-0 border-l border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low flex flex-col">
      <div className="p-gutter-sm flex items-center gap-gutter-xs border-b border-light-outline-variant dark:border-dark-outline-variant">
        <button type="button" onClick={props.onNewChat} className="flex-1 h-8 inline-flex items-center justify-center gap-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm font-label text-label-lg text-light-on-surface dark:text-dark-on-surface transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high">
          <Ms n="add_comment" className="text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
          <span>محادثة جديدة</span>
        </button>
        <button type="button" title="مشروع جديد" aria-label="إضافة مشروع جديد" onClick={props.onNewProject} className="inline-flex size-8 shrink-0 items-center justify-center rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface">
          <Ms n="create_new_folder" className="text-[14px]" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-gutter-sm space-y-gutter-lg">
        <section aria-label="المشاريع">
          <div className="px-gutter-sm pb-gutter-xs flex items-center justify-between">
            <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">المشاريع</span>
            <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">{projects.length}</span>
          </div>
          <div className="space-y-gutter-xs">
            {projects.map((p) => (
              <ProjectNode key={p.key} project={p} open={isOpen(p)} onToggle={() => toggle(p)} onNew={() => props.onNewSessionIn(p.dir)}>
                {p.sessions.map((s) => row(s, "chat_bubble_outline"))}
              </ProjectNode>
            ))}
          </div>
        </section>
        {pinnedList.length > 0 && (
          <section aria-label="المحادثات المثبتة">
            <div className="px-gutter-sm pb-gutter-xs flex items-center gap-gutter-xs text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <Ms n="push_pin" className="text-[12px]" />
              <span className="font-label text-label-sm">مثبتة</span>
            </div>
            <div className="space-y-gutter-xs">{pinnedList.map((s) => row(s, "push_pin"))}</div>
          </section>
        )}
        {chats.length > 0 && (
          <section aria-label="المحادثات المستقلة">
            <div className="px-gutter-sm pb-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">المحادثات</span>
            </div>
            <div className="space-y-gutter-xs">{chats.map((s) => row(s, "chat_bubble_outline"))}</div>
          </section>
        )}
      </div>
    </aside>
  );
}

function ProjectNode(props: { project: Project; open: boolean; onToggle: () => void; onNew: () => void; children: ReactNode }) {
  const p = props.project;
  return (
    <>
      <div className="group flex items-center rounded px-gutter-xs py-gutter-xs hover:bg-light-surface-container dark:hover:bg-dark-surface-container">
        <button type="button" aria-expanded={props.open} aria-label={props.open ? `طي محادثات ${p.name}` : `إظهار محادثات ${p.name}`} onClick={props.onToggle} className="size-5 flex items-center justify-center text-light-on-surface-variant dark:text-dark-on-surface-variant">
          <Ms n={props.open ? "expand_more" : "chevron_left"} className="text-[14px]" />
        </button>
        <button type="button" onClick={props.onToggle} className="flex-1 min-w-0 flex items-center gap-gutter-sm text-start" title={p.dir}>
          <Ms n="folder" className="text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
          <span className="truncate font-label text-label-lg text-light-on-surface dark:text-dark-on-surface" dir="ltr">{p.name}</span>
        </button>
      </div>
      {props.open && (
        <div className="ms-4 ps-gutter-sm border-s border-light-outline-variant dark:border-dark-outline-variant space-y-gutter-xs">
          {props.children}
          <button type="button" onClick={props.onNew} className={TREE_ROW}>
            <Ms n="add" className="text-[13px] shrink-0" />
            <span className="flex-1 truncate font-label text-label-sm">محادثة جديدة في المشروع</span>
          </button>
        </div>
      )}
    </>
  );
}

function Notifications(props: { notices: SwNotice[]; readIds: string[]; onReadAll: () => void; onOpen: (n: SwNotice) => void; onActivity: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) props.onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [props]);
  return (
    <div ref={ref} className="absolute top-9 left-0 z-50 w-80 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-lg overflow-hidden">
      <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between">
        <span className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">التنبيهات</span>
        <div className="flex items-center gap-gutter-xs">
          <button type="button" title="تمييز الكل كمقروء" aria-label="تمييز الكل كمقروء" onClick={props.onReadAll} className="inline-flex size-7 items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface">
            <Ms n="done_all" className="text-[15px]" />
          </button>
          <button type="button" title="سجل النشاط" aria-label="سجل النشاط" onClick={props.onActivity} className="inline-flex size-7 items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface">
            <Ms n="history" className="text-[15px]" />
          </button>
        </div>
      </div>
      <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
        {props.notices.map((n) => (
          <button key={n.id} type="button" onClick={() => props.onOpen(n)} className="w-full text-start px-gutter-md py-gutter-sm flex items-start gap-gutter-sm hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high">
            <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${props.readIds.includes(n.id) ? "bg-light-outline-variant dark:bg-dark-outline-variant" : n.tone === "success" ? "bg-success" : "bg-warning"}`} />
            <div className="min-w-0 flex-1">
              <p className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">{n.title}</p>
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">{n.detail}</p>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

const SEARCH_PAGES: Array<{ page: SwPage; title: string; sub: string }> = [
  { page: "overview", title: "نظرة عامة", sub: "الصفحة الرئيسية" },
  { page: "projects", title: "المشاريع", sub: "كل المشاريع" },
  { page: "chat", title: "المحادثات", sub: "المحادثات" },
  { page: "workspace", title: "مساحة العمل", sub: "الوكلاء والتغييرات" },
  { page: "tasks", title: "المهام", sub: "لوحة المهام" },
  { page: "git", title: "المراجعة وGit", sub: "التغييرات والالتزامات" },
  { page: "agents", title: "الوكلاء", sub: "المحرّكات والصلاحيات" },
  { page: "settings", title: "الإعدادات", sub: "الإعدادات" },
  { page: "activity", title: "سجل النشاط", sub: "أحداث الجلسات" },
];

function QuickSearch(props: { sessions: SessionInfo[]; titleOf: (s: SessionInfo) => string; onPage: (p: SwPage) => void; onSelectSession: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const term = q.trim().toLowerCase();
  const items = [
    ...props.sessions.map((s) => ({ key: `s:${s.id}`, title: props.titleOf(s), sub: s.workspace?.scratch ? "محادثة" : (s.workspace?.originalDir ?? s.cwd).split(/[\\/]/).filter(Boolean).pop() ?? "", run: () => { props.onSelectSession(s.id); props.onPage("chat"); } })),
    ...SEARCH_PAGES.map((p) => ({ key: `p:${p.page}`, title: p.title, sub: p.sub, run: () => props.onPage(p.page) })),
  ].filter((i) => !term || i.title.toLowerCase().includes(term) || i.sub.toLowerCase().includes(term));
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center pt-24" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()} onKeyDown={(e) => e.key === "Escape" && props.onClose()} role="dialog" aria-modal="true" aria-label="بحث سريع">
      <div className="w-full max-w-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low overflow-hidden">
        <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center gap-gutter-sm">
          <Ms n="search" className="text-[15px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
          <input ref={input} type="text" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => {
            if (e.key === "Enter" && items[0]) {
              items[0].run();
              props.onClose();
            }
          }} placeholder="ابحث في المشاريع، المحادثات، أو الصفحات…" className="flex-1 border-0 bg-transparent p-0 font-body text-body-md text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:outline-none" />
          <kbd className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant" dir="ltr">Esc</kbd>
        </div>
        <div className="max-h-72 overflow-y-auto divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
          {items.map((i) => (
            <button key={i.key} type="button" onClick={() => { i.run(); props.onClose(); }} className="w-full text-start px-gutter-md py-gutter-sm flex items-center justify-between hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high">
              <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface truncate">{i.title}</span>
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{i.sub}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
