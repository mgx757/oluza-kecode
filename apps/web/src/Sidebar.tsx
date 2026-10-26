import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { SessionInfo } from "@kecode/shared";
import { IconChevron, IconChevronStart, IconFolder, IconInfo, IconMore, IconPlus, IconSearch, IconSettings, IconSidebarCollapse, IconSidebarExpand, IconTrash, KecodeIcon, KecodeMark } from "./icons";
import { inTerminal } from "./keys";
import { engineName, lsGet, lsSet, sessionStatus } from "./sessionUi";
import { filterProjects, groupProjects, type Project } from "./sidebarModel";

const COLLAPSED_KEY = "kecode.sidebar.collapsed";
const OPEN_KEY = "kecode.sidebar.open";

const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";

function loadOpen(): Record<string, boolean> {
  try {
    const v = JSON.parse(lsGet(OPEN_KEY) ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** يقفل عنصراً منبثقاً عند الضغط خارجه أو Escape */
function useDismiss(ref: React.RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !inTerminal(e.target)) close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close, ref]);
}

/** قائمة الثلاث نقاط لجلسة في القائمة الجانبية: «حذف» (التأكيد عند المستدعي). تنقفل بـ Escape أو بالضغط برا */
function SessionMenu(props: { title: string; busy: boolean; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number }>({ left: 0 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const itemRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const close = () => setOpen(false);
  useDismiss(wrapRef, open, close);
  // Escape يرجّع التركيز لزر القائمة
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") btnRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  useEffect(() => {
    if (open) itemRef.current?.focus();
  }, [open]);

  const toggle = () => {
    if (!open && btnRef.current) {
      // القائمة ثابتة الموضع حتى ما تنقص بتمرير قائمة الجلسات؛ تنقلب لفوق لو ما لقت مكان تحت
      const r = btnRef.current.getBoundingClientRect();
      const left = Math.max(8, Math.min(r.left, window.innerWidth - 152));
      setPos(r.bottom + 56 > window.innerHeight ? { bottom: window.innerHeight - r.top + 4, left } : { top: r.bottom + 4, left });
    }
    setOpen((v) => !v);
  };

  return (
    <div className={`sb-s-menu ${open ? "open" : ""}`} ref={wrapRef}>
      <button ref={btnRef} type="button" className="icon-btn small sb-s-more" aria-label={`خيارات الجلسة: ${props.title}`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={toggle}>
        <IconMore size={16} />
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label="خيارات الجلسة" className="popover session-popover" style={pos}>
          <button
            ref={itemRef}
            type="button"
            role="menuitem"
            className="menu-row danger"
            disabled={props.busy}
            title={props.busy ? "فيه عملية شغّالة على الجلسة" : undefined}
            onClick={() => {
              close();
              props.onDelete();
            }}
          >
            <IconTrash size={16} />
            حذف
          </button>
        </div>
      )}
    </div>
  );
}

type Pending = "search" | "new" | "projects" | null;

