import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SessionInfo } from "@seework/shared";
import { EngineIcon, IconChat, IconChevron, IconChevronStart, IconClose, IconFolder, IconClone, IconFolderPlus, IconGauge, IconInfo, IconMore, IconPin, IconPlus, IconRename, IconSearch, IconSettings, IconTrash, IconUnpin, SeeWorkIcon, SeeWorkMark } from "./icons";
import { inTerminal } from "./keys";
import { isSearchKey } from "./shortcuts";
import { engineName, isBusy, lsGet, lsSet, sessionStatus } from "./sessionUi";
import { hasUnmerged, unmergedHint, UnmergedMark } from "./UnmergedBar";
import { useNow } from "./ticker";
import { elapsedSince, formatElapsed } from "./turnTimer";
import { bucketLabel, bucketByDay, filterProjects, isProjectOpen, projectPulse, quickChats, visibleProjects, type Project } from "./sidebarModel";
import { useDismiss } from "./useDismiss";
import { Modal } from "./Modal";
import { composerText as tx, pick } from "./composerLocale";
import type { ListEntryPreference, ListPreferences } from "./titles";

const OPEN_KEY = "seework.sidebar.open";
const SECTIONS_KEY = "seework.sidebar.sections";
/** جلسات المشروع اللي تظهر قبل «عرض الكل» */
const PROJECT_PREVIEW = 5;

const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";

function loadOpen(key = OPEN_KEY): Record<string, boolean> {
  try {
    const v = JSON.parse(lsGet(key) ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}


/** زر «مشروع جديد»: قائمة صغيرة فيها «فتح مجلد آخر…» و«استنساخ من Git…» */
function NewProjectMenu(props: { connected: boolean; size: 16 | 20; small?: boolean; onPickFolder: () => void; onClone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  useDismiss(wrapRef, open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") btnRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  // بدون استنساخ: الزر يفتح المجلد مباشرة مثل قبل
  if (!props.onClone) {
    return (
      <button type="button" className={`icon-btn ${props.small ? "small" : ""}`} aria-label={tx("مشروع جديد: فتح مجلد آخر", "New project: open another folder")} title={tx("مشروع جديد (فتح مجلد آخر…)", "New project (open another folder…)")} disabled={!props.connected} onClick={props.onPickFolder}>
        <IconFolderPlus size={props.size} />
      </button>
    );
  }
  const toggle = () => {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setPos({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 236)) });
    }
    setOpen((v) => !v);
  };
  const pick = (fn: () => void) => {
    setOpen(false);
    fn();
  };
  return (
    <div className="new-project-menu" ref={wrapRef}>
      <button ref={btnRef} type="button" className={`icon-btn ${props.small ? "small" : ""}`} aria-label={tx("مشروع جديد", "New project")} title={tx("مشروع جديد", "New project")} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={!props.connected} onClick={toggle}>
        <IconFolderPlus size={props.size} />
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label={tx("مشروع جديد", "New project")} className="popover menu new-project-pop" style={pos}>
          <button ref={firstRef} type="button" role="menuitem" className="menu-row" onClick={() => pick(props.onPickFolder)}>
            <IconFolderPlus size={16} />
            {tx("فتح مجلد آخر…", "Open another folder…")}
          </button>
          <button type="button" role="menuitem" className="menu-row" onClick={() => pick(props.onClone!)}>
            <IconClone size={16} />
            {tx("استنساخ من Git…", "Clone from Git…")}
          </button>
        </div>
      )}
    </div>
  );
}

type EntryKind = "session" | "project";

