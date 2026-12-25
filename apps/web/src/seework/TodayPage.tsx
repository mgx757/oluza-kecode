/**
 * لوحة اليوم لكل المشاريع: اللي ينتظرك، واللي يشتغل، واللي خلص اليوم، وتكلفة اليوم.
 * - اللي يشتغل أو ينتظر موافقة أو جواب يطلع دايم؛ والباقي (خطأ، سقف، خطة، خلص) لو صار اليوم بس.
 * - «اليوم» يبدأ من منتصف الليل، مثل أرقام الاستهلاك في الخادم (usage.ts).
 */
import { useEffect, useState } from "react";
import { isMerged, type ClientCommand, type SessionInfo, type UsageWindow } from "@kecode/shared";
import { usd } from "../cost";
import { EngineIcon } from "../icons";
import { engineName, num } from "../sessionUi";
import { isScratch, projectDir, relTime } from "../sidebarModel";
import { dateLocale } from "../composerLocale";
import type { UsagePageData } from "../useServer";
import { Ms } from "./Ms";
import type { MsName } from "./icons.gen";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOX = "rounded-xl border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low";
const REFRESH_MS = 60_000;

export interface TodayBoard {
  needs: SessionInfo[];
  running: SessionInfo[];
  finished: SessionInfo[];
}

const dayStart = (now: number) => new Date(now).setHours(0, 0, 0, 0);
/** محادثة انفتحت وما اشتغل فيها شي ما تنحسب «خلصت» */
const worked = (s: SessionInfo) => !!s.workMs || s.usage.inputTokens + s.usage.outputTokens > 0 || isMerged(s.workspace);

/** ليش تنتظر المستخدم؛ null = ما تنتظره */
export function needsWhy(s: SessionInfo): string | null {
  if (s.status === "awaiting-approval") return L.todayApproval;
  if (s.status === "awaiting-answer") return L.todayAnswer;
  if (isMerged(s.workspace)) return null;
  if (s.limitHit) return s.limitHit === "cost" ? L.limitHitCost : L.limitHitTime;
  if (s.status === "error" || s.turnFailed) return L.todayError;
  if (s.pendingPlan) return L.todayPlan;
  const pr = s.workspace?.pr?.status;
  if (pr?.state === "open" && pr.failed) return L.todayPrFailed;
  if (pr?.state === "open" && pr.conflicts) return L.todayPrConflicts;
  return null;
}

function finishedNote(s: SessionInfo): string {
  const pr = s.workspace?.pr?.status;
  if (isMerged(s.workspace) || pr?.state === "merged") return L.attemptMerged;
  if (pr?.state !== "open") return "";
  return pr.pending ? L.todayPrRunning : pr.passed ? L.todayPrPassed : "";
}

export function todayBoard(sessions: readonly SessionInfo[], now = Date.now()): TodayBoard {
  const start = dayStart(now);
  const board: TodayBoard = { needs: [], running: [], finished: [] };
  for (const s of [...sessions].sort((a, b) => b.lastActivity - a.lastActivity)) {
    if (s.status === "awaiting-approval" || s.status === "awaiting-answer") board.needs.push(s);
    else if (s.status === "running" || s.checks || s.fix) board.running.push(s);
    else if (s.lastActivity < start) continue;
    else if (needsWhy(s)) board.needs.push(s);
    else if (worked(s)) board.finished.push(s);
  }
  return board;
}

