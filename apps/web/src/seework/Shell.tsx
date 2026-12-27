/**
 * هيكل واجهة SeeWork (docs/seework-design/stitch/seework_1): الشريط العلوي، وشريط الأقسام، وشجرة المشاريع والمحادثات.
 * markup منقول من التصميم كما هو (نفس كلاسات Tailwind)، مربوط ببيانات SeeWork الحقيقية.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ENGINES, isMerged, type Engine, type EngineStatus, type SessionInfo } from "@seework/shared";
import { engineTrouble, fixEngine } from "../EngineAlert";
import type { FeedItem, TasksInfo } from "../useServer";
import type { ListEntryPreference, ListPreferences } from "../titles";
import { hideProject, onHiddenChange, readHidden } from "../appControl";
import { isScratch, relTime, visibleProjects, type Project } from "../sidebarModel";
import { hasUnmerged, UnmergedMark } from "../UnmergedBar";
import type { Theme } from "../theme";
import { Ms } from "./Ms";
import { IconGlobe } from "../icons";
import type { MsName } from "./icons.gen";
import { L } from "./strings";
import { isSearchKey, shortcutLabel } from "../shortcuts";
import type { Design } from "./design";
import { ArtkShell } from "./ArtkShell";
import { Artk2Shell } from "./Artk2Shell";
import { Artk4Shell } from "./Artk4Shell";

export type SwPage = "overview" | "chats" | "projects" | "project" | "chat" | "workspace" | "tasks" | "git" | "agents" | "toolkit" | "usage" | "settings" | "activity";
/** عنصر التنقل مضاء لصفحته، وصفحة المشروع تُحسب من «المشاريع» */
export const navOn = (page: SwPage, item: SwPage) => page === item || (page === "project" && item === "projects");
/** صفحات مخفية مؤقتاً من كل القوائم والبحث (الصفحة نفسها باقية): «نظرة عامة». تشيلها من هنا وترجع */
export const HIDDEN_PAGES: readonly SwPage[] = ["overview"];
export const shownPage = (page: SwPage) => !HIDDEN_PAGES.includes(page);
/** الصفحة اللي تنفتح بعد التهيئة: «نظرة عامة» لو ظاهرة، وإلا «المشاريع» */
export const HOME_PAGE: SwPage = shownPage("overview") ? "overview" : "projects";

type Bridge = { frameless?: boolean; windowControl?: (action: string) => Promise<boolean>; voiceTyping?: () => Promise<boolean>; onOpenTasks?: (listener: () => void) => () => void };
export const bridge = (): Bridge | undefined => (typeof window === "undefined" ? undefined : (window as { seework?: Bridge }).seework);

/* ===== كلاسات مكررة في التصميم (نفس النص حرفياً) ===== */
const TOP_BTN = "inline-flex size-7 items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface";
const TOP_BTN_ON = "inline-flex size-7 items-center justify-center rounded bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface transition-colors duration-state-change";
const RAIL_BTN = "size-8 rounded flex items-center justify-center text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors duration-state-change";
const RAIL_BTN_ON = "size-8 rounded bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-center text-light-on-surface dark:text-dark-on-surface";
const TREE_ROW = "w-full flex items-center gap-gutter-sm rounded px-gutter-sm py-gutter-xs text-start text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface";
const TREE_ROW_ON = "w-full flex items-center gap-gutter-sm rounded bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-sm py-gutter-xs text-start";
const SEP = "h-4 w-px bg-light-outline-variant dark:bg-dark-outline-variant";

