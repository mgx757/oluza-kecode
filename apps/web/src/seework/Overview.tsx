/**
 * نظرة عامة (docs/seework-design/stitch/seework_2): markup التصميم ببيانات SeeWork الحقيقية.
 * اللي ما له بيانات في SeeWork (رسائل الفريق) ينعرض من آخر ردود الوكلاء، والباقي من الجلسات والمشاريع والطلبات.
 */
import { useMemo, useState } from "react";
import { ENGINES, isReadRequest, sensitiveTargets, type ClientCommand, type SessionInfo } from "@seework/shared";
import type { FeedItem, TasksInfo } from "../useServer";
import { groupProjects, isActiveSession, relTime } from "../sidebarModel";
import { extraCommandInput, requestCommand, requestPath, requestRisks } from "../risk";
import { guardDecision, useArmed } from "../armDelay";
import { EngineIcon } from "../icons";
import { hasHiddenChars, HiddenCharsWarning, Reveal } from "../hiddenChars";
import { Ms } from "./Ms";
import type { SessionNotice, SwPage } from "./Shell";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const CARD = "rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low";
const HEAD = "px-gutter-md py-gutter-sm border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between";
const DIVIDE = "divide-y divide-light-outline-variant dark:divide-dark-outline-variant";
const BAR_HEIGHTS = ["h-2", "h-4", "h-6", "h-8", "h-10", "h-12", "h-14", "h-16", "h-20", "h-24"];
const TIPS_KEY = "seework.overviewTipsHidden";
const RANGE_KEY = "seework.overviewActivityRange";
const GRID_COLS: Record<number, string> = { 6: "grid-cols-6", 7: "grid-cols-7", 8: "grid-cols-8" };
type Range = "now" | "today" | "week";
const RANGES: Array<{ id: Range; label: string; sub: string }> = [
  { id: "now", get label() { return L.rangeNow; }, get sub() { return L.rangeNowSub; } },
  { id: "today", get label() { return L.rangeToday; }, get sub() { return L.rangeTodaySub; } },
  { id: "week", get label() { return L.rangeWeek; }, get sub() { return L.rangeWeekSub; } },
];
const hourLabel = (h: number) => L.hour(h);

type Decision = { session: SessionInfo; item: Extract<FeedItem, { kind: "edit" | "request" }> };

const engineLabel = (engine: string) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

