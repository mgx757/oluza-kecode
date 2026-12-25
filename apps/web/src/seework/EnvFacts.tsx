import type { SessionInfo } from "@kecode/shared";
import { fmtTokens } from "./artkShared";
import { L } from "./strings";

const CELL = "min-w-0 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface";
const LABEL = "truncate font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";
const VALUE = "m-0 truncate text-light-on-surface dark:text-dark-on-surface";

const short = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : fmtTokens(n));

/**
 * أول لوحة «البيئة» في كل التصاميم: الأرقام الأربعة في سطر.
 * قيمة ما وصلت تنعرض «—»، فما يتحرك اللي تحتها لما توصل
 */
export function EnvFacts({ session: s }: { session: SessionInfo }) {
  const cost = s.usage?.costUsd;
  const number = (label: string, value: string, full = value) => (
    <div className={`${CELL} px-1 py-1.5 text-center`}>
      <dt className={LABEL}>{label}</dt>
      <dd className={`${VALUE} font-mono text-mono-sm tabular-nums`} dir="ltr" title={full}>{value}</dd>
    </div>
  );
  const tokens = (label: string, n: number) => number(label, short(n), n.toLocaleString("en-US"));
  return (
    <dl className="m-0 shrink-0 space-y-gutter-sm" aria-label={L.envTitle}>
      <div className="grid grid-cols-4 gap-gutter-xs">
        {tokens(L.envInput, s.usage?.inputTokens ?? 0)}
        {tokens(L.envOutput, s.usage?.outputTokens ?? 0)}
        {tokens(L.envCache, s.usage?.cacheReadTokens ?? 0)}
        {number(L.cost, cost === undefined ? "—" : `$${cost.toFixed(2)}`)}
      </div>
    </dl>
  );
}