const RAIL_TOP: Array<{ page: SwPage; icon: MsName; label: string }> = [
  { page: "overview", icon: "home", get label() { return L.overview; } },
  { page: "chats", icon: "forum", get label() { return L.allChats; } },
  { page: "projects", icon: "folder_open", get label() { return L.projects; } },
  { page: "chat", icon: "chat_bubble", get label() { return L.chats; } },
  { page: "workspace", icon: "view_quilt", get label() { return L.workspace; } },
  { page: "tasks", icon: "checklist", get label() { return L.tasks; } },
  { page: "git", icon: "commit", get label() { return L.reviewGit; } },
  { page: "agents", icon: "smart_toy", get label() { return L.agents; } },
  { page: "toolkit", icon: "tune", get label() { return L.toolkit; } },
];
const RAIL_BOTTOM: Array<{ page: SwPage; icon: MsName; label: string }> = [
  { page: "usage", icon: "data_usage", get label() { return L.usage; } },
  { page: "settings", icon: "settings", get label() { return L.settings; } },
];

export interface SwNotice {
  id: string;
  /** بدون محادثة ولا محرّك = إشعار إصدار جديد: يفتح لوحة التحديث */
  sessionId?: string;
  /** محرّك يحتاج انتباه: يفتح تسجيل دخوله أو إعداده */
  engine?: Engine;
  tone: "warning" | "success";
  title: string;
  detail: string;
}

export type SessionNotice = SwNotice & { sessionId: string };

/** تنبيهات حقيقية: كل جلسة فيها طلب ينتظر قرارك، أو دورها ساكت وممكن يكون معلّق */
export function pendingNotices(sessions: SessionInfo[], feeds: Record<string, FeedItem[]>, lost: Record<string, true>, titleOf: (s: SessionInfo) => string, now = Date.now()): SessionNotice[] {
  const out: SessionNotice[] = [];
  for (const s of sessions) {
    if (lost[s.id]) continue;
    const pending = (feeds[s.id] ?? []).filter((it) => (it.kind === "edit" || it.kind === "request" || it.kind === "question" || it.kind === "delegation-request") && it.state === "pending").length;
    const waiting = s.status === "awaiting-approval" || s.status === "awaiting-answer";
    const quiet = s.status === "running" ? s.quietSince : undefined;
    // ملاحظات اقترحها SeeWork بعد الدمج: الجلسة انتهت، فما راح تفتحها غالباً إلا بتنبيه
    const notes = isMerged(s.workspace) ? (feeds[s.id] ?? []).filter((it) => it.kind === "memory-proposal" && it.state === "pending").length : 0;
    if (notes) out.push({ id: `${s.id}:notes:${notes}`, sessionId: s.id, tone: "success", title: L.mergeNotesNotice(notes), detail: `${L.isolate(titleOf(s))} · ${relTime(s.lastActivity, now)}` });
    if (!pending && !waiting && quiet === undefined) continue;
    const engine = ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine;
    if (!pending && !waiting) {
      // المعرّف فيه وقت السكوت: سكتة جديدة تطلع كتنبيه جديد حتى لو انقرأ اللي قبله
      out.push({ id: `${s.id}:${quiet}`, sessionId: s.id, tone: "warning", title: L.stuckNotice(engine), detail: `${L.isolate(titleOf(s))} · ${relTime(quiet!)}` });
      continue;
    }
    out.push({ id: s.id, sessionId: s.id, tone: "warning", title: L.approvalNeeded(engine), detail: `${L.isolate(titleOf(s))} · ${relTime(s.lastActivity, now)}` });
  }
  return out;
}

/** إشعار إصدار جديد في الجرس؛ version من notifyVersion (null = ما فيه، أو تأجّل) */
export const updateNotice = (version: string | null): SwNotice[] =>
  version ? [{ id: `update:${version}`, tone: "success", title: L.updateNotice(version), detail: L.updateNoticeDetail }] : [];

/** محرّك انسجّل خروجه أو وقف بمشكلة من محادثة حقيقية. المعرّف فيه وقت المشكلة، فالجديدة تطلع كتنبيه جديد */
export const engineNotices = (statuses: EngineStatus[] = []): SwNotice[] =>
  statuses.flatMap((s) => {
    const title = engineTrouble(s);
    return title ? [{ id: `engine:${s.engine}:${s.signedOut ? "out" : s.issue?.at}`, engine: s.engine, tone: "warning" as const, title, detail: L.engineNoticeDetail }] : [];
  });

