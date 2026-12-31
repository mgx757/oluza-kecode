/**
 * سجل النشاط (docs/seework-design/stitch/seework_9): أحداث الجلسات ببيانات SeeWork الحقيقية.
 * - الوكلاء: كل جلسة بحالتها. الملفات: التعديلات اللي انعتمدت. الموافقات: قرارات الأوامر. Git: الحفظ والدمج وطلبات الدمج.
 * - السجل يتجمّع باليوم حسب آخر نشاط للجلسة. أحداث داخل الجلسة ما لها وقت خاص في SeeWork، فخانة الوقت لها فاضية.
 * - يحمّل سجل آخر 30 جلسة عشان تظهر أحداثها.
 */
import { useEffect, useMemo, useState } from "react";
import { ENGINES, isMerged, type SessionInfo } from "@seework/shared";
import type { EngineStatsData, FeedItem } from "../useServer";
import { EngineResults } from "./EngineResults";
import { folderName, isScratch, projectDir } from "../sidebarModel";
import { requestCommand, requestPath } from "../risk";
import { EngineIcon } from "../icons";
import { Ms } from "./Ms";
import type { SwPage } from "./Shell";
import { dateLocale } from "../composerLocale";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const HV = "hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high";
const OK = "rounded-sm bg-success-container px-gutter-xs py-gutter-xs font-label text-label-sm text-on-success-container";
const WARN = "rounded-sm bg-warning-container px-gutter-xs py-gutter-xs font-label text-label-sm text-on-warning-container";
const BAD = "rounded-sm bg-light-error-container dark:bg-dark-error-container px-gutter-xs py-gutter-xs font-label text-label-sm text-light-on-error-container dark:text-dark-on-error-container";
const NEUTRAL = `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-xs py-gutter-xs font-label text-label-sm ${TS}`;
const HISTORY_LIMIT = 30;
const engineLabel = (engine: string) => ENGINES.find((e) => e.id === engine)?.label ?? engine;
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

type Category = "agents" | "files" | "git" | "approvals";
type Filter = "all" | Category;
interface Activity {
  key: string;
  category: Category;
  session: SessionInfo;
  icon: React.ReactNode;
  iconTone: string;
  title: string;
  meta: Array<{ text: string; mono?: boolean }>;
  badge?: { text: string; cls: string; mono?: boolean };
  /** الوقت: للأحداث على مستوى الجلسة بس */
  at?: number;
  open: { page: SwPage; session?: boolean };
}

// وقت العرض مو وقت الاستيراد: اللغة تنضبط بعد تحميل الوحدات
const dateFormat = (options: Intl.DateTimeFormatOptions) => ({ format: (t: number) => new Intl.DateTimeFormat(dateLocale(), options).format(t) });
const DAY = dateFormat({ weekday: "long", day: "numeric", month: "long" });
const CLOCK = dateFormat({ hour: "numeric", minute: "2-digit" });

function dayLabel(t: number, now: number): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const d = DAY.format(t);
  if (t >= start.getTime()) return L.todayHeading(d);
  if (t >= start.getTime() - 86_400_000) return L.yesterdayHeading(d);
  return d;
}

function timeLabel(t: number, now: number): string {
  const m = Math.round((now - t) / 60_000);
  if (m < 1) return L.justNow;
  if (m < 60) return L.minutesAgo(m);
  if (m < 120) return L.hourAgo;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return t >= start.getTime() ? L.hoursAgo(Math.floor(m / 60)) : CLOCK.format(t);
}

