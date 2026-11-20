import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { Attachment, ClientCommand, ProjectEntry, SessionInfo } from "@kecode/shared";
import { AgentChatPanel, type AgentContext } from "./AgentChatPanel";
import { BottomPanel } from "./BottomPanel";
import type { FeedItem } from "./useServer";
import { EditorPane } from "./EditorPane";
import { Explorer } from "./Explorer";
import { IconChevron, IconClose, IconTerminal } from "./icons";
import { LAYOUT_KEY, LIMITS, loadSizes, resizeBottom, resizeInline, rootKey, rootReadOnly, type PanelSizes } from "./editorModel";
import type { Route } from "./nav";
import { lsGet, lsSet } from "./sessionUi";
import { folderName, projectKey } from "./sidebarModel";
import { LOCAL, LOCAL_LABEL, MERGE_PREFIX, pickProject, projectSessions, resolveWorkspace, workspaceOptions, wsRefOf, type EmptyReason, type WsOptionGroup } from "./workspaceModel";
import "./editor.css";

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

const EMPTY_TEXT: Record<EmptyReason, string> = {
  "no-selection": "ما اخترت مساحة عمل. اختر المجلد المحلي أو جلسة لها نسخة، أو ابدأ تشغيلاً جديداً.",
  "no-worktree": "هذي الجلسة بدون نسخة مستقلة (worktree): ما فيه مجلد تنفتح منه الملفات. اختر جلسة ثانية أو ابدأ تشغيلاً جديداً.",
  "no-session": "هذي الجلسة ما عادت موجودة. اختر جلسة ثانية أو ابدأ تشغيلاً جديداً.",
};

/** مساحة فارغة: ما فيه جلسة مختارة أو جلستها بدون نسخة */
function EmptyWorkspace(props: { reason: EmptyReason; canStart: boolean; onStart: () => void; onPick: () => void }) {
  return (
    <div className="ed-empty-ws" role="status">
      <h2>{props.reason === "no-selection" ? "اختر مساحة عمل" : "ما فيه نسخة للفتح"}</h2>
      <p className="muted">{EMPTY_TEXT[props.reason]}</p>
      <div className="ed-empty-actions">
        <button type="button" className="btn primary small" disabled={!props.canStart} onClick={props.onStart}>
          ابدأ تشغيل
        </button>
        <button type="button" className="btn small" onClick={props.onPick}>
          اختر جلسة
        </button>
      </div>
    </div>
  );
}

