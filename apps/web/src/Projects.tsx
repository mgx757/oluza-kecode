import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { SessionInfo } from "@kecode/shared";
import { IconChatPlus, IconCheck, IconChevron, IconChevronStart, IconFilter, IconFolder, IconFolderPlus, IconMore, IconPlus, IconSearch, IconTrash } from "./icons";
import { inTerminal } from "./keys";
import { engineName, lsGet, lsSet, sessionStatus, type StatusKind } from "./sessionUi";
import { filterProjects, groupProjects, projectKey, type Project } from "./sidebarModel";

const OPEN_KEY = "kecode.sidebar.open";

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

/** صفحة المشاريع: كل مشاريعك وجلساتها (البحث، التصفية، جلسة جديدة، فتح مجلد، حذف جلسة) */
export function Projects(props: {
  sessions: SessionInfo[];
  activeId: string | null;
  lost: Record<string, true>;
  connected: boolean;
  titleOf: (s: SessionInfo) => string;
  /** فتح جلسة (ينقل لمساحة العمل) */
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
}) {
  const [query, setQuery] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [open, setOpenState] = useState<Record<string, boolean>>(loadOpen);
  const filterRef = useRef<HTMLDivElement>(null);
  const newRef = useRef<HTMLDivElement>(null);

  const closeFilter = () => setFilterOpen(false);
  const closeNew = () => setNewOpen(false);
  useDismiss(filterRef, filterOpen, closeFilter);
  useDismiss(newRef, newOpen, closeNew);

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

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-title">
          <h1>المشاريع</h1>
          <p className="page-sub">مجلداتك وجلساتها. افتح جلسة لتكمل شغلها، أو ابدأ جلسة جديدة في أي مشروع.</p>
        </div>
        <div className="page-actions">
          <span className="badge tone-success" title="الجلسات اللي انحفظت ودُمجت">
            مدموجة: <bdi dir="ltr">{mergedCount}</bdi>
          </span>
        </div>
      </div>

      <section className="card projects-box" aria-label="المشاريع والجلسات">
        <div className="sb-actions">
          <div className="sb-toolbar">
            <label className="sb-search">
              <IconSearch size={13} />
              <span className="sr-only">بحث في الجلسات والمشاريع</span>
              <input
                type="search"
                placeholder="ابحث في الجلسات والمشاريع"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    if (query) setQuery("");
                    else e.currentTarget.blur();
                  }
                }}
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

        <nav aria-label="المشاريع والجلسات" className="sb-tree">
          <span className="sb-label">{query.trim() ? "نتائج البحث" : filtering ? "بعد التصفية" : "الأخيرة"}</span>
          {searching && shown.length === 0 && <p className="muted sb-empty">{query.trim() ? <>ما لقينا شي يطابق «{query.trim()}».</> : "ما فيه جلسات تطابق التصفية."}</p>}
          {!searching && projects.length === 0 && <p className="muted sb-empty">ما فيه مشاريع بعد. ابدأ بـ «دردشة جديدة» أو افتح مجلداً.</p>}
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
      </section>
    </div>
  );
}
