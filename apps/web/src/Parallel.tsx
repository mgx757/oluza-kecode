import { useEffect, useMemo, useRef, useState } from "react";
import { APPROVAL_MODE_LABEL, ENGINES, type ClientCommand, type ProjectEntry, type SessionInfo } from "@kecode/shared";
import { COST_SUBSCRIPTION } from "./cost";
import { IconFilter, IconPlus } from "./icons";
import { CARD_STATUS_LABEL, CARD_STATUSES, PARALLEL_VIEWS, activeFilters, cardStatus, sortSessions, todayCost, type CardStatus, type ParallelQuery, type ParallelView } from "./parallelModel";
import { SessionCard, StopDialog } from "./ParallelCard";
import { num } from "./sessionUi";
import { folderName, projectDir, projectKey } from "./sidebarModel";
import type { ChangesInfo, FeedItem } from "./useServer";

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
  onChat: (id: string) => void;
  onReview: (id: string) => void;
  /** المحادثة والموافقات والتغييرات للجلسة المختارة (عرض التركيز) */
  focusView?: React.ReactNode;
}) {
  const { q } = props;
  const { all, shown } = useRows(props.sessions, props.feeds, props.lost, q);
  const [stopFor, setStopFor] = useState<SessionInfo | null>(null);
  const now = useNow(30_000);
  // البطاقات تعرض آخر الأحداث: نجيب سجل كل جلسة ظاهرة (loadHistory يتجاهل المطلوب قبل)
  useEffect(() => {
    if (!props.connected) return;
    for (const r of shown) if (!props.loaded[r.session.id]) props.loadHistory(r.session.id);
  }, [props.connected, shown, props.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const focus = (id: string) => props.onQuery({ ...q, view: "focus", s: id });
  const card = (r: Row) => {
    const ch = props.changes[r.session.id];
    return (
      <SessionCard
        key={r.session.id}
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
      />
    );
  };

  return (
    <div className="page-fill pr-room" role="tabpanel" id="ws-panel-parallel" aria-labelledby="ws-tab-parallel">
      <RoomHeader all={all} q={q} onQuery={props.onQuery} onNew={props.onNew} />
      {all.length > 0 && !shown.length ? (
        <div className="pr-none" role="status">
          <p className="muted">ما فيه جلسات تطابق التصفية.</p>
          <button type="button" className="btn small" onClick={() => props.onQuery({ view: q.view })}>
            مسح التصفية
          </button>
        </div>
      ) : (
        <div className="pr-grid">{shown.map(card)}</div>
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

/** الوقت الحالي يتحدّث كل ms (مدة الجلسات الشغّالة) */
function useNow(ms: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