/** الشريط العلوي: المشروع + فرعه الحالي، مساحة العمل (المحلي أو جلسة، مجمّعة بالمحرّك)، «تشغيل جديد» */
function WorkspaceBar(props: { projects: ProjectEntry[]; project: ProjectEntry | undefined; groups: WsOptionGroup[]; ws: string | undefined; wsRef: React.RefObject<HTMLSelectElement>; onProject: (key: string) => void; onWs: (ws: string) => void; onStart: () => void; onReview?: () => void }) {
  const branch = props.project?.git?.branch;
  const known = props.ws === LOCAL || props.groups.some((g) => g.items.some((i) => i.value === props.ws));
  return (
    <div className="ed-bar">
      <select className="input ed-bar-project" aria-label="المشروع" value={props.project ? projectKey(props.project.dir) : ""} disabled={!props.projects.length} onChange={(e) => props.onProject(e.target.value)}>
        {!props.project && <option value="">لا مشاريع</option>}
        {props.projects.map((p) => (
          <option key={p.key} value={projectKey(p.dir)}>
            {p.name || folderName(p.dir)}
          </option>
        ))}
      </select>
      {branch && (
        <span className="ed-chip" title="الفرع الحالي للمشروع">
          <bdi dir="ltr">{branch}</bdi>
        </span>
      )}
      <select ref={props.wsRef} className="input ed-root" aria-label="مساحة العمل" disabled={!props.project} value={props.ws ?? ""} onChange={(e) => e.target.value && props.onWs(e.target.value)}>
        {!props.ws && <option value="">اختر مساحة عمل…</option>}
        {props.ws && !known && <option value={props.ws}>{props.ws.startsWith(MERGE_PREFIX) ? "دمج معلّق (حل التعارضات)" : "جلسة بدون نسخة"}</option>}
        <option value={LOCAL}>{LOCAL_LABEL}</option>
        {props.groups.map((g) => (
          <optgroup key={g.engine} label={g.label}>
            {g.items.map((i) => (
              <option key={i.value} value={i.value}>
                {i.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <button type="button" className="btn small push" disabled={!props.onReview} title={props.onReview ? "تغييرات هذي الجلسة في صفحة المراجعة" : "اختر جلسة لها نسخة"} onClick={props.onReview}>
        مراجعة التغييرات
      </button>
      <button type="button" className="btn small" disabled={!props.project} onClick={props.onStart}>
        تشغيل جديد
      </button>
    </div>
  );
}

export interface EditorWorkspaceProps {
  projects: ProjectEntry[];
  sessions: SessionInfo[];
  titleOf: (s: SessionInfo) => string;
  /** الجلسة المفتوحة: لو لها نسخة نشطة تصير الجذر الافتراضي */
  activeSessionId: string | null;
  connected: boolean;
  /** المشروع والمساحة المختارة من الرابط */
  route: Route;
  onNavigate: (r: Route) => void;
  /** «تشغيل جديد» / «ابدأ تشغيل»: جلسة جديدة في مجلد المشروع */
  onStartNew: (dir: string) => void;
  feeds: Record<string, FeedItem[]>;
  loaded: Record<string, true>;
  lost: Record<string, true>;
  loadHistory: (id: string) => void;
  send: (cmd: ClientCommand) => boolean;
  sendPrompt: (sessionId: string, text: string, attachments: Attachment[]) => Promise<void>;
  /** «فتح في الجلسات»: يفتح الجلسة في صفحة الجلسات */
  onOpenSession: (id: string) => void;
  /** «+ جلسة جديدة» في لوحة الوكلاء: تبدأ في المشروع وتُختار أول ما تظهر */
  onNewAgentSession: (project: ProjectEntry) => void;
  newAgentSession: { id: string; n: number } | null;
  /** محادثة الجلسة (نفس مكوّنات المحادثات) بوضع مضغوط */
  renderChat: (session: SessionInfo, mode: "workspace", extra: { compact?: boolean; composerTop?: React.ReactNode; wrapPrompt?: (t: string) => string }) => React.ReactNode;
}

/** شريط رفيع للوحة مطوية: زر الفتح واسم اللوحة عمودياً */
function CollapsedRail(props: { label: string; onOpen: () => void; className?: string }) {
  return (
    <button type="button" className={`ed-rail ${props.className ?? ""}`} aria-label={`فتح ${props.label}`} aria-expanded="false" title={props.label} onClick={props.onOpen}>
      <IconChevron size={13} />
      <span className="ed-rail-label">{props.label}</span>
    </button>
  );
}

function ColHead(props: { title: string; onCollapse: () => void }) {
  return (
    <div className="ed-col-head">
      <strong className="small-text">{props.title}</strong>
      <button type="button" className="icon-btn small push" aria-label={`طي ${props.title}`} aria-expanded="true" onClick={props.onCollapse}>
        <IconChevron size={13} />
      </button>
    </div>
  );
}

/**
 * «المحرر» في مساحة العمل (RTL، من اليمين لليسار): الملفات · المحرر · مهام الوكلاء، ولوحة سفلية قابلة للطي (مطوية افتراضياً).
 * الأحجام تتغيّر بالسحب وتنحفظ؛ المستكشف ولوحة الوكلاء ينطويان لشريط رفيع، والمحرر أقل عرض له 420px.
 */
export function EditorWorkspace(props: EditorWorkspaceProps) {
  const [sizes, setSizes] = useState<PanelSizes>(() => loadSizes(lsGet(LAYOUT_KEY)));
  const activeSession = props.sessions.find((s) => s.id === props.activeSessionId);
  const project = pickProject(props.projects, props.route.project, activeSession);
  const resolved = resolveWorkspace(project, props.route.ws, props.sessions, props.titleOf);
  const groups = useMemo(() => workspaceOptions(project, props.sessions, props.titleOf), [project, props.sessions, props.titleOf]);
  const root = resolved.kind === "empty" ? null : resolved.root;
  const readOnly = rootReadOnly(root, props.sessions);
  const wsSelect = useRef<HTMLSelectElement>(null);
  /** الملف المختار في المستكشف (يرجع فاضي مع كل جذر جديد) */
  const [selected, setSelected] = useState<{ root: string; path: string; n: number } | null>(null);
  const rk = root ? rootKey(root) : "";
  const selectedPath = selected?.root === rk ? selected.path : null;
  /** سياق الوكيل: الملف المفتوح وتحديده */
  const [ctx, setCtx] = useState<AgentContext | null>(null);

  // ملف من الرابط (مثل ملف متعارض من المراجعة): ينفتح أول ما يجهز الجذر
  useEffect(() => {
    if (rk && props.route.file) setSelected((s) => ({ root: rk, path: props.route.file!, n: (s?.n ?? 0) + 1 }));
  }, [rk, props.route.file]);

  // الأحجام تنحفظ بعد ما يهدأ السحب
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => lsSet(LAYOUT_KEY, JSON.stringify(sizes)), 250);
    return () => clearTimeout(saveTimer.current);
  }, [sizes]);

  const set = (patch: Partial<PanelSizes>) => setSizes((s) => ({ ...s, ...patch }));
  const projectKeyNow = project ? projectKey(project.dir) : undefined;
  const chooseWs = (ws: string) => {
    if (projectKeyNow) props.onNavigate({ page: "workspace", tab: "editor", project: projectKeyNow, ws });
  };
  const chooseProject = (key: string) => {
    props.onNavigate({ page: "workspace", tab: "editor", project: key, ws: LOCAL });
  };
  const startNew = () => project && props.onStartNew(project.dir);
  const projSessions = project ? projectSessions(project, props.sessions) : [];

  return (
    <div className="ed-outer" role="tabpanel" id="ws-panel-editor" aria-labelledby="ws-tab-editor">
    <WorkspaceBar projects={props.projects} project={project} groups={groups} ws={props.route.ws} wsRef={wsSelect} onProject={chooseProject} onWs={chooseWs} onStart={startNew} onReview={resolved.kind === "session" || resolved.kind === "merge" ? () => props.onNavigate({ page: "review", session: resolved.session.id }) : undefined} />
    <div className="ed-ws">
      {sizes.explorerOpen ? (
        <>
          <aside className="ed-explorer" style={{ inlineSize: sizes.explorer }} aria-label="الملفات">
            <ColHead title="الملفات" onCollapse={() => set({ explorerOpen: false })} />
            {root ? (
              <Explorer root={root} readOnly={readOnly} selected={selectedPath} onOpen={(path) => setSelected((s) => ({ root: rk, path, n: (s?.n ?? 0) + 1 }))} />
            ) : (
              <p className="muted ed-pad">{props.projects.length ? "اختر مساحة عمل." : "أضف مشروعاً من صفحة «المشاريع» أولاً."}</p>
            )}
          </aside>
          <Splitter value={sizes.explorer} side="start" limits={LIMITS.explorer} label="تغيير عرض الملفات" onChange={(explorer) => set({ explorer })} />
        </>
      ) : (
        <CollapsedRail label="الملفات" onOpen={() => set({ explorerOpen: true })} />
      )}

      <section className="ed-center" aria-label="المحرر">
        <div className="ed-editor">
          {/* يبقى مركّباً حتى مع مساحة فارغة: تبويباته (وتعديلاته غير المحفوظة) تظل لمساحاتها */}
          <div className="ed-editor-pane" hidden={!root}>
            <EditorPane workspace={wsRefOf(resolved)} sessions={props.sessions} openPath={selectedPath} openSeq={selected?.n ?? 0} onContext={setCtx} />
          </div>
          {!root && <EmptyWorkspace reason={resolved.kind === "empty" ? resolved.reason : "no-selection"} canStart={!!project} onStart={startNew} onPick={() => wsSelect.current?.focus()} />}
        </div>
        {sizes.bottomOpen && (
          <div className="ed-bottom" style={{ blockSize: sizes.bottom }}>
            <BottomSplitter value={sizes.bottom} onChange={(bottom) => set({ bottom })} />
            <div className="ed-panel-head">
              <IconTerminal size={14} />
              <strong className="small-text">السجل والنتائج</strong>
              <button type="button" className="icon-btn small push" aria-label="إخفاء اللوحة السفلية" onClick={() => set({ bottomOpen: false })}>
                <IconClose size={14} />
              </button>
            </div>
            <BottomPanel sessions={projSessions} feeds={props.feeds} titleOf={props.titleOf} preferred={resolved.kind === "session" ? resolved.ws : undefined} />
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

      {sizes.agentsOpen ? (
        <>
          <Splitter value={sizes.agents} side="end" limits={LIMITS.agents} label="تغيير عرض مهام الوكلاء" onChange={(agents) => set({ agents })} />
          <aside className="ed-agents" style={{ inlineSize: sizes.agents }} aria-label="مهام الوكلاء">
            <ColHead title="مهام الوكلاء" onCollapse={() => set({ agentsOpen: false })} />
            <AgentChatPanel
              project={project}
              sessions={projSessions}
              titleOf={props.titleOf}
              ownerId={resolved.kind === "session" ? resolved.ws : undefined}
              rootKey={rk}
              ctx={ctx}
              feeds={props.feeds}
              loaded={props.loaded}
              loadHistory={props.loadHistory}
              sendPrompt={props.sendPrompt}
              onOpenSession={props.onOpenSession}
              onNew={() => project && props.onNewAgentSession(project)}
              hint={props.newAgentSession}
              renderChat={props.renderChat}
            />
          </aside>
        </>
      ) : (
        <CollapsedRail label="مهام الوكلاء" onOpen={() => set({ agentsOpen: true })} />
      )}
    </div>
    </div>
  );
}
