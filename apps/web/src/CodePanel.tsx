import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { SessionInfo } from "@seework/shared";
import { addManual, agentFiles, clampWidth, CODE_WIDTH, CODE_WIDTH_KEY, loadWidth, manualPrompt, toAgentPath, toRootPath, untold, type ManualEdits } from "./codePanelModel";
import { EditorPane } from "./EditorPane";
import { Explorer } from "./Explorer";
import { baseName } from "./editorModel";
import { IconClose, IconCode, IconColumns, IconFocus, IconFocusExit, IconPencil, IconSidebarCollapse, IconSidebarExpand } from "./icons";
import { inTerminal } from "./keys";
import { activeWorktree, isBusy, lsGet, lsSet } from "./sessionUi";
import type { FeedItem } from "./useServer";
import type { WsRef } from "./workspaceModel";
import "./editor.css";
import "./kecode.css";

const PANEL_ID = "kc-code";

/** يفتح ملفاً من بطاقة تعديل في لوحة الكود (المسار كما في المحادثة)؛ null = ما فيه لوحة هنا */
export const OpenFileContext = createContext<((path: string) => void) | null>(null);

/** زر «الكود» داخل شريط مربع الكتابة؛ null = ما فيه لوحة هنا (فالزر ما يظهر) */
export const CodeToggleContext = createContext<{ open: boolean; onToggle: () => void; ref: RefObject<HTMLButtonElement>; focus: boolean; onFocus: () => void; title: string; branch?: string } | null>(null);

/** اسم الجلسة وفرعها جنب زر الإرسال (بدل رأس الجلسة) */
export function SessionWhere() {
  const c = useContext(CodeToggleContext);
  if (!c) return null;
  return (
    <span className="kc-where" title={c.branch ? `${c.title} · ${c.branch}` : c.title}>
      <span dir="auto">{c.title}</span>
      {c.branch && (
        <bdi dir="ltr" className="mono">
          {c.branch}
        </bdi>
      )}
    </span>
  );
}

export function CodeToggleButton() {
  const c = useContext(CodeToggleContext);
  if (!c) return null;
  return (
    <>
      <button ref={c.ref} type="button" className={`tool-btn kc-tool${c.open ? " on" : ""}`} aria-pressed={c.open} aria-controls={PANEL_ID} aria-keyshortcuts="Control+E" title="الكود · Ctrl+E" onClick={c.onToggle}>
        <IconCode size={15} />
        <span>الكود</span>
      </button>
      <button type="button" className={`tool-btn icon-only kc-tool${c.focus ? " on" : ""}`} aria-pressed={c.focus} aria-label="وضع التركيز" aria-keyshortcuts="Control+Shift+F" title="وضع التركيز: إخفاء شريط التطبيق · Ctrl+Shift+F" onClick={c.onFocus}>
        {c.focus ? <IconFocusExit size={15} /> : <IconFocus size={15} />}
      </button>
    </>
  );
}

/** حالة لوحة الكود: مفتوحة، وطلب فتح ملف من المحادثة، وتعديلات المستخدم لكل جلسة */
export function useCodePanel() {
  const [open, setOpen] = useState(false);
  const [req, setReq] = useState<{ sessionId: string; path: string; n: number } | null>(null);
  const [manual, setManual] = useState<Record<string, ManualEdits>>({});
  return {
    open,
    setOpen,
    req,
    openFile: (s: SessionInfo, path: string) => {
      const p = toRootPath(s, path);
      if (p) setReq((r) => ({ sessionId: s.id, path: p, n: (r?.n ?? 0) + 1 }));
      setOpen(true);
    },
    manual,
    saved: (id: string, file: string) => setManual((m) => ({ ...m, [id]: addManual(m[id], file) })),
    told: (id: string) => setManual((m) => (m[id] ? { ...m, [id]: { ...m[id], told: m[id].files } } : m)),
    sent: (id: string) => setManual(({ [id]: _gone, ...rest }) => rest),
  };
}
export type CodePanelState = ReturnType<typeof useCodePanel>;