/** الضغط على تنبيه: محادثته، أو المحرّك، أو لوحة التحديث */
export function openNotice(props: Pick<ShellProps, "onSelectSession" | "onOpenUpdate">, n: SwNotice) {
  if (n.sessionId) props.onSelectSession(n.sessionId);
  else if (n.engine) fixEngine(n.engine);
  else props.onOpenUpdate?.();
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
  onProjectPreference: (key: string, change: Partial<ListEntryPreference>) => void;
  onProjectSettings: (dir: string) => void;
  onSelectSession: (id: string) => void;
  onNewChat: () => void;
  onNewProject: () => void;
  onNewSessionIn: (dir: string) => void;
  /** فتح صفحة المشروع (من المشاريع المثبّتة في القائمة الجانبية) */
  onOpenProject?: (dir: string) => void;
  onDeleteSession: (s: SessionInfo) => void;
  /** نقل محادثة لمشروع ثاني: null = انتقلت، وإلا سبب المنع (report = يطلع في الشريط العلوي) */
  onMoveSession?: (s: SessionInfo, dir: string, report?: boolean) => Promise<string | null>;
  theme: Theme;
  onTheme: (t: Theme) => void;
  notices: SwNotice[];
  onOpenUpdate?: () => void;
  /** أدوات المحادثة في الشريط العلوي (الكود، التغييرات، الطرفية)؛ undefined = ما فيه جلسة مفتوحة */
  chatTools?: { code?: () => void; changes: boolean; onChanges: () => void; terminal: boolean; onTerminal: () => void; terminalDisabled?: string | null; browser?: boolean; onBrowser?: () => void };
  /** الجوال فقط (MobileShell): عنوان المحادثة المفتوحة، وعدد ملفات التغييرات (undefined = ما فيه نسخة مستقلة)، وزر الطرفية في الشريط السفلي */
  /** الجوال وARTK2 وARTK4: مكان نقطة حالة الاتصال في الشريط العلوي */
  connSlot?: (el: HTMLElement | null) => void;
  chatTitle?: string;
  changeCount?: number;
  phoneTerminal?: { open: boolean; disabled: string | null; onToggle: () => void };
  /** تصميم سطح المكتب (design.ts) */
  design?: Design;
  onDesign?: (d: Design) => void;
  /** ARTK1: مهام المشاريع للوحة البيئة في صفحة المهام */
  tasks?: Record<string, TasksInfo | undefined>;
  children: ReactNode;
}

/** هيكل سطح المكتب حسب التصميم المختار (design.ts) */
export function SeeworkShell(props: ShellProps) {
  switch (props.design) {
    case "artk1": return <ArtkShell {...props} />;
    case "artk2": return <Artk2Shell {...props} />;
    case "artk4": return <Artk4Shell {...props} />;
    default: return <ClassicShell {...props} />;
  }
}