function EntryMenu(props: { kind: EntryKind; name: string; pinned: boolean; deleteDisabled?: boolean; onPin: () => void; onRename: () => void; onDelete: () => void }) {
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const open = pos !== null;
  const close = () => setPos(null);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      setPos(null);
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrap.current?.contains(event.target) && !menu.current?.contains(event.target)) setPos(null);
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [open]);
  const toggle = () => {
    if (open) return close();
    const bounds = trigger.current?.getBoundingClientRect();
    if (!bounds) return;
    const width = Math.min(224, window.innerWidth - 16);
    const below = window.innerHeight - bounds.bottom - 8;
    const above = bounds.top - 8;
    const left = Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8));
    if (below >= 132 || below >= above) setPos({ left, top: bounds.bottom + 4, maxHeight: below });
    else setPos({ left, bottom: window.innerHeight - bounds.top + 4, maxHeight: above });
  };
  const choose = (action: () => void) => {
    close();
    trigger.current?.focus();
    action();
  };
  const pin = props.pinned ? tx("إلغاء التثبيت", "Unpin") : tx("تثبيت", "Pin");
  const rename = props.kind === "project" ? tx("إعادة تسمية المشروع", "Rename project") : tx("إعادة تسمية المحادثة", "Rename conversation");
  const label = props.kind === "project" ? tx("خيارات المشروع", "Project options") : tx("خيارات المحادثة", "Conversation options");
  const PinIcon = props.pinned ? IconUnpin : IconPin;
  const actions = [
    { label: pin, icon: PinIcon, run: props.onPin },
    { label: rename, icon: IconRename, run: props.onRename },
  ];
  if (props.kind === "project") actions.reverse();

  return (
    <div className={`sb-s-menu ${open ? "open" : ""}`} ref={wrap} onBlur={(event) => {
      if (open && !event.currentTarget.contains(event.relatedTarget) && !menu.current?.contains(event.relatedTarget)) close();
    }}>
      <button ref={trigger} type="button" className="icon-btn small sb-s-more" aria-label={`${label} · ${props.name}`} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
        <IconMore size={16} />
      </button>
      {pos && createPortal(<div ref={menu} id={id} role="menu" aria-label={label} className="popover session-popover" style={pos} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          close();
          trigger.current?.focus();
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        items[next]?.focus();
      }}>
        {actions.map(({ label, icon: Icon, run }) => <button type="button" key={label} role="menuitem" className="menu-row" onClick={() => choose(run)}><Icon size={16} />{label}</button>)}
        <button type="button" role="menuitem" className="menu-row danger" disabled={props.deleteDisabled} onClick={() => choose(props.onDelete)}><IconTrash size={16} />{tx("حذف", "Delete")}</button>
      </div>, document.body)}
    </div>
  );
}

function RenameEntry({ kind, name, onClose, onRename }: { kind: EntryKind; name: string; onClose: () => void; onRename: (next: string) => void }) {
  const [value, setValue] = useState(name);
  return <Modal title={kind === "project" ? tx("إعادة تسمية المشروع", "Rename project") : tx("إعادة تسمية المحادثة", "Rename conversation")} onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (value.trim()) onRename(value.trim());
    }}>
      <div className="modal-body">
        <label className="field">
          <span>{tx("الاسم", "Name")}</span>
          <input className="input" value={value} maxLength={96} dir="auto" required onFocus={(event) => event.currentTarget.select()} onChange={(event) => setValue(event.target.value)} />
        </label>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>{tx("إلغاء", "Cancel")}</button>
        <button type="submit" className="btn primary" disabled={!value.trim()}>{tx("حفظ", "Save")}</button>
      </footer>
    </form>
  </Modal>;
}

type Section = "projects" | "chats";

type RowActions = {
  onSelect: (id: string) => void;
  onDelete: (s: SessionInfo) => void;
  onPin: (s: SessionInfo) => void;
  onRename: (s: SessionInfo) => void;
};

