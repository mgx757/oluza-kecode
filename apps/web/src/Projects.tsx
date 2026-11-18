import { useEffect, useMemo, useState } from "react";
import { ENGINES, type ClientCommand, type ProjectEntry, type SessionInfo } from "@kecode/shared";
import { EngineLogo } from "./engineLogos";
import { IconBranch, IconFolder, IconFolderPlus, IconRetry, IconSearch, IconSettings, IconTrash, IconWarn } from "./icons";
import { Modal } from "./Modal";
import { SOURCE_FILTERS, SOURCE_LABEL, agoLabel, filterEntries, gitSummary, liveCounts, type SourceFilter } from "./projectsModel";
import { ChecksDialog } from "./Review";
import { num } from "./sessionUi";
import { projectKey } from "./sidebarModel";
import type { FeedItem, ReviewChecksState } from "./useServer";

type Send = (c: ClientCommand) => boolean | void;

/** رابط ويب بدون البروتوكول للعرض */
const shortUrl = (u: string) => u.replace(/^https?:\/\//, "");

function GitLine({ p, now }: { p: ProjectEntry; now: number }) {
  const g = gitSummary(p);
  if (g.state === "unknown") return <p className="pj-git muted">جارٍ قراءة حالة git…</p>;
  if (g.state === "notRepo") return <p className="pj-git muted">ليس مستودع Git</p>;
  if (g.state === "error") return <p className="pj-git muted">{p.git?.error === "timeout" ? "انتهت مهلة قراءة git (5 ثوانٍ)" : "تعذّرت قراءة حالة git"}</p>;
  const git = p.git!;
  return (
    <div className="pj-git">
      <span className="pj-branch" dir="ltr" title="الفرع">
        <IconBranch size={13} />
        {git.detached ? "(detached)" : (git.branch ?? "—")}
      </span>
      <span className={`badge ${g.clean ? "tone-success" : "tone-warning"}`}>{g.clean ? "نظيف" : `${num(g.changed ?? 0)} ملف متغيّر`}</span>
      {g.sync && (
        <span className="mono muted" dir="ltr" title="متقدّم / متأخر عن upstream">
          {g.sync}
        </span>
      )}
      {git.lastCommitAt && <span className="muted pj-when">آخر commit {agoLabel(git.lastCommitAt, now)}</span>}
    </div>
  );
}

function ProjectCard(props: {
  p: ProjectEntry;
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  now: number;
  refreshing: boolean;
  connected: boolean;
  onRefresh: () => void;
  onRemove: () => void;
  onOpen: () => void;
  onPending: () => void;
  onTasks: () => void;
  onChecks: () => void;
}) {
  const { p } = props;
  const live = liveCounts(p, props.sessions, props.feeds, props.lost);
  const agents = ENGINES.filter((e) => (live.agents[e.id] ?? 0) > 0);
  return (
    <article className={`card pj-card ${live.pending > 0 ? "is-attention" : ""}`} aria-label={p.name}>
      <header className="pj-head">
        <h2 className="pj-name" title={p.name}>
          <bdi dir="ltr">{p.name}</bdi>
        </h2>
        <span className={`badge ${p.source === "github" ? "tone-accent" : "tone-neutral"}`}>{SOURCE_LABEL[p.source]}</span>
        <button type="button" className="icon-btn small" aria-label={`تحديث ${p.name}`} title="تحديث" disabled={!props.connected || props.refreshing} onClick={props.onRefresh}>
          <IconRetry size={14} />
        </button>
        <button type="button" className="icon-btn small" aria-label={`إعدادات فحوص ${p.name}`} title="إعدادات الفحوص (أوامر المراجعة)" disabled={!props.connected || !p.exists} onClick={props.onChecks}>
          <IconSettings size={14} />
        </button>
        <button type="button" className="icon-btn small" aria-label={`إزالة ${p.name} من القائمة`} title="إزالة من القائمة" disabled={!props.connected} onClick={props.onRemove}>
          <IconTrash size={14} />
        </button>
      </header>

      {p.remoteUrl && (
        <a className="pj-remote" href={p.remoteUrl} target="_blank" rel="noopener noreferrer" dir="ltr" title={p.remoteUrl}>
          {shortUrl(p.remoteUrl)}
        </a>
      )}
      <GitLine p={p} now={props.now} />
      <p className="pj-path" dir="ltr" title={p.exists ? p.dir : `${p.dir} (المجلد غير موجود)`}>
        <IconFolder size={13} />
        <span>{p.dir}</span>
        {!p.exists && <IconWarn size={13} />}
      </p>

      <div className="pj-stats">
        <button type="button" className={`pj-stat ${live.pending > 0 ? "warn" : ""}`} disabled={live.sessionCount === 0} onClick={props.onPending} title="افتح جلسات المشروع في مساحة العمل">
          <span className="pj-num">{num(live.pending)}</span>
          <span>طلبات بانتظارك</span>
        </button>
        <button type="button" className="pj-stat" onClick={props.onTasks} title="افتح مهام المشروع">
          <span className="pj-num">{num(p.openTasks)}</span>
          <span>مهام مفتوحة</span>
        </button>
        <div className="pj-stat static" aria-label="الوكلاء النشطون">
          <span className="pj-agents">
            {agents.length === 0 && <span className="pj-num">0</span>}
            {agents.map((e) => (
              <span key={e.id} className="pj-agent" title={`${e.label}: ${live.agents[e.id]} جلسة شغّالة`}>
                <EngineLogo engine={e.id} size={16} />
                <bdi dir="ltr">{num(live.agents[e.id] ?? 0)}</bdi>
              </span>
            ))}
          </span>
          <span>وكلاء نشطون</span>
        </div>
      </div>

      <button type="button" className="btn primary pj-open" disabled={!props.connected || !p.exists} onClick={props.onOpen}>
        فتح في مساحة العمل
      </button>
    </article>
  );
}

/** صفحة المشاريع: بطاقات لكل مشروع مسجّل (حالة git، طلبات بانتظارك، مهام، وكلاء نشطون) */
export function Projects(props: {
  projects: ProjectEntry[];
  error: string | null;
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  connected: boolean;
  send: Send;
  /** «إضافة مشروع محلي»: يفتح اختيار المجلد */
  onAddLocal: () => void;
  /** «استيراد من GitHub» */
  onImport: () => void;
  onOpenWorkspace: (p: ProjectEntry) => void;
  onOpenPending: (p: ProjectEntry) => void;
  onOpenTasks: (p: ProjectEntry) => void;
  /** فحوص المراجعة لكل مشروع (بمفتاحه) */
  reviewChecks?: Record<string, ReviewChecksState>;
}) {
  const [source, setSource] = useState<SourceFilter>("all");
  const [query, setQuery] = useState("");
  const [removing, setRemoving] = useState<ProjectEntry | null>(null);
  const [checksFor, setChecksFor] = useState<ProjectEntry | null>(null);
  /** بطاقات ننتظر تحديثها: المفتاح → checkedAt وقت الطلب */
  const [waiting, setWaiting] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const { send } = props;
  useEffect(() => {
    if (props.connected) send({ type: "projects-get" });
  }, [props.connected, send]);

  const shown = useMemo(() => filterEntries(props.projects, source, query), [props.projects, source, query]);
  const isWaiting = (p: ProjectEntry) => p.key in waiting && (p.git?.checkedAt ?? 0) <= waiting[p.key];
  const refresh = (p: ProjectEntry) => {
    setWaiting((w) => ({ ...w, [p.key]: p.git?.checkedAt ?? 0 }));
    void send({ type: "projects-refresh", path: p.dir });
  };
  const refreshAll = () => {
    setWaiting(Object.fromEntries(props.projects.map((p) => [p.key, p.git?.checkedAt ?? 0])));
    void send({ type: "projects-refresh", fetch: true });
  };
  const anyWaiting = props.projects.some(isWaiting);

  return (
    <div className="page projects-page">
      <div className="pj-toolbar">
        <div className="seg" role="radiogroup" aria-label="المصدر">
          {SOURCE_FILTERS.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={source === f.id} className={`seg-btn ${source === f.id ? "on" : ""}`} onClick={() => setSource(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        <label className="sb-search pj-search">
          <IconSearch size={13} />
          <span className="sr-only">بحث باسم المشروع</span>
          <input type="search" placeholder="بحث باسم المشروع" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="pj-actions">
          <button type="button" className="btn small" disabled={!props.connected || anyWaiting || !props.projects.length} title="يحدّث كل المشاريع ويفحص الشبكة (git fetch)" onClick={refreshAll}>
            <IconRetry size={14} />
            تحديث
          </button>
          <button type="button" className="btn small" disabled={!props.connected} onClick={props.onImport}>
            استيراد من GitHub
          </button>
          <button type="button" className="btn primary small" disabled={!props.connected} onClick={props.onAddLocal}>
            <IconFolderPlus size={14} />
            إضافة مشروع محلي
          </button>
        </div>
      </div>

      {props.error && (
        <p className="card-note" role="alert">
          {props.error}
        </p>
      )}

      {props.projects.length === 0 ? (
        <div className="empty" role="status">
          <h2>ما فيه مشاريع بعد</h2>
          <p>ابدأ جلسة في أي مجلد وتنضاف تلقائياً، أو أضف مجلداً محلياً الحين.</p>
          <button type="button" className="btn primary small" disabled={!props.connected} onClick={props.onAddLocal}>
            <IconFolderPlus size={14} />
            إضافة مشروع محلي
          </button>
        </div>
      ) : shown.length === 0 ? (
        <p className="muted sb-empty">ما فيه مشاريع تطابق التصفية{query.trim() ? <> «{query.trim()}»</> : null}.</p>
      ) : (
        <div className="pj-grid">
          {shown.map((p) => (
            <ProjectCard
              key={p.key}
              p={p}
              sessions={props.sessions}
              feeds={props.feeds}
              lost={props.lost}
              now={now}
              refreshing={isWaiting(p)}
              connected={props.connected}
              onRefresh={() => refresh(p)}
              onRemove={() => setRemoving(p)}
              onOpen={() => props.onOpenWorkspace(p)}
              onPending={() => props.onOpenPending(p)}
              onTasks={() => props.onOpenTasks(p)}
              onChecks={() => setChecksFor(p)}
            />
          ))}
        </div>
      )}

      {checksFor && <ChecksDialog dir={checksFor.dir} state={props.reviewChecks?.[projectKey(checksFor.dir)]} connected={props.connected} send={send} onClose={() => setChecksFor(null)} />}

      {removing && (
        <Modal title="إزالة المشروع من القائمة" onClose={() => setRemoving(null)}>
          <div className="modal-body">
            <p>
              تبي تشيل <bdi dir="ltr">{removing.name}</bdi> من القائمة؟
            </p>
            <p className="muted">الإزالة من القائمة فقط: ما نحذف أي ملف من جهازك، وتقدر تضيف المجلد مرة ثانية متى بغيت.</p>
          </div>
          <div className="modal-foot">
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setRemoving(null)}>
                إلغاء
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  void send({ type: "project-remove", path: removing.dir });
                  setRemoving(null);
                }}
              >
                إزالة من القائمة
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
