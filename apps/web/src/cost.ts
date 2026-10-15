import type { SessionInfo } from "@kecode/shared";

export const COST_UNAVAILABLE = "غير متوفر";

/** التكلفة غير معرّفة = المحرّك لا يبلّغ عنها؛ نعرض "غير متوفر" لا $0.00 */
export const usd = (n: number | undefined) => (n === undefined ? COST_UNAVAILABLE : `$${n.toFixed(n < 1 ? 4 : 2)}`);

/** الإجمالي يجمع المتوفر فقط، ويعدّ الجلسات اللي ما بلّغت عن تكلفة */
export function totalCost(sessions: SessionInfo[]): { total: number | undefined; missing: number } {
  let total: number | undefined;
  let missing = 0;
  for (const s of sessions) {
    const c = s.usage.costUsd;
    if (c === undefined) missing++;
    else total = (total ?? 0) + c;
  }
  return { total, missing };
}