function ClassicShell(props: ShellProps) {
  const [treeOpen, setTreeOpen] = useState(true);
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
  const showTree = props.page === "chat" && treeOpen;

  return (
    // .sw-root على غلاف خارجي: أدوات Tailwind محصورة بـ «.sw-root .x»، فما تنطبق على الجذر نفسه
    <div className="sw-root">
    <div data-sw-canvas="" className="fixed inset-0 z-0 flex flex-col overflow-hidden bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface font-body">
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
    <header data-sw-glass="bar" className={`h-11 shrink-0 border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-md flex items-center justify-between gap-gutter-lg${frameless ? " sw-drag" : ""}`}>
      {/* يمين: طي القائمة، والتنقل، واسم التطبيق */}
      <div className="flex items-center gap-gutter-sm">
        <button type="button" aria-label={L.toggleSidebar} aria-pressed={props.treeOpen} className={TOP_BTN} onClick={props.onToggleTree}>
          <Ms n="dock_to_right" className="text-[15px] ms-flip" />
        </button>
        <div className="flex items-center gap-gutter-xs" aria-label={L.navHistory}>
          <button type="button" aria-label={L.back} disabled={!props.canBack} className={props.canBack ? TOP_BTN : `${TOP_BTN} opacity-40 cursor-not-allowed`} onClick={props.onBack}>
            <Ms n="chevron_right" className="text-[15px] ms-flip" />
          </button>
          <button type="button" aria-label={L.forward} disabled={!props.canForward} className={props.canForward ? TOP_BTN : `${TOP_BTN} opacity-40 cursor-not-allowed`} onClick={props.onForward}>
            <Ms n="chevron_left" className="text-[15px] ms-flip" />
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
            <span className="font-body text-body-sm">{L.quickSearchBar}</span>
          </span>
          <kbd className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-xs rounded-sm" dir="ltr">{shortcutLabel("search")}</kbd>
        </button>
      </div>
      {/* يسار: أدوات المحادثة، والتنبيهات، والمظهر، وأزرار النافذة */}
      <div className="flex items-center gap-gutter-sm">
        <div className="flex items-center gap-gutter-xs" role="group" aria-label={L.chatTools}>
          <button type="button" title={L.code} aria-label={L.code} className={TOP_BTN} disabled={!tools?.code} onClick={tools?.code}>
            <Ms n="code" className="text-[15px]" />
          </button>
          <button type="button" title={L.changes} aria-label={L.changes} aria-pressed={!!tools?.changes} className={tools?.changes ? TOP_BTN_ON : TOP_BTN} disabled={!tools} onClick={tools?.onChanges}>
            <Ms n="difference" className="text-[15px]" />
          </button>
          <button type="button" title={tools?.terminalDisabled ?? L.terminal} aria-label={L.terminal} aria-pressed={!!tools?.terminal} className={tools?.terminal ? TOP_BTN_ON : TOP_BTN} disabled={!tools || (!!tools.terminalDisabled && !tools.terminal)} onClick={tools?.onTerminal}>
            <Ms n="terminal" className="text-[15px]" />
          </button>
          {tools?.onBrowser && (
            <button type="button" title={L.browser} aria-label={L.browser} aria-pressed={!!tools.browser} className={tools.browser ? TOP_BTN_ON : TOP_BTN} onClick={tools.onBrowser}>
              <IconGlobe size={15} />
            </button>
          )}
        </div>
        <div className={SEP} />
        <div className="relative">
          <button type="button" aria-label={L.notifications} aria-expanded={notifOpen} className={`relative ${TOP_BTN}`} onClick={() => setNotifOpen((v) => !v)}>
            <Ms n="notifications" className="text-[15px]" />
            {unread && <span className="absolute top-1 start-1 size-1.5 rounded-full bg-warning" aria-hidden="true" />}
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
        <button type="button" aria-label={L.toggleTheme} className={TOP_BTN} onClick={() => props.onTheme(props.theme === "dark" ? "light" : "dark")}>
          <Ms n={props.theme === "dark" ? "light_mode" : "dark_mode"} className="text-[15px]" />
        </button>
        <WindowControls bare={false} />
      </div>
    </header>
  );
}

