import { Suspense, lazy, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { PROJECT_TERMINAL_PREFIX, type Attachment, type ClientCommand, type ProjectEntry, type SessionInfo } from "@seework/shared";
import { AgentChatPanel, type AgentContext } from "./AgentChatPanel";
import { isTerminalToggle } from "./keys";
import { isBusy } from "./sessionUi";
import type { TerminalEntry } from "./terminals";
import type { FeedItem } from "./useServer";
import { EditorPane } from "./EditorPane";
import { Explorer } from "./Explorer";
import { IconChevron, IconClose, IconTerminal } from "./icons";
import { LAYOUT_KEY, LIMITS, loadSizes, resizeInline, rootKey, rootReadOnly, type PanelSizes } from "./editorModel";
import type { Route } from "./nav";
import { lsGet, lsSet } from "./sessionUi";
import { projectKey } from "./sidebarModel";
import { LOCAL, LOCAL_LABEL, MERGE_PREFIX, pickProject, projectSessions, resolveWorkspace, workspaceOptions, wsRefOf, type EmptyReason, type WsOptionGroup } from "./workspaceModel";
import "./editor.css";

const TerminalPanel = lazy(() => import("./TerminalPanel").then((m) => ({ default: m.TerminalPanel })));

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

/** مساحة العمل: قائمة مضغوطة بعرض عمود الملفات (المحلي أو نسخ الجلسات مجمّعة بالمحرّك). الـ select الأصلي شفاف فوق النص المعروض */
function WorkspaceSelect(props: { project: ProjectEntry | undefined; groups: WsOptionGroup[]; ws: string | undefined; label?: string; branch?: string; wsRef: React.RefObject<HTMLSelectElement>; onWs: (ws: string) => void }) {
  const known = props.ws === LOCAL || props.groups.some((g) => g.items.some((i) => i.value === props.ws));
  const shown = props.label ?? (props.ws && !known ? (props.ws.startsWith(MERGE_PREFIX) ? "دمج معلّق (حل التعارضات)" : "جلسة بدون نسخة") : "اختر مساحة عمل…");
  return (
    <div className={`ed-wsel ${props.project ? "" : "disabled"}`}>
      <span className="ed-wsel-text" aria-hidden="true">
        <span className="ed-wsel-name">{shown}</span>
        {props.branch && (
          <bdi dir="ltr" className="ed-wsel-branch mono">
            {props.branch}
          </bdi>
        )}
        <IconChevron size={12} />
      </span>
      <select ref={props.wsRef} className="ed-wsel-native" aria-label="مساحة العمل" disabled={!props.project} value={props.ws ?? ""} onChange={(e) => e.target.value && props.onWs(e.target.value)}>
        {!props.ws && <option value="">اختر مساحة عمل…</option>}
        {props.ws && !known && <option value={props.ws}>{shown}</option>}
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
  const [selected, setSelected] = useState<{ root: string; path: string; n: number; pos?: { line: number; col?: number } } | null>(null);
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
  const startNew = () => project && props.onStartNew(project.dir);
  const projSessions = project ? projectSessions(project, props.sessions) : [];

  // ── الطرفية: الطرفيات الجديدة تتبع المساحة المختارة، والموجودة تبقى في مجلدها ──
  const termTarget = resolved.kind === "session" ? { sessionId: resolved.ws } : resolved.kind === "local" && project ? { projectPath: project.dir } : null;
  const termOwner = termTarget ? ("sessionId" in termTarget ? termTarget.sessionId : `${PROJECT_TERMINAL_PREFIX}${termTarget.projectPath}`) : null;
  const termOwners = useMemo(() => new Set([...projSessions.map((s) => s.id), ...(project ? [`${PROJECT_TERMINAL_PREFIX}${project.dir}`] : [])]), [projSessions, project]);
  // Ctrl+` يفتح الطرفية ويقفلها (التقاط قبل المحرر وقبل xterm نفسه)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isTerminalToggle(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setSizes((s) => ({ ...s, bottomOpen: !s.bottomOpen }));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const ownerRoot = (owner: string): { dir: string; key: string; ws: string } | null => {
    if (owner.startsWith(PROJECT_TERMINAL_PREFIX)) {
      const dir = owner.slice(PROJECT_TERMINAL_PREFIX.length);
      return { dir, key: rootKey({ kind: "project", path: dir }), ws: LOCAL };
    }
    const s = props.sessions.find((x) => x.id === owner);
    return s ? { dir: s.cwd, key: rootKey({ kind: "session", sessionId: s.id }), ws: s.id } : null;
  };
  const placeOf = (t: TerminalEntry) => {
    if (t.sessionId.startsWith(PROJECT_TERMINAL_PREFIX)) return LOCAL_LABEL;
    const s = props.sessions.find((x) => x.id === t.sessionId);
    return s ? props.titleOf(s) : "";
  };
  /** رابط ملف في مخرجات الطرفية: نسبي لمجلد الطرفية (أو مطلق داخله) ويفتح في المحرر عند السطر */
  const openFromTerminal = (t: TerminalEntry, raw: string, line?: number, col?: number) => {
    const r = ownerRoot(t.sessionId);
    if (!r) return;
    const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
    let rel = norm(raw);
    if (/^([A-Za-z]:)?\//.test(rel)) {
      const base = norm(r.dir);
      if (!rel.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return;
      rel = rel.slice(base.length + 1);
    }
    rel = rel.replace(/^\.\//, "");
    if (!rel) return;
    setSelected((s) => ({ root: r.key, path: rel, n: (s?.n ?? 0) + 1, ...(line ? { pos: { line, ...(col ? { col } : {}) } } : {}) }));
    if (r.key !== rk && projectKeyNow) props.onNavigate({ page: "workspace", tab: "editor", project: projectKeyNow, ws: r.ws });
  };
  /** الوكيل يعمل في نسخة هذي الطرفية: تنبيه رفيع */
  const bannerFor = (t: TerminalEntry | null) => {
    const s = t && !t.sessionId.startsWith(PROJECT_TERMINAL_PREFIX) ? props.sessions.find((x) => x.id === t.sessionId) : undefined;
    return s && isBusy(s.status) ? (
      <p className="term-warn" role="status">
        الوكيل يعمل هنا — أوامرك قد تتعارض مع تعديلاته
      </p>
    ) : null;
  };

  return (
    <div className="ed-outer" role="tabpanel" id="ws-panel-editor" aria-labelledby="ws-tab-editor">
    <div className="ed-ws">
      {sizes.explorerOpen ? (
        <>
          <aside className="ed-explorer" style={{ inlineSize: sizes.explorer }} aria-label="الملفات">
            <ColHead title="الملفات" onCollapse={() => set({ explorerOpen: false })} />
            <WorkspaceSelect project={project} groups={groups} ws={props.route.ws} label={resolved.kind === "empty" ? undefined : resolved.label} branch={resolved.kind === "empty" ? undefined : resolved.branch} wsRef={wsSelect} onWs={chooseWs} />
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
            <EditorPane workspace={wsRefOf(resolved)} sessions={props.sessions} openPath={selectedPath} openSeq={selected?.n ?? 0} openLine={selected?.root === rk ? (selected.pos ?? null) : null} onContext={setCtx} />
          </div>
          {!root && <EmptyWorkspace reason={resolved.kind === "empty" ? resolved.reason : "no-selection"} canStart={!!project} onStart={startNew} onPick={() => wsSelect.current?.focus()} />}
        </div>
        {sizes.bottomOpen && (
          <Suspense fallback={<div className="ed-empty muted">جاري تحميل الطرفية…</div>}>
            <TerminalPanel
              sessionId={termOwner ?? ""}
              send={props.send}
              disabled={termTarget ? null : "اختر مساحة عمل (المجلد المحلي أو جلسة لها نسخة) لفتح طرفية فيها."}
              onClose={() => set({ bottomOpen: false })}
              show={(t) => termOwners.has(t.sessionId)}
              openTarget={termTarget ?? undefined}
              heightKey="seework.editor.terminal.height"
              maximizable
              placeOf={placeOf}
              onOpenFile={openFromTerminal}
              banner={bannerFor}
            />
          </Suspense>
        )}
        <div className="ed-status">
          {readOnly && <span className="ed-ro-pill">للقراءة فقط</span>}
          <span className="muted small-text">{props.connected ? "" : "غير متصل بالخادم"}</span>
          <button type="button" className="btn small push" aria-expanded={sizes.bottomOpen} title="الطرفية (Ctrl+`)" aria-keyshortcuts="Control+`" onClick={() => set({ bottomOpen: !sizes.bottomOpen })}>
            <IconTerminal size={13} />
            {sizes.bottomOpen ? "إخفاء الطرفية" : "الطرفية"}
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