export function SwToday(props: {
  sessions: SessionInfo[];
  titleOf: (s: SessionInfo) => string;
  projectName: (dir: string) => string;
  usage: Pick<UsagePageData, "today" | "projects"> | null;
  /** تطلب أرقام اليوم كل دقيقة */
  refresh: boolean;
  send: (cmd: ClientCommand) => boolean | void;
  onOpen: (id: string) => void;
}) {
  // الدقيقة تحدّث الأوقات، وتنقل اللوحة لليوم الجديد لو بقيت مفتوحة
  const [now, setNow] = useState(() => Date.now());
  const board = todayBoard(props.sessions, now);
  const { refresh, send } = props;
  // التكلفة تتغيّر لما يخلص دور
  useEffect(() => {
    if (!refresh) return;
    const load = () => {
      setNow(Date.now());
      send({ type: "get-usage-page", plans: false });
    };
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [refresh, board.running.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const projects = (props.usage?.projects ?? []).filter((p) => p.today.turns > 0).sort((a, b) => (b.today.costUsd ?? 0) - (a.today.costUsd ?? 0) || b.today.tokens - a.today.tokens);
  const tile = (label: string, value: string, icon: MsName, tone: string) => (
    <div className={`${BOX} min-w-0 p-gutter-md space-y-gutter-xs`}>
      <dt className={`flex items-center gap-gutter-xs font-label text-label-md ${TV}`}><Ms n={icon} className={`text-[15px] ${tone}`} /> {label}</dt>
      <dd className={`m-0 font-title text-title-lg tabular-nums ${TS}`}><bdi>{value}</bdi></dd>
    </div>
  );
  const row = (s: SessionInfo, note: string, tone: string) => (
    <li key={s.id}>
      <button type="button" onClick={() => props.onOpen(s.id)} className="w-full min-w-0 flex items-center gap-gutter-sm rounded-lg px-gutter-sm py-gutter-xs text-start hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high">
        <EngineIcon engine={s.engine} size={14} />
        <span className="min-w-0 flex-1">
          <span className={`block truncate font-label text-label-lg ${TS}`} dir="auto">{props.titleOf(s)}</span>
          <span className={`block truncate font-label text-label-sm ${TV}`}><bdi>{isScratch(s) ? L.chat : props.projectName(projectDir(s))}</bdi> · <bdi>{engineName(s.engine)}</bdi></span>
        </span>
        {note && <span className={`shrink-0 max-w-[45%] truncate font-label text-label-sm ${tone}`}>{note}</span>}
        <span className={`shrink-0 font-label text-label-sm ${TV}`}>{relTime(s.lastActivity, now)}</span>
      </button>
    </li>
  );
  const section = (title: string, empty: string, items: SessionInfo[], note: (s: SessionInfo) => string, tone: string | ((s: SessionInfo) => string)) => (
    <section aria-label={title} className={`${BOX} p-gutter-sm`}>
      <h2 className={`m-0 px-gutter-sm py-gutter-xs font-title text-title-sm ${TS}`}>{title} <span className={`font-label text-label-sm ${TV}`}>{num(items.length)}</span></h2>
      {items.length ? <ul className="m-0 list-none p-0">{items.map((s) => row(s, note(s), typeof tone === "string" ? tone : tone(s)))}</ul> : <p className={`m-0 px-gutter-sm pb-gutter-xs font-body text-body-sm ${TV}`}>{empty}</p>}
    </section>
  );
  const usageText = (u: UsageWindow) => L.todayUsage(num(u.turns), num(u.tokens));

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="mx-auto w-full max-w-4xl p-gutter-lg space-y-gutter-md">
        <h1 className={`m-0 font-title text-title-lg ${TS}`}>{L.todayHeading(new Intl.DateTimeFormat(dateLocale(), { weekday: "long", day: "numeric", month: "long" }).format(now))}</h1>
        <dl className="m-0 grid grid-cols-2 lg:grid-cols-4 gap-gutter-sm">
          {tile(L.waitingForYou, num(board.needs.length), "pending", board.needs.length ? "text-warning" : "")}
          {tile(L.running, num(board.running.length), "bolt", "")}
          {tile(L.todayFinished, num(board.finished.length), "check_circle", board.finished.length ? "text-success" : "")}
          {tile(L.todayCost, props.usage ? usd(props.usage.today.costUsd) : "…", "data_usage", "")}
        </dl>
        {section(L.waitingForYou, L.todayNoNeeds, board.needs, (s) => needsWhy(s) ?? "", "text-light-on-surface dark:text-dark-on-surface")}
        {section(L.running, L.todayNoRunning, board.running, (s) => (s.networkWait ? L.todayNetwork : s.checks ? L.todayChecks : ""), TV)}
        {section(L.todayFinished, L.todayNoFinished, board.finished, finishedNote, (s) => (s.workspace?.pr?.status?.pending ? TV : "text-success"))}
        {!!projects.length && (
          <section aria-label={L.todayCost} className={`${BOX} p-gutter-sm`}>
            <h2 className={`m-0 px-gutter-sm py-gutter-xs font-title text-title-sm ${TS}`}>{L.todayCost}</h2>
            <ul className="m-0 list-none p-0">
              {projects.map((p) => (
                <li key={p.dir} className="flex items-center gap-gutter-sm px-gutter-sm py-gutter-xs">
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate font-label text-label-lg ${TS}`}><bdi>{p.dir ? props.projectName(p.dir) : L.todayQuickChats}</bdi></span>
                    <span className={`block truncate font-label text-label-sm ${TV}`}>{usageText(p.today)}</span>
                  </span>
                  <span className={`shrink-0 min-w-16 text-end font-label text-label-md tabular-nums ${TS}`}><bdi>{usd(p.today.costUsd)}</bdi></span>
                </li>
              ))}
            </ul>
            <p className={`m-0 px-gutter-sm pt-gutter-xs font-label text-label-sm ${TV}`}>{L.todayCostHint}</p>
          </section>
        )}
      </div>
    </div>
  );
}
