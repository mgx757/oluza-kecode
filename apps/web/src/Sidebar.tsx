import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ApprovalMode, SessionInfo } from "@kecode/shared";
import { ModeOptions } from "./ApprovalModeUi";
import { sessionMode } from "./approvalMode";
import { EngineIcon, IconBranch, IconChat, IconChevron, IconChevronStart, IconFolder, IconClone, IconFolderPlus, IconGauge, IconInfo, IconMerge, IconMore, IconPanel, IconPlus, IconSearch, IconSettings, IconSidebarCollapse, IconSidebarExpand, IconTrash, KecodeIcon, KecodeMark } from "./icons";
import { inTerminal } from "./keys";
import { activeWorktree, engineName, isBusy, lsGet, lsSet, mergeBlockReason, sessionStatus } from "./sessionUi";
import { useNow } from "./ticker";
import { elapsedSince, formatElapsed } from "./turnTimer";
import { BUCKET_LABEL, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, SIDEBAR_WIDTH_KEY, bucketByDay, clampSidebarWidth, filterProjects, isProjectOpen, parseSidebarWidth, projectPulse, quickChats, visibleProjects, widthFromKey, widthFromPointer, type Project } from "./sidebarModel";
import { useDismiss } from "./useDismiss";

const COLLAPSED_KEY = "kecode.sidebar.collapsed";
const OPEN_KEY = "kecode.sidebar.open";
const SECTIONS_KEY = "kecode.sidebar.sections";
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
      <button type="button" className={`icon-btn ${props.small ? "small" : ""}`} aria-label="مشروع جديد: فتح مجلد آخر" title="مشروع جديد (فتح مجلد آخر…)" disabled={!props.connected} onClick={props.onPickFolder}>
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
      <button ref={btnRef} type="button" className={`icon-btn ${props.small ? "small" : ""}`} aria-label="مشروع جديد" title="مشروع جديد" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={!props.connected} onClick={toggle}>
        <IconFolderPlus size={props.size} />
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label="مشروع جديد" className="popover menu new-project-pop" style={pos}>
          <button ref={firstRef} type="button" role="menuitem" className="menu-row" onClick={() => pick(props.onPickFolder)}>
            <IconFolderPlus size={16} />
            فتح مجلد آخر…
          </button>
          <button type="button" role="menuitem" className="menu-row" onClick={() => pick(props.onClone!)}>
            <IconClone size={16} />
            استنساخ من Git…
          </button>
        </div>
      )}
    </div>
  );
}

