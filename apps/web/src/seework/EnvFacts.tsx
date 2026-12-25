import type { ReactNode } from "react";
import type { SessionInfo } from "@kecode/shared";
import { engineLabel, folderName, isScratch, projectDir } from "../sidebarModel";
import { fmtTokens } from "./artkShared";
import type { MsName } from "./icons.gen";
import { Ms } from "./Ms";
import { L } from "./strings";

const CELL = "min-w-0 rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface";
const LABEL = "truncate font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant";
const VALUE = "m-0 truncate text-light-on-surface dark:text-dark-on-surface";

const short = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : fmtTokens(n));

/**
 * أول لوحة «البيئة» في كل التصاميم، بترتيب وطول ثابتين: الأرقام الأربعة في سطر، ثم مساحة العمل والفرع، ثم الوضع والمحرّك.
 * قيمة ما وصلت تنعرض «—»، فما يتحرك اللي تحتها لما توصل
 */
export function EnvFacts({ session: s }: { session: SessionInfo }) {
  const ws = s.workspace;
  const cost = s.usage?.costUsd;
  const number = (label: string, value: string, full = value) => (
    <div className={`${CELL} px-1 py-1.5 text-center`}>
      <dt className={LABEL}>{label}</dt>
      <dd className={`${VALUE} font-mono text-mono-sm tabular-nums`} dir="ltr" title={full}>{value}</dd>
    </div>
  );
  const tokens = (label: string, n: number) => number(label, short(n), n.toLocaleString("en-US"));
  // أيقونة بدل العنوان وبدون بطاقة، توفيراً للمساحة. الاسم يبقى لقارئ الشاشة وفي التلميح
  const fact = (icon: MsName, label: string, value: string, full = value, sub?: ReactNode) => (
    <div className="min-w-0 flex items-center gap-1.5" title={`${label}: ${full}`}>
      <dt className="shrink-0 inline-flex">
        <Ms n={icon} className="text-[15px] text-light-on-surface-variant dark:text-dark-on-surface-variant" />
        <span className="sr-only">{label}</span>
      </dt>
      <dd className={`${VALUE} min-w-0 font-label text-label-md`}><bdi>{value}</bdi>{sub}</dd>
    </div>
  );
  const branch = ws?.branch ?? ws?.baseBranch ?? "—";
  return (
    <dl className="m-0 shrink-0 space-y-gutter-sm" aria-label={L.envTitle}>
      <div className="grid grid-cols-4 gap-gutter-xs">
        {tokens(L.envInput, s.usage?.inputTokens ?? 0)}
        {tokens(L.envOutput, s.usage?.outputTokens ?? 0)}
        {tokens(L.envCache, s.usage?.cacheReadTokens ?? 0)}
        {number(L.cost, cost === undefined ? "—" : `$${cost.toFixed(2)}`)}
      </div>
      <div className="grid grid-cols-2 gap-x-gutter-sm gap-y-1.5 px-1">
        {fact("folder", L.workspace, isScratch(s) ? L.chat : folderName(projectDir(s)), projectDir(s))}
        {fact("call_split", L.envBranch, branch)}
        {fact("inventory_2", L.envMode, ws?.mode === "worktree" ? L.envModeWorktree : L.envModeDirect)}
        {fact(
          "smart_toy",
          L.linkEngine,
          engineLabel(s),
          s.model ? `${engineLabel(s)} · ${s.model}` : engineLabel(s),
          s.model && <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant"> · <bdi>{s.model}</bdi></span>,
        )}
      </div>
    </dl>
  );
}
