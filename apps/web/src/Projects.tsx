import { useEffect, useMemo, useRef, useState } from "react";
import { ENGINES, type ClientCommand, type GithubRemoteRepo, type GithubRemoteState, type ManagedCloneState, type ProjectEntry, type SessionInfo } from "@seework/shared";
import { EngineLogo } from "./engineLogos";
import { IconBranch, IconFolder, IconMore, IconPlay, IconExternal, IconFolderPlus, IconRetry, IconSearch, IconSettings, IconTrash, IconWarn, IconLink, IconSliders, IconPullRequest } from "./icons";
import { Modal } from "./Modal";
import { DEFAULT_FILTERS, filtersActive, SOURCE_LABEL, VISIBILITY_FILTERS, agoLabel, gitSummary, liveCounts, projectItems, type ProjectFilters, type VisibilityFilter } from "./projectsModel";
import { PROJECTS_TABS, type ProjectsTab } from "./nav";
import { ChecksDialog } from "./Review";
import { sizeLabel } from "./githubModel";
import { num } from "./sessionUi";
import { projectKey } from "./sidebarModel";
import { TopbarTabs } from "./shell/TopbarTabs";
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
      {behindGithub(p) > 0 && (
        <span className="badge tone-warning" title="آخر جلب من GitHub (تحديث أو جلسة جديدة)">
          متأخر عن GitHub بـ {num(behindGithub(p))} commits
        </span>
      )}
    </div>
  );
}

