import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { SessionInfo } from "@kecode/shared";
import { IconChatPlus, IconCheck, IconChevron, IconChevronStart, IconFilter, IconFolder, IconFolderPlus, IconMerge, IconMore, IconPlus, IconPullRequest, IconSearch, IconSettings, IconSidebarCollapse, IconSidebarExpand, IconTrash, IconUpdate, IconUsage, KecodeIcon, KecodeMark } from "./icons";
import { inTerminal } from "./keys";
import { engineName, lsGet, lsSet, prBlockReason, sessionStatus, type StatusKind } from "./sessionUi";
import { filterProjects, groupProjects, projectKey, type Project } from "./sidebarModel";
import { checkForUpdate, type UpdateResult } from "./updates";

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
        <IconMore size={14} />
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
            <IconTrash size={14} />
            حذف
          </button>
        </div>
      )}
    </div>
  );
}

type Pending = "search" | "new" | "filter" | null;

/** اسم «مشروع» الدردشات المنفصلة في القائمة */
const CHATS_LABEL = "دردشات منفصلة";

/** تصفية الحالة في القائمة الجانبية */
type StatusFilter = "all" | Exclude<StatusKind, "idle">;
const STATUS_FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "كل الجلسات" },
  { id: "run", label: "تعمل الآن" },
  { id: "wait", label: "تنتظرك" },
  { id: "err", label: "فيها خطأ" },
];