function SessionRow(props: { s: SessionInfo; active: boolean; lost: boolean; title: string; pinned: boolean; acts: RowActions; now: number }) {
  const { s, acts } = props;
  const st = sessionStatus(s, props.lost);
  const timer = !props.lost && s.turnStartedAt !== undefined && isBusy(s.status) ? formatElapsed(elapsedSince(s.turnStartedAt, props.now)) : null;
  const label = `${props.title} · ${engineName(s.engine)} · ${st.label}${hasUnmerged(s) ? ` · ${unmergedHint()}` : ""}`;
  return (
    <li className={`sb-session ${props.active ? "active" : ""}`} data-session={s.id}>
      <button type="button" className="sb-session-main" aria-current={props.active ? "true" : undefined} aria-label={label} onClick={() => acts.onSelect(s.id)} title={props.title}>
        <span className="sb-s-ico" aria-hidden="true">
          <EngineIcon engine={s.engine} size={16} dot={st.kind === "idle" ? null : st.kind} />
        </span>
        <bdi className="sb-s-title">{props.title}</bdi>
        {hasUnmerged(s) && <UnmergedMark />}
        {props.pinned && <IconPin size={12} className="sb-pin" />}
        {timer && <span className="sb-timer mono" dir="ltr" title={tx("مدة الدور الجاري", "Running turn duration")}>{timer}</span>}
      </button>
      <EntryMenu kind="session" name={props.title} pinned={props.pinned} deleteDisabled={!!s.workspaceOp || s.switchingEngine} onDelete={() => acts.onDelete(s)} onPin={() => acts.onPin(s)} onRename={() => acts.onRename(s)} />
    </li>
  );
}

/** عنوان قسم قابل للطي (يلتصق أعلى منطقة التمرير) */
function SectionHead(props: { id: string; label: string; count: number; open: boolean; onToggle: () => void; children?: React.ReactNode }) {
  return (
    <div className="sb-sec-head">
      <button type="button" className="sb-sec-toggle" aria-expanded={props.open} aria-controls={props.id} onClick={props.onToggle}>
        {props.open ? <IconChevron size={14} /> : <IconChevronStart size={14} />}
        <span className="sb-sec-label">{props.label}</span>
        <span className="sb-count mono" dir="ltr">
          {props.count}
        </span>
      </button>
    </div>
  );
}

