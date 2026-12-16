/**
 * مساحة العمل (docs/seework-design/stitch/seework_4): الجلسة المفتوحة ومشروعها ببيانات Kecode الحقيقية.
 * - الخطوات: مراحل الجلسة الفعلية (المحادثة، والتعديلات، والفحوص، والمراجعة) بدل خطوات مكتوبة يدوياً في التصميم.
 * - نسبة التقدّم ما يعرفها Kecode، فالشريط يبيّن الحالة (شغّال أو ينتظر) بدون رقم.
 */
import { useEffect, useMemo, useState } from "react";
import { ENGINES, type ClientCommand, type SessionInfo } from "@kecode/shared";
import { diffCounts, diffText } from "../DiffView";
import type { ChangesInfo, FeedItem, TasksInfo } from "../useServer";
import { isActiveSession, projectDir, projectKey } from "../sidebarModel";
import { activeWorktree } from "../sessionUi";
import { EngineIcon } from "../icons";
import { Ms } from "./Ms";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const CARD = "rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low";
const BGC = "bg-light-surface-container dark:bg-dark-surface-container";
const engineLabel = (engine: string) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

type FileFilter = "all" | "modified" | "added" | "deleted";

export function SwWorkspace(props: {
  active?: SessionInfo;
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  titleOf: (s: SessionInfo) => string;
  changes?: ChangesInfo;
  tasks: Record<string, TasksInfo | undefined>;
  send: (cmd: ClientCommand) => boolean | void;
  onOpenSession: (id: string) => void;
  onMerge: () => void;
  onChat: () => void;
  onBack: () => void;
}) {
  const s = props.active;
  const worktree = !!s && activeWorktree(s) && !props.lost[s.id];
  useEffect(() => {
    if (s && worktree) props.send({ type: "get-changes", sessionId: s.id });
  }, [s?.id, worktree]); // eslint-disable-line react-hooks/exhaustive-deps
  const project = s ? projectKey(projectDir(s)) : null;
  const peers = project ? props.sessions.filter((x) => projectKey(projectDir(x)) === project && !props.lost[x.id]) : [];
  const active = peers.filter(isActiveSession);
  const tasks = (project && Object.values(props.tasks).find((t) => t && projectKey(t.dir) === project)?.tasks) || [];
  const files = props.changes?.files ?? [];
  const stats = useMemo(() => files.map((f) => (f.binary || f.truncated ? { added: 0, removed: 0 } : diffCounts(f.before, f.after))), [files]);
  const added = stats.reduce((n, x) => n + x.added, 0);
  const removed = stats.reduce((n, x) => n + x.removed, 0);
  const feed = s ? props.feeds[s.id] ?? [] : [];
  const pending = feed.filter((it) => (it.kind === "edit" || it.kind === "request" || it.kind === "question") && it.state === "pending").length;
  const lastChecks = [...feed].reverse().find((it): it is Extract<FeedItem, { kind: "checks" }> => it.kind === "checks");
  const steps = [
    { label: L.stepChat, done: feed.some((it) => it.kind === "user") },
    { label: L.stepEdits, done: feed.some((it) => it.kind === "edit" && (it.state === "approved")) || files.length > 0 },
    { label: L.stepChecks, done: !!lastChecks?.ok },
    { label: L.stepFinalReview, done: feed.some((it) => it.kind === "review" && it.ok) },
  ];
  const current = steps.findIndex((x) => !x.done);
  const [filter, setFilter] = useState<FileFilter>("all");
  const [mode, setMode] = useState<"diff" | "code">("diff");
  const [selected, setSelected] = useState<string | null>(null);
  const shown = files.map((f, i) => ({ f, st: stats[i]! })).filter(({ f }) => filter === "all" || f.status === filter);
  const sel = shown.find(({ f }) => f.path === selected) ?? shown[0];
  const count = (f: FileFilter) => (f === "all" ? files.length : files.filter((x) => x.status === f).length);
  const tab = (f: FileFilter, label: string) => (
    <button key={f} type="button" onClick={() => setFilter(f)} className={filter === f ? `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-sm py-gutter-xs font-label text-label-sm ${TS}` : `rounded-sm px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>{label} ({count(f)})</button>
  );
  const lines = sel && !sel.f.binary && !sel.f.truncated ? (mode === "diff" ? diffText(sel.f.before, sel.f.after).split("\n") : sel.f.after.split("\n")) : [];

  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-6xl mx-auto space-y-gutter-md">
        <section aria-label={L.sessionMetrics} className="grid grid-cols-2 lg:grid-cols-4 gap-gutter-md">
          <Metric label={L.activeSessionsTitle} value={active.length} side={<Ms n="bolt" className="text-[15px] text-success" />} />
          <Metric label={L.tasksRunning} value={tasks.filter((t) => t.sessionId && !t.doneAt).length} side={<Ms n="checklist" className={`text-[15px] ${TV}`} />} />
          <Metric label={L.filesChanged} value={files.length} side={<span dir="ltr" className="font-mono text-mono-sm text-on-success-container bg-success-container px-gutter-xs rounded-sm tabular-nums">+{added} / -{removed}</span>} />
          <Metric label={L.needsApproval} value={pending} side={<Ms n="verified_user" className="text-[15px] text-warning" />} />
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-md">
          <div className="lg:col-span-4 space-y-gutter-md">
            <section aria-label={L.agentsAndSessions} data-sw-glass="panel" className={`${CARD} p-gutter-md space-y-gutter-sm`}>
              <div className="flex items-center justify-between">
                <h2 className={`font-title text-title-md ${TS}`}>{L.agentsAndSessions}</h2>
                <span className={`font-label text-label-sm ${TV}`}>{L.activeCount(active.length)}</span>
              </div>
              <div className="space-y-gutter-sm">
                {peers.map((x) => {
                  const selectedAgent = x.id === s?.id;
                  const waiting = x.status === "awaiting-approval" || x.status === "awaiting-answer";
                  return (
                    <button key={x.id} type="button" onClick={() => props.onOpenSession(x.id)} className={selectedAgent ? `w-full text-start rounded-sm border border-light-outline dark:border-dark-outline ${BGC} p-gutter-sm space-y-gutter-xs` : "w-full text-start rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest p-gutter-sm space-y-gutter-xs"}>
                      <div className="flex items-center justify-between gap-gutter-sm">
                        <div className="flex items-center gap-gutter-xs">
                          <EngineIcon engine={x.engine} size={14} />
                          <span className={`font-label text-label-lg ${TS}`}>{engineLabel(x.engine)}</span>
                        </div>
                        {waiting
                          ? <span className="rounded-sm bg-warning-container px-gutter-xs py-gutter-xs font-label text-label-sm text-on-warning-container">{L.awaitingApproval}</span>
                          : x.status === "running" ? <span className="rounded-sm bg-success-container px-gutter-xs py-gutter-xs font-label text-label-sm text-on-success-container">{L.running}</span>
                            : <span className={`font-label text-label-sm ${TV}`}>{L.stopped}</span>}
                      </div>
                      <p className={`font-body text-body-sm ${TV} truncate`}>{props.titleOf(x)}</p>
                      <div className={`h-1.5 w-full rounded-sm ${selectedAgent ? "bg-light-surface-container-low dark:bg-dark-surface-container-low" : BGC} overflow-hidden`}>
                        <div className={`h-full ${waiting ? "w-full bg-warning" : x.status === "running" ? "w-full bg-light-primary dark:bg-dark-primary" : "w-0"}`} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            <section aria-label={L.currentTasks} data-sw-glass="panel" className={`${CARD} p-gutter-md space-y-gutter-sm`}>
              <h2 className={`font-title text-title-md ${TS}`}>{L.currentTasks}</h2>
              <ul className="space-y-gutter-sm font-body text-body-sm">
                {tasks.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-gutter-sm">
                    <span className={`flex items-center gap-gutter-xs ${t.doneAt || t.sessionId ? TS : TV} min-w-0`}>
                      <Ms n={t.doneAt ? "check_circle" : t.sessionId ? "pending" : "radio_button_unchecked"} className={`text-[14px] ${t.doneAt ? "text-success" : t.sessionId ? "text-warning" : ""}`} />
                      <span className="truncate">{t.title}</span>
                    </span>
                    <span className={`font-label text-label-sm ${TV} shrink-0`}>{t.doneAt ? L.completed : t.sessionId ? L.taskOngoing : L.taskNext}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <div className="lg:col-span-8 space-y-gutter-md">
            <section aria-label={L.sessionProgress} data-sw-glass="panel" className={`${CARD} p-gutter-md`}>
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <div className="flex flex-wrap items-center gap-gutter-xs">
                  {steps.map((st, i) => st.done ? (
                    <span key={st.label} className="inline-flex items-center gap-gutter-xs rounded-sm bg-success-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-success-container"><Ms n="check" className="text-[13px]" /> {st.label}</span>
                  ) : i === current ? (
                    <span key={st.label} className={`inline-flex items-center gap-gutter-xs rounded-sm border border-light-outline dark:border-dark-outline ${BGC} px-gutter-sm py-gutter-xs font-label text-label-sm ${TS}`}>{st.label}</span>
                  ) : (
                    <span key={st.label} className={`inline-flex items-center gap-gutter-xs rounded-sm ${BGC} px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>{st.label}</span>
                  ))}
                </div>
                <span className={`font-label text-label-sm ${TV}`}>{current === -1 ? L.allSteps : L.stepOf(current + 1, steps.length)}</span>
              </div>
            </section>

            <section aria-label={L.changedFiles} data-sw-glass="panel" className={`${CARD} overflow-hidden`}>
              <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm">
                <div className="flex items-center gap-gutter-xs">
                  {tab("all", L.all)}
                  {tab("modified", L.modified)}
                  {tab("added", L.added)}
                  {tab("deleted", L.deleted)}
                </div>
                <div className={`inline-flex rounded-sm border border-light-outline-variant dark:border-dark-outline-variant ${BGC} p-gutter-xs gap-gutter-xs`}>
                  <button type="button" onClick={() => setMode("diff")} className={mode === "diff" ? `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-sm py-gutter-xs font-label text-label-sm ${TS}` : `rounded-sm px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>Diff</button>
                  <button type="button" onClick={() => setMode("code")} className={mode === "code" ? `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-sm py-gutter-xs font-label text-label-sm ${TS}` : `rounded-sm px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>{L.currentCode}</button>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12">
                <div className="md:col-span-5 border-b md:border-b-0 md:border-e border-light-outline-variant dark:border-dark-outline-variant divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                  {shown.map(({ f, st }) => {
                    const on = f.path === sel?.f.path;
                    return (
                      <button key={f.path} type="button" onClick={() => setSelected(f.path)} className={on ? `w-full px-gutter-md py-gutter-sm ${BGC} flex items-center justify-between text-start` : "w-full px-gutter-md py-gutter-sm hover:bg-light-surface-container dark:hover:bg-dark-surface-container flex items-center justify-between text-start"}>
                        <span dir="ltr" className={`font-mono text-mono-sm ${on ? TS : TV} truncate`}>{f.path}</span>
                        <span dir="ltr" className="font-mono text-mono-sm text-on-success-container shrink-0">+{st.added} -{st.removed}</span>
                      </button>
                    );
                  })}
                </div>
                <div dir="ltr" className="md:col-span-7 bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest p-gutter-md font-mono text-mono-sm space-y-gutter-xs overflow-x-auto max-h-[420px] overflow-y-auto">
                  {sel?.f.binary && <p className={TV}>Binary file</p>}
                  {sel?.f.truncated && <p className={TV}>File too large to show</p>}
                  {lines.slice(0, 400).map((l, i) => {
                    if (mode === "code") return <p key={i} className={`${TS} whitespace-pre`}>{l || " "}</p>;
                    if (l.startsWith("+")) return <p key={i} className="rounded-sm bg-success-container text-on-success-container px-gutter-xs whitespace-pre">{l}</p>;
                    if (l.startsWith("-")) return <p key={i} className="rounded-sm bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container px-gutter-xs whitespace-pre">{l}</p>;
                    return <p key={i} className={`${TV} whitespace-pre`}>{l}</p>;
                  })}
                </div>
              </div>
            </section>

            <section aria-label={L.reviewAndMerge} data-sw-glass="panel" className={`${CARD} p-gutter-md flex flex-wrap items-center justify-between gap-gutter-md`}>
              <div className="space-y-gutter-xs">
                <div className="flex items-center gap-gutter-sm">
                  <h2 className={`font-title text-title-md ${TS}`}>{L.reviewAndMerge}</h2>
                  {worktree && files.length > 0
                    ? <span className="rounded-sm bg-success-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-success-container">{L.readyToApprove}</span>
                    : <span className={`rounded-sm ${BGC} px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>{worktree ? L.noChanges : L.noIsolatedCopy}</span>}
                </div>
                {lastChecks && (
                  <div className={`flex flex-wrap items-center gap-gutter-md font-label text-label-sm ${TV}`}>
                    {lastChecks.results.map((r) => (
                      <span key={r.command} className="inline-flex items-center gap-gutter-xs" dir="ltr">
                        <Ms n={r.ok ? "check_circle" : "error"} className={`text-[13px] ${r.ok ? "text-success" : "text-light-error dark:text-dark-error"}`} /> {r.command}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-gutter-xs">
                <button type="button" title={L.rejectMergeAsk} aria-label={L.rejectMerge} onClick={props.onChat} className={`inline-flex size-8 items-center justify-center rounded ${TV} hover:bg-light-error-container dark:hover:bg-dark-error-container hover:text-light-on-error-container dark:hover:text-dark-on-error-container transition-colors duration-state-change`}>
                  <Ms n="close" className="text-[16px]" />
                </button>
                <button type="button" title={L.postpone} aria-label={L.postpone} onClick={props.onBack} className={`inline-flex size-8 items-center justify-center rounded ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors duration-state-change`}>
                  <Ms n="schedule" className="text-[16px]" />
                </button>
                <button type="button" title={L.approveMerge} aria-label={L.approveMerge} disabled={!worktree || !files.length} onClick={props.onMerge} className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors duration-state-change disabled:opacity-40">
                  <Ms n="check" className="text-[16px]" />
                </button>
              </div>
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}

function Metric(props: { label: string; value: number; side: React.ReactNode }) {
  return (
    <div data-sw-glass="panel" className={`${CARD} px-gutter-md py-gutter-sm flex items-center justify-between`}>
      <div>
        <p className={`font-label text-label-sm ${TV}`}>{props.label}</p>
        <p className={`font-title text-headline-md ${TS} tabular-nums`}>{props.value}</p>
      </div>
      {props.side}
    </div>
  );
}
