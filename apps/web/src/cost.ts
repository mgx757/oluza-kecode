import { ENGINES, type Engine, type SessionInfo } from "@seework/shared";
import { composerText as tx } from "./composerLocale";

export const COST_UNAVAILABLE = "غير متوفر";
/** محرّك يعمل باشتراك المستخدم (مثل Codex بحساب ChatGPT): ما في تكلفة بالدولار تنعرض */
export const COST_SUBSCRIPTION = "ضمن اشتراكك";
export const COST_SUBSCRIPTION_EN = "Included in your plan";

/** التكلفة غير معرّفة = المحرّك لا يبلّغ عنها؛ نعرض "غير متوفر" لا $0.00 */
export const usd = (n: number | undefined) => (n === undefined ? tx(COST_UNAVAILABLE, "Not available") : `$${n.toFixed(2)}`);

/** الدقة الكاملة (للـ title عند تمرير الماوس)؛ البيانات نفسها ما تتقرّب */
export const usdFull = (n: number | undefined) => (n === undefined ? undefined : `$${n}`);

/** مثل usd، لكن لمحرّك ما يبلّغ عن التكلفة أصلاً (يعمل بالاشتراك) نكتب "ضمن اشتراكك" بدل "غير متوفر" */
export function costLabel(n: number | undefined, engine: Engine): string {
  if (n === undefined && ENGINES.find((e) => e.id === engine)?.reportsCost === false) return tx(COST_SUBSCRIPTION, COST_SUBSCRIPTION_EN);
  return usd(n);
}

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
