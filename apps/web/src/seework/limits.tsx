/** خانات سقف التكلفة والوقت ونصّه: للمهمة وللجدولة (سقف المشروع في إعداداته) */
import { MAX_LIMIT_MINUTES, MAX_LIMIT_USD, type WorkLimits } from "@seework/shared";
import { limitsToDraft, parseLimitsDraft } from "../MergeReview";
import { L } from "./strings";

export type LimitsDraft = ReturnType<typeof limitsToDraft>;
export { limitsToDraft, parseLimitsDraft };

export function LimitFields(props: { draft: LimitsDraft; onChange: (d: LimitsDraft) => void; label: string; input: string; focus?: boolean }) {
  const field = (label: string, key: "costUsd" | "minutes", focus = false) => (
    <label className={props.label}>
      <span>{label}</span>
      <input type="text" dir="ltr" inputMode={key === "costUsd" ? "decimal" : "numeric"} autoFocus={focus} value={props.draft[key]} onChange={(e) => props.onChange({ ...props.draft, [key]: e.target.value })} className={props.input} />
    </label>
  );
  return (
    <>
      {field(L.limitCost, "costUsd", props.focus)}
      {field(L.limitMinutes, "minutes")}
      {!parseLimitsDraft(props.draft) && <p role="alert" className="col-span-full font-label text-label-sm text-light-error dark:text-dark-error">{L.limitBad(MAX_LIMIT_USD, MAX_LIMIT_MINUTES)}</p>}
    </>
  );
}

/** نص السقف، مثل «$2 · 30 دقيقة»؛ null بدون سقف */
export function limitsText(limits: WorkLimits | undefined): string | null {
  const parts = [
    ...(limits?.costUsd !== undefined ? [`\u2068$${limits.costUsd}\u2069`] : []),
    ...(limits?.minutes !== undefined ? [L.limitMinutesShort(limits.minutes)] : []),
  ];
  return parts.length ? parts.join(" · ") : null;
}
