/** نتائج المحرّكات من الشغل الفعلي: النجاح والفحوص والدمج ومتوسط الوقت والتكلفة */
import { useEffect, useState } from "react";
import { ENGINES, TASK_KINDS, type EngineStats, type TaskKind } from "@seework/shared";
import { kindLabel } from "../AutoEngine";
import type { EngineStatsData } from "../useServer";
import { costLabel } from "../cost";
import { formatElapsed } from "../turnTimer";
import { EngineIcon } from "../icons";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const CARD = `rounded-md border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low`;

/** النسبة من 5 وفوق بس: «100%» من مرة وحدة تضلل */
export const rateText = (n: number, of: number): string =>
  !of ? "—" : of < 5 ? L.statOf(n, of) : `${Math.round((n / of) * 100)}% (${L.statOf(n, of)})`;

export function EngineResults(props: { stats: EngineStatsData | null; connected: boolean; onLoad: (days: number) => void }) {
  const [days, setDays] = useState(30);
  const [picked, setPicked] = useState<TaskKind | null>(null);
  const { connected, onLoad } = props;
  useEffect(() => {
    if (connected) onLoad(days);
    // onLoad يتجدد مع كل رسم؛ نطلب عند فتح الصفحة أو تغيير المدة أو رجوع الاتصال
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, connected]);
  const data = props.stats?.days === days ? props.stats : null;
  const kinds = TASK_KINDS.filter((k) => data?.kinds[k]?.length);
  // النوع المختار ممكن ما له نتائج في المدة الثانية: نرجع لكل الأنواع
  const kind = picked && kinds.includes(picked) ? picked : null;
  const stats = data ? (kind ? data.kinds[kind]! : data.engines) : null;
  const chip = (on: boolean) => `rounded-sm px-gutter-sm py-gutter-xs font-label text-label-sm ${on ? `bg-light-surface-container-highest dark:bg-dark-surface-container-highest ${TS}` : TV}`;
  const cells = (e: EngineStats): Array<[string, string]> => [
    [L.statDone, rateText(e.ok, e.ok + e.failed)],
    [L.statChecks, rateText(e.checksPassed, e.checks)],
    [L.statMerged, String(e.merged)],
    [L.statTime, e.avgMs === undefined ? "—" : formatElapsed(e.avgMs)],
    [L.statCost, e.avgCostUsd === undefined && !e.ok ? "—" : costLabel(e.avgCostUsd, e.engine)],
  ];
  return (
    <section aria-label={L.engineResults} data-sw-glass="panel" className={CARD}>
      <div className={`flex flex-wrap items-center justify-between gap-gutter-sm px-gutter-md py-gutter-sm border-b ${BOV}`}>
        <h2 className={`font-title text-title-md ${TS}`}>{L.engineResults}</h2>
        <div className="flex items-center gap-gutter-xs">
          {([[7, L.statDays7], [30, L.statDays30]] as const).map(([d, label]) => (
            <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)} className={chip(days === d)}>{label}</button>
          ))}
        </div>
      </div>
      <p className={`px-gutter-md pt-gutter-sm font-body text-body-sm ${TV}`}>{L.engineResultsHint}</p>
      {kinds.length > 0 && (
        <div role="group" aria-label={L.statKinds} className="flex flex-wrap items-center gap-gutter-xs px-gutter-md pt-gutter-sm">
          <button type="button" aria-pressed={!kind} onClick={() => setPicked(null)} className={chip(!kind)}>{L.statAllKinds}</button>
          {kinds.map((k) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setPicked(k)} className={chip(kind === k)}>{kindLabel(k)}</button>)}
        </div>
      )}
      {stats && !stats.length ? <p className={`px-gutter-md py-gutter-md font-body text-body-sm ${TV}`}>{L.engineResultsEmpty}</p> : null}
      <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
        {(stats ?? []).map((e) => (
          <article key={e.engine} className="px-gutter-md py-gutter-md space-y-gutter-sm">
            <h3 className={`flex items-center gap-gutter-sm font-label text-label-md ${TS}`}>
              <EngineIcon engine={e.engine} size={16} />
              {ENGINES.find((x) => x.id === e.engine)?.label ?? e.engine}
            </h3>
            <dl className="m-0 grid grid-cols-2 md:grid-cols-5 gap-gutter-md font-body text-body-sm">
              {cells(e).map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className={TV}>{label}</dt>
                  <dd className={`m-0 ${TS}`}><bdi>{value}</bdi></dd>
                </div>
              ))}
            </dl>
            {e.stopped || e.blocked ? <p className={`font-body text-body-sm ${TV}`}>{L.statExcluded(e.stopped, e.blocked)}</p> : null}
          </article>
        ))}
      </div>
    </section>
  );
}