export function Sidebar(props: {
  sessions: SessionInfo[];
  activeId: string | null;
  lost: Record<string, true>;
  connected: boolean;
  titleOf: (s: SessionInfo) => string;
  onSelect: (id: string) => void;
  /** جلسة جديدة في مجلد معيّن (يفتح نافذة الجلسة الجديدة والمجلد معبّى) */
  onNewSession: (dir: string) => void;
  /** «فتح مجلد آخر…» */
  onPickFolder: () => void;
  /** «دردشة جديدة منفصلة»: تبدأ فوراً في مجلد الدردشات المنفصلة، بدون اختيار مشروع */
  onNewChat: () => void;
  /** مجلد الدردشات المنفصلة (من الخادم) */
  chatsDir?: string;
  onDeleteSession: (s: SessionInfo) => void;
  onOpenSettings: () => void;
  /** «pull request» للجلسة المفتوحة */
  onPullRequest: () => void;
  /** نافذة الاستهلاك للجلسة المفتوحة */
  onUsage: () => void;
}) {
  const [collapsed, setCollapsedState] = useState(() => lsGet(COLLAPSED_KEY) === "1");
  const [query, setQuery] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [update, setUpdate] = useState<UpdateResult | "checking" | null>(null);
  const [open, setOpenState] = useState<Record<string, boolean>>(loadOpen);
  const searchRef = useRef<HTMLInputElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const newRef = useRef<HTMLDivElement>(null);
  const aboutRef = useRef<HTMLDivElement>(null);
  const pending = useRef<Pending>(null);

  const setCollapsed = (v: boolean) => {
    setCollapsedState(v);
    lsSet(COLLAPSED_KEY, v ? "1" : "0");
    setNewOpen(false);
    setFilterOpen(false);
    setAboutOpen(false);
  };
  const openSearch = () => searchRef.current?.focus();
  /** من الشريط المطوي: نفتح القائمة ثم ننفّذ الإجراء */
  const expandAnd = (what: Exclude<Pending, null>) => {
    pending.current = what;
    setCollapsed(false);
  };
  useEffect(() => {
    if (collapsed || !pending.current) return;
    const what = pending.current;
    pending.current = null;
    if (what === "search") openSearch();
    else if (what === "new") setNewOpen(true);
    else setFilterOpen(true);
  }, [collapsed]);

  // Ctrl+K يركّز البحث (ويفتح القائمة لو كانت مطوية)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // داخل الطرفية Ctrl+K للصدفة (مسح السطر)، مو للبحث
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !inTerminal(e.target)) {
        e.preventDefault();
        if (collapsed) expandAnd("search");
        else openSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const closeFilter = () => setFilterOpen(false);
  const closeNew = () => setNewOpen(false);
  const closeAbout = () => setAboutOpen(false);
  useDismiss(filterRef, filterOpen, closeFilter);
  useDismiss(newRef, newOpen, closeNew);
  useDismiss(aboutRef, aboutOpen, closeAbout);

  const chatsKey = props.chatsDir ? projectKey(props.chatsDir) : null;
  const projects = useMemo(() => groupProjects(props.sessions).map((p) => (p.key === chatsKey ? { ...p, name: CHATS_LABEL } : p)), [props.sessions, chatsKey]);
  /** مشاريع قائمة الاختيار: بدون «الدردشات المنفصلة» (لها صفها الخاص) */
  const pickable = projects.filter((p) => p.key !== chatsKey);
  // مشروع مصفّى انحذفت كل جلساته: نرجع للكل
  const projectFilterLive = projectFilter && projects.some((p) => p.key === projectFilter) ? projectFilter : null;
  const filtered = useMemo(() => {
    const out: Project[] = [];
    for (const p of projects) {
      if (projectFilterLive && p.key !== projectFilterLive) continue;
      const sessions = statusFilter === "all" ? p.sessions : p.sessions.filter((s) => sessionStatus(s, !!props.lost[s.id]).kind === statusFilter);
      if (sessions.length) out.push(sessions === p.sessions ? p : { ...p, sessions });
    }
    return out;
  }, [projects, projectFilterLive, statusFilter, props.lost]);
  const filtering = statusFilter !== "all" || projectFilterLive !== null;
  const shown = useMemo(() => filterProjects(filtered, query, props.titleOf), [filtered, query, props.titleOf]);
  const searching = query.trim().length > 0 || filtering;
  const isOpen = (p: Project) => searching || (open[p.key] ?? true);
  const toggle = (p: Project) => {
    const next = { ...open, [p.key]: !isOpen(p) };
    setOpenState(next);
    lsSet(OPEN_KEY, JSON.stringify(next));
  };

  const mergedCount = props.sessions.filter((x) => x.workspace.state === "merged").length;
  const activeSession = props.sessions.find((x) => x.id === props.activeId);
  const prBlock = !props.connected ? "الخادم غير متصل" : prBlockReason(activeSession);
  const usageBlock = !props.connected ? "الخادم غير متصل" : activeSession ? null : "افتح جلسة أولاً";
  /** يفتح بطاقة التحديث ويفحص (لو ما فيه فحص شغّال) */
  const toggleUpdate = () => {
    if (aboutOpen) return setAboutOpen(false);
    setAboutOpen(true);
    if (update === "checking") return;
    setUpdate("checking");
    void checkForUpdate(APP_VERSION || "0.0.0").then(setUpdate);
  };

  const about = aboutOpen && (
    <div ref={aboutRef} role="dialog" aria-label="التحديثات" className={`about-card ${collapsed ? "rail" : ""}`}>
      <div className="row">
        <KecodeIcon size={48} />
        <div className="about-title">
          <strong className="brand-name">Kecode</strong>
          <span className="mono muted" dir="ltr">
            {APP_VERSION ? `v${APP_VERSION}` : ""}
          </span>
        </div>
      </div>
      <p className="about-update" role="status" aria-live="polite">
        {update === "checking" || update === null
          ? "جاري البحث عن تحديث…"
          : update.kind === "latest"
            ? "أنت على آخر إصدار."
            : update.kind === "available"
              ? <>فيه إصدار جديد <bdi dir="ltr" className="mono">v{update.latest}</bdi></>
              : update.kind === "none"
                ? "ما فيه إصدارات منشورة بعد."
                : update.message}
      </p>
      {update && update !== "checking" && update.kind === "available" && (
        <a className="btn small primary" href={update.url} target="_blank" rel="noreferrer noopener">
          فتح صفحة الإصدار
        </a>
      )}
    </div>
  );

  /** أيقونات التذييل بالترتيب: الإعدادات، pull request، الاستهلاك، فحص التحديث */
  const footIcons = (
    <>
      <button type="button" className="icon-btn" aria-label="الإعدادات" title="الإعدادات" onClick={props.onOpenSettings}>
        <IconSettings size={18} />
      </button>
      <button type="button" className="icon-btn" aria-label="Pull request" title={prBlock ?? "Pull request"} disabled={!!prBlock} onClick={props.onPullRequest}>
        <IconPullRequest size={18} />
      </button>
      <button type="button" className="icon-btn" aria-label="الاستهلاك" title={usageBlock ?? "الاستهلاك"} disabled={!!usageBlock} onClick={props.onUsage}>
        <IconUsage size={18} />
      </button>
      <button type="button" className={`icon-btn ${aboutOpen ? "on" : ""}`} aria-label="فحص التحديث" title="فحص التحديث" aria-expanded={aboutOpen} onClick={toggleUpdate}>
        <IconUpdate size={18} />
      </button>
    </>
  );

  if (collapsed) {
    return (
      <aside aria-label="القائمة الجانبية (مطوية)" className="sidebar rail">
        <span title={props.connected ? "متصل بالخادم" : "غير متصل"} className={`rail-logo ${props.connected ? "on" : "off"}`}>
          <KecodeMark size={24} label="Kecode" />
        </span>
        <button type="button" className="icon-btn" aria-label="فتح القائمة الجانبية" aria-expanded="false" onClick={() => setCollapsed(false)}>
          <IconSidebarExpand size={18} />
        </button>
        <button type="button" className="icon-btn" aria-label="بحث" onClick={() => expandAnd("search")}>
          <IconSearch size={18} />
        </button>
        <button type="button" className={`icon-btn ${filtering ? "on" : ""}`} aria-label="تصفية" onClick={() => expandAnd("filter")}>
          <IconFilter size={18} />
        </button>
        <button type="button" className="icon-btn" aria-label="إضافة مجلد" disabled={!props.connected} onClick={props.onPickFolder}>
          <IconFolderPlus size={18} />
        </button>
        <button type="button" className="icon-btn" aria-label="دردشة جديدة" title="دردشة جديدة" disabled={!props.connected} onClick={() => expandAnd("new")}>
          <IconChatPlus size={18} />
        </button>
        <div className="grow" />
        <span className="rail-stat" title={`الجلسات المدموجة: ${mergedCount}`} role="img" aria-label={`الجلسات المدموجة: ${mergedCount}`}>
          <IconMerge size={14} />
          <span className="mono" dir="ltr">
            {mergedCount}
          </span>
        </span>
        <div className="rail-about" ref={aboutRef}>
          {footIcons}
          {about}
        </div>
      </aside>
    );
  }

  return (
    <aside aria-label="القائمة الجانبية" className="sidebar">
      {/* 1 · الهوية */}
      <div className="sb-identity">
        <KecodeMark size={24} />
        <div className="brand" dir="ltr">
          <span className="brand-name">Kecode</span>
          <span className="brand-by">by Oluza</span>
        </div>
        <span className={`conn-dot ${props.connected ? "on" : "off"}`} role="status" aria-label={props.connected ? "متصل بالخادم" : "غير متصل"} title={props.connected ? "متصل بالخادم" : "غير متصل"} />
        <button type="button" className="icon-btn" aria-label="طي القائمة الجانبية" aria-expanded="true" onClick={() => setCollapsed(true)}>
          <IconSidebarCollapse size={18} />
        </button>
      </div>

      {/* 2 · البحث والإجراءات في سطر واحد */}
      <div className="sb-actions">
        <div className="sb-toolbar">
          <label className="sb-search">
            <IconSearch size={13} />
            <span className="sr-only">بحث في الجلسات والمشاريع</span>
            <input
              ref={searchRef}
              type="search"
              placeholder="البحث"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (query) setQuery("");
                  else e.currentTarget.blur();
                }
              }}
              aria-keyshortcuts="Control+K"
            />
          </label>

          <div className="sb-anchor" ref={filterRef}>
            <button
              type="button"
              className={`icon-btn ${filtering || filterOpen ? "on" : ""}`}
              aria-label="تصفية"
              title="تصفية"
              aria-haspopup="menu"
              aria-expanded={filterOpen}
              onClick={() => {
                setFilterOpen((v) => !v);
                setNewOpen(false);
              }}
            >
              <IconFilter size={16} />
              {filtering && <i className="sb-dot" aria-hidden="true" />}
            </button>
            {filterOpen && (
              <div role="menu" aria-label="تصفية" className="popover sb-pop">
                <span className="popover-title">الحالة</span>
                {STATUS_FILTERS.map((f) => (
                  <button key={f.id} type="button" role="menuitemradio" aria-checked={statusFilter === f.id} className="menu-row" onClick={() => setStatusFilter(f.id)}>
                    <span className="sb-check">{statusFilter === f.id && <IconCheck size={14} />}</span>
                    <span className="grow">{f.label}</span>
                  </button>
                ))}
                <span className="popover-title sb-pop-sep">المشروع</span>
                <button type="button" role="menuitemradio" aria-checked={projectFilterLive === null} className="menu-row" onClick={() => setProjectFilter(null)}>
                  <span className="sb-check">{projectFilterLive === null && <IconCheck size={14} />}</span>
                  <span className="grow">كل المشاريع</span>
                  <span className="mono muted" dir="ltr">
                    {projects.length}
                  </span>
                </button>
                {projects.map((p) => (
                  <button key={p.key} type="button" role="menuitemradio" aria-checked={projectFilterLive === p.key} className="menu-row" title={p.dir} onClick={() => setProjectFilter(p.key)}>
                    <span className="sb-check">{projectFilterLive === p.key && <IconCheck size={14} />}</span>
                    <bdi dir="ltr" className="mono grow">
                      {p.name}
                    </bdi>
                    <span className="mono muted" dir="ltr">
                      {p.sessions.length}
                    </span>
                  </button>
                ))}
                {filtering && (
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-row accent"
                    onClick={() => {
                      setStatusFilter("all");
                      setProjectFilter(null);
                      setFilterOpen(false);
                    }}
                  >
                    مسح التصفية
                  </button>
                )}
              </div>
            )}
          </div>

          <button type="button" className="icon-btn" aria-label="إضافة مجلد" title="إضافة مجلد" disabled={!props.connected} onClick={props.onPickFolder}>
            <IconFolderPlus size={16} />
          </button>

          <div className="sb-anchor" ref={newRef}>
            <button
              type="button"
              className={`icon-btn ${newOpen ? "on" : ""}`}
              aria-label="دردشة جديدة"
              title="دردشة جديدة"
              aria-haspopup="menu"
              aria-expanded={newOpen}
              disabled={!props.connected}
              onClick={() => {
                setNewOpen((v) => !v);
                setFilterOpen(false);
              }}
            >
              <IconChatPlus size={16} />
            </button>
            {newOpen && (
              <div role="menu" aria-label="دردشة جديدة" className="popover sb-pop">
                <button
                  type="button"
                  role="menuitem"
                  className="menu-row"
                  disabled={!props.chatsDir}
                  title={props.chatsDir ? "دردشة مو مربوطة بمشروع" : "تعذّر تجهيز مجلد الدردشات المنفصلة"}
                  onClick={() => {
                    setNewOpen(false);
                    props.onNewChat();
                  }}
                >
                  <IconChatPlus size={14} />
                  <span className="grow">دردشة جديدة منفصلة</span>
                </button>
                <span className="popover-title sb-pop-sep">أو اختر المشروع</span>
                {pickable.length === 0 && <span className="popover-title">لا توجد مشاريع بعد</span>}
                {pickable.map((p) => (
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
                    <IconFolder size={14} />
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
                  <IconPlus size={14} />
                  فتح مجلد آخر…
                </button>
              </div>
            )}
          </div>
        </div>

      </div>

      {/* 3 · المشاريع وجلساتها */}
      <nav aria-label="المشاريع والجلسات" className="sb-tree">
        <span className="sb-label">{query.trim() ? "نتائج البحث" : filtering ? "بعد التصفية" : "الأخيرة"}</span>
        {searching && shown.length === 0 && <p className="muted sb-empty">{query.trim() ? <>ما لقينا شي يطابق «{query.trim()}».</> : "ما فيه جلسات تطابق التصفية."}</p>}
        {!searching && projects.length === 0 && <p className="muted sb-empty">ما فيه مشاريع بعد. ابدأ بـ «دردشة جديدة».</p>}
        {shown.map((p) => {
          const expanded = isOpen(p);
          return (
            <div key={p.key} className="sb-project">
              <div className="sb-project-head">
                <button type="button" className="sb-project-toggle" aria-expanded={expanded} onClick={() => toggle(p)} title={p.dir}>
                  {expanded ? <IconChevron size={14} /> : <IconChevronStart size={14} />}
                  <bdi dir="ltr" className="mono sb-pname">
                    {p.name}
                  </bdi>
                  <span className="mono muted sb-pcount" dir="ltr">
                    {p.sessions.length}
                  </span>
                </button>
                <button type="button" className="icon-btn outline small" aria-label={`جلسة جديدة في ${p.name}`} title="جلسة جديدة في المشروع" disabled={!props.connected} onClick={() => props.onNewSession(p.dir)}>
                  <IconPlus size={14} />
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

      {/* 4 · التذييل: الجلسات المدموجة، ثم الأيقونات */}
      <div className="sb-foot" ref={aboutRef}>
        {about}
        <div className="sb-stat" title="الجلسات اللي انحفظت ودُمجت">
          <IconMerge size={14} />
          <span className="grow">الجلسات المدموجة</span>
          <span className="mono" dir="ltr">
            {mergedCount}
          </span>
        </div>
        <div className="sb-foot-icons">{footIcons}</div>
      </div>
    </aside>
  );
}
