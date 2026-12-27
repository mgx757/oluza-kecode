/** خطوات تسليم شغل الجلسة بعد كل دور: راجع ← افحص ← ادمج أو افتح طلب دمج */
import type { LastChecks } from "@seework/shared";
import type { FeedItem } from "./useServer";

export type CheckState = "none" | "passed" | "failed" | "stale";
export type DeliveryStep = "review" | "checks" | "deliver";

/** شي ممكن غيّر ملفات: تعديل اعتُمد، أو أمر طرفية */
const touches = (it: FeedItem) => (it.kind === "edit" && it.state === "approved") || it.kind === "shell";

/** علامة آخر دور: المراجعة تنحسب للدور اللي انفتحت فيه، والدور الجديد يحتاج مراجعة جديدة */
export function turnMark(feed: readonly FeedItem[]): string {
  for (let i = feed.length - 1; i >= 0; i--) if (feed[i]!.kind === "turn" || feed[i]!.kind === "shell") return feed[i]!.key;
  return "";
}

/** نتيجة الفحوص على الكود الحالي: لو تغيّر شي بعدها فهي قديمة وما تنحسب نجاح */
export function checkState(feed: readonly FeedItem[], last?: LastChecks): CheckState {
  for (let i = feed.length - 1; i >= 0; i--) {
    const it = feed[i]!;
    if (it.kind === "checks") return it.ok ? "passed" : "failed";
    if (touches(it)) return last ? "stale" : "none";
  }
  // السجل القديم ما انجاب: نعرف إن فيه فحوص، وما نعرف وش صار بعدها
  return last ? "stale" : "none";
}

/** الخطوة الجاية (زرها هو البارز). الفحوص ما تنفرض على مشروع عمره ما فحص */
export function nextStep(reviewed: boolean, checks: CheckState): DeliveryStep {
  if (!reviewed) return "review";
  return checks === "failed" || checks === "stale" ? "checks" : "deliver";
}