/** شريط فوق مربع الكتابة بعد ما يحفظ المستخدم ملفاً: «أخبر الوكيل» يجهّز الرسالة (ما تُرسل) */
export function ManualEditHint(props: { session: SessionInfo; edits: ManualEdits | undefined; onTell: (text: string) => void }) {
  const files = untold(props.edits);
  if (!files.length) return null;
  return (
    <div className="kc-hint" role="status">
      <IconPencil size={13} />
      <span className="kc-hint-text">
        عدّلت{" "}
        {files.map((f, i) => (
          <span key={f} title={f}>
            {i > 0 && "، "}
            <bdi dir="ltr" className="mono">
              {baseName(f)}
            </bdi>
          </span>
        ))}{" "}
        بنفسك
      </span>
      <button type="button" className="kc-hint-tell" onClick={() => props.onTell(manualPrompt(files.map((f) => toAgentPath(props.session, f))))}>
        أخبر الوكيل
      </button>
    </div>
  );
}

/** رأس الجلسة في Kecode: العنوان والفرع وزر «الكود» */
export function KecodeHead(props: { title: string; branch?: string }) {
  return (
    <header className="kc-head">
      <h1 className="kc-title" dir="auto" title={props.title}>
        {props.title}
      </h1>
      {props.branch && (
        <bdi dir="ltr" className="kc-branch mono">
          {props.branch}
        </bdi>
      )}
    </header>
  );
}

/** نافذة أو قائمة مفتوحة: Escape لها هي، مو للوحة */
const overlayOpen = () => !!document.querySelector("[role='dialog'], [role='menu'], [role='listbox']");

