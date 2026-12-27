import type { Engine } from "./engines.ts";

/** نطاق «راجع بمحرّك ثاني»: آخر دور فيه تغييرات، أو كل تغييرات الجلسة */
export type ReviewScope = "turn" | "session";

/**
 * تفويض مهمة لمحرّك ثاني داخل نفس الجلسة (وكيل فرعي): execute = ينفّذ (بموافقات الجلسة نفسها)،
 * review = يراجع التغييرات للقراءة فقط
 */
export type DelegationMode = "execute" | "review";
/** مين بدأ التفويض: المستخدم من الواجهة، أو وكيل الجلسة بأداة seework_delegate */
export type DelegationSource = "ui" | "tool";

/** تفويض شغّال الحين على الجلسة */
export interface DelegationRunning {
  id: string;
  engine: Engine;
  mode: DelegationMode;
  source: DelegationSource;
  startedAt: number;
}

/** حدود مهلة التفويض بالدقائق (الإعداد العام delegationTimeoutMin) */
export const DELEGATION_TIMEOUT_RANGE = { min: 1, max: 120 } as const;
/** أقصى طول لنص مهمة التفويض */
export const MAX_DELEGATION_TASK = 20_000;

/** الفحوص شغّالة الحين: الأمر الحالي وترتيبه */
export interface ChecksRunning {
  current: string;
  index: number;
  total: number;
}