/** أزرار النافذة (تصغير، تكبير، إغلاق) في نافذة Electron بدون إطار بس */
export function WindowControls(props: { bare?: boolean }) {
  if (!bridge()?.frameless) return null;
  return (
    <>
    {!props.bare && <div className={SEP} />}
    <div className="flex items-center gap-gutter-xs" aria-label={L.windowButtons}>
      <button type="button" title={L.minimize} aria-label={L.minimize} className={TOP_BTN} onClick={() => void bridge()?.windowControl?.("minimize")}>
        <Ms n="remove" className="text-[15px]" />
      </button>
      <button type="button" title={L.maximize} aria-label={L.maximize} className={TOP_BTN} onClick={() => void bridge()?.windowControl?.("toggle-maximize")}>
        <Ms n="crop_square" className="text-[14px]" />
      </button>
      <button type="button" title={L.close} aria-label={L.close} className="inline-flex size-7 items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:bg-light-error-container dark:hover:bg-dark-error-container hover:text-light-on-error-container dark:hover:text-dark-on-error-container" onClick={() => void bridge()?.windowControl?.("close")}>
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
    <div className="sw-root">
      <div data-sw-canvas="" className="fixed inset-0 z-0 flex flex-col overflow-hidden bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface font-body">
        <header data-sw-glass="bar" className={`h-11 shrink-0 border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-md flex items-center justify-between gap-gutter-lg${frameless ? " sw-drag" : ""}`}>
          <span className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">SeeWork</span>
          <div className="flex items-center gap-gutter-sm">
            <button type="button" aria-label={L.toggleTheme} className={TOP_BTN} onClick={() => props.onTheme(props.theme === "dark" ? "light" : "dark")}>
              <Ms n={props.theme === "dark" ? "light_mode" : "dark_mode"} className="text-[15px]" />
            </button>
            <WindowControls bare={false} />
          </div>
        </header>
        <div className="flex-1 flex min-h-0">{props.children}</div>
      </div>
    </div>
  );
}

