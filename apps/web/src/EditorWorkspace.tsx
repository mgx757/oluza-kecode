import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { FsRoot, ProjectEntry, SessionInfo } from "@kecode/shared";
import { EditorPane } from "./EditorPane";
import { Explorer } from "./Explorer";
import { IconChevron, IconClose, IconTerminal } from "./icons";
import { LAYOUT_KEY, LIMITS, loadSizes, parseRootKey, resizeBottom, resizeInline, rootKey, rootReadOnly, type PanelSizes } from "./editorModel";
import { activeWorktree, lsGet, lsSet } from "./sessionUi";
import { folderName } from "./sidebarModel";
import "./editor.css";

const ROOT_KEY = "kecode.editor.root";
const KEY_STEP = 16;

/** فاصل لتغيير عرض لوحة جانبية (بالسحب أو بالأسهم) */
function Splitter(props: { value: number; side: "start" | "end"; limits: { min: number; max: number }; label: string; onChange: (v: number) => void }) {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const rtl = getComputedStyle(el).direction === "rtl";
    const x0 = e.clientX;
    const start = props.value;
    const move = (ev: PointerEvent) => props.onChange(resizeInline(start, ev.clientX - x0, props.side, rtl, props.limits));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.classList.remove("ed-resizing");
    };
    document.body.classList.add("ed-resizing");
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    props.onChange(resizeInline(props.value, e.key === "ArrowRight" ? KEY_STEP : -KEY_STEP, props.side, rtl, props.limits));
  };
  return (
    <div
      className="ed-split"
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuenow={props.value}
      aria-valuemin={props.limits.min}
      aria-valuemax={props.limits.max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}

/** فاصل اللوحة السفلية (نفس شكل فاصل الطرفية) */
function BottomSplitter(props: { value: number; onChange: (v: number) => void }) {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const start = props.value;
    const move = (ev: PointerEvent) => props.onChange(resizeBottom(start, ev.clientY - y0));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <div
      className="term-resize"
      role="separator"
      aria-orientation="horizontal"
      aria-label="تغيير ارتفاع اللوحة السفلية"
      aria-valuenow={props.value}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        props.onChange(resizeBottom(props.value, e.key === "ArrowUp" ? -KEY_STEP : KEY_STEP));
      }}
    />
  );
}