export function SwOverview(props: {
  sessions: SessionInfo[];
  notices: SessionNotice[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  titleOf: (s: SessionInfo) => string;
  tasks: Record<string, TasksInfo | undefined>;
  send: (cmd: ClientCommand) => boolean | void;
  onPage: (p: SwPage) => void;
  onOpenSession: (id: string) => void;
  onOpenProject: (dir: string) => void;
  /** الجوال (design/stitch-phone/seework_2): عمود واحد بترتيب التصميم */
  phone?: boolean;
}) {
  const now = Date.now();
  const projects = useMemo(() => groupProjects(props.sessions), [props.sessions]);
  const live = props.sessions.filter((s) => !props.lost[s.id]);
  const waiting = live.filter((s) => s.status === "awaiting-approval" || s.status === "awaiting-answer");
  const active = live.filter(isActiveSession);
  const github = projects.filter((p) => p.sessions.some((s) => !!s.workspace?.pr)).length;
  const local = projects.length - github;
  const allTasks = Object.values(props.tasks).flatMap((t) => t?.tasks ?? []);
  const openTasks = allTasks.filter((t) => !t.doneAt);
  const inProgress = openTasks.filter((t) => t.sessionId).length;
  const decisions: Decision[] = useMemo(() => {
    const out: Decision[] = [];
    for (const s of live) {
      for (const it of props.feeds[s.id] ?? []) {
        if ((it.kind === "edit" || it.kind === "request") && it.state === "pending" && !it.submitted) out.push({ session: s, item: it });
      }
    }
    return out;
  }, [live, props.feeds]); // eslint-disable-line react-hooks/exhaustive-deps
  const decision = decisions[0];
  const decisionTitle = (d: Decision) => (d.item.kind === "request" ? L.runTool(d.item.request.tool) : d.item.edit.more?.length ? L.editFiles(d.item.edit.more.length + 1) : L.editOneFile);

  // النشاط: الجلسات حسب آخر نشاط لكل جلسة، على ثلاث مدد (آخر ساعة، اليوم، آخر 7 أيام)
  const [range, setRange] = useState<Range>(() => {
    try {
      const v = localStorage.getItem(RANGE_KEY);
      return v === "now" || v === "today" || v === "week" ? v : "week";
    } catch {
      return "week";
    }
  });
  const pickRange = (r: Range) => {
    setRange(r);
    try {
      localStorage.setItem(RANGE_KEY, r);
    } catch {
      /* التخزين ممنوع */
    }
  };
  const bars = useMemo(() => {
    const count = (from: number, to: number) => props.sessions.filter((s) => s.lastActivity >= from && s.lastActivity < to).length;
    const out: Array<{ label: string; count: number; current: boolean }> = [];
    if (range === "now") {
      const step = 10 * 60_000;
      for (let i = 5; i >= 0; i--) {
        const to = now - i * step;
        out.push({ label: i === 0 ? L.now : L.minutesBack(i * 10), count: count(to - step, i === 0 ? Infinity : to), current: i === 0 });
      }
      return out;
    }
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    if (range === "today") {
      const nowHour = new Date(now).getHours();
      for (let h = 0; h < 24; h += 3) {
        const from = start.getTime() + h * 3_600_000;
        out.push({ label: hourLabel(h), count: count(from, from + 3 * 3_600_000), current: nowHour >= h && nowHour < h + 3 });
      }
      return out;
    }
    for (let i = 6; i >= 0; i--) {
      const from = start.getTime() - i * 86_400_000;
      out.push({ label: L.day(new Date(from).getDay())!, count: count(from, from + 86_400_000), current: i === 0 });
    }
    return out;
  }, [props.sessions, range, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const max = Math.max(1, ...bars.map((d) => d.count));
  const total = bars.reduce((n, d) => n + d.count, 0);
  const rangeInfo = RANGES.find((r) => r.id === range)!;

  // آخر ردود الوكلاء (من السجلات المحمّلة)
  const updates = useMemo(() => {
    const out: Array<{ id: string; who: string; when: string; text: string }> = [];
    for (const s of [...props.sessions].sort((a, b) => b.lastActivity - a.lastActivity)) {
      const last = [...(props.feeds[s.id] ?? [])].reverse().find((it): it is Extract<FeedItem, { kind: "assistant" }> => it.kind === "assistant");
      if (!last) continue;
      const text = last.text.replace(/\s+/g, " ").trim();
      out.push({ id: s.id, who: engineLabel(s.engine), when: relTime(s.lastActivity, now), text: text.length > 140 ? `${text.slice(0, 139)}…` : text });
      if (out.length === 3) break;
    }
    return out;
  }, [props.sessions, props.feeds]); // eslint-disable-line react-hooks/exhaustive-deps

  const [tipsHidden, setTipsHidden] = useState(() => {
    try {
      return localStorage.getItem(TIPS_KEY) === "1";
    } catch {
      return false;
    }
  });
  const hideTips = () => {
    setTipsHidden(true);
    try {
      localStorage.setItem(TIPS_KEY, "1");
    } catch {
      /* التخزين ممنوع */
    }
  };
  const tips = [
    { done: projects.length > 0, text: L.tipLink },
    { done: props.sessions.length > 0, text: L.tipChat },
    { done: props.sessions.some((s) => !!s.workspace?.pr), text: L.tipMerge },
  ];

  if (props.phone) {
    return (
      <main className="flex-1 min-w-0 overflow-y-auto overscroll-contain px-gutter-md py-gutter-md space-y-gutter-md bg-light-surface dark:bg-dark-surface">
        <section aria-label={L.workStats} className="grid grid-cols-2 gap-gutter-sm">
          <Kpi compact label={L.projects} icon="folder_open" value={projects.length} note={L.localAndGithub(local, github)} />
          <Kpi compact label={L.sessions} icon="chat_bubble" value={props.sessions.length} note={L.activeSessions(active.length)} />
          <Kpi compact label={L.openTasks} icon="checklist" value={openTasks.length} note={L.tasksInProgress(inProgress)} />
          <Kpi compact label={L.awaitingYou} icon="verified_user" iconClass="text-warning" value={decisions.length || waiting.length} note={decision ? decisionTitle(decision) : L.noRequests} />
        </section>

        {decision && <PendingDecision phone key={decision.item.key} decision={decision} title={decisionTitle(decision)} send={props.send} onOpen={() => props.onOpenSession(decision.session.id)} />}

        <section aria-label={L.now} data-sw-glass="panel" className={CARD}>
          <div className={HEAD}>
            <div className="flex items-center gap-gutter-xs">
              <span className={`size-2 rounded-full ${active.length ? "bg-success" : "bg-light-outline dark:bg-dark-outline"}`} aria-hidden="true" />
              <h2 className={`font-title text-title-md ${TS}`}>{L.now}</h2>
            </div>
            <span className={`font-label text-label-sm ${TV}`}>{L.activeSessions(active.length)}</span>
          </div>
          <div className={DIVIDE}>
            {active.map((s) => (
              <button key={s.id} type="button" onClick={() => props.onOpenSession(s.id)} className="w-full min-h-11 text-start p-gutter-md space-y-gutter-xs">
                <div className="flex items-center justify-between gap-gutter-sm">
                  <span className={`font-label text-label-lg ${TS} truncate`} dir="auto">{props.titleOf(s)}</span>
                  {s.status === "running"
                    ? <span className="shrink-0 rounded-sm bg-success-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-success-container">{L.inProgress}</span>
                    : <span className="shrink-0 rounded-sm bg-warning-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-warning-container">{L.awaitingDecision}</span>}
                </div>
                <span className={`inline-flex items-center gap-gutter-xs rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-0.5 font-label text-label-sm ${TV}`}>
                  <EngineIcon engine={s.engine} size={12} />
                  <span>{engineLabel(s.engine)}</span>
                </span>
                <p className={`font-body text-body-sm ${TV} truncate`} dir="ltr">{s.workspace?.originalDir ?? s.cwd}</p>
              </button>
            ))}
          </div>
        </section>

        <section aria-label={L.activity} data-sw-glass="panel" className={`${CARD} p-gutter-md`}>
          <div className="flex items-center justify-between mb-gutter-md">
            <div>
              <h2 className={`font-title text-title-md ${TS}`}>{rangeInfo.label}</h2>
              <p className={`font-body text-body-sm ${TV}`}>{rangeInfo.sub}</p>
            </div>
            <span className={`font-mono text-mono-sm ${TS} tabular-nums`} dir="ltr">{total} sessions</span>
          </div>
          <div role="tablist" aria-label={L.activityRange} className="grid grid-cols-3 gap-gutter-xs mb-gutter-sm rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container p-gutter-xs">
            {RANGES.map((r) => (
              <button key={r.id} type="button" role="tab" aria-selected={range === r.id} onClick={() => pickRange(r.id)} className={range === r.id ? `min-h-11 rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-sm font-label text-label-sm ${TS}` : `min-h-11 rounded-sm px-gutter-sm font-label text-label-sm ${TV}`}>{r.label}</button>
            ))}
          </div>
          <div className={`grid ${GRID_COLS[bars.length]} gap-gutter-xs items-end h-36 pt-gutter-sm`}>
            {bars.map((d, i) => {
              const h = BAR_HEIGHTS[Math.max(0, Math.round((d.count / max) * (BAR_HEIGHTS.length - 1)))]!;
              const top = d.count === max && d.count > 0;
              return (
                <div key={i} className="flex flex-col items-center gap-gutter-xs h-full justify-end min-w-0">
                  <span className={`font-mono text-mono-sm ${TV} tabular-nums`}>{d.count}</span>
                  <div className={`w-full max-w-[20px] ${d.count ? h : "h-1"} rounded-t-sm ${top || d.current ? "bg-light-primary dark:bg-dark-primary" : "bg-light-surface-container-highest dark:bg-dark-surface-container-highest"}${d.current && !top ? " opacity-80" : ""}`} />
                  <span className={`font-label text-label-sm ${TV} whitespace-nowrap`}>{d.label}</span>
                </div>
              );
            })}
          </div>
        </section>

        <section aria-label={L.activeProjects} data-sw-glass="panel" className={CARD}>
          <div className={HEAD}>
            <h2 className={`font-title text-title-md ${TS}`}>{L.projects}</h2>
            <button type="button" onClick={() => props.onPage("projects")} className={`min-h-11 min-w-11 -my-gutter-sm font-label text-label-sm ${TV}`}>{L.viewAll}</button>
          </div>
          <div className={DIVIDE}>
            {projects.slice(0, 3).map((p) => {
              const branch = p.sessions.find((s) => s.workspace?.branch)?.workspace?.branch;
              return (
                <div key={p.key} className="ps-gutter-md pe-gutter-xs py-gutter-xs flex items-center justify-between gap-gutter-md">
                  <div className="flex items-center gap-gutter-sm min-w-0">
                    <Ms n="folder" className={`text-icon-md ${TV}`} />
                    <div className="min-w-0">
                      <p className={`font-label text-label-lg ${TS} truncate`} dir="auto">{p.name}</p>
                      <p className={`font-mono text-mono-sm ${TV} truncate`} dir="ltr">{branch ? `${branch} · ` : ""}{p.sessions.length} {p.sessions.length === 1 ? "session" : "sessions"}</p>
                    </div>
                  </div>
                  <button type="button" title={L.open} aria-label={L.open} onClick={() => props.onOpenProject(p.dir)} className={`inline-flex size-11 shrink-0 items-center justify-center rounded-sm ${TV}`}>
                    <Ms n="open_in_new" className="text-icon-md" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        <section aria-label={L.teamMessages} data-sw-glass="panel" className={CARD}>
          <div className={HEAD}>
            <h2 className={`font-title text-title-md ${TS}`}>{L.teamMessages}</h2>
            <span className={`font-label text-label-sm ${TV}`}>{L.updates}</span>
          </div>
          <div className={DIVIDE}>
            {updates.map((u) => (
              <button key={u.id} type="button" onClick={() => props.onOpenSession(u.id)} className="w-full min-h-11 text-start p-gutter-md space-y-gutter-xs">
                <div className="flex items-center justify-between">
                  <span className={`font-label text-label-lg ${TS}`}>{u.who}</span>
                  <span className={`font-label text-label-sm ${TV}`}>{u.when}</span>
                </div>
                <p className={`font-body text-body-sm ${TV}`} dir="auto">{u.text}</p>
              </button>
            ))}
          </div>
        </section>

        {!tipsHidden && (
          <section aria-label={L.getStarted} data-sw-glass="panel" className={`${CARD} ps-gutter-md pe-gutter-xs py-gutter-xs space-y-gutter-xs`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-gutter-xs">
                <Ms n="lightbulb" className={`text-icon-md ${TV}`} />
                <h2 className={`font-title text-title-md ${TS}`}>{L.getStarted}</h2>
              </div>
              <button type="button" aria-label={L.hideTips} onClick={hideTips} className={`inline-flex size-11 items-center justify-center rounded-sm ${TV}`}>
                <Ms n="close" className="text-icon-md" />
              </button>
            </div>
            <ul className={`space-y-gutter-xs pb-gutter-sm pe-gutter-sm font-body text-body-sm ${TV}`}>
              {tips.map((t) => (
                <li key={t.text} className="flex items-center gap-gutter-sm">
                  <Ms n={t.done ? "check_circle" : "radio_button_unchecked"} className={`text-icon-sm ${t.done ? "text-success" : TV}`} />
                  <span>{t.text}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    );
  }

  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-6xl mx-auto space-y-gutter-lg">
        <section aria-label={L.workStats} className="grid grid-cols-2 lg:grid-cols-4 gap-gutter-md">
          <Kpi label={L.projects} icon="folder_open" value={projects.length} note={L.localAndGithub(local, github)} />
          <Kpi label={L.sessions} icon="chat_bubble" value={props.sessions.length} note={L.activeSessions(active.length)} />
          <Kpi label={L.openTasks} icon="checklist" value={openTasks.length} note={L.tasksInProgress(inProgress)} />
          <Kpi label={L.awaitingYou} icon="verified_user" iconClass="text-warning" value={decisions.length || waiting.length} note={decision ? decisionTitle(decision) : L.noRequests} />
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg">
          <div className="lg:col-span-7 space-y-gutter-lg">
            <section aria-label={L.now} data-sw-glass="panel" className={CARD}>
              <div className={HEAD}>
                <div className="flex items-center gap-gutter-xs">
                  <span className={`size-2 rounded-full ${active.length ? "bg-success" : "bg-light-outline dark:bg-dark-outline"}`} aria-hidden="true" />
                  <h2 className={`font-title text-title-md ${TS}`}>{L.now}</h2>
                </div>
                <span className={`font-label text-label-sm ${TV}`}>{L.activeSessions(active.length)}</span>
              </div>
              <div className={DIVIDE}>
                {active.map((s) => (
                  <button key={s.id} type="button" onClick={() => props.onOpenSession(s.id)} className="w-full text-start p-gutter-md flex items-start justify-between gap-gutter-md hover:bg-light-surface-container dark:hover:bg-dark-surface-container">
                    <div className="space-y-gutter-xs min-w-0">
                      <div className="flex items-center gap-gutter-sm">
                        <span className={`font-label text-label-lg ${TS} truncate`}>{props.titleOf(s)}</span>
                        <span className={`inline-flex items-center gap-gutter-xs rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm py-gutter-xs font-label text-label-sm ${TV}`}>
                          <EngineIcon engine={s.engine} size={12} />
                          <span>{engineLabel(s.engine)}</span>
                        </span>
                      </div>
                      <p className={`font-body text-body-sm ${TV} truncate`} dir="ltr">{s.workspace?.originalDir ?? s.cwd}</p>
                    </div>
                    {s.status === "running"
                      ? <span className="shrink-0 rounded-sm bg-success-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-success-container">{L.inProgress}</span>
                      : <span className="shrink-0 rounded-sm bg-warning-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-warning-container">{L.awaitingDecision}</span>}
                  </button>
                ))}
              </div>
            </section>

            <section aria-label={L.activeProjects} data-sw-glass="panel" className={CARD}>
              <div className={HEAD}>
                <h2 className={`font-title text-title-md ${TS}`}>{L.projects}</h2>
                <button type="button" onClick={() => props.onPage("projects")} className={`font-label text-label-sm ${TV} hover:text-light-on-surface dark:hover:text-dark-on-surface`}>{L.viewAll}</button>
              </div>
              <div className={DIVIDE}>
                {projects.slice(0, 3).map((p) => {
                  const branch = p.sessions.find((s) => s.workspace?.branch)?.workspace?.branch;
                  return (
                    <div key={p.key} className="px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-md">
                      <div className="flex items-center gap-gutter-sm min-w-0">
                        <Ms n="folder" className={`text-icon-md ${TV}`} />
                        <div className="min-w-0">
                          <p className={`font-label text-label-lg ${TS}`}>{p.name}</p>
                          <p className={`font-mono text-mono-sm ${TV}`} dir="ltr">{branch ? `${branch} · ` : ""}{p.sessions.length} {p.sessions.length === 1 ? "session" : "sessions"}</p>
                        </div>
                      </div>
                      <button type="button" title={L.open} aria-label={L.open} onClick={() => props.onOpenProject(p.dir)} className={`inline-flex size-7 items-center justify-center rounded-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
                        <Ms n="open_in_new" className="text-icon-md" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            <section aria-label={L.activity} data-sw-glass="panel" className={`${CARD} p-gutter-md`}>
              <div className="flex flex-wrap items-start justify-between gap-gutter-sm mb-gutter-md">
                <div>
                  <h2 className={`font-title text-title-md ${TS}`}>{rangeInfo.label}</h2>
                  <p className={`font-body text-body-sm ${TV}`}>{rangeInfo.sub} · <span className="font-mono text-mono-sm tabular-nums" dir="ltr">{total} sessions</span></p>
                </div>
                <div role="tablist" aria-label={L.activityRange} className="inline-flex rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container p-gutter-xs gap-gutter-xs">
                  {RANGES.map((r) => (
                    <button key={r.id} type="button" role="tab" aria-selected={range === r.id} onClick={() => pickRange(r.id)} className={range === r.id ? `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-sm py-gutter-xs font-label text-label-sm ${TS}` : `rounded-sm px-gutter-sm py-gutter-xs font-label text-label-sm ${TV} hover:text-light-on-surface dark:hover:text-dark-on-surface`}>{r.label}</button>
                  ))}
                </div>
              </div>
              <div className={`grid ${GRID_COLS[bars.length]} gap-gutter-sm items-end h-32 pt-gutter-sm`}>
                {bars.map((d, i) => {
                  const h = BAR_HEIGHTS[Math.max(0, Math.round((d.count / max) * (BAR_HEIGHTS.length - 1)))]!;
                  const top = d.count === max && d.count > 0;
                  return (
                    <div key={i} className="flex flex-col items-center gap-gutter-xs h-full justify-end">
                      <span className={`font-mono text-mono-sm ${TV} tabular-nums`}>{d.count}</span>
                      <div className={`w-full max-w-[28px] ${d.count ? h : "h-1"} rounded-t-sm ${top || d.current ? "bg-light-primary dark:bg-dark-primary" : "bg-light-surface-container-highest dark:bg-dark-surface-container-highest"}${d.current && !top ? " opacity-80" : ""}`} />
                      <span className={`font-label text-label-sm ${TV} whitespace-nowrap`}>{d.label}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          <div className="lg:col-span-5 space-y-gutter-lg">
            {decision && <PendingDecision key={decision.item.key} decision={decision} title={decisionTitle(decision)} send={props.send} onOpen={() => props.onOpenSession(decision.session.id)} />}

            <section aria-label={L.notifications} data-sw-glass="panel" className={CARD}>
              <div className={HEAD}>
                <h2 className={`font-title text-title-md ${TS}`}>{L.notifications}</h2>
                <span className={`font-label text-label-sm ${TV}`}>{props.notices.length ? L.newNotices(props.notices.length) : L.noNotices}</span>
              </div>
              {/* خمسة تنبيهات ظاهرة (السطر 54px + فاصل 1px) والباقي بالتمرير */}
              <div className={`${DIVIDE} max-h-[274px] overflow-y-auto`}>
                {props.notices.map((n) => (
                  <button key={n.id} type="button" onClick={() => props.onOpenSession(n.sessionId)} className="w-full text-start px-gutter-md py-gutter-sm flex items-start gap-gutter-sm hover:bg-light-surface-container dark:hover:bg-dark-surface-container">
                    <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${n.tone === "success" ? "bg-success" : "bg-warning"}`} aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className={`font-label text-label-lg ${TS}`}>{n.title}</p>
                      <p className={`font-body text-body-sm ${TV} truncate`}>{n.detail}</p>
                    </div>
                  </button>
                ))}
              </div>
            </section>

            <section aria-label={L.teamMessages} data-sw-glass="panel" className={CARD}>
              <div className={HEAD}>
                <h2 className={`font-title text-title-md ${TS}`}>{L.teamMessages}</h2>
                <span className={`font-label text-label-sm ${TV}`}>{L.updates}</span>
              </div>
              <div className={DIVIDE}>
                {updates.map((u) => (
                  <button key={u.id} type="button" onClick={() => props.onOpenSession(u.id)} className="w-full text-start p-gutter-md space-y-gutter-xs hover:bg-light-surface-container dark:hover:bg-dark-surface-container">
                    <div className="flex items-center justify-between">
                      <span className={`font-label text-label-lg ${TS}`}>{u.who}</span>
                      <span className={`font-label text-label-sm ${TV}`}>{u.when}</span>
                    </div>
                    <p className={`font-body text-body-sm ${TV}`} dir="auto">{u.text}</p>
                  </button>
                ))}
              </div>
            </section>

            {!tipsHidden && (
              <section aria-label={L.getStarted} data-sw-glass="panel" className={`${CARD} p-gutter-md space-y-gutter-sm`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-gutter-xs">
                    <Ms n="lightbulb" className={`text-icon-md ${TV}`} />
                    <h2 className={`font-title text-title-md ${TS}`}>{L.getStarted}</h2>
                  </div>
                  <button type="button" aria-label={L.hideTips} onClick={() => {
                    setTipsHidden(true);
                    try {
                      localStorage.setItem(TIPS_KEY, "1");
                    } catch {
                      /* التخزين ممنوع */
                    }
                  }} className={`inline-flex size-6 items-center justify-center rounded-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>
                    <Ms n="close" className="text-icon-sm" />
                  </button>
                </div>
                <ul className={`space-y-gutter-xs font-body text-body-sm ${TV}`}>
                  {tips.map((t) => (
                    <li key={t.text} className="flex items-center gap-gutter-sm">
                      <Ms n={t.done ? "check_circle" : "radio_button_unchecked"} className={`text-icon-sm ${t.done ? "text-success" : TV}`} />
                      <span>{t.text}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

/**
 * يقدر ينوافق عليه من «تنتظر قرارك» بدون فتح البطاقة؟ بس لو اللي ينعرض هنا هو الطلب كامل وما فيه أي تنبيه:
 * أمر طرفية أو قراءة مسار، بدون مجلد عمل غير مجلد الجلسة، وبدون خطر أو «خارج المشروع» أو حروف مخفية.
 * التعديلات (الـ diff ما ينعرض هنا) وأدوات MCP وغيرها (مدخلاتها ما تنعرض) والطلبات الخطرة: «مراجعة» تفتح البطاقة.
 */
export function inboxApprovable(item: Decision["item"], cwd: string): boolean {
  if (item.kind !== "request") return false;
  const r = item.request;
  const command = requestCommand(r);
  if (command === null && (requestPath(r) === null || !isReadRequest(r.tool, r.input))) return false;
  if (typeof r.input.cwd === "string" && r.input.cwd.trim() && r.input.cwd !== cwd) return false;
  // إعدادات ثانية للأمر (خلفية، بدون sandbox…) ما تنعرض هنا
  if (command !== null && extraCommandInput(r.input)) return false;
  // حروف مخفية أو تغيّر الاتجاه: البطاقة فيها التنبيه
  if (hasHiddenChars(command, requestPath(r))) return false;
  // ملف أسرار أو مفتاح: البطاقة فيها شارة «ملف حساس»
  if (sensitiveTargets(r).length) return false;
  return requestRisks(r, cwd).length === 0;
}

function Kpi(props: { compact?: boolean; label: string; icon: "folder_open" | "chat_bubble" | "checklist" | "verified_user"; iconClass?: string; value: number; note: string }) {
  return (
    <div data-sw-glass="panel" className={`${CARD} p-gutter-md`}>
      <div className="flex items-center justify-between">
        <span className={`font-label text-label-sm ${TV}`}>{props.label}</span>
        <Ms n={props.icon} className={`text-icon-md ${props.iconClass ?? TV}`} />
      </div>
      <p className={`font-title ${props.compact ? "text-headline-md" : "text-headline-lg"} ${TS} tabular-nums mt-gutter-xs`}>{props.value}</p>
      <p className={`font-body text-body-sm ${TV} mt-gutter-xs`}>{props.note}</p>
    </div>
  );
}

/** «تنتظر قرارك»: أول طلب معلّق، بنفس حمايات بطاقة الموافقة (التسليح نص ثانية) */
export function PendingDecision(props: { phone?: boolean; decision: Decision; title: string; send: (cmd: ClientCommand) => boolean | void; onOpen: () => void }) {
  const { session, item } = props.decision;
  const armed = useArmed(true, item.key);
  const engine = engineLabel(session.engine);
  const command = item.kind === "request" ? requestCommand(item.request) ?? requestPath(item.request) ?? item.request.tool : [item.edit, ...(item.edit.more ?? [])].map((f) => f.filePath).join("\n");
  const decide = (type: "approve" | "reject") => guardDecision(armed, () => props.send({ type, sessionId: session.id, id: item.key }));
  const approvable = inboxApprovable(item, session.cwd);
  return (
    <section aria-label={L.awaitingYou} className={`${CARD} p-gutter-md space-y-gutter-sm`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-gutter-xs">
          <Ms n="verified_user" className="text-icon-md text-warning" />
          <h2 className={`font-title text-title-md ${TS}`}>{L.awaitingYou}</h2>
        </div>
        <span className="rounded-sm bg-warning-container px-gutter-sm py-gutter-xs font-label text-label-sm text-on-warning-container">{L.pendingCount}</span>
      </div>
      <button type="button" onClick={props.onOpen} className={`block w-full text-start${props.phone ? " min-h-11" : ""}`}>
        <p className={`font-label text-label-lg ${TS}`}>{props.title}</p>
        <p className={`font-body text-body-sm ${TV} mt-gutter-xs`}>{L.requestFrom(engine, session.workspace?.originalDir?.split(/[\\/]/).pop() ?? L.chat)}</p>
      </button>
      <div dir="ltr" className={`rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-sm py-gutter-xs font-mono text-mono-sm ${TS} whitespace-pre-wrap break-all`}><Reveal text={command} /></div>
      <HiddenCharsWarning texts={[command]} />
      {props.phone ? (
        // الجوال: «رفض» في بداية الصف و«موافقة» (أو «مراجعة») في نهايته، بينهم المسافة؛ 44px، والتسليح نص ثانية، وبدون سحب
        <div className="flex items-center justify-between gap-gutter-md pt-gutter-xs" data-decision-row="apart" data-arming={armed ? undefined : ""}>
          <button type="button" aria-disabled={!armed || undefined} onClick={() => decide("reject")} className={`h-11 min-w-[38%] inline-flex items-center justify-center gap-gutter-xs rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container ${TV} font-label text-label-lg`}>
            <Ms n="close" className="text-icon-md" />
            <span>{L.reject}</span>
          </button>
          {approvable ? (
            <button type="button" aria-disabled={!armed || undefined} onClick={() => decide("approve")} className="h-11 min-w-[38%] inline-flex items-center justify-center gap-gutter-xs rounded-sm bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-lg">
              <Ms n="check" className="text-icon-md" />
              <span>{L.approve}</span>
            </button>
          ) : (
            <button type="button" data-inbox-review="" onClick={props.onOpen} className="h-11 min-w-[38%] inline-flex items-center justify-center rounded-sm bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-lg">{L.review}</button>
          )}
        </div>
      ) : (
      <div className="flex items-center justify-between gap-gutter-xs pt-gutter-xs" data-decision-row="apart" data-arming={armed ? undefined : ""}>
        <button type="button" title={L.reject} aria-label={L.reject} aria-disabled={!armed || undefined} onClick={() => decide("reject")} className={`inline-flex size-8 items-center justify-center rounded-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
          <Ms n="close" className="text-icon-md" />
        </button>
        {approvable ? (
          <button type="button" title={L.approve} aria-label={L.approve} aria-disabled={!armed || undefined} onClick={() => decide("approve")} className="inline-flex size-8 items-center justify-center rounded-sm bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity duration-state-change">
            <Ms n="check" className="text-icon-md" />
          </button>
        ) : (
          // الطلب كامل (الـ diff، مدخلات الأداة، أو تنبيه الخطر) في بطاقته بس: الموافقة من هناك
          <button type="button" data-inbox-review="" onClick={props.onOpen} className="inline-flex h-8 items-center justify-center rounded-sm bg-light-primary dark:bg-dark-primary px-gutter-md font-label text-label-lg text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity duration-state-change">
            {L.review}
          </button>
        )}
      </div>
      )}
    </section>
  );
}