function Rail(props: { page: SwPage; onPage: (p: SwPage) => void }) {
  const btn = (item: { page: SwPage; icon: MsName; label: string }) => (
    <button key={item.page} type="button" title={item.label} aria-label={item.label} aria-current={navOn(props.page, item.page) ? "page" : undefined} className={navOn(props.page, item.page) ? RAIL_BTN_ON : RAIL_BTN} onClick={() => props.onPage(item.page)}>
      <Ms n={item.icon} className="text-[15px]" />
    </button>
  );
  return (
    <nav aria-label={L.sections} data-sw-glass="bar" className="w-12 shrink-0 border-e border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container py-gutter-sm flex flex-col items-center justify-between">
      <div className="flex flex-col items-center gap-gutter-xs w-full px-gutter-xs">{RAIL_TOP.filter((x) => shownPage(x.page)).map(btn)}</div>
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

/** بيانات الشجرة (المشاريع، والمثبّتة، والمحادثات المستقلة) مشتركة بين هيكل SeeWork وARTK1 */
export function useTreeModel(props: ShellProps) {
  const [open, setOpen] = useState(readOpen);
  const [hidden, setHidden] = useState(readHidden);
  useEffect(() => onHiddenChange(setHidden), []);
  const pinned = (s: SessionInfo) => !!props.sessionPreferences[s.id]?.pinned;
  const projects = useMemo(
    () =>
      visibleProjects(props.sessions.filter((s) => !pinned(s)), hidden)
        .map((p) => ({ ...p, name: props.projectPreferences[p.key]?.name ?? p.name }))
        .sort((a, b) => Number(!!props.projectPreferences[b.key]?.pinned) - Number(!!props.projectPreferences[a.key]?.pinned)),
    [props.sessions, props.sessionPreferences, props.projectPreferences, hidden], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const removeProject = (p: Project) => {
    if (!window.confirm(L.removeProject(p.name))) return;
    hideProject(p.key, p.sessions.map((s) => s.id));
  };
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
  return { projects, pinnedList, chats, isOpen, toggle, removeProject };
}

function Tree(props: ShellProps) {
  const { projects, pinnedList, chats, isOpen, toggle, removeProject } = useTreeModel(props);
  const row = (s: SessionInfo, icon: MsName) => {
    const active = s.id === props.activeId;
    return (
      <button key={s.id} type="button" data-session={s.id} aria-current={active ? "page" : undefined} className={active ? TREE_ROW_ON : TREE_ROW} onClick={() => props.onSelectSession(s.id)}>
        <Ms n={icon} className={active ? "text-[13px] text-light-on-surface dark:text-dark-on-surface shrink-0" : "text-[13px] shrink-0"} />
        <span className={active ? "flex-1 truncate font-body text-body-sm text-light-on-surface dark:text-dark-on-surface" : "flex-1 truncate font-body text-body-sm"}>{props.titleOf(s)}</span>
        {hasUnmerged(s) && <UnmergedMark />}
      </button>
    );
  };
  return (
    <aside aria-label={L.projectsAndChats} data-sw-glass="tree" className="w-56 shrink-0 border-e border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low flex flex-col">
      <div className="p-gutter-sm flex items-center gap-gutter-xs border-b border-light-outline-variant dark:border-dark-outline-variant">
        <button type="button" onClick={props.onNewChat} className="flex-1 h-8 inline-flex items-center justify-center gap-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm font-label text-label-lg text-light-on-surface dark:text-dark-on-surface transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high">
          <Ms n="add_comment" className="text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
          <span>{L.newChat}</span>
        </button>
        <button type="button" title={L.newProject} aria-label={L.addProject} onClick={props.onNewProject} className="inline-flex size-8 shrink-0 items-center justify-center rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface">
          <Ms n="create_new_folder" className="text-[14px]" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-gutter-sm space-y-gutter-lg">
        <section aria-label={L.projects}>
          <div className="px-gutter-sm pb-gutter-xs flex items-center justify-between">
            <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.projects}</span>
            <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">{projects.length}</span>
          </div>
          <div className="space-y-gutter-xs">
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
        </section>
        {pinnedList.length > 0 && (
          <section aria-label={L.pinnedChats}>
            <div className="px-gutter-sm pb-gutter-xs flex items-center gap-gutter-xs text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <Ms n="push_pin" className="text-[12px]" />
              <span className="font-label text-label-sm">{L.pinned}</span>
            </div>
            <div className="space-y-gutter-xs">{pinnedList.map((s) => row(s, "push_pin"))}</div>
          </section>
        )}
        {chats.length > 0 && (
          <section aria-label={L.standaloneChats}>
            <div className="px-gutter-sm pb-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{L.chats}</span>
            </div>
            <div className="space-y-gutter-xs">{chats.map((s) => row(s, "chat_bubble_outline"))}</div>
          </section>
        )}
      </div>
    </aside>
  );
}

export const MENU_ROW = "w-full flex items-center gap-gutter-sm rounded-sm px-gutter-sm py-gutter-xs text-start font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high focus:bg-light-surface-container-high dark:focus:bg-dark-surface-container-high focus:outline-none";

/** قائمة خيارات صف (مشروع أو محادثة): تنقفل بالنقر برّا أو Esc، والأسهم تتنقل بين عناصرها */
export function useRowMenu(opened = false) {
  const [menu, setMenu] = useState(opened);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  /** القائمة لو كانت مرسومة برا wrap (نافذة البحث) */
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node) && !box.current?.contains(e.target as Node)) setMenu(false);
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(false);
        trigger.current?.focus();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const items = Array.from((box.current ?? wrap.current)?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]") ?? []);
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", keys);
    (box.current ?? wrap.current)?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", keys);
    };
  }, [menu]);
  const choose = (run: () => void) => {
    setMenu(false);
    run();
  };
  return { menu, setMenu, wrap, trigger, box, choose };
}