/** اختيار الجذر: مشروع مسجّل أو نسخة جلسة نشطة */
function RootPicker(props: { value: FsRoot | null; projects: ProjectEntry[]; worktrees: SessionInfo[]; titleOf: (s: SessionInfo) => string; onChange: (r: FsRoot) => void }) {
  return (
    <select
      className="input ed-root"
      aria-label="مساحة العمل"
      value={props.value ? rootKey(props.value) : ""}
      onChange={(e) => {
        const r = parseRootKey(e.target.value);
        if (r) props.onChange(r);
      }}
    >
      {!props.value && <option value="">اختر مشروعاً أو جلسة…</option>}
      {props.projects.length > 0 && (
        <optgroup label="المشاريع">
          {props.projects.map((p) => (
            <option key={p.key} value={rootKey({ kind: "project", path: p.dir })}>
              {p.name || folderName(p.dir)}
            </option>
          ))}
        </optgroup>
      )}
      {props.worktrees.length > 0 && (
        <optgroup label="نسخ الجلسات">
          {props.worktrees.map((s) => (
            <option key={s.id} value={rootKey({ kind: "session", sessionId: s.id })}>
              {props.titleOf(s)} · {s.workspace.branch}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

export interface EditorWorkspaceProps {
  projects: ProjectEntry[];
  sessions: SessionInfo[];
  titleOf: (s: SessionInfo) => string;
  /** الجلسة المفتوحة: لو لها نسخة نشطة تصير الجذر الافتراضي */
  activeSessionId: string | null;
  connected: boolean;
}

/** الجذر المختار: المحفوظ لو لسا موجود، وإلا نسخة الجلسة المفتوحة، وإلا أول مشروع */
function pickRoot(stored: FsRoot | null, p: EditorWorkspaceProps, worktrees: SessionInfo[]): FsRoot | null {
  const valid = (r: FsRoot | null) => !!r && (r.kind === "project" ? p.projects.some((x) => x.dir === r.path) : worktrees.some((s) => s.id === r.sessionId));
  if (valid(stored)) return stored;
  const active = worktrees.find((s) => s.id === p.activeSessionId);
  if (active) return { kind: "session", sessionId: active.id };
  return p.projects[0] ? { kind: "project", path: p.projects[0].dir } : null;
}

/**
 * «المحرر» في مساحة العمل (RTL): المستكشف في بداية السطر، والمحرر في الوسط، ولوحة الوكلاء في النهاية،
 * ولوحة سفلية قابلة للطي. الأحجام تتغيّر بالسحب وتنحفظ.
 */
export function EditorWorkspace(props: EditorWorkspaceProps) {
  const [sizes, setSizes] = useState<PanelSizes>(() => loadSizes(lsGet(LAYOUT_KEY)));
  const worktrees = useMemo(() => props.sessions.filter(activeWorktree), [props.sessions]);
  const [stored, setStored] = useState<FsRoot | null>(() => parseRootKey(lsGet(ROOT_KEY)));
  const root = pickRoot(stored, props, worktrees);
  const readOnly = rootReadOnly(root, props.sessions);
  /** الملف المختار في المستكشف (يرجع فاضي مع كل جذر جديد) */
  const [selected, setSelected] = useState<{ root: string; path: string; n: number } | null>(null);
  const rk = root ? rootKey(root) : "";
  const selectedPath = selected?.root === rk ? selected.path : null;
  /** عدد الملفات غير المحفوظة في المحرر (تأكيد قبل تبديل الجذر) */
  const dirty = useRef(0);

  // الأحجام تنحفظ بعد ما يهدأ السحب
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => lsSet(LAYOUT_KEY, JSON.stringify(sizes)), 250);
    return () => clearTimeout(saveTimer.current);
  }, [sizes]);

  const set = (patch: Partial<PanelSizes>) => setSizes((s) => ({ ...s, ...patch }));
  const chooseRoot = (r: FsRoot) => {
    if (dirty.current && !window.confirm(`فيه ${dirty.current === 1 ? "ملف ما انحفظ" : `${dirty.current} ملفات ما انحفظت`}. تبدّل مساحة العمل وتتخلى عن التعديلات؟`)) return;
    setStored(r);
    lsSet(ROOT_KEY, rootKey(r));
  };

  return (
    <div className="ed-ws" role="tabpanel" id="ws-panel-editor" aria-labelledby="ws-tab-editor">
      <aside className="ed-explorer" style={{ inlineSize: sizes.explorer }} aria-label="المستكشف">
        <div className="ed-panel-head">
          <RootPicker value={root} projects={props.projects} worktrees={worktrees} titleOf={props.titleOf} onChange={chooseRoot} />
        </div>
        {root ? (
          <Explorer root={root} readOnly={readOnly} selected={selectedPath} onOpen={(path) => setSelected((s) => ({ root: rk, path, n: (s?.n ?? 0) + 1 }))} />
        ) : (
          <p className="muted ed-pad">{props.projects.length ? "اختر مشروعاً أو جلسة." : "أضف مشروعاً من صفحة «المشاريع» أولاً."}</p>
        )}
      </aside>
      <Splitter value={sizes.explorer} side="start" limits={LIMITS.explorer} label="تغيير عرض المستكشف" onChange={(explorer) => set({ explorer })} />

      <section className="ed-center" aria-label="المحرر">
        <div className="ed-editor">
          {root ? (
            <EditorPane key={rk} root={root} readOnly={readOnly} openPath={selectedPath} openSeq={selected?.n ?? 0} onDirtyCount={(n) => (dirty.current = n)} />
          ) : (
            <div className="ed-empty muted">ما فيه مساحة عمل مختارة.</div>
          )}
        </div>
        {sizes.bottomOpen && (
          <div className="ed-bottom" style={{ blockSize: sizes.bottom }}>
            <BottomSplitter value={sizes.bottom} onChange={(bottom) => set({ bottom })} />
            <div className="ed-panel-head">
              <IconTerminal size={14} />
              <strong className="small-text">الطرفية</strong>
              <button type="button" className="icon-btn small push" aria-label="إخفاء اللوحة السفلية" onClick={() => set({ bottomOpen: false })}>
                <IconClose size={14} />
              </button>
            </div>
            <p className="muted ed-pad">الطرفية والمخرجات هنا قريباً.</p>
          </div>
        )}
        <div className="ed-status">
          {readOnly && <span className="ed-ro-pill">للقراءة فقط</span>}
          <span className="muted small-text">{props.connected ? "" : "غير متصل بالخادم"}</span>
          <button type="button" className="btn small push" aria-expanded={sizes.bottomOpen} onClick={() => set({ bottomOpen: !sizes.bottomOpen })}>
            <IconTerminal size={13} />
            {sizes.bottomOpen ? "إخفاء اللوحة" : "اللوحة السفلية"}
            <span className={sizes.bottomOpen ? "" : "ed-flip"}>
              <IconChevron size={12} />
            </span>
          </button>
        </div>
      </section>

      <Splitter value={sizes.agents} side="end" limits={LIMITS.agents} label="تغيير عرض لوحة الوكلاء" onChange={(agents) => set({ agents })} />
      <aside className="ed-agents" style={{ inlineSize: sizes.agents }} aria-label="الوكلاء">
        <div className="ed-panel-head">
          <strong className="small-text">الوكلاء</strong>
        </div>
        <p className="muted ed-pad">لوحة الوكلاء قريباً: الجلسات اللي تشتغل على هذي المساحة وطلباتها.</p>
      </aside>
    </div>
  );
}