/** قائمة الثلاث نقاط لجلسة في القائمة الجانبية: «حفظ ودمج» ولوحة التغييرات والفرع (لنسخة مستقلة نشطة فقط)، و«حذف» (التأكيد عند المستدعي). تنقفل بـ Escape أو بالضغط برا */
function SessionMenu(props: { s: SessionInfo; title: string; lost: boolean; connected: boolean; changesShown: boolean; onDelete: () => void; onMerge: () => void; onToggleChanges: () => void; onSetMode?: (mode: ApprovalMode) => void }) {
  const { s } = props;
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number }>({ left: 0 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const itemRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const close = () => setOpen(false);
  useDismiss(wrapRef, open, close);
  const busy = !!s.workspaceOp;
  const worktree = activeWorktree(s) && !props.lost;
  const ws = s.workspace;
  const mergeBlock = mergeBlockReason(s, props.connected);
  const modes = !!props.onSetMode && !props.lost;
  const rows = (worktree ? 4 : 1) + (modes ? 4 : 0);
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
      const left = Math.max(8, Math.min(r.left, window.innerWidth - 232));
      setPos(r.bottom + rows * 40 + 16 > window.innerHeight ? { bottom: window.innerHeight - r.top + 4, left } : { top: r.bottom + 4, left });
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
          {worktree && ws?.mode === "worktree" && (
            <>
              <span className="menu-info" title={ws.originalDir}>
                <IconBranch size={14} />
                <bdi dir="ltr" className="mono">
                  {ws.branch}
                </bdi>
                <span className="muted">←</span>
                <bdi dir="ltr" className="mono muted">
                  {ws.baseBranch ?? "HEAD منفصل"}
                </bdi>
              </span>
              <button
                ref={itemRef}
                type="button"
                role="menuitem"
                className="menu-row"
                disabled={!!mergeBlock}
                title={mergeBlock ?? "commit في النسخة ثم دمج في الفرع الأصلي"}
                onClick={() => {
                  close();
                  props.onMerge();
                }}
              >
                <IconMerge size={16} />
                حفظ ودمج
              </button>
              <button
                type="button"
                role="menuitem"
                className="menu-row"
                onClick={() => {
                  close();
                  props.onToggleChanges();
                }}
              >
                <IconPanel size={16} />
                {props.changesShown ? "إخفاء لوحة التغييرات" : "لوحة التغييرات"}
              </button>
            </>
          )}
          {modes && (
            <div role="group" aria-label="وضع الموافقات" className="menu-group">
              <span className="popover-title">وضع الموافقات</span>
              <ModeOptions
                current={sessionMode(s)}
                disabled={!props.connected}
                onPick={(m) => {
                  close();
                  props.onSetMode?.(m);
                }}
              />
            </div>
          )}
          <button
            ref={worktree ? undefined : itemRef}
            type="button"
            role="menuitem"
            className="menu-row danger"
            disabled={busy}
            title={busy ? "فيه عملية شغّالة على الجلسة" : undefined}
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

type Pending = "search" | "projects" | "chats" | null;
type Section = "projects" | "chats";

type RowActions = {
  showChanges: boolean;
  connected: boolean;
  onSelect: (id: string) => void;
  onDelete: (s: SessionInfo) => void;
  onMerge: (s: SessionInfo) => void;
  onToggleChanges: (s: SessionInfo) => void;
  onSetMode?: (s: SessionInfo, mode: ApprovalMode) => void;
};

/** صف جلسة: سطر واحد: أيقونة المحرّك (لونها = الحالة) ثم العنوان. نص الحالة في title وaria-label فقط */
function SessionRow(props: { s: SessionInfo; active: boolean; lost: boolean; title: string; acts: RowActions; now: number }) {
  const { s, acts } = props;
  const st = sessionStatus(s, props.lost);
  // شارة المؤقّت: بس والدور شغّال (الوقت من القائمة كلها: ساعة وحدة لكل الصفوف)
  const timer = !props.lost && s.turnStartedAt !== undefined && isBusy(s.status) ? formatElapsed(elapsedSince(s.turnStartedAt, props.now)) : null;
  const label = `${props.title} · ${engineName(s.engine)} · ${st.label}`;
  return (
    <li className={`sb-session ${props.active ? "active" : ""}`} data-session={s.id}>
      <button type="button" className="sb-session-main" aria-current={props.active ? "true" : undefined} aria-label={label} onClick={() => acts.onSelect(s.id)} title={props.title}>
        <span className="sb-s-ico" aria-hidden="true">
          <EngineIcon engine={s.engine} size={16} dot={st.kind === "idle" ? null : st.kind} />
        </span>
        <span className="sb-s-title">{props.title}</span>
        {timer && (
          <span className="sb-timer mono" dir="ltr" title="مدة الدور الشغّال">
            {timer}
          </span>
        )}
      </button>
      <SessionMenu
        s={s}
        title={props.title}
        lost={props.lost}
        connected={acts.connected}
        changesShown={props.active && acts.showChanges}
        onDelete={() => acts.onDelete(s)}
        onMerge={() => acts.onMerge(s)}
        onToggleChanges={() => acts.onToggleChanges(s)}
        {...(acts.onSetMode ? { onSetMode: (m: ApprovalMode) => acts.onSetMode!(s, m) } : {})}
      />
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
  /** «حفظ ودمج» من قائمة الجلسة */
  onMergeSession: (s: SessionInfo) => void;
  /** إظهار/إخفاء لوحة التغييرات لجلسة */
  onToggleChanges: (s: SessionInfo) => void;
  /** وضع الموافقات من قائمة ⋯ للجلسة */
  onSetApprovalMode?: (s: SessionInfo, mode: ApprovalMode) => void;
  /** لوحة التغييرات ظاهرة للجلسة المفتوحة */
  showChanges: boolean;
  onOpenSettings: () => void;
  /** صفحة الاستهلاك */
  onOpenUsage?: () => void;
}) {
  const [collapsed, setCollapsedState] = useState(() => lsGet(COLLAPSED_KEY) === "1");
  const [query, setQuery] = useState("");
  const [width, setWidthState] = useState(() => parseSidebarWidth(lsGet(SIDEBAR_WIDTH_KEY)));
  const [dragging, setDragging] = useState(false);
  const asideRef = useRef<HTMLElement>(null);
  const setWidth = (w: number, save = true) => {
    const v = clampSidebarWidth(w);
    setWidthState(v);
    if (save) lsSet(SIDEBAR_WIDTH_KEY, String(v));
  };
  const isRtl = () => (asideRef.current ? getComputedStyle(asideRef.current).direction === "rtl" : true);
  // أثناء السحب: لا تحديد نص، ومؤشر الفاصل، والمحادثة لا تستقبل مؤشراً (class على الجذر)
  useEffect(() => {
    document.documentElement.classList.toggle("sb-resizing", dragging);
    return () => document.documentElement.classList.remove("sb-resizing");
  }, [dragging]);
  const dragRef = useRef<{ anchor: number; rtl: boolean; w: number } | null>(null);
  const onHandleDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !asideRef.current) return;
    const r = asideRef.current.getBoundingClientRect();
    const rtl = isRtl();
    dragRef.current = { anchor: rtl ? r.right : r.left, rtl, w: width };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    e.preventDefault();
  };
  const onHandleMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    d.w = widthFromPointer(e.clientX, d.anchor, d.rtl);
    setWidth(d.w, false);
  };
  const endDrag = () => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    setDragging(false);
    setWidth(d.w);
  };
  const onHandleKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const next = widthFromKey(width, e.key, isRtl());
    if (next === null) return;
    e.preventDefault();
    setWidth(next);
  };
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
  const pending = useRef<Pending>(null);

  // الأوقات النسبية تتحدث كل دقيقة
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const setCollapsed = (v: boolean) => {
    setCollapsedState(v);
    lsSet(COLLAPSED_KEY, v ? "1" : "0");
    setAboutOpen(false);
  };
  const sectionOpen = (k: Section) => sections[k] ?? true;
  const setSection = (k: Section, v: boolean) => {
    const next = { ...sections, [k]: v };
    setSectionsState(next);
    lsSet(SECTIONS_KEY, JSON.stringify(next));
  };
  const revealSection = (k: Section) => {
    setSection(k, true);
    requestAnimationFrame(() => document.getElementById(`sb-sec-${k}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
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
    else revealSection(what);
  }, [collapsed]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const closeAbout = () => setAboutOpen(false);
  useDismiss(aboutRef, aboutOpen, closeAbout);

  const [hiddenProjects, setHiddenProjects] = useState<Record<string, string[]>>(() => {
    try {
      const value: unknown = JSON.parse(lsGet("kecode.hiddenProjects") ?? "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, string[]> : {};
    } catch {
      return {};
    }
  });
  const projects = useMemo(() => visibleProjects(props.sessions, hiddenProjects), [props.sessions, hiddenProjects]);
  const removeProject = (project: Project) => {
    if (!window.confirm(`إزالة «${project.name}» من القائمة؟ تبقى ملفات المشروع وجلساته محفوظة.`)) return;
    const next = { ...hiddenProjects, [project.key]: project.sessions.map((session) => session.id) };
    setHiddenProjects(next);
    lsSet("kecode.hiddenProjects", JSON.stringify(next));
  };
  const shown = useMemo(() => filterProjects(projects, query, props.titleOf), [projects, query, props.titleOf]);
  const chats = useMemo(() => quickChats(props.sessions, query, props.titleOf), [props.sessions, query, props.titleOf]);
  const chatGroups = useMemo(() => bucketByDay(chats, now), [chats, now]);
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
    if (!props.activeId || collapsed) return;
    const id = props.activeId;
    requestAnimationFrame(() => {
      const el = treeRef.current?.querySelector(`[data-session="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ block: "nearest" });
    });
  }, [props.activeId, collapsed]);

  // ساعة وحدة للقائمة كلها، وتشتغل بس لو فيه دور شغّال
  const anyRunning = props.sessions.some((s) => s.turnStartedAt !== undefined && isBusy(s.status));
  const tick = useNow(1000, anyRunning);
  const acts: RowActions = { showChanges: props.showChanges, connected: props.connected, onSelect: props.onSelect, onDelete: props.onDeleteSession, onMerge: props.onMergeSession, onToggleChanges: props.onToggleChanges, onSetMode: props.onSetApprovalMode };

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
        <button type="button" className="icon-btn" aria-label="بحث" title="بحث (Ctrl+K)" onClick={() => expandAnd("search")}>
          <IconSearch size={20} />
        </button>
        <span className="rail-sep" aria-hidden="true" />
        <NewProjectMenu connected={props.connected} size={20} onPickFolder={props.onPickFolder} onClone={props.onClone} />
        <button type="button" className="icon-btn" aria-label="محادثة سريعة" title="محادثة سريعة (بلا مشروع)" disabled={!props.connected} onClick={props.onQuickChat}>
          <IconChat size={20} />
        </button>
        <span className="rail-sep" aria-hidden="true" />
        <button type="button" className="icon-btn" aria-label="المشاريع" title="المشاريع" onClick={() => expandAnd("projects")}>
          <IconFolder size={20} />
        </button>
        {props.onOpenUsage && (
          <button type="button" className="icon-btn" aria-label="الاستهلاك" title="الاستهلاك وحدود الخطة" disabled={!props.connected} onClick={props.onOpenUsage}>
            <IconGauge size={20} />
          </button>
        )}
        <div className="grow" />
        <div className="rail-about" ref={aboutRef}>
          <button type="button" className="icon-btn" aria-label="حول Kecode" aria-expanded={aboutOpen} onClick={() => setAboutOpen((v) => !v)}>
            <IconInfo size={20} />
          </button>
          {about}
        </div>
        <button type="button" className="icon-btn" aria-label="الإعدادات" onClick={props.onOpenSettings}>
          <IconSettings size={20} />
        </button>
      </aside>
    );
  }

  const nothing = projects.length === 0 && totalChats === 0;
  const noMatch = searching && shown.length === 0 && chats.length === 0;

  return (
    <aside ref={asideRef} aria-label="القائمة الجانبية" className={`sidebar ${dragging ? "dragging" : ""}`} style={{ "--sb-w": `${width}px` } as React.CSSProperties}>
      <div
        className="sb-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="تغيير عرض القائمة الجانبية"
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        tabIndex={0}
        title="اسحب لتغيير العرض · نقرتان للرجوع للافتراضي"
        onPointerDown={onHandleDown}
        onPointerMove={onHandleMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={() => setWidth(SIDEBAR_DEFAULT)}
        onKeyDown={onHandleKey}
      />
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

      {/* 2 · البدء والبحث */}
      <div className="sb-actions">
        <div className="sb-top">
          <label className="sb-search">
            <IconSearch size={16} />
            <span className="sr-only">بحث في المشاريع والمحادثات</span>
            <input ref={searchRef} type="search" placeholder="بحث" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && query && (e.stopPropagation(), setQuery(""))} aria-keyshortcuts="Control+K" />
            {!query && (
              <kbd className="sb-kbd" dir="ltr">
                Ctrl K
              </kbd>
            )}
          </label>
          <div className="sb-top-btns">
            <NewProjectMenu connected={props.connected} size={16} small onPickFolder={props.onPickFolder} onClone={props.onClone} />
            <button type="button" className="icon-btn small" aria-label="محادثة سريعة جديدة" title="محادثة سريعة (بلا مشروع)" disabled={!props.connected} onClick={props.onQuickChat}>
              <IconChat size={16} />
            </button>
            {props.onOpenUsage && (
              <button type="button" className="icon-btn small" aria-label="الاستهلاك" title="الاستهلاك وحدود الخطة" disabled={!props.connected} onClick={props.onOpenUsage}>
                <IconGauge size={16} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 3 · المشاريع والمحادثات السريعة (منطقة التمرير الوحيدة) */}
      <nav aria-label="المشاريع والمحادثات" className={`sb-tree ${scrolled ? "scrolled" : ""}`} ref={treeRef} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 2)}>
        {nothing && (
          <div className="sb-empty-card">
            <span className="muted">ما فيه مشاريع بعد.</span>
            <button type="button" className="btn small" disabled={!props.connected} onClick={props.onPickFolder}>
              <IconFolderPlus size={16} />
              فتح مجلد
            </button>
          </div>
        )}
        {noMatch && (
          <div className="sb-empty-card">
            <span className="muted">
              ما فيه نتائج لـ «<bdi>{query.trim()}</bdi>».
            </span>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              مسح البحث
            </button>
          </div>
        )}

        {/* المشاريع */}
        {projects.length > 0 && (!searching || shown.length > 0) && (
          <section className="sb-sec projects" aria-label="المشاريع" id="sb-sec-projects">
            <SectionHead id="sb-sec-projects-list" label="المشاريع" count={searching ? shown.length : projects.length} open={projectsShown} onToggle={() => setSection("projects", !sectionOpen("projects"))} />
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
                          <bdi dir="ltr" className="sb-pname">
                            {p.name}
                          </bdi>
                          {pulse && <i className={`sb-pulse ${pulse}`} title={pulse === "wait" ? "فيه جلسة تنتظرك" : "فيه جلسة تعمل"} aria-label={pulse === "wait" ? "فيه جلسة تنتظرك" : "فيه جلسة تعمل"} />}
                          <span className="sb-count mono" dir="ltr">
                            {p.sessions.length}
                          </span>
                        </button>
                        <button type="button" className="icon-btn small sb-p-add" aria-label={`جلسة جديدة في ${p.name}`} title="جلسة جديدة في المشروع" disabled={!props.connected} onClick={() => props.onNewSession(p.dir)}>
                          <IconPlus size={16} />
                        </button>
                        <button type="button" className="icon-btn small sb-p-add" aria-label={`إزالة مشروع ${p.name} من القائمة`} title="إزالة المشروع من القائمة" onClick={() => removeProject(projects.find((project) => project.key === p.key) ?? p)}>
                          <IconTrash size={16} />
                        </button>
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
                              acts={acts}
                              now={tick}
                            />
                          ))}
                          {!all && p.sessions.length > PROJECT_PREVIEW && (
                            <li>
                              <button type="button" className="sb-more" onClick={() => setShowAll((v) => ({ ...v, [p.key]: true }))}>
                                عرض الكل ({p.sessions.length - PROJECT_PREVIEW} أخرى)
                              </button>
                            </li>
                          )}
                          {!searching && showAll[p.key] && p.sessions.length > PROJECT_PREVIEW && (
                            <li>
                              <button type="button" className="sb-more" onClick={() => setShowAll((v) => ({ ...v, [p.key]: false }))}>
                                عرض أقل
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
          <section className="sb-sec chats" aria-label="محادثات سريعة" id="sb-sec-chats">
            <SectionHead id="sb-sec-chats-list" label="محادثات سريعة" count={searching ? chats.length : totalChats} open={chatsShown} onToggle={() => setSection("chats", !sectionOpen("chats"))} />
            {chatsShown && (
              <div id="sb-sec-chats-list" className="sb-sec-body">
                {chatGroups.map((g) => (
                  <div key={g.bucket} className="sb-day">
                    <span className="sb-day-label">{BUCKET_LABEL[g.bucket]}</span>
                    <ul className="sb-sessions flat">
                      {g.items.map((s) => (
                        <SessionRow
                          key={s.id}
                          s={s}
                          active={s.id === props.activeId}
                          lost={!!props.lost[s.id]}
                          title={props.titleOf(s)}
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

      {/* 4 · الأسفل: حول ثم الإعدادات */}
      <div className="sb-foot" ref={aboutRef}>
        {about}
        <button type="button" className="icon-btn" aria-label="حول Kecode" title="حول Kecode" aria-expanded={aboutOpen} onClick={() => setAboutOpen((v) => !v)}>
          <IconInfo size={20} />
        </button>
        <button type="button" className="icon-btn" aria-label="الإعدادات" title="الإعدادات" onClick={props.onOpenSettings}>
          <IconSettings size={20} />
        </button>
      </div>
    </aside>
  );
}
