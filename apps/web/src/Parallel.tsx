import { useEffect, useMemo, useRef, useState } from "react";
import { APPROVAL_MODE_LABEL, ENGINES, type ClientCommand, type ProjectEntry, type SessionInfo } from "@kecode/shared";
import { COST_SUBSCRIPTION } from "./cost";
import { IconFilter, IconPencil, IconPlay, IconPlus, IconSidebarCollapse, IconSidebarExpand, IconTrash, IconUsage } from "./icons";
import { InlineRename, ItemMenu, KebabButton, SessionUsageDialog, useItemMenu } from "./SessionMenu";
import { inTerminal } from "./keys";
import { CARD_STATUS_LABEL, CARD_STATUS_TONE, CARD_STATUSES, PARALLEL_VIEWS, pendingItems, activeFilters, cardStatus, sortSessions, todayCost, type CardStatus, type ParallelQuery, type ParallelView } from "./parallelModel";
import { SessionCard, SplitColumn, StopDialog } from "./ParallelCard";
import { lsGet, lsSet, num } from "./sessionUi";
import { folderName, projectDir, projectKey } from "./sidebarModel";
import { useFlip, usePresence } from "./useFlip";
import type { ChangesInfo, FeedItem, TasksState } from "./useServer";

export interface Row {
  session: SessionInfo;
  status: CardStatus;
  feed: FeedItem[] | undefined;
}

/** صفوف الجلسات بحالتها، مرتبة (تنتظرك أولاً) ومصفّاة بمرشّحات الرابط */
export function useRows(sessions: SessionInfo[], feeds: Record<string, FeedItem[]>, lost: Record<string, true>, q: ParallelQuery) {
  return useMemo(() => {
    const all = sortSessions(sessions.map((s) => ({ session: s, status: cardStatus(s, feeds[s.id], !!lost[s.id]), feed: feeds[s.id] })));
    const shown = all.filter(
      (r) =>
        (!q.project || projectKey(projectDir(r.session)) === q.project) &&
        (!q.engine || r.session.engine === q.engine) &&
        (!q.status || r.status === q.status) &&
        (!q.mode || (r.session.approvalMode ?? "manual") === q.mode),
    );
    return { all, shown };
  }, [sessions, feeds, lost, q.project, q.engine, q.status, q.mode]);
}

// ---------------------------------------------------------------- أيقونات العرض

const ViewIcon = ({ view }: { view: ParallelView }) => (
  <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {view === "grid" ? (
      <>
        <rect x="4" y="4" width="7" height="7" rx="1.5" />
        <rect x="13" y="4" width="7" height="7" rx="1.5" />
        <rect x="4" y="13" width="7" height="7" rx="1.5" />
        <rect x="13" y="13" width="7" height="7" rx="1.5" />
      </>
    ) : view === "focus" ? (
      <>
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M9 4v16" />
      </>
    ) : (
      <>
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M12 4v16" />
      </>
    )}
  </svg>
);

// ---------------------------------------------------------------- رأس الغرفة