export function ProjectNode(props: {
  project: Project;
  open: boolean;
  pinned: boolean;
  onToggle: () => void;
  onNew: () => void;
  onRename: (name: string) => void;
  onPin: () => void;
  onSettings: () => void;
  onRemove: () => void;
  children: ReactNode;
}) {
  const p = props.project;
  const { menu, setMenu, wrap, trigger, choose } = useRowMenu();
  const [renaming, setRenaming] = useState(false);
  return (
    <>
      <div ref={wrap} className="group relative flex items-center rounded px-gutter-xs py-gutter-xs hover:bg-light-surface-container dark:hover:bg-dark-surface-container">
        <button type="button" aria-expanded={props.open} aria-label={props.open ? L.collapseProject(p.name) : L.expandProject(p.name)} onClick={props.onToggle} className="size-5 flex items-center justify-center text-light-on-surface-variant dark:text-dark-on-surface-variant">
          <Ms n={props.open ? "expand_more" : "chevron_left"} className="text-[14px] ms-flip" />
        </button>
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
            <Ms n="folder" className="text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
            <input
              name="name"
              aria-label={L.projectName(p.name)}
              defaultValue={p.name}
              maxLength={96}
              dir="auto"
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => setRenaming(false)}
              onKeyDown={(e) => e.key === "Escape" && setRenaming(false)}
              className="min-w-0 flex-1 h-6 rounded-sm border border-light-outline dark:border-dark-outline bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-xs font-label text-label-lg text-light-on-surface dark:text-dark-on-surface focus:outline-none"
            />
          </form>
        ) : (
          <button type="button" onClick={props.onToggle} className="flex-1 min-w-0 flex items-center gap-gutter-sm text-start" title={p.dir}>
            <Ms n="folder" className="text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
            <span className="truncate font-label text-label-lg text-light-on-surface dark:text-dark-on-surface" dir="ltr">{p.name}</span>
            {props.pinned && <Ms n="push_pin" className="text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0" />}
          </button>
        )}
        {!renaming && (
          <button ref={trigger} type="button" aria-label={L.optionsFor(p.name)} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} className={`${menu ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100"} size-5 flex items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>
            <Ms n="more_horiz" className="text-[14px]" />
          </button>
        )}
        {menu && (
          <div role="menu" aria-label={L.optionsFor(p.name)} className="absolute top-full end-0 mt-gutter-xs z-50 w-48 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-lg p-gutter-xs">
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onNew)}>
              <Ms n="add" className="text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant" /> {L.newChatInProject}
            </button>
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(() => setRenaming(true))}>
              <Ms n="edit" className="text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant" /> {L.rename}
            </button>
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onPin)}>
              <Ms n="push_pin" className="text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant" /> {props.pinned ? L.unpin : L.pinToTop}
            </button>
            <button type="button" role="menuitem" className={MENU_ROW} onClick={() => choose(props.onSettings)}>
              <Ms n="settings" className="text-[14px] text-light-on-surface-variant dark:text-dark-on-surface-variant" /> {L.projectSettings}
            </button>
            <div className="my-gutter-xs border-t border-light-outline-variant dark:border-dark-outline-variant" />
            <button type="button" role="menuitem" className={`${MENU_ROW} !text-light-error dark:!text-dark-error`} onClick={() => choose(props.onRemove)}>
              <Ms n="visibility_off" className="text-[14px]" /> {L.removeFromList}
            </button>
          </div>
        )}
      </div>
      {props.open && (
        <div className="ms-4 ps-gutter-sm border-s border-light-outline-variant dark:border-dark-outline-variant space-y-gutter-xs">
          {props.children}
          <button type="button" onClick={props.onNew} className={TREE_ROW}>
            <Ms n="add" className="text-[13px] shrink-0" />
            <span className="flex-1 truncate font-label text-label-sm">{L.newChatInProject}</span>
          </button>
        </div>
      )}
    </>
  );
}

export function Notifications(props: { phone?: boolean; notices: SwNotice[]; readIds: string[]; onReadAll: () => void; onOpen: (n: SwNotice) => void; onActivity: () => void; onClose: () => void }) {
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
    <div ref={ref} className={`${props.phone ? "fixed inset-x-gutter-md top-[calc(3rem+env(safe-area-inset-top))] z-50 max-h-[70dvh] overflow-y-auto" : "absolute top-9 end-0 z-50 w-80"} rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low shadow-lg overflow-hidden`}>
      <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between">
        <span className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">{L.notifications}</span>
        <div className="flex items-center gap-gutter-xs">
          <button type="button" title={L.markAllRead} aria-label={L.markAllRead} onClick={props.onReadAll} className={`inline-flex ${props.phone ? "size-11" : "size-7"} items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
            <Ms n="done_all" className="text-[15px]" />
          </button>
          <button type="button" title={L.activityLog} aria-label={L.activityLog} onClick={props.onActivity} className={`inline-flex ${props.phone ? "size-11" : "size-7"} items-center justify-center rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
            <Ms n="history" className="text-[15px]" />
          </button>
        </div>
      </div>
      <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
        {props.notices.map((n) => (
          <button key={n.id} type="button" onClick={() => props.onOpen(n)} className={`w-full ${props.phone ? "min-h-11 " : ""}text-start px-gutter-md py-gutter-sm flex items-start gap-gutter-sm hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>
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

/** دالة مو ثابت: الأسماء تنقرأ بلغة الواجهة الحالية */
const allSearchPages = (): Array<{ page: SwPage; title: string; sub: string }> => [
  { page: "overview", title: L.overview, sub: L.homePage },
  { page: "chats", title: L.allChats, sub: L.allChatsSub },
  { page: "projects", title: L.projects, sub: L.allProjects },
  { page: "chat", title: L.chats, sub: L.chats },
  { page: "workspace", title: L.workspace, sub: L.agentsAndChanges },
  { page: "tasks", title: L.tasks, sub: L.taskBoard },
  { page: "git", title: L.reviewGit, sub: L.changesAndCommits },
  { page: "agents", title: L.agents, sub: L.enginesAndPermissions },
  { page: "toolkit", title: L.toolkit, sub: L.toolkitSub },
  { page: "settings", title: L.settings, sub: L.settings },
  { page: "activity", title: L.activityLog, sub: L.sessionEvents },
];
export const searchPages = () => allSearchPages().filter((p) => shownPage(p.page));

export function QuickSearch(props: { phone?: boolean; sessions: SessionInfo[]; titleOf: (s: SessionInfo) => string; onPage: (p: SwPage) => void; onSelectSession: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const term = q.trim().toLowerCase();
  const items = [
    ...props.sessions.map((s) => ({ key: `s:${s.id}`, title: props.titleOf(s), sub: s.workspace?.scratch ? L.chat : (s.workspace?.originalDir ?? s.cwd).split(/[\\/]/).filter(Boolean).pop() ?? "", run: () => { props.onSelectSession(s.id); props.onPage("chat"); } })),
    ...searchPages().map((p) => ({ key: `p:${p.page}`, title: p.title, sub: p.sub, run: () => props.onPage(p.page) })),
  ].filter((i) => !term || i.title.toLowerCase().includes(term) || i.sub.toLowerCase().includes(term));
  return (
    <div className={`fixed inset-0 z-50 bg-black/40 flex items-start justify-center ${props.phone ? "pt-[calc(3rem+env(safe-area-inset-top))] px-gutter-md" : "pt-24"}`} onMouseDown={(e) => e.target === e.currentTarget && props.onClose()} onKeyDown={(e) => e.key === "Escape" && props.onClose()} role="dialog" aria-modal="true" aria-label={L.quickSearch}>
      <div className="w-full max-w-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low overflow-hidden">
        <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center gap-gutter-sm">
          <Ms n="search" className="text-[15px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
          <input ref={input} type="text" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => {
            if (e.key === "Enter" && items[0]) {
              items[0].run();
              props.onClose();
            }
          }} placeholder={L.searchPlaceholder} className="flex-1 border-0 bg-transparent p-0 font-body text-body-md text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:outline-none" />
          <kbd className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant" dir="ltr">Esc</kbd>
        </div>
        <div className="max-h-72 overflow-y-auto divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
          {items.map((i) => (
            <button key={i.key} type="button" onClick={() => { i.run(); props.onClose(); }} className={`w-full ${props.phone ? "min-h-11 gap-gutter-sm " : ""}text-start px-gutter-md py-gutter-sm flex items-center justify-between hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>
              <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface truncate">{i.title}</span>
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{i.sub}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