export function Sidebar(props: {
  sessions: SessionInfo[];
  activeId: string | null;
  lost: Record<string, true>;
  connected: boolean;
  username?: string;
  titleOf: (s: SessionInfo) => string;
  onSelect: (id: string) => void;
  /** جلسة جديدة في مجلد معيّن (يفتح نافذة الجلسة الجديدة والمجلد معبّى) */
  onNewSession: (dir: string) => void;
  /** «فتح مجلد آخر…» */
  onPickFolder: () => void;
  onDeleteSession: (s: SessionInfo) => void;
  onOpenSettings: () => void;
}) {
  const [collapsed, setCollapsedState] = useState(() => lsGet(COLLAPSED_KEY) === "1");
  const [query, setQuery] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [open, setOpenState] = useState<Record<string, boolean>>(loadOpen);
  const searchRef = useRef<HTMLInputElement>(null);
  const newRef = useRef<HTMLDivElement>(null);
  const projRef = useRef<HTMLDivElement>(null);
  const aboutRef = useRef<HTMLDivElement>(null);
  const pending = useRef<Pending>(null);

  const setCollapsed = (v: boolean) => {
    setCollapsedState(v);
    lsSet(COLLAPSED_KEY, v ? "1" : "0");
    setNewOpen(false);
    setProjectsOpen(false);
    setAboutOpen(false);
  };
  /** من الشريط المطوي: نفتح القائمة ثم ننفّذ الإجراء */
  const expandAnd = (what: Exclude<Pending, null>) => {
    pending.current = what;
    setCollapsed(false);
  };
  useEffect(() => {
    if (collapsed || !pending.current) return;
    const what = pending.current;
    pending.current = null;
    if (what === "search") searchRef.current?.focus();
    else if (what === "new") setNewOpen(true);
    else setProjectsOpen(true);
  }, [collapsed]);

  // Ctrl+K يركّز البحث (ويفتح القائمة لو كانت مطوية)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // داخل الطرفية Ctrl+K للصدفة (مسح السطر)، مو للبحث
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !inTerminal(e.target)) {
        e.preventDefault();
        if (collapsed) expandAnd("search");
        else searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const closeNew = () => setNewOpen(false);
  const closeProjects = () => setProjectsOpen(false);
  const closeAbout = () => setAboutOpen(false);
  useDismiss(newRef, newOpen, closeNew);
  useDismiss(projRef, projectsOpen, closeProjects);
  useDismiss(aboutRef, aboutOpen, closeAbout);

  const projects = useMemo(() => groupProjects(props.sessions), [props.sessions]);
  const shown = useMemo(() => filterProjects(projects, query, props.titleOf), [projects, query, props.titleOf]);
  const searching = query.trim().length > 0;
  const isOpen = (p: Project) => searching || (open[p.key] ?? true);
  const toggle = (p: Project) => {
    const next = { ...open, [p.key]: !isOpen(p) };
    setOpenState(next);
    lsSet(OPEN_KEY, JSON.stringify(next));
  };

  /** الدخول على مشروع: نفتح أحدث جلساته ونوسّع مجلده في القائمة */
  const enter = (p: Project) => {
    setProjectsOpen(false);
    if (!(open[p.key] ?? true)) {
      const next = { ...open, [p.key]: true };
      setOpenState(next);
      lsSet(OPEN_KEY, JSON.stringify(next));
    }
    if (p.sessions[0]) props.onSelect(p.sessions[0].id);
  };

  const name = props.username?.trim() || "المستخدم";
  const initial = ([...name][0] ?? "؟").toUpperCase();

  const about = aboutOpen && (
    <div ref={aboutRef} role="dialog" aria-label="حول Kecode" className={`about-card ${collapsed ? "rail" : ""}`}>
      <div className="row">
        <KecodeIcon size={56} />
        <div className="about-title">
          <strong className="brand-name">Kecode</strong>
          <span className="mono muted" dir="ltr">
            {APP_VERSION ? `v${APP_VERSION}` : ""}
          </span>
        </div>
      </div>
      <dl className="about-list">
        <dt>المطوّر</dt>
        <dd>Oluza · أولوزا</dd>
        <dt>التخصص</dt>
        <dd>برمجيات، ذكاء اصطناعي، أمن سيبراني</dd>
        <dt>الموقع</dt>
        <dd>
          <bdi dir="ltr">[الموقع]</bdi>
        </dd>
        <dt>التواصل</dt>
        <dd>
          <bdi dir="ltr">[البريد]</bdi>
        </dd>
      </dl>
    </div>
  );

  if (collapsed) {
    return (
      <aside aria-label="القائمة الجانبية (مطوية)" className="sidebar rail">
        <span title={props.connected ? "متصل بالخادم" : "غير متصل"} className={`rail-logo ${props.connected ? "on" : "off"}`}>
          <KecodeMark size={28} label="Kecode" />
        </span>
        <button type="button" className="icon-btn" aria-label="فتح القائمة الجانبية" aria-expanded="false" onClick={() => setCollapsed(false)}>
          <IconSidebarExpand size={20} />
        </button>
        <button type="button" className="icon-btn" aria-label="بحث" onClick={() => expandAnd("search")}>
          <IconSearch size={20} />
        </button>
        <button type="button" className="icon-btn" aria-label="دردشة جديدة" onClick={() => expandAnd("new")}>
          <IconPlus size={20} />
        </button>
        <button type="button" className="icon-btn" aria-label="المشاريع" onClick={() => expandAnd("projects")}>
          <IconFolder size={20} />
        </button>
        <div className="grow" />
        <span className="avatar" role="img" aria-label={name}>
          {initial}
        </span>
        <button type="button" className="icon-btn" aria-label="الإعدادات" onClick={props.onOpenSettings}>
          <IconSettings size={20} />
        </button>
        <div className="rail-about" ref={aboutRef}>
          <button type="button" className="icon-btn" aria-label="حول Kecode" aria-expanded={aboutOpen} onClick={() => setAboutOpen((v) => !v)}>
            <IconInfo size={20} />
          </button>
          {about}
        </div>
      </aside>
    );
  }

  return (
    <aside aria-label="القائمة الجانبية" className="sidebar">
      {/* 1 · الهوية */}
      <div className="sb-identity">
        <KecodeMark size={28} />
        <div className="brand" dir="ltr">
          <span className="brand-name">Kecode</span>
          <span className="brand-by">by Oluza</span>
        </div>
        <span className={`conn-dot ${props.connected ? "on" : "off"}`} role="status" aria-label={props.connected ? "متصل بالخادم" : "غير متصل"} title={props.connected ? "متصل بالخادم" : "غير متصل"} />
        <button type="button" className="icon-btn" aria-label="طي القائمة الجانبية" aria-expanded="true" onClick={() => setCollapsed(true)}>
          <IconSidebarCollapse size={20} />
        </button>
      </div>

      {/* 2 · البحث والإجراءات */}
      <div className="sb-actions">
        <label className="sb-search">
          <IconSearch size={16} />
          <span className="sr-only">بحث في الجلسات والمشاريع</span>
          <input ref={searchRef} type="search" placeholder="البحث" value={query} onChange={(e) => setQuery(e.target.value)} aria-keyshortcuts="Control+K" />
        </label>

        <div className="sb-anchor" ref={newRef}>
          <button type="button" className="sb-new" aria-expanded={newOpen} aria-haspopup="menu" disabled={!props.connected} onClick={() => { setNewOpen((v) => !v); setProjectsOpen(false); }}>
            <span className="sb-proj-ico">
              <IconPlus size={18} />
            </span>
            <span className="grow">دردشة جديدة</span>
            <IconChevron size={16} />
          </button>
          {newOpen && (
            <div role="menu" aria-label="اختر المشروع" className="popover">
              <span className="popover-title">في أي مشروع؟</span>
              {projects.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  role="menuitem"
                  className="menu-row"
                  title={p.dir}
                  onClick={() => {
                    setNewOpen(false);
                    props.onNewSession(p.dir);
                  }}
                >
                  <IconFolder size={16} />
                  <bdi dir="ltr" className="mono">
                    {p.name}
                  </bdi>
                </button>
              ))}
              <button
                type="button"
                role="menuitem"
                className="menu-row accent"
                onClick={() => {
                  setNewOpen(false);
                  props.onPickFolder();
                }}
              >
                <IconPlus size={16} />
                فتح مجلد آخر…
              </button>
            </div>
          )}
        </div>

        <div className="sb-anchor" ref={projRef}>
          <button type="button" className="sb-projects" aria-expanded={projectsOpen} aria-haspopup="menu" onClick={() => { setProjectsOpen((v) => !v); setNewOpen(false); }}>
            <span className="sb-proj-ico">
              <IconFolder size={18} />
            </span>
            <span className="grow">المشاريع</span>
            <span className="mono muted" dir="ltr">
              {projects.length}
            </span>
          </button>
          {projectsOpen && (
            <div role="menu" aria-label="المشاريع" className="popover">
              {projects.length === 0 && <span className="popover-title">لا توجد مشاريع بعد</span>}
              {projects.map((p) => (
                <button key={p.key} type="button" role="menuitem" className="menu-row" title={p.dir} onClick={() => enter(p)}>
                  <IconFolder size={16} />
                  <bdi dir="ltr" className="mono grow">
                    {p.name}
                  </bdi>
                  <span className="mono muted" dir="ltr">
                    {p.sessions.length}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 3 · المشاريع وجلساتها */}
      <nav aria-label="المشاريع والجلسات" className="sb-tree">
        <span className="sb-label">{searching ? "نتائج البحث" : "الأخيرة"}</span>
        {searching && shown.length === 0 && <p className="muted sb-empty">ما لقينا شي يطابق «{query.trim()}».</p>}
        {!searching && projects.length === 0 && <p className="muted sb-empty">ما فيه مشاريع بعد. ابدأ بـ «دردشة جديدة».</p>}
        {shown.map((p) => {
          const expanded = isOpen(p);
          return (
            <div key={p.key} className="sb-project">
              <div className="sb-project-head">
                <button type="button" className="sb-project-toggle" aria-expanded={expanded} onClick={() => toggle(p)} title={p.dir}>
                  {expanded ? <IconChevron size={16} /> : <IconChevronStart size={16} />}
                  <bdi dir="ltr" className="mono sb-pname">
                    {p.name}
                  </bdi>
                  <span className="mono muted sb-pcount" dir="ltr">
                    {p.sessions.length}
                  </span>
                </button>
                <button type="button" className="icon-btn outline small" aria-label={`جلسة جديدة في ${p.name}`} title="جلسة جديدة في المشروع" disabled={!props.connected} onClick={() => props.onNewSession(p.dir)}>
                  <IconPlus size={16} />
                </button>
              </div>
              {expanded && (
                <ul className="sb-sessions">
                  {p.sessions.map((s) => {
                    const st = sessionStatus(s, !!props.lost[s.id]);
                    const active = s.id === props.activeId;
                    const title = props.titleOf(s);
                    return (
                      <li key={s.id} className={`sb-session ${active ? "active" : ""}`}>
                        <button type="button" className="sb-session-main" aria-current={active ? "true" : undefined} onClick={() => props.onSelect(s.id)}>
                          <span className="sb-s-title">{title}</span>
                          <span className={`sb-s-status ${st.kind}`}>
                            <i aria-hidden="true" />
                            {engineName(s.engine)} · {st.label}
                          </span>
                        </button>
                        <SessionMenu title={title} busy={!!s.workspaceOp} onDelete={() => props.onDeleteSession(s)} />
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      {/* 4 · المستخدم */}
      <div className="sb-user" ref={aboutRef}>
        {about}
        <span className="avatar" aria-hidden="true">
          {initial}
        </span>
        <div className="sb-uname">
          <strong>{name}</strong>
          <span className="muted">Oluza</span>
        </div>
        <button type="button" className="icon-btn" aria-label="الإعدادات" onClick={props.onOpenSettings}>
          <IconSettings size={20} />
        </button>
        <button type="button" className="icon-btn" aria-label="حول Kecode" aria-expanded={aboutOpen} onClick={() => setAboutOpen((v) => !v)}>
          <IconInfo size={20} />
        </button>
      </div>
    </aside>
  );
}