function FilterPopover(props: { q: ParallelQuery; projects: { key: string; label: string }[]; onQuery: (q: ParallelQuery) => void }) {
  const { q } = props;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const n = activeFilters(q);
  const set = (patch: Partial<ParallelQuery>) => props.onQuery({ ...q, ...patch });
  return (
    <div className="pr-filter" ref={ref}>
      <button type="button" className={`btn small ${n ? "outline-accent" : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)}>
        <IconFilter size={14} />
        تصفية{n ? ` · ${num(n)}` : ""}
      </button>
      {open && (
        <div className="pr-pop glass-strong" role="dialog" aria-label="تصفية الجلسات">
          <label className="field">
            <span className="field-label">المشروع</span>
            <select className="input" value={q.project ?? ""} onChange={(e) => set({ project: e.target.value || undefined })}>
              <option value="">الكل</option>
              {props.projects.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">المحرّك</span>
            <select className="input" value={q.engine ?? ""} onChange={(e) => set({ engine: (e.target.value || undefined) as ParallelQuery["engine"] })}>
              <option value="">الكل</option>
              {ENGINES.filter((e) => e.available).map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">الحالة</span>
            <select className="input" value={q.status ?? ""} onChange={(e) => set({ status: (e.target.value || undefined) as CardStatus | undefined })}>
              <option value="">الكل</option>
              {CARD_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {CARD_STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">الوضع</span>
            <select className="input" value={q.mode ?? ""} onChange={(e) => set({ mode: (e.target.value || undefined) as ParallelQuery["mode"] })}>
              <option value="">الكل</option>
              <option value="manual">{APPROVAL_MODE_LABEL.manual}</option>
              <option value="protected">{APPROVAL_MODE_LABEL.protected}</option>
            </select>
          </label>
          {n > 0 && (
            <button type="button" className="link-btn" onClick={() => props.onQuery({ ...q, project: undefined, engine: undefined, status: undefined, mode: undefined })}>
              مسح التصفية
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function RoomHeader(props: { all: Row[]; q: ParallelQuery; onQuery: (q: ParallelQuery) => void; onNew: () => void }) {
  const { all, q } = props;
  const running = all.filter((r) => r.status === "run").length;
  const waiting = all.filter((r) => r.status === "wait").length;
  const cost = todayCost(all.map((r) => r.session));
  const projects = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of all) m.set(projectKey(projectDir(r.session)), folderName(projectDir(r.session)));
    return [...m].map(([key, label]) => ({ key, label }));
  }, [all]);
  const view = q.view ?? "grid";
  return (
    <div className="pr-head" role="toolbar" aria-label="غرفة التحكم">
      <div className="pr-chips">
        <span className="badge tone-accent">
          <span className="dot" aria-hidden="true" />
          {num(running)} تعمل
        </span>
        <span className={`badge ${waiting ? "tone-warning" : "tone-neutral"}`}>
          <span className="dot" aria-hidden="true" />
          {num(waiting)} تنتظرك
        </span>
        <span className="badge tone-neutral" title={cost.subscription ? `تكلفة Claude اليوم · Codex ${COST_SUBSCRIPTION}` : "تكلفة Claude اليوم"}>
          ${cost.usd.toFixed(2)} اليوم{cost.subscription && <span className="muted"> · Codex {COST_SUBSCRIPTION}</span>}
        </span>
      </div>
      <div className="pr-tools">
        <FilterPopover q={q} projects={projects} onQuery={props.onQuery} />
        <div className="pr-seg" role="radiogroup" aria-label="طريقة العرض">
          {PARALLEL_VIEWS.map((v) => (
            <button key={v.id} type="button" role="radio" aria-checked={view === v.id} aria-label={v.label} title={v.label} className="pr-seg-btn" onClick={() => props.onQuery({ ...q, view: v.id })}>
              <ViewIcon view={v.id} />
            </button>
          ))}
        </div>
        <button type="button" className="btn primary small" onClick={props.onNew}>
          <IconPlus size={14} />
          جلسة جديدة
        </button>
      </div>
    </div>
  );
}

/** «الجلسات المتوازية» كغرفة تحكّم: رأس (ملخص وتصفية وعرض) ثم الشبكة أو التركيز أو جنباً إلى جنب */
export function ParallelRoom(props: {
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  loaded: Record<string, true>;
  changes: Record<string, ChangesInfo>;
  projects: ProjectEntry[];
  titleOf: (s: SessionInfo) => string;
  connected: boolean;
  send: (cmd: ClientCommand) => void;
  loadHistory: (id: string) => void;
  q: ParallelQuery;
  onQuery: (q: ParallelQuery) => void;
  onNew: () => void;
  /** جلسة جديدة داخل مجلد مشروع معيّن (قائمة المشروع الجانبية) */
  onNewIn?: (dir: string) => void;
  onChat: (id: string) => void;
  onReview: (id: string) => void;
  /** حذف جلسة بمسار الحذف المحروس (تأكيد وعدّ الملفات) */
  onDelete: (s: SessionInfo) => void;
  /** مهام المشاريع (الحالة الفاضية تقترح «جديدة» منها) */
  tasks: Record<string, TasksState>;
  /** المحادثة والموافقات والتغييرات للجلسة المختارة (عرض التركيز) */
  focusView?: React.ReactNode;
}) {
  const { q: rawQ } = props;
  // عرض التركيز دائماً بقائمة المشروع: المشروع من الرابط، وإلا مشروع الجلسة المختارة
  const sKey = rawQ.s ? props.sessions.find((x) => x.id === rawQ.s) : undefined;
  const effProject = rawQ.project ?? (rawQ.view === "focus" && sKey ? projectKey(projectDir(sKey)) : undefined);
  const q = useMemo(() => (effProject === rawQ.project ? rawQ : { ...rawQ, project: effProject }), [rawQ, effProject]);
  const { all, shown } = useRows(props.sessions, props.feeds, props.lost, q);
  const [stopFor, setStopFor] = useState<SessionInfo | null>(null);
  const [usageFor, setUsageFor] = useState<SessionInfo | null>(null);
  // بعد الحذف: التركيز يروح للجلسة التالية في الشريط (أو السابقة لو كانت الأخيرة)
  const afterDelete = useRef<{ id: string; next?: string } | null>(null);
  const requestDelete = (s: SessionInfo) => {
    const i = shown.findIndex((r) => r.session.id === s.id);
    afterDelete.current = { id: s.id, next: (shown[i + 1] ?? shown[i - 1])?.session.id };
    props.onDelete(s);
  };
  const now = useNow(30_000);
  // البطاقات تعرض آخر الأحداث: نجيب سجل كل جلسة ظاهرة (loadHistory يتجاهل المطلوب قبل)
  useEffect(() => {
    if (!props.connected) return;
    for (const r of shown) if (!props.loaded[r.session.id]) props.loadHistory(r.session.id);
  }, [props.connected, shown, props.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const focus = (id: string) => props.onQuery({ ...q, view: "focus", s: id });
  const view = q.view ?? "grid";
  // التركيز: الجلسة من الرابط لو ظاهرة، وإلا أول جلسة في الترتيب
  const focusId = q.s && shown.some((r) => r.session.id === q.s) ? q.s : shown[0]?.session.id;
  useEffect(() => {
    if (view === "focus" && focusId && focusId !== q.s) props.onQuery({ ...q, s: focusId });
  }, [view, focusId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const d = afterDelete.current;
    if (!d || props.sessions.some((x) => x.id === d.id)) return;
    afterDelete.current = null;
    if (view !== "focus" || !d.next) return;
    if (focusId === d.id || q.s === d.id) focus(d.next);
    const next = d.next;
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`.pr-mini[data-sid="${next}"]`)?.focus()));
  }, [props.sessions]); // eslint-disable-line react-hooks/exhaustive-deps
  // [ و ] تنتقل بين الجلسات في التركيز (برا حقول الكتابة والطرفية)
  useEffect(() => {
    if (view !== "focus" || !focusId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || (e.code !== "BracketLeft" && e.code !== "BracketRight")) return;
      const t = e.target as HTMLElement | null;
      if (inTerminal(t) || t?.closest?.("input, textarea, select, [contenteditable='true']")) return;
      const i = shown.findIndex((r) => r.session.id === focusId);
      const next = shown[(i + (e.code === "BracketRight" ? 1 : -1) + shown.length) % shown.length];
      if (!next || next.session.id === focusId) return;
      e.preventDefault();
      focus(next.session.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, focusId, shown]); // eslint-disable-line react-hooks/exhaustive-deps
  // جنباً إلى جنب: الجلستان من الرابط لو ظاهرتين، وإلا أول جلستين في الترتيب
  const visible = (id?: string) => (id && shown.some((r) => r.session.id === id) ? id : undefined);
  const pickA = visible(q.a) ?? shown.find((r) => r.session.id !== q.b)?.session.id;
  const pair: [string | undefined, string | undefined] = [pickA, visible(q.b) ?? shown.find((r) => r.session.id !== pickA)?.session.id];
  const [railOpen, setRailOpen] = useState(() => lsGet("kecode.pr.rail") !== "0");
  const toggleRail = () =>
    setRailOpen((v) => {
      lsSet("kecode.pr.rail", v ? "0" : "1");
      return !v;
    });
  // إعلان القارئ: فقط لما جلسة تبدأ تنتظرك (مو كل تغيّر حالة)
  const prevStatus = useRef<Map<string, CardStatus> | null>(null);
  const [announce, setAnnounce] = useState("");
  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = new Map(all.map((r) => [r.session.id, r.status]));
    if (!prev) return;
    const started = all.filter((r) => r.status === "wait" && prev.has(r.session.id) && prev.get(r.session.id) !== "wait");
    if (started.length) setAnnounce(started.map((r) => `«${props.titleOf(r.session)}» تنتظرك`).join("، "));
  }, [all]); // eslint-disable-line react-hooks/exhaustive-deps
  const gridRef = useRef<HTMLDivElement>(null);
  const present = usePresence(shown, (r) => r.session.id);
  useFlip(gridRef);
  const card = (r: Row, leaving = false) => {
    const ch = props.changes[r.session.id];
    return (
      <SessionCard
        key={r.session.id}
        leaving={leaving}
        session={r.session}
        status={r.status}
        feed={r.feed}
        title={props.titleOf(r.session)}
        changedFiles={ch && !ch.error ? ch.files.length : undefined}
        connected={props.connected}
        now={now}
        send={props.send}
        onFocus={() => focus(r.session.id)}
        onChat={() => props.onChat(r.session.id)}
        onReview={() => props.onReview(r.session.id)}
        onStop={() => setStopFor(r.session)}
        onUsage={() => setUsageFor(r.session)}
        onDelete={() => requestDelete(r.session)}
      />
    );
  };

  // مشروع واحد مختار (جاي من «تشغيل» في المشاريع): قائمة جانبية خاصة بجلساته وبدون رأس الغرفة
  const projectKeyQ = q.project;
  const scoped = !!projectKeyQ && view === "focus";
  const scopedDir = projectKeyQ ? props.projects.find((p) => projectKey(p.dir) === projectKeyQ)?.dir ?? props.sessions.map(projectDir).find((d) => projectKey(d) === projectKeyQ) : undefined;
  const projectInfo = scoped && scopedDir ? { name: folderName(scopedDir), onNew: () => (props.onNewIn ? props.onNewIn(scopedDir) : props.onNew()) } : undefined;

  return (
    <div className="page-fill pr-room" role="tabpanel" id="ws-panel-parallel" aria-labelledby="ws-tab-parallel">
      {!projectInfo && <RoomHeader all={all} q={q} onQuery={props.onQuery} onNew={props.onNew} />}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </div>
      {!all.length ? (
        <EmptyRoom projects={props.projects} tasks={props.tasks} connected={props.connected} send={props.send} onNew={props.onNew} />
      ) : !shown.length ? (
        <div className="pr-none">
          <p className="muted">ما فيه جلسات تطابق التصفية.</p>
          <button type="button" className="btn small" onClick={() => props.onQuery({ view: q.view })}>
            مسح التصفية
          </button>
        </div>
      ) : view === "focus" && focusId ? (
        <div className={`pr-focus ${railOpen ? "" : "rail-closed"} ${projectInfo ? "scoped" : ""}`}>
          <FocusRail send={props.send} onUsage={setUsageFor} onDelete={requestDelete} rows={shown} activeId={focusId} open={railOpen} titleOf={props.titleOf} onToggle={toggleRail} onPick={focus} project={projectInfo} />
          <div className="pr-focus-main">{props.focusView}</div>
        </div>
      ) : view === "split" && shown.length ? (
        <div className="pr-split">
          {(["a", "b"] as const).map((k, i) => (
            <SplitColumn
              key={k}
              label={i === 0 ? "العمود الأول" : "العمود الثاني"}
              rows={shown}
              id={pair[i]}
              titleOf={props.titleOf}
              connected={props.connected}
              send={props.send}
              onPick={(id) => props.onQuery({ ...q, a: pair[0], b: pair[1], [k]: id })}
              onFocus={focus}
            />
          ))}
        </div>
      ) : (
        <div className="pr-grid" ref={gridRef} aria-label="الجلسات" role="region">
          {present.map((p) => card(p.item, p.leaving))}
        </div>
      )}
      {usageFor && props.sessions.some((x) => x.id === usageFor.id) && (
        <SessionUsageDialog session={props.sessions.find((x) => x.id === usageFor.id) ?? usageFor} title={props.titleOf(usageFor)} feed={props.feeds[usageFor.id]} changedFiles={props.changes[usageFor.id] && !props.changes[usageFor.id].error ? props.changes[usageFor.id].files.length : undefined} onClose={() => setUsageFor(null)} />
      )}
      {stopFor && (
        <StopDialog
          title={props.titleOf(stopFor)}
          onClose={() => setStopFor(null)}
          onConfirm={() => {
            props.send({ type: "interrupt", sessionId: stopFor.id });
            setStopFor(null);
          }}
        />
      )}
    </div>
  );
}

/** ما فيه جلسات: شرح قصير، «جلسة جديدة»، وحتى 5 مهام «جديدة» من المهام مع «تشغيل» (نفس أمر task-run) */
function EmptyRoom(props: { projects: ProjectEntry[]; tasks: Record<string, TasksState>; connected: boolean; send: (cmd: ClientCommand) => void; onNew: () => void }) {
  const projects = props.projects.filter((p) => p.exists);
  // نجيب مهام المشاريع اللي ما وصلت مهامها بعد
  useEffect(() => {
    if (!props.connected) return;
    for (const p of projects) if (!props.tasks[projectKey(p.dir)]) props.send({ type: "tasks-get", path: p.dir });
  }, [props.connected, projects.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = projects
    .flatMap((p) => (props.tasks[projectKey(p.dir)]?.tasks ?? []).filter((t) => t.status === "new").map((t) => ({ task: t, project: p })))
    .slice(0, 5);
  return (
    <div className="pr-empty">
      <div className="empty">
        <h2>ما فيه جلسات تشتغل</h2>
        <p>شغّل أكثر من وكيل بالتوازي، كل واحد في نسخة مستقلة من مشروعه. تتابعهم هنا وتوافق على طلباتهم من نفس الشاشة.</p>
        <button type="button" className="btn primary small" onClick={props.onNew}>
          <IconPlus size={14} />
          جلسة جديدة
        </button>
      </div>
      {fresh.length > 0 && (
        <section className="pr-empty-tasks" aria-labelledby="pr-empty-tasks-h">
          <h3 id="pr-empty-tasks-h">مهام جديدة جاهزة للتشغيل</h3>
          <ul>
            {fresh.map(({ task, project }) => (
              <li key={task.id} className="pr-task">
                <span className="pr-task-title" dir="auto" title={task.title}>
                  {task.title}
                </span>
                <span className="pr-chip">{folderName(project.dir)}</span>
                <button type="button" className="btn small" disabled={!props.connected} onClick={() => props.send({ type: "task-run", path: project.dir, taskId: task.id })}>
                  <IconPlay size={13} />
                  تشغيل
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** شريط الجلسات المصغّر في التركيز (من جهة البداية، ينطوي): نقطة الحالة والعنوان وعدد ما ينتظرك */
function FocusRail(props: { send: (c: ClientCommand) => void; onUsage: (s: SessionInfo) => void; onDelete: (s: SessionInfo) => void; rows: Row[]; activeId: string; open: boolean; titleOf: (s: SessionInfo) => string; onToggle: () => void; onPick: (id: string) => void; project?: { name: string; onNew: () => void } }) {
  const toggle = (
    <button type="button" className="icon-btn small pr-rail-toggle" aria-expanded={props.open} aria-label={props.open ? "طي شريط الجلسات" : "فتح شريط الجلسات"} title="[ و ] للتنقّل بين الجلسات" onClick={props.onToggle}>
      {props.open ? <IconSidebarCollapse size={15} /> : <IconSidebarExpand size={15} />}
    </button>
  );
  return (
    <nav className={`pr-rail ${props.open ? "" : "closed"}`} aria-label="الجلسات">
      {props.project ? (
        <>
          <div className="pr-rail-head">
            {props.open && (
              <h2 className="pr-rail-project" dir="auto" title={props.project.name}>
                {props.project.name}
              </h2>
            )}
            {toggle}
          </div>
          <button type="button" className={props.open ? "pr-rail-new" : "icon-btn small pr-rail-new-ico"} aria-label="جلسة جديدة" title="جلسة جديدة" onClick={props.project.onNew}>
            <IconPlus size={15} />
            {props.open && "جلسة جديدة"}
          </button>
        </>
      ) : (
        toggle
      )}
      <ul className="pr-rail-list">
        {props.rows.map((r) => (
          <RailItem key={r.session.id} row={r} active={r.session.id === props.activeId} open={props.open} title={props.titleOf(r.session)} send={props.send} onPick={props.onPick} onUsage={() => props.onUsage(r.session)} onDelete={() => props.onDelete(r.session)} />
        ))}
      </ul>
    </nav>
  );
}

function RailItem(props: { row: Row; active: boolean; open: boolean; title: string; send: (c: ClientCommand) => void; onPick: (id: string) => void; onUsage: () => void; onDelete: () => void }) {
  const r = props.row;
  const n = pendingItems(r.feed).length;
  const title = props.title;
  const menu = useItemMenu();
  const [renaming, setRenaming] = useState(false);
  return (
    <li className={`pr-mini-row ${props.open ? "has-kebab" : ""}`} onContextMenu={menu.handlers.onContextMenu} onKeyDown={(e) => void menu.handlers.onKeyDown(e)}>
      {renaming ? (
        <InlineRename
          value={title}
          onSave={(t) => {
            setRenaming(false);
            props.send({ type: "rename-session", sessionId: r.session.id, title: t, from: title });
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <button type="button" className="pr-mini" data-sid={r.session.id} aria-current={props.active ? "true" : undefined} title={`${title} · ${CARD_STATUS_LABEL[r.status]}`} onClick={() => props.onPick(r.session.id)}>
          <span className={`pr-mini-dot tone-${CARD_STATUS_TONE[r.status]} st-${r.status}`} role="img" aria-label={CARD_STATUS_LABEL[r.status]} />
          {props.open ? <span className="pr-mini-title">{title}</span> : <span className="sr-only">{title}</span>}
          {n > 0 && <span className="badge tone-warning pr-mini-wait">{props.open ? `تنتظرك ${num(n)}` : num(n)}</span>}
        </button>
      )}
      {props.open && !renaming && <KebabButton menu={menu} />}
      <ItemMenu
        menu={menu}
        actions={[
          { id: "rename", label: "إعادة تسمية", icon: <IconPencil size={15} />, onSelect: () => setRenaming(true) },
          { id: "usage", label: "الاستهلاك", icon: <IconUsage size={15} />, onSelect: props.onUsage },
          { id: "delete", label: "حذف", icon: <IconTrash size={15} />, danger: true, divider: true, onSelect: props.onDelete },
        ]}
      />
    </li>
  );
}

/** الوقت الحالي يتحدّث كل ms (مدة الجلسات الشغّالة) */
function useNow(ms: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