function activitiesOf(s: SessionInfo, feed: FeedItem[], titleOf: (s: SessionInfo) => string): Activity[] {
  const project = isScratch(s) ? L.chat : folderName(projectDir(s));
  const engine = engineLabel(s.engine);
  const out: Activity[] = [];
  const waiting = s.status === "awaiting-approval" || s.status === "awaiting-answer";
  const quiet = s.status === "running" && s.quietSince !== undefined;
  out.push({
    key: `${s.id}:session`,
    category: "agents",
    session: s,
    icon: <EngineIcon engine={s.engine} size={14} />,
    iconTone: waiting || quiet ? "text-warning" : TS,
    title: `${engine} — ${titleOf(s)}`,
    meta: [{ text: project }, ...(s.workspace?.branch ? [{ text: s.workspace.branch, mono: true }] : [])],
    badge: quiet ? { text: L.mayBeStuck, cls: WARN } : s.status === "running" ? { text: L.running, cls: OK } : waiting ? { text: L.awaitingApproval, cls: WARN } : { text: L.completed, cls: OK },
    at: s.lastActivity,
    open: { page: "chat", session: true },
  });
  if (isMerged(s.workspace)) {
    out.push({
      key: `${s.id}:merged`,
      category: "git",
      session: s,
      icon: <Ms n="commit" className="text-icon-md" />,
      iconTone: TS,
      title: L.saveAndMergeTitle(titleOf(s)),
      meta: [{ text: project }, ...(s.workspace.branch ? [{ text: `${s.workspace.branch}${s.workspace.baseBranch ? ` → ${s.workspace.baseBranch}` : ""}`, mono: true }] : [])],
      badge: { text: L.completed, cls: OK },
      at: s.lastActivity,
      open: { page: "git" },
    });
  }
  if (s.workspace?.pr) {
    out.push({
      key: `${s.id}:pr`,
      category: "git",
      session: s,
      icon: <Ms n="cloud_upload" className="text-icon-md" />,
      iconTone: TS,
      title: L.openPullRequest,
      meta: [{ text: project }, { text: s.workspace.pr.url.replace(/^https?:\/\//, ""), mono: true }],
      badge: { text: L.openBadge, cls: NEUTRAL },
      open: { page: "git" },
    });
  }
  for (const it of [...feed].reverse()) {
    if (it.kind === "edit" && it.state === "approved") {
      const files = [it.edit, ...(it.edit.more ?? [])];
      const added = files.every((f) => !f.before);
      out.push({
        key: `${s.id}:${it.key}`,
        category: "files",
        session: s,
        icon: <Ms n="edit_document" className="text-icon-md" />,
        iconTone: TV,
        title: files.length > 1 ? L.filesChangedTitle(files.length) : L.fileChangeTitle(added, baseName(it.edit.filePath)),
        meta: [{ text: project }, { text: files.map((f) => baseName(f.filePath)).join(L.listSep), mono: true }],
        badge: { text: added ? L.isNew : L.modified, cls: NEUTRAL },
        open: { page: "chat", session: true },
      });
    }
    if (it.kind === "request" && (it.state === "approved" || it.state === "rejected" || it.state === "pending")) {
      const target = requestCommand(it.request) ?? requestPath(it.request);
      out.push({
        key: `${s.id}:${it.key}`,
        category: "approvals",
        session: s,
        icon: <Ms n="verified_user" className="text-icon-md" />,
        iconTone: it.state === "approved" ? "text-success" : it.state === "pending" ? "text-warning" : "text-light-error dark:text-dark-error",
        title: L.requestTitle(it.state, it.request.tool, engine),
        meta: [{ text: project }, ...(target ? [{ text: target, mono: true }] : [])],
        badge: it.state === "approved" ? { text: it.auto ? L.auto : L.approved, cls: OK } : it.state === "rejected" ? { text: L.rejected, cls: BAD } : { text: L.pendingBadge, cls: WARN },
        open: { page: "chat", session: true },
      });
    }
  }
  return out;
}

export function SwActivity(props: {
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  titleOf: (s: SessionInfo) => string;
  loadHistory: (id: string) => void;
  onOpen: (page: SwPage, sessionId?: string) => void;
  stats: EngineStatsData | null;
  connected: boolean;
  onStats: (days: number) => void;
}) {
  const recent = useMemo(() => [...props.sessions].sort((a, b) => b.lastActivity - a.lastActivity), [props.sessions]);
  const load = () => {
    for (const s of recent.slice(0, HISTORY_LIMIT)) if (!props.lost[s.id]) props.loadHistory(s.id);
  };
  useEffect(load, [recent.map((s) => s.id).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const now = Date.now();
  const all = useMemo(() => recent.flatMap((s) => activitiesOf(s, props.feeds[s.id] ?? [], props.titleOf)), [recent, props.feeds]); // eslint-disable-line react-hooks/exhaustive-deps
  const [filter, setFilter] = useState<Filter>("all");
  const shown = all.filter((a) => filter === "all" || a.category === filter);
  const count = (f: Filter) => (f === "all" ? all.length : all.filter((a) => a.category === f).length);
  const groups: Array<{ label: string; items: Activity[] }> = [];
  for (const a of shown) {
    const label = dayLabel(a.session.lastActivity, now);
    const g = groups[groups.length - 1];
    if (g && g.label === label) g.items.push(a);
    else groups.push({ label, items: [a] });
  }
  const tab = (f: Filter, label: string) => (
    <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={filter === f ? `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-sm py-gutter-xs font-label text-label-sm ${TS}` : `rounded-sm px-gutter-sm py-gutter-xs font-label text-label-sm ${TV} ${HV}`}>{label} ({count(f)})</button>
  );

  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-[1160px] mx-auto space-y-gutter-md">
        <div className={`flex flex-wrap items-center justify-between gap-gutter-md border-b ${BOV} pb-gutter-sm`}>
          <div className="flex flex-wrap items-center gap-gutter-xs" role="tablist" aria-label={L.filterActivity}>
            {tab("all", L.all)}
            {tab("agents", L.agents)}
            {tab("files", L.files)}
            {tab("git", "Git")}
            {tab("approvals", L.approvals)}
          </div>
          <div className="flex items-center gap-gutter-xs">
            <span className={`font-label text-label-sm ${TV} tabular-nums`}>{shown.length} {L.eventWord(shown.length)}</span>
            <button type="button" title={L.refreshLog} aria-label={L.refreshLog} onClick={load} className={`inline-flex size-8 items-center justify-center rounded ${TV} ${HV} hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors duration-state-change`}>
              <Ms n="sync" className="text-icon-md" />
            </button>
          </div>
        </div>

        {filter === "agents" && <EngineResults stats={props.stats} connected={props.connected} onLoad={props.onStats} />}

        {groups.map((g) => (
          <section key={g.label} aria-label={g.label} className="space-y-gutter-xs">
            <h2 className={`font-label text-label-sm ${TV} px-gutter-xs`}>{g.label}</h2>
            <div data-sw-glass="tint" className={`rounded-md border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low divide-y divide-light-outline-variant dark:divide-dark-outline-variant`}>
              {g.items.map((a) => (
                <article key={a.key} className="px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-md hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors duration-state-change">
                  <div className="flex items-center gap-gutter-sm min-w-0">
                    <div className={`size-7 shrink-0 rounded-sm bg-light-surface-container dark:bg-dark-surface-container flex items-center justify-center ${a.iconTone}`}>{a.icon}</div>
                    <div className="min-w-0 space-y-gutter-xs">
                      <p className={`font-label text-label-lg ${TS} truncate`} dir="auto">{a.title}</p>
                      <p className={`font-body text-body-sm ${TV} flex flex-wrap items-center gap-gutter-xs`}>
                        {a.meta.map((m, i) => (
                          <span key={i} className="contents">
                            {i > 0 && <span>·</span>}
                            <span dir={m.mono ? "ltr" : "auto"} className={m.mono ? "font-mono text-mono-sm truncate max-w-[420px]" : undefined}>{m.text}</span>
                          </span>
                        ))}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-gutter-sm shrink-0">
                    {a.badge && <span className={a.badge.cls}>{a.badge.text}</span>}
                    {a.at !== undefined && <span className={`font-label text-label-sm ${TV} tabular-nums`}>{timeLabel(a.at, now)}</span>}
                    <button type="button" title={L.open} aria-label={L.openItem(a.title)} onClick={() => props.onOpen(a.open.page, a.open.session ? a.session.id : undefined)} className={`inline-flex size-7 items-center justify-center rounded ${TV} ${HV} hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
                      <Ms n="open_in_new" className="text-icon-md" />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