/** قائمة البطاقة (ثلاث نقاط عمودية): تحديث، إعدادات الفحوص، إزالة */
function CardMenu({ name, items }: { name: string; items: { label: string; icon: React.ReactNode; disabled?: boolean; danger?: boolean; onClick: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="pj-menu" ref={box}>
      <button type="button" className="icon-btn small" aria-label={`قائمة ${name}`} title="المزيد" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <IconMore size={16} />
      </button>
      {open && (
        <div className="pj-pop pj-menu-pop" role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className={`pj-menu-item ${it.danger ? "danger" : ""}`}
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              {it.icon}
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** كم commit الفرع الحالي متأخر عن GitHub (من آخر fetch)؛ 0 لغير GitHub */
const behindGithub = (p: ProjectEntry) => (p.source === "github" && p.git?.hasUpstream ? (p.git.behind ?? 0) : 0);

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
  onOpenFolder: () => void;
  /** نسخة مُدارة: «نقل لمجلد على جهازي» */
  onMove?: () => void;
  /** نسخة مُدارة: «حذف النسخة المحلية» */
  onDeleteManaged?: () => void;
  /** وصلت للتو (تظهر بإبراز قصير) */
  fresh?: boolean;
}) {
  const { p } = props;
  const live = liveCounts(p, props.sessions, props.feeds, props.lost);
  const agents = ENGINES.filter((e) => (live.agents[e.id] ?? 0) > 0);
  return (
    <article className={`card pj-card ${live.pending > 0 ? "is-attention" : ""} ${props.fresh ? "is-fresh" : ""}`} aria-label={p.name}>
      <header className="pj-head">
        <h2 className="pj-name" title={p.name}>
          <bdi dir="ltr">{p.name}</bdi>
        </h2>
        {p.managed?.readOnly || p.github?.canPush === false ? (
          <span className="badge tone-warning" title="ما عندك صلاحية دفع على المستودع: الـ PR يطلع عبر fork من حسابك">
            للقراءة فقط
          </span>
        ) : null}
        {p.managed ? (
          <span className="pj-status ok" role="img" aria-label="جاهز (نسخة مُدارة)" title="جاهز (نسخة مُدارة): نسخة نزّلها SeeWork في مجلد بياناته؛ الجلسات تشتغل في نسخ منها وترجع بـ PR" />
        ) : p.github ? (
          <span className="pj-status muted-dot" role="img" aria-label="محلي" title={`محلي · ${p.github.owner} · ${p.github.isPrivate ? "خاص" : "عام"}`} />
        ) : (
          <span className={`badge ${p.source === "github" ? "tone-accent" : "tone-neutral"}`}>{SOURCE_LABEL[p.source]}</span>
        )}
        <CardMenu
          name={p.name}
          items={[
            ...(props.onMove ? [{ label: "نقل لمجلد على جهازي", icon: <IconFolder size={14} />, disabled: !props.connected, onClick: props.onMove }] : []),
            ...(props.onDeleteManaged ? [{ label: "حذف النسخة المحلية", icon: <IconTrash size={14} />, disabled: !props.connected, danger: true, onClick: props.onDeleteManaged }] : []),
            { label: "تحديث", icon: <IconRetry size={14} />, disabled: !props.connected || props.refreshing, onClick: props.onRefresh },
            { label: "إعدادات الفحوص (أوامر المراجعة)", icon: <IconSettings size={14} />, disabled: !props.connected || !p.exists, onClick: props.onChecks },
            { label: "إزالة من القائمة", icon: <IconTrash size={14} />, disabled: !props.connected, danger: true, onClick: props.onRemove },
          ]}
        />
      </header>

      {p.remoteUrl && (
        <a className="pj-remote" href={p.remoteUrl} target="_blank" rel="noopener noreferrer" dir="ltr" title={p.remoteUrl}>
          {shortUrl(p.remoteUrl)}
        </a>
      )}
      <GitLine p={p} now={props.now} />
      {p.managed && (
        <div className="pj-managed">
          <span className="muted small-text">
            {p.managed.sizeBytes !== undefined ? `${sizeLabel(p.managed.sizeBytes)} · ` : ""}آخر استخدام {agoLabel(p.managed.lastUsedAt, props.now)}
          </span>
          {p.managed.blockers && p.managed.blockers.length > 0 && <p className="card-note small-text">ما انحذفت: {p.managed.blockers.join("، ")}.</p>}
        </div>
      )}
      <p className="pj-path" dir="ltr" title={p.exists ? p.dir : `${p.dir} (المجلد غير موجود)`}>
        <IconFolder size={13} />
        <span>{p.dir}</span>
        {!p.exists && <IconWarn size={13} />}
        <button type="button" className="icon-btn small" aria-label={`فتح مجلد ${p.name} على جهازي`} title="فتح المجلد على جهازي" disabled={!props.connected || !p.exists} onClick={props.onOpenFolder}>
          <IconExternal size={13} />
        </button>
      </p>

      <div className="pj-foot">
        <div className="pj-chips">
          <button type="button" className={`pj-chip ${live.pending > 0 ? "warn" : ""}`} disabled={live.sessionCount === 0} onClick={props.onPending} title="طلبات بانتظارك: افتح جلسات المشروع في مساحة العمل">
            <b>{num(live.pending)}</b> بانتظارك
          </button>
          <button type="button" className="pj-chip" onClick={props.onTasks} title="مهام مفتوحة: افتح مهام المشروع">
            <b>{num(p.openTasks)}</b> مهام
          </button>
          <span className="pj-chip static" title="وكلاء نشطون" aria-label="وكلاء نشطون">
            {agents.length === 0 && <b>0</b>}
            {agents.map((e) => (
              <span key={e.id} className="pj-agent" title={`${e.label}: ${live.agents[e.id]} جلسة شغّالة`}>
                <EngineLogo engine={e.id} size={14} />
                <bdi dir="ltr">{num(live.agents[e.id] ?? 0)}</bdi>
              </span>
            ))}
            وكلاء
          </span>
        </div>
        <button type="button" className="icon-btn pj-play" aria-label="فتح في مساحة العمل" title="فتح في مساحة العمل" disabled={!props.connected || !p.exists} onClick={props.onOpen}>
          <IconPlay size={18} />
        </button>
      </div>
    </article>
  );
}

/** مستودع على GitHub بدون نسخة محلية مسجّلة */
function RemoteCard(props: {
  r: GithubRemoteRepo;
  now: number;
  connected: boolean;
  onHide: () => void;
  onOpen?: () => void;
  /** حالة النسخة المُدارة (لو بدأ تنزيلها) */
  clone?: ManagedCloneState;
  /** «تشغيل وكيل» / «مساحة العمل»: ينسخ أول مرة ثم يكمل */
  onUse?: (action: RemoteUse, confirmLarge?: boolean) => void;
  onCancelClone?: () => void;
  fresh?: boolean;
}) {
  const { r, clone } = props;
  const downloading = clone?.state === "running";
  return (
    <article className={`card pj-card pj-remote-card ${props.fresh ? "is-fresh" : ""}`} aria-label={r.nameWithOwner}>
      <header className="pj-head pj-rhead">
        <span className="pj-rico" aria-hidden="true">
          <IconFolder size={16} />
        </span>
        <h2 className="pj-name" title={r.nameWithOwner}>
          <bdi dir="ltr">
            <span className="pj-owner">{r.owner}/</span>
            {r.name}
          </bdi>
        </h2>
        {r.isPrivate && <span className="badge tone-warning">خاص</span>}
        {downloading && <span className="badge tone-warning">يتم التنزيل…</span>}
      </header>
      <p className="pj-desc pj-rdesc muted">{r.description || "بدون وصف."}</p>
      <div className="pj-meta">
        {r.defaultBranch && (
          <span className="pj-branch" dir="ltr" title="الفرع الافتراضي">
            <IconBranch size={13} />
            {r.defaultBranch}
          </span>
        )}
        {r.pushedAt > 0 && <span className="pj-when">آخر push {agoLabel(r.pushedAt, props.now)}</span>}
        <a className="pj-meta-link" href={`${r.htmlUrl}/pulls`} target="_blank" rel="noopener noreferrer" title="PRs المفتوحة على GitHub">
          <IconPullRequest size={13} />
          {r.openPrs === undefined ? "—" : num(r.openPrs)}
        </a>
        <a className="pj-meta-link" href={`${r.htmlUrl}/issues`} target="_blank" rel="noopener noreferrer" title="القضايا المفتوحة على GitHub">
          <IconWarn size={13} />
          {r.openIssues === undefined ? "—" : num(r.openIssues)}
        </a>
      </div>
      {downloading && (
        <div className="pj-progress" role="status">
          <progress max={100} value={clone.percent ?? 0} aria-label="تقدّم التنزيل" />
          <span className="muted small-text">
            يتم التنزيل لنسخة مُدارة… {num(clone.percent ?? 0)}%{clone.sizeBytes ? ` من ${sizeLabel(clone.sizeBytes)}` : ""}
          </span>
          <button type="button" className="btn small" onClick={props.onCancelClone}>
            إلغاء
          </button>
        </div>
      )}
      {clone?.state === "confirm" && (
        <p className="card-note" role="alert">
          المستودع كبير ({sizeLabel(clone.sizeBytes ?? 0)})، أكبر من 1 غيغابايت. تبي تنزّله؟{" "}
          <button type="button" className="btn small" onClick={() => props.onUse?.(pendingUse(r) ?? "agent", true)}>
            نزّله
          </button>
        </p>
      )}
      {clone?.state === "failed" && clone.error && (
        <p className="card-note" role="alert">
          تعذّر التنزيل: {clone.error}
        </p>
      )}
      <div className="pj-remote-actions">
        {props.onUse && (
          <button type="button" className="btn primary small" disabled={!props.connected || downloading} title="ينزّل نسخة مُدارة أول مرة ثم يبدأ جلسة" onClick={() => props.onUse!("agent")}>
            تشغيل وكيل
          </button>
        )}
        {props.onOpen && (
          <button type="button" className="btn small" disabled={!props.connected} title="تصفح بدون تنزيل" onClick={props.onOpen}>
            فتح
          </button>
        )}
        <CardMenu
          name={r.nameWithOwner}
          items={[
            ...(props.onUse ? [{ label: "مساحة العمل", icon: <IconFolder size={14} />, disabled: !props.connected || downloading, onClick: () => props.onUse!("workspace") }] : []),
            { label: "فتح على GitHub", icon: <IconExternal size={14} />, onClick: () => window.open(r.htmlUrl, "_blank", "noopener,noreferrer") },
            { label: "إخفاء من القائمة", icon: <IconTrash size={14} />, danger: true, disabled: !props.connected, onClick: props.onHide },
          ]}
        />
      </div>
    </article>
  );
}

/** «تشغيل وكيل» أو «مساحة العمل» على مشروع عن بعد */
export type RemoteUse = "agent" | "workspace";
/** الإجراء اللي ينتظر انتهاء التنزيل لكل مستودع (يبقى لين يكمل أو يفشل) */
const pendingUses = new Map<string, RemoteUse>();
const pendingUse = (r: GithubRemoteRepo) => pendingUses.get(r.nameWithOwner.toLowerCase());
export const rememberUse = (repo: string, use: RemoteUse) => pendingUses.set(repo.toLowerCase(), use);
export const takeUse = (repo: string) => {
  const u = pendingUses.get(repo.toLowerCase());
  pendingUses.delete(repo.toLowerCase());
  return u;
};

/** حالة القائمة التلقائية تحت الشريط (جلب جارٍ أو خطأ) */
function RemoteNote({ remote }: { remote: GithubRemoteState | null }) {
  if (!remote) return null;
  if (remote.error)
    return (
      <p className="card-note" role="alert">
        GitHub: {remote.error}
      </p>
    );
  if (remote.refreshing && !remote.fetchedAt)
    return (
      <p className="muted pj-note" role="status">
        جارٍ جلب مستودعات GitHub…
      </p>
    );
  return null;
}

/** بحث: أيقونة تتوسّع لحقل في مكانها (Esc أو تفريغه يطويه)، و«/» يركّز عليه */
function SearchButton({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const expanded = open || value !== "";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      setOpen(true);
      requestAnimationFrame(() => input.current?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className={`pj-search-x ${expanded ? "open" : ""}`}>
      <input
        ref={input}
        type="search"
        className="pj-search-input"
        placeholder="بحث بالاسم أو الوصف"
        aria-label="بحث بالاسم أو الوصف"
        tabIndex={expanded ? 0 : -1}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          if (e.target.value === "") setOpen(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onChange("");
            setOpen(false);
          }
        }}
        onBlur={() => {
          if (!value) setOpen(false);
        }}
      />
      <button
        type="button"
        className="icon-btn"
        title="بحث ( / )"
        aria-label="بحث"
        aria-expanded={expanded}
        onClick={() => {
          setOpen(true);
          requestAnimationFrame(() => input.current?.focus());
        }}
      >
        <IconSearch size={18} />
      </button>
    </div>
  );
}

/** تخصيص: المالك (متعدد) والخاص/العام، ونقطة على الأيقونة لو فيه تصفية فعّالة */
function CustomizeButton({ filters, owners, onChange, onReset }: { filters: ProjectFilters; owners: string[]; onChange: (patch: Partial<ProjectFilters>) => void; onReset: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const active = filtersActive(filters);
  const toggle = (o: string) => onChange({ owners: filters.owners.includes(o) ? filters.owners.filter((x) => x !== o) : [...filters.owners, o] });
  return (
    <div className="pj-custom" ref={box}>
      <button type="button" className="icon-btn" title="تخصيص" aria-label={active ? "تخصيص (فيه تصفية فعّالة)" : "تخصيص"} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <IconSliders size={18} />
        {active && <span className="pj-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="pj-pop" role="dialog" aria-label="تخصيص العرض">
          <div className="pj-pop-head">
            <button type="button" className="icon-btn small" title="إعادة ضبط" aria-label="إعادة ضبط" disabled={!active} onClick={onReset}>
              <IconRetry size={14} />
            </button>
            <strong>تخصيص العرض</strong>
          </div>
          {owners.length > 0 && (
            <fieldset className="pj-pop-group">
              <legend>المالك</legend>
              {owners.map((o) => (
                <label key={o} className="pj-check">
                  <input type="checkbox" checked={filters.owners.includes(o)} onChange={() => toggle(o)} />
                  <bdi dir="ltr">{o}</bdi>
                </label>
              ))}
            </fieldset>
          )}
          <fieldset className="pj-pop-group">
            <legend>الظهور</legend>
            {VISIBILITY_FILTERS.map((v) => (
              <label key={v.id} className="pj-check">
                <input type="radio" name="pj-vis" checked={filters.visibility === v.id} onChange={() => onChange({ visibility: v.id })} />
                {v.id === "all" ? "الكل" : v.label}
              </label>
            ))}
          </fieldset>
        </div>
      )}
    </div>
  );
}

/** «إضافة من رابط GitHub»: زر بلوحة منسدلة تحته؛ نقرة خارجها أو Esc تقفلها */
function LinkAddButton({ connected, render }: { connected: boolean; render: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="pj-custom" ref={box}>
      <button type="button" className="icon-btn" title="إضافة من رابط GitHub" aria-label="إضافة من رابط GitHub" aria-haspopup="dialog" aria-expanded={open} disabled={!connected} onClick={() => setOpen((v) => !v)}>
        <IconLink size={18} />
      </button>
      {open && render(() => setOpen(false))}
    </div>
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
  tab: ProjectsTab;
  onTab: (t: ProjectsTab) => void;
  /** «اربط GitHub»: يفتح الإعدادات */
  onOpenSettings: () => void;
  /** «إضافة مشروع محلي»: يفتح اختيار المجلد */
  onAddLocal: () => void;
  /** «إضافة من رابط GitHub»: لوحة منسدلة تحت الزر (تُبنى في App وتُغلق بـ close) */
  renderLinkPanel: (close: () => void) => React.ReactNode;
  /** «نقل لمجلد على جهازي» لنسخة مُدارة: يفتح اختيار المجلد الأب */
  onMoveManaged?: (p: ProjectEntry) => void;
  onOpenWorkspace: (p: ProjectEntry) => void;
  onOpenPending: (p: ProjectEntry) => void;
  onOpenTasks: (p: ProjectEntry) => void;
  /** فحوص المراجعة لكل مشروع (بمفتاحه) */
  reviewChecks?: Record<string, ReviewChecksState>;
  /** القائمة التلقائية من GitHub (null = ما وصلت بعد) */
  remote: GithubRemoteState | null;
  /** «فتح» مستودع عن بعد */
  onOpenRemote?: (r: GithubRemoteRepo) => void;
  /** «تشغيل وكيل»/«مساحة العمل» على مشروع عن بعد (ينزّل نسخة مُدارة أول مرة) */
  onUseRemote?: (r: GithubRemoteRepo, action: RemoteUse, confirmLarge?: boolean) => void;
  /** حالة النسخ المُدارة بـ owner/repo (حروف صغيرة) */
  managedClones?: Record<string, ManagedCloneState>;
}) {
  const [filters, setFilters] = useState<ProjectFilters>(DEFAULT_FILTERS);
  const setF = (patch: Partial<ProjectFilters>) => setFilters((f) => ({ ...f, ...patch }));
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
    if (!props.connected) return;
    send({ type: "projects-get" });
    send({ type: "github-remote-get" });
  }, [props.connected, send]);

  // تحديث حيّ لقائمة GitHub: كل 5 دقائق، وعند رجوع النافذة للتركيز؛ والخادم يستخدم كاش ETag ويحدّ الطلبات
  useEffect(() => {
    if (!props.connected) return;
    const ping = () => void send({ type: "github-remote-get" });
    const t = setInterval(ping, 5 * 60_000);
    const onVisible = () => document.visibilityState === "visible" && ping();
    window.addEventListener("focus", ping);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", ping);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [props.connected, send]);
  // مباشرة بعد أي نسخ مُدار انتهى أو مشروع انضاف
  const clonesDone = Object.values(props.managedClones ?? {}).filter((c) => c.state === "done").length;
  const liveMark = `${clonesDone}:${props.projects.length}`;
  const liveSeen = useRef<string | null>(null);
  useEffect(() => {
    if (!props.connected || !props.remote) return;
    if (liveSeen.current !== null && liveSeen.current !== liveMark) void send({ type: "github-remote-get", refresh: true });
    liveSeen.current = liveMark;
  }, [liveMark, props.connected, !!props.remote, send]); // eslint-disable-line react-hooks/exhaustive-deps
  // أي مشروع يظهر بعد أول تحميل يُبرَز لثواني
  const known = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!props.remote) return;
    const keys = [...props.projects.map((p) => p.key), ...(props.remote.repos ?? []).map((r) => `gh:${r.id}`)];
    if (known.current === null) {
      known.current = new Set(keys);
      return;
    }
    const added = keys.filter((k) => !known.current!.has(k));
    for (const k of added) known.current.add(k);
    if (!added.length) return;
    setFresh((f) => new Set([...f, ...added]));
    const t = setTimeout(() => setFresh((f) => new Set([...f].filter((k) => !added.includes(k)))), 4000);
    return () => clearTimeout(t);
  }, [props.projects, props.remote]);

  const remotes = useMemo(() => props.remote?.repos ?? [], [props.remote]);
  const tab = props.tab;
  const hiddenRepos = props.remote?.hidden ?? [];
  const q = filters.query.trim().toLowerCase();
  const hiddenShown = hiddenRepos.filter((h) => !q || h.nameWithOwner.toLowerCase().includes(q));
  const shown = useMemo(() => projectItems(props.projects, remotes, { ...filters, where: tab === "github" ? "remote" : tab === "local" ? "local" : "all" }), [props.projects, remotes, filters, tab]);
  const tabCount: Record<ProjectsTab, number> = { all: props.projects.length + remotes.length, local: props.projects.length, github: remotes.length, hidden: hiddenRepos.length };
  const visibleTabs = PROJECTS_TABS.filter((t) => t.id !== "hidden" || hiddenRepos.length > 0);
  // التبويب «مخفية» بدون عناصر: نرجع للكل
  useEffect(() => {
    if (tab === "hidden" && props.remote && hiddenRepos.length === 0) props.onTab("all");
  }, [tab, props.remote, hiddenRepos.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const owners = (props.remote?.owners ?? []).filter((o) => !props.remote?.excludedOwners.includes(o));
  const isWaiting = (p: ProjectEntry) => p.key in waiting && (p.git?.checkedAt ?? 0) <= waiting[p.key];
  const refresh = (p: ProjectEntry) => {
    setWaiting((w) => ({ ...w, [p.key]: p.git?.checkedAt ?? 0 }));
    void send({ type: "projects-refresh", path: p.dir });
  };

  return (
    <div className="page projects-page">
      <TopbarTabs label="المشاريع" active={tab} onChange={props.onTab} tabs={visibleTabs.map((t) => ({ id: t.id, label: <>{t.label} <span className="muted">({tabCount[t.id]})</span></>, domId: `pj-tab-${t.id}`, controls: "pj-panel" }))} />
      <div className="pj-bar">
        <div className="pj-actions" role="toolbar" aria-label="أدوات المشاريع">
          <SearchButton value={filters.query} onChange={(query) => setF({ query })} />
          {tab !== "hidden" && <CustomizeButton filters={filters} owners={owners} onChange={setF} onReset={() => setF({ owners: [], visibility: "all" })} />}
          <LinkAddButton connected={props.connected} render={props.renderLinkPanel} />
          <button type="button" className="icon-btn" title="إضافة مشروع محلي" aria-label="إضافة مشروع محلي" disabled={!props.connected} onClick={props.onAddLocal}>
            <IconFolderPlus size={18} />
          </button>
        </div>
      </div>

      {props.error && (
        <p className="card-note" role="alert">
          {props.error}
        </p>
      )}

      <RemoteNote remote={props.remote} />

      <div role="tabpanel" id="pj-panel" aria-labelledby={`pj-tab-${tab}`}>
      {tab === "hidden" ? (
        hiddenShown.length === 0 ? (
          <p className="muted sb-empty">ما فيه مستودعات مخفية{q ? <> تطابق «{filters.query.trim()}»</> : null}.</p>
        ) : (
          <div className="pj-grid">
            {hiddenShown.map((h) => (
              <article key={h.id} className="card pj-card">
                <h2 className="pj-name">
                  <bdi dir="ltr">{h.nameWithOwner}</bdi>
                </h2>
                <div className="pj-card-actions">
                  <button type="button" className="btn small" disabled={!props.connected} onClick={() => void send({ type: "github-remote-settings", unhide: h.id })}>
                    إظهار
                  </button>
                </div>
              </article>
            ))}
          </div>
        )
      ) : tab === "github" && props.remote?.signedOut ? (
        <div className="empty" role="status">
          <h2>GitHub غير مربوط</h2>
          <p>اربط حسابك لتظهر مستودعاتك هنا.</p>
          <button type="button" className="btn primary small" onClick={props.onOpenSettings}>
            اربط GitHub
          </button>
        </div>
      ) : tab === "github" && remotes.length === 0 && !q && filters.owners.length === 0 && filters.visibility === "all" ? (
        <div className="empty" role="status">
          <h2>ما فيه مستودعات عن بعد</h2>
          <p>كل مستودعاتك منسوخة على جهازك، أو ما انجلبت بعد. جرّب «تحديث» أو «استيراد من GitHub».</p>
        </div>
      ) : tab === "local" && props.projects.length === 0 && !q ? (
        <div className="empty" role="status">
          <h2>ما فيه مشاريع محلية</h2>
          <p>ابدأ جلسة في أي مجلد وتنضاف تلقائياً، أو أضف مجلداً محلياً الحين.</p>
          <button type="button" className="btn primary small" disabled={!props.connected} onClick={props.onAddLocal}>
            <IconFolderPlus size={14} />
            إضافة مشروع محلي
          </button>
        </div>
      ) : tab === "all" && props.projects.length === 0 && remotes.length === 0 ? (
        <div className="empty" role="status">
          <h2>ما فيه مشاريع بعد</h2>
          <p>ابدأ جلسة في أي مجلد وتنضاف تلقائياً، أو أضف مجلداً محلياً الحين.</p>
          <button type="button" className="btn primary small" disabled={!props.connected} onClick={props.onAddLocal}>
            <IconFolderPlus size={14} />
            إضافة مشروع محلي
          </button>
        </div>
      ) : shown.length === 0 ? (
        <p className="muted sb-empty">ما فيه مشاريع تطابق التصفية{filters.query.trim() ? <> «{filters.query.trim()}»</> : null}.</p>
      ) : (
        <div className="pj-grid">
          {shown.map((it) => {
            if (it.kind === "remote") {
              const r = it.r;
              return <RemoteCard key={it.key} fresh={fresh.has(it.key)} r={r} now={now} connected={props.connected} onHide={() => void send({ type: "github-remote-settings", hide: r.id })} {...(props.onOpenRemote ? { onOpen: () => props.onOpenRemote!(r) } : {})} clone={props.managedClones?.[r.nameWithOwner.toLowerCase()]} {...(props.onUseRemote ? { onUse: (a: RemoteUse, big?: boolean) => props.onUseRemote!(r, a, big) } : {})} onCancelClone={() => void send({ type: "github-managed-cancel", repo: r.nameWithOwner })} />;
            }
            const p = it.p;
            return (
            <ProjectCard
              key={p.key}
              fresh={fresh.has(p.key)}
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
              onOpenFolder={() => void send({ type: "project-open-folder", path: p.dir })}
              {...(props.onMoveManaged && p.managed ? { onMove: () => props.onMoveManaged!(p) } : {})}
              {...(p.managed
                ? {
                    onDeleteManaged: () => {
                      if (window.confirm(`تحذف النسخة المُدارة لـ ${p.managed!.repo} من جهازك؟ المشروع يرجع «عن بعد»، والعقل والمهام تبقى. ما تنحذف لو فيها شغل ما اندفع لـ GitHub.`)) void send({ type: "managed-delete", path: p.dir });
                    },
                  }
                : {})}
            />
            );
          })}
        </div>
      )}
      </div>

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