/** Ctrl+E يبدّل اللوحة (بالمفتاح الفعلي)، وEscape يقفلها لو التركيز برا المحرر والحقول */
export function useCodeKeys(enabled: boolean, open: boolean, onOpen: (v: boolean) => void) {
  const set = useRef(onOpen);
  set.current = onOpen;
  useEffect(() => {
    if (!enabled) return;
    // التقاط: القرار قبل ما تقفل أي قائمة نفسها بنفس الضغطة
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (inTerminal(t) || e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyE") {
        if (document.querySelector("[aria-modal='true']")) return;
        e.preventDefault();
        e.stopPropagation();
        set.current(!open);
      } else if (open && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyS" && !t?.closest?.(".ed-pane")) {
        // التركيز برا المحرر (الشجرة أو المحادثة): نفس زر الحفظ، بدل نافذة حفظ المتصفح
        e.preventDefault();
        document.querySelector<HTMLButtonElement>(`#${PANEL_ID} .kc-save`)?.click();
      } else if (e.key === "Escape" && open && !t?.closest?.(".ed-cm, input, select") && !overlayOpen()) set.current(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, open]);
}

/** فاصل العرض: سحب بالمؤشر أو أسهم. اللوحة عند نهاية السطر (يسار في RTL) فتكبر لما يبتعد الفاصل عن حافتها */
function WidthSplitter(props: { value: number; body: RefObject<HTMLElement>; onChange: (v: number) => void; onDone: (v: number) => void }) {
  const isRtl = (el: Element) => getComputedStyle(el).direction === "rtl";
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !props.body.current) return;
    e.preventDefault();
    const el = e.currentTarget;
    const box = props.body.current.getBoundingClientRect();
    const rtl = isRtl(props.body.current);
    let last = props.value;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      last = clampWidth(((rtl ? ev.clientX - box.left : box.right - ev.clientX) / box.width) * 100);
      props.onChange(last);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.classList.remove("ed-resizing");
      props.onDone(last);
    };
    document.body.classList.add("ed-resizing");
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const grow = (e.key === "ArrowRight") === isRtl(props.body.current ?? e.currentTarget);
    const v = clampWidth(props.value + (grow ? CODE_WIDTH.step : -CODE_WIDTH.step));
    props.onChange(v);
    props.onDone(v);
  };
  return (
    <div
      className="ed-split kc-split"
      role="separator"
      aria-orientation="vertical"
      aria-label="تغيير عرض لوحة الكود"
      aria-controls={PANEL_ID}
      aria-valuenow={Math.round(props.value)}
      aria-valuemin={CODE_WIDTH.min}
      aria-valuemax={CODE_WIDTH.max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}

const NO_FEED: FeedItem[] = [];

/**
 * لوحة الكود جنب المحادثة: شجرة ملفات نسخة الجلسة والمحرر (نفس مكوّنات «المحرر»).
 * تبقى مركّبة بعد أول فتح حتى لو انقفلت أو تغيّرت الجلسة، فالتعديلات غير المحفوظة ما تضيع.
 */
export function CodePanel(props: { state: CodePanelState; session: SessionInfo | undefined; sessions: SessionInfo[]; feed: FeedItem[] | undefined; title: string; body: RefObject<HTMLElement>; onClose: () => void }) {
  const { state, session } = props;
  const open = state.open && !!session;
  const [width, setWidth] = useState(() => loadWidth(lsGet(CODE_WIDTH_KEY)));
  const [mounted, setMounted] = useState(open);
  // شجرة الملفات تنطوي (المحرر ياخذ عرض اللوحة)، والتكبير يخلي الكود ياخذ أغلب العرض
  const [files, setFiles] = useState(() => lsGet("seework.kc.files") !== "0");
  const [max, setMax] = useState(false);
  const toggleFiles = () =>
    setFiles((v) => {
      lsSet("seework.kc.files", v ? "0" : "1");
      return !v;
    });
  useEffect(() => {
    const body = props.body.current;
    body?.classList.toggle("kc-max", max && open);
    return () => body?.classList.remove("kc-max");
  }, [max, open, props.body]);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);

  const sid = session?.id;
  // جلسة مباشرة (دردشة بدون مشروع أو مشروع مو git): اللوحة تعرض مجلد عملها نفسه، والخادم يتحقق إنه مسموح
  const direct = !!session && session.workspace?.mode === "direct";
  const usable = !!session && (activeWorktree(session) || direct);
  const feed = props.feed ?? NO_FEED;
  // نفس قاعدة الخادم: أي جلسة على نفس النسخة (بعد /clear) وكيلها شغّال
  const wt = session?.workspace.worktreePath;
  const mates = wt ? props.sessions.filter((s) => s.workspace.worktreePath === wt) : [];
  const busy = mates.some((s) => isBusy(s.status));
  const agent = useMemo(() => (session ? agentFiles(session, feed, isBusy(session.status)) : null), [sid, session?.cwd, wt, session?.status, feed]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── ملفات نزلت على القرص: نقارن العدّاد بآخر مرة لنفس الجلسة ──
  const [landed, setLanded] = useState<{ n: number; paths: ReadonlySet<string> | null }>({ n: 0, paths: null });
  const prev = useRef<{ sid?: string; map: Map<string, number>; busy: boolean; open: boolean }>({ map: new Map(), busy: false, open: false });
  useEffect(() => {
    const was = prev.current;
    const map = agent?.landed ?? new Map<string, number>();
    prev.current = { sid, map, busy, open };
    if (!sid || !mounted) return;
    // جلسة ثانية، أو انفتحت اللوحة من جديد، أو خلص الوكيل: نراجع كل الملفات المفتوحة
    if (was.sid !== sid || (open && !was.open) || (was.busy && !busy)) return setLanded((l) => ({ n: l.n + 1, paths: null }));
    const changed = new Set([...map].filter(([p, n]) => n > (was.map.get(p) ?? 0)).map(([p]) => p));
    if (changed.size) setLanded((l) => ({ n: l.n + 1, paths: changed }));
  }, [sid, agent, busy, open, mounted]);

  // ── الملف المختار لكل جلسة ──
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [openSeq, setOpenSeq] = useState(0);
  const pick = (id: string, path: string) => {
    setPicked((p) => ({ ...p, [id]: path }));
    setOpenSeq((n) => n + 1);
  };
  const req = state.req;
  useEffect(() => {
    if (req) pick(req.sessionId, req.path);
  }, [req?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const [saves, setSaves] = useState(0);

  const ws: WsRef | null = session && usable ? { ws: session.id, root: { kind: "session", sessionId: session.id }, label: props.title, branch: session.workspace.branch } : null;
  const selected = (sid && picked[sid]) || null;
  const branch = session?.workspace.branch;

  return (
    <>
      {open && <WidthSplitter value={width} body={props.body} onChange={setWidth} onDone={(v) => lsSet(CODE_WIDTH_KEY, String(v))} />}
      <section id={PANEL_ID} className="kc-panel" aria-label="لوحة الكود" hidden={!open} style={{ flexBasis: `${width}%` }}>
        {mounted && (
          <>
            {!usable && (
              <div className="kc-panel-head">
                <strong>الكود</strong>
                <button type="button" className="icon-btn small push" aria-label="إغلاق لوحة الكود" onClick={props.onClose}>
                  <IconClose size={14} />
                </button>
              </div>
            )}
            {session && !usable && <p className="kc-none muted">هذي الجلسة بدون نسخة مستقلة (worktree) شغّالة، فما فيه ملفات تنفتح هنا. المجلد الأصلي ما ينفتح من هذي اللوحة.</p>}
            <div className="kc-panel-body" hidden={!usable}>
              {ws && (
                <aside className="kc-files" aria-label="ملفات نسخة الجلسة" hidden={!files}>
                  <Explorer root={ws.root} readOnly={busy} selected={selected} onOpen={(p) => pick(ws.ws, p)} locked={agent?.locked} refreshKey={landed.n + saves} reveal />
                </aside>
              )}
              <EditorPane
                toolbar={
                  <span className="kc-bar" onDoubleClick={(e) => e.target === e.currentTarget && setMax((v) => !v)}>
                    <span className="kc-panel-ws" title={direct ? "مجلد الجلسة (مباشر)" : branch ? `نسخة الجلسة · ${branch}` : "نسخة الجلسة"}>
                      {direct ? "مباشر" : "نسخة الجلسة"}
                    </span>
                    <button type="button" className="icon-btn small" aria-pressed={files} aria-label={files ? "طي شجرة الملفات" : "إظهار شجرة الملفات"} title={files ? "طي الملفات" : "الملفات"} onClick={toggleFiles}>
                      {files ? <IconSidebarCollapse size={14} /> : <IconSidebarExpand size={14} />}
                    </button>
                    <button type="button" className="icon-btn small" aria-pressed={max} aria-label={max ? "رجوع للعرض العادي" : "تكبير الكود"} title={max ? "عرض عادي" : "تكبير الكود (أو دبل كليك هنا)"} onClick={() => setMax((v) => !v)}>
                      <IconColumns size={14} />
                    </button>
                    <button type="button" className="icon-btn small" aria-label="إغلاق لوحة الكود" title="إغلاق · Esc" onClick={props.onClose}>
                      <IconClose size={14} />
                    </button>
                  </span>
                }
                workspace={ws}
                sessions={props.sessions}
                openPath={selected}
                openSeq={openSeq}
                session={{
                  locked: agent?.locked ?? NONE,
                  edits: agent?.edits ?? NO_EDITS,
                  landed,
                  readOnly: mates.some((s) => !!s.workspaceOp),
                  onSaved: (file) => {
                    setSaves((n) => n + 1);
                    if (sid) state.saved(sid, file);
                  },
                }}
              />
            </div>
          </>
        )}
      </section>
    </>
  );
}

const NONE: ReadonlySet<string> = new Set();
const NO_EDITS: ReadonlyMap<string, never[]> = new Map();