export function Sidebar(props: {
  /** الجوال: القائمة درج ينفتح من البداية (يمين في العربي) فوق المحادثة (على الكمبيوتر واجهة SeeWork بدلها) */
  drawer: { open: boolean; onClose: () => void };
  sessions: SessionInfo[];
  activeId: string | null;
  lost: Record<string, true>;
  connected: boolean;
  titleOf: (s: SessionInfo) => string;
  onSelect: (id: string) => void;
  /** جلسة جديدة في مجلد معيّن (تبدأ فوراً وتنفتح) */
  onNewSession: (dir: string) => void;
  /** محادثة سريعة بلا مشروع (تبدأ فوراً) */
  onQuickChat: () => void;
  /** «استنساخ من Git…» */
  onClone?: () => void;
  /** «فتح مجلد آخر…» */
  onPickFolder: () => void;
  onDeleteSession: (s: SessionInfo) => void;
  sessionPreferences: ListPreferences;
  projectPreferences: ListPreferences;
  onSessionPreference: (id: string, change: ListEntryPreference) => void;
  onProjectPreference: (key: string, change: ListEntryPreference) => void;
  onOpenSettings: () => void;
  /** رقم إصدار SeeWork الجديد لو فيه (نقطة على الإعدادات وسطر في أسفل القائمة)؛ null = ما فيه */
  updateVersion?: string | null;
  /** يفتح لوحة الإصدار الجديد */
  onOpenUpdate?: () => void;
  /** صفحة الاستهلاك */
  onOpenUsage?: () => void;
}) {
  const drawer = props.drawer;
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerOpen = drawer.open;
  useEffect(() => {
    if (!drawerOpen) return;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && drawer.onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const [query, setQuery] = useState("");
  const [aboutOpen, setAboutOpen] = useState(false);
  const [open, setOpenState] = useState<Record<string, boolean>>(() => loadOpen());
  const [sections, setSectionsState] = useState<Record<string, boolean>>(() => loadOpen(SECTIONS_KEY));
  /** مشاريع ظاهرة كل جلساتها (بدل أول PROJECT_PREVIEW) */
  const [showAll, setShowAll] = useState<Record<string, boolean>>({});
  const [now, setNow] = useState(() => Date.now());
  const searchRef = useRef<HTMLInputElement>(null);
  const aboutRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLElement>(null);
  const [scrolled, setScrolled] = useState(false);

  // الأوقات النسبية تتحدث كل دقيقة
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const sectionOpen = (k: Section) => sections[k] ?? true;
  const setSection = (k: Section, v: boolean) => {
    const next = { ...sections, [k]: v };
    setSectionsState(next);
    lsSet(SECTIONS_KEY, JSON.stringify(next));
  };
  // Ctrl+K يركّز البحث
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // داخل الطرفية Ctrl+K للصدفة (مسح السطر)، مو للبحث
      if (isSearchKey(e) && !inTerminal(e.target)) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const closeAbout = () => setAboutOpen(false);
  useDismiss(aboutRef, aboutOpen, closeAbout);

  const [hiddenProjects, setHiddenProjects] = useState<Record<string, string[]>>(() => {
    try {
      const value: unknown = JSON.parse(lsGet("seework.hiddenProjects") ?? "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, string[]> : {};
    } catch {
      return {};
    }
  });
  const [rename, setRename] = useState<{ kind: EntryKind; id: string; name: string } | null>(null);
  const { sessionPreferences, projectPreferences } = props;
  const projects = useMemo(() => visibleProjects(props.sessions, hiddenProjects).map((project) => ({
    ...project,
    name: projectPreferences[project.key]?.name ?? project.name,
    sessions: [...project.sessions].sort((a, b) => Number(!!sessionPreferences[b.id]?.pinned) - Number(!!sessionPreferences[a.id]?.pinned)),
  })).sort((a, b) => Number(!!projectPreferences[b.key]?.pinned) - Number(!!projectPreferences[a.key]?.pinned)),
  [props.sessions, hiddenProjects, sessionPreferences, projectPreferences]);
  const removeProject = (project: Project) => {
    if (!window.confirm(tx(`إزالة «${project.name}» من القائمة؟ تبقى ملفات المشروع وجلساته محفوظة.`, `Remove “${project.name}” from the list? The project's files and sessions are kept.`))) return;
    const next = { ...hiddenProjects, [project.key]: project.sessions.map((session) => session.id) };
    setHiddenProjects(next);
    lsSet("seework.hiddenProjects", JSON.stringify(next));
  };
  const shown = useMemo(() => filterProjects(projects, query, props.titleOf), [projects, query, props.titleOf]);
  const chats = useMemo(() => quickChats(props.sessions, query, props.titleOf), [props.sessions, query, props.titleOf]);
  const chatGroups = useMemo(() => {
    const pinned = chats.filter((session) => sessionPreferences[session.id]?.pinned);
    const groups = bucketByDay(chats.filter((session) => !sessionPreferences[session.id]?.pinned), now);
    return pinned.length ? [{ bucket: "pinned" as const, items: pinned }, ...groups] : groups;
  }, [chats, now, sessionPreferences]);
  const totalChats = useMemo(() => props.sessions.filter((s) => s.workspace?.scratch).length, [props.sessions]);
  const searching = query.trim().length > 0;
  const isOpen = (p: Project) => isProjectOpen(open, p.key, searching);
  const toggle = (p: Project) => {
    const next = { ...open, [p.key]: !(open[p.key] ?? false) };
    setOpenState(next);
    lsSet(OPEN_KEY, JSON.stringify(next));
  };
  const projectsShown = searching || sectionOpen("projects");
  const chatsShown = searching || sectionOpen("chats");

  // الجلسة المفتوحة تنزل لها منطقة التمرير لو كانت ظاهرة؛ ما ننفتح لها مشروع مطوي
  useEffect(() => {
    if (!props.activeId) return;
    const id = props.activeId;
    requestAnimationFrame(() => {
      const el = treeRef.current?.querySelector(`[data-session="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ block: "nearest" });
    });
  }, [props.activeId]);

  // ساعة وحدة للقائمة كلها، وتشتغل بس لو فيه دور شغّال
  const anyRunning = props.sessions.some((s) => s.turnStartedAt !== undefined && isBusy(s.status));
  const tick = useNow(1000, anyRunning);
  const acts: RowActions = {
    onSelect: props.onSelect,
    onDelete: props.onDeleteSession,
    onPin: (session) => props.onSessionPreference(session.id, { pinned: !sessionPreferences[session.id]?.pinned }),
    onRename: (session) => setRename({ kind: "session", id: session.id, name: props.titleOf(session) }),
  };

  const settingsLabel = props.updateVersion ? tx(`الإعدادات (إصدار جديد ${props.updateVersion})`, `Settings (new version ${props.updateVersion})`) : tx("الإعدادات", "Settings");

  const about = aboutOpen && (
    <div ref={aboutRef} role="dialog" aria-label={tx("حول SeeWork", "About SeeWork")} className="about-card">
      <div className="row">
        <SeeWorkIcon size={56} />
        <div className="about-title">
          <strong className="brand-name">SeeWork</strong>
          <span className="mono muted" dir="ltr">
            {APP_VERSION ? `v${APP_VERSION}` : ""}
          </span>
        </div>
      </div>
      <dl className="about-list">
        <dt>{tx("المطوّر", "Developer")}</dt>
        <dd>SeeWork</dd>
        <dt>{tx("التخصص", "Focus")}</dt>
        <dd>{tx("برمجيات، ذكاء اصطناعي، أمن سيبراني", "Software, AI, cybersecurity")}</dd>
        <dt>{tx("الموقع", "Website")}</dt>
        <dd>
          <bdi dir="ltr">{tx("[الموقع]", "[website]")}</bdi>
        </dd>
        <dt>{tx("التواصل", "Contact")}</dt>
        <dd>
          <bdi dir="ltr">{tx("[البريد]", "[email]")}</bdi>
        </dd>
      </dl>
    </div>
  );

  const nothing = projects.length === 0 && totalChats === 0;
  const noMatch = searching && shown.length === 0 && chats.length === 0;

  const sidebar = (
    <aside aria-label={tx("القائمة الجانبية", "Sidebar")} className={`sidebar drawer${drawer.open ? " open" : ""}`}
      {...{ role: "dialog", "aria-modal": drawer.open, inert: drawer.open ? undefined : ("" as unknown as boolean) }}>
      {/* 1 · الهوية */}
      <div className="sb-identity">
        <SeeWorkMark size={28} />
        <div className="brand" dir="ltr">
          <span className="brand-name">SeeWork</span>
          <span className="brand-by">by SeeWork</span>
        </div>
        <button ref={closeRef} type="button" className="icon-btn" aria-label={tx("إغلاق القائمة", "Close menu")} onClick={drawer.onClose}>
          <IconClose size={20} />
        </button>
      </div>

      {/* 2 · البدء والبحث */}
      <div className="sb-actions">
        <div className="sb-top">
          <label className="sb-search">
            <IconSearch size={16} />
            <span className="sr-only">{tx("بحث في المشاريع والمحادثات", "Search projects and chats")}</span>
            <input ref={searchRef} type="search" placeholder={tx("بحث", "Search")} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && query && (e.stopPropagation(), setQuery(""))} aria-keyshortcuts="Control+K" />
            {!query && (
              <kbd className="sb-kbd" dir="ltr">
                Ctrl K
              </kbd>
            )}
          </label>
          <div className="sb-top-btns">
            <NewProjectMenu connected={props.connected} size={16} small onPickFolder={props.onPickFolder} onClone={props.onClone} />
            <button type="button" className="icon-btn small" aria-label={tx("محادثة سريعة جديدة", "New quick chat")} title={tx("محادثة سريعة (بلا مشروع)", "Quick chat (no project)")} disabled={!props.connected} onClick={props.onQuickChat}>
              <IconChat size={16} />
            </button>
          </div>
        </div>
      </div>

      {/* 3 · المشاريع والمحادثات السريعة (منطقة التمرير الوحيدة) */}
      <nav aria-label={tx("المشاريع والمحادثات", "Projects and chats")} className={`sb-tree ${scrolled ? "scrolled" : ""}`} ref={treeRef} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 2)}>
        {nothing && (
          <div className="sb-empty-card">
            <span className="muted">{tx("لا توجد مشاريع بعد.", "No projects yet.")}</span>
            <button type="button" className="btn small" disabled={!props.connected} onClick={props.onPickFolder}>
              <IconFolderPlus size={16} />
              {tx("فتح مجلد", "Open folder")}
            </button>
          </div>
        )}
        {noMatch && (
          <div className="sb-empty-card">
            <span className="muted">
              {pick(<>لا توجد نتائج لـ «<bdi>{query.trim()}</bdi>».</>, <>No results for “<bdi>{query.trim()}</bdi>”.</>)}
            </span>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              {tx("مسح البحث", "Clear search")}
            </button>
          </div>
        )}

        {/* المشاريع */}
        {projects.length > 0 && (!searching || shown.length > 0) && (
          <section className="sb-sec projects" aria-label={tx("المشاريع", "Projects")} id="sb-sec-projects">
            <SectionHead id="sb-sec-projects-list" label={tx("المشاريع", "Projects")} count={searching ? shown.length : projects.length} open={projectsShown} onToggle={() => setSection("projects", !sectionOpen("projects"))} />
            {projectsShown && (
              <div id="sb-sec-projects-list" className="sb-sec-body">
                {shown.map((p) => {
                  const expanded = isOpen(p);
                  const pulse = projectPulse(p.sessions);
                  const all = searching || showAll[p.key];
                  const visible = all ? p.sessions : p.sessions.slice(0, PROJECT_PREVIEW);
                  const hasActive = p.sessions.some((s) => s.id === props.activeId);
                  return (
                    <div key={p.key} className={`sb-project ${hasActive ? "has-active" : ""}`}>
                      <div className="sb-project-head">
                        <button type="button" className="sb-project-toggle" aria-expanded={expanded} onClick={() => toggle(p)} title={p.dir}>
                          <span className="sb-chev" aria-hidden="true">
                            {expanded ? <IconChevron size={14} /> : <IconChevronStart size={14} />}
                          </span>
                          <span className="sb-pfolder" aria-hidden="true">
                            <IconFolder size={16} />
                          </span>
                          <bdi className="sb-pname">
                            {p.name}
                          </bdi>
                          {projectPreferences[p.key]?.pinned && <IconPin size={12} className="sb-pin" />}
                          {pulse && <i className={`sb-pulse ${pulse}`} title={pulse === "wait" ? tx("توجد جلسة تنتظرك", "A session is waiting for you") : tx("توجد جلسة تعمل", "A session is running")} aria-label={pulse === "wait" ? tx("توجد جلسة تنتظرك", "A session is waiting for you") : tx("توجد جلسة تعمل", "A session is running")} />}
                          <span className="sb-count mono" dir="ltr">
                            {p.sessions.length}
                          </span>
                        </button>
                        <button type="button" className="icon-btn small sb-p-add" aria-label={tx(`جلسة جديدة في ${p.name}`, `New session in ${p.name}`)} title={tx("جلسة جديدة في المشروع", "New session in this project")} disabled={!props.connected} onClick={() => props.onNewSession(p.dir)}>
                          <IconPlus size={16} />
                        </button>
                        <EntryMenu
                          kind="project"
                          name={p.name}
                          pinned={!!projectPreferences[p.key]?.pinned}
                          onRename={() => setRename({ kind: "project", id: p.key, name: p.name })}
                          onPin={() => props.onProjectPreference(p.key, { pinned: !projectPreferences[p.key]?.pinned })}
                          onDelete={() => removeProject(projects.find((project) => project.key === p.key) ?? p)}
                        />
                      </div>
                      {expanded && (
                        <ul className="sb-sessions">
                          {visible.map((s) => (
                            <SessionRow
                              key={s.id}
                              s={s}
                              active={s.id === props.activeId}
                              lost={!!props.lost[s.id]}
                              title={props.titleOf(s)}
                              pinned={!!sessionPreferences[s.id]?.pinned}
                              acts={acts}
                              now={tick}
                            />
                          ))}
                          {!all && p.sessions.length > PROJECT_PREVIEW && (
                            <li>
                              <button type="button" className="sb-more" onClick={() => setShowAll((v) => ({ ...v, [p.key]: true }))}>
                                {tx(`عرض الكل (${p.sessions.length - PROJECT_PREVIEW} أخرى)`, `Show all (${p.sessions.length - PROJECT_PREVIEW} more)`)}
                              </button>
                            </li>
                          )}
                          {!searching && showAll[p.key] && p.sessions.length > PROJECT_PREVIEW && (
                            <li>
                              <button type="button" className="sb-more" onClick={() => setShowAll((v) => ({ ...v, [p.key]: false }))}>
                                {tx("عرض أقل", "Show less")}
                              </button>
                            </li>
                          )}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* المحادثات السريعة */}
        {totalChats > 0 && (!searching || chats.length > 0) && (
          <section className="sb-sec chats" aria-label={tx("محادثات سريعة", "Quick chats")} id="sb-sec-chats">
            <SectionHead id="sb-sec-chats-list" label={tx("محادثات سريعة", "Quick chats")} count={searching ? chats.length : totalChats} open={chatsShown} onToggle={() => setSection("chats", !sectionOpen("chats"))} />
            {chatsShown && (
              <div id="sb-sec-chats-list" className="sb-sec-body">
                {chatGroups.map((g) => (
                  <div key={g.bucket} className="sb-day">
                    <span className="sb-day-label">{g.bucket === "pinned" ? tx("مثبّتة", "Pinned") : bucketLabel(g.bucket)}</span>
                    <ul className="sb-sessions flat">
                      {g.items.map((s) => (
                        <SessionRow
                          key={s.id}
                          s={s}
                          active={s.id === props.activeId}
                          lost={!!props.lost[s.id]}
                          title={props.titleOf(s)}
                          pinned={!!sessionPreferences[s.id]?.pinned}
                          acts={acts}
                          now={tick}
                        />
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </nav>

      {props.updateVersion && props.onOpenUpdate && (
        <button type="button" className="sb-update" onClick={props.onOpenUpdate}>
          <span className="sb-update-dot" aria-hidden="true" />
          {tx("إصدار جديد", "New version")} <bdi dir="ltr">{props.updateVersion}</bdi>
        </button>
      )}
      <div className="sb-foot" ref={aboutRef}>
        {about}
        {props.onOpenUsage && (
          <button type="button" className="icon-btn" aria-label={tx("الاستهلاك", "Usage")} title={tx("الاستهلاك وحدود الخطة", "Usage and plan limits")} disabled={!props.connected} onClick={props.onOpenUsage}>
            <IconGauge size={20} />
          </button>
        )}
        <button type="button" className="icon-btn" aria-label={tx("حول SeeWork", "About SeeWork")} title={tx("حول SeeWork", "About SeeWork")} aria-expanded={aboutOpen} onClick={() => setAboutOpen((v) => !v)}>
          <IconInfo size={20} />
        </button>
        <button type="button" className={`icon-btn${props.updateVersion ? " has-dot" : ""}`} aria-label={settingsLabel} title={settingsLabel} onClick={props.onOpenSettings}>
          <IconSettings size={20} />
        </button>
      </div>
    </aside>
  );

  return <>
    {sidebar}
    {rename && <RenameEntry kind={rename.kind} name={rename.name} onClose={() => setRename(null)} onRename={(name) => {
      const update = rename.kind === "session" ? props.onSessionPreference : props.onProjectPreference;
      update(rename.id, { name });
      setRename(null);
    }} />}
  </>;
}
