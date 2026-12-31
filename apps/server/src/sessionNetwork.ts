import { classifyEngineError } from "@seework/shared";
import type { TurnResult } from "./engines/types.js";
import type { Session } from "./session.js";

/**
 * انقطاع الشبكة وسط الدور: بدل ما تفشل المهمة وتنتظر المستخدم، الجلسة تبقى «تعمل» وتكمّل لحالها لما ترجع الشبكة.
 * - محرّك يعيد الاتصال بنفسه (Codex، وClaude لعدد محاولات): نعرض إنه ينتظر الشبكة بس (engineNetwork).
 * - دور فشل بسبب الاتصال: نرسل للمحرّك طلب إكمال بفواصل تطول. محرّك الجلسة نفسه هو اللي يجرّب الشبكة، فيشتغل مع أي
 *   بروكسي أو مزوّد بدون ما نتصل بأي عنوان من عندنا.
 * الإكمال يمر بنفس الموافقات وقيود وضع التخطيط، لأنه رسالة عادية للمحرّك.
 */

const s1 = 1000;
/** قبل كل محاولة؛ مجموعها حوالي 17 دقيقة. قابلة للتبديل في الاختبارات */
export const networkRetry = {
  delaysMs: [5 * s1, 15 * s1, 30 * s1, 60 * s1, 60 * s1, 120 * s1, 120 * s1, 300 * s1, 300 * s1],
  /** أقصى محاولات لرسالة المستخدم الواحدة، حتى لو الدور يتقدّم شوي بين انقطاع والثاني */
  maxPerPrompt: 20,
};

export const RESUME_PROMPT =
  "انقطع الاتصال بالشبكة في منتصف دورك السابق. أكمل آخر طلب من حيث توقفت. تأكد أولاً من حالة الملفات والأوامر التي بدأتها قبل الانقطاع، ولا تُعد ما انتهى.";

export const NETWORK_LOST_NOTICE = "انقطع الاتصال بالشبكة في منتصف الدور. سيكمل SeeWork تلقائياً عند عودتها، ويمكنك إيقافه بزر الإيقاف.";
export const NETWORK_GAVE_UP_NOTICE = "حاولنا المتابعة بعد انقطاع الشبكة ولم يعد الاتصال. عند عودة الشبكة اضغط «إعادة المحاولة».";

/** خطأ اتصال (مو رفض من المزوّد): المحوّل يحدده لو بروتوكوله يوضّحه، وإلا من نص الخطأ */
export const isConnectionFailure = (r: Pick<TurnResult, "isError" | "network" | "errorMessage" | "errorCode">): boolean =>
  r.isError && (r.network ?? classifyEngineError(r.errorMessage ?? "", r.errorCode) === "connection_failed");

/** المحرّك نفسه يعيد الاتصال وسط الدور، أو رجع */
export function engineNetwork(s: Session, waiting: boolean) {
  if (s.networkTimer || s.networkWait === waiting || (waiting && !s.busy)) return;
  s.networkWait = waiting;
  s.log.info(waiting ? "المحرّك ينتظر الشبكة" : "عاد اتصال المحرّك");
  s.setStatus(s.status);
}

/** المحرّك أنتج شي: الاتصال شغّال، والانقطاع الجاي يبدأ محاولاته من الأول */
export function networkAlive(s: Session) {
  s.networkTries = 0;
  engineNetwork(s, false);
}

/** يلغي الانتظار بدون تغيير حالة الجلسة. يرجع true لو كان فيه إكمال مجدول */
export function clearNetworkWait(s: Session): boolean {
  const pending = !!s.networkTimer;
  if (s.networkTimer) clearTimeout(s.networkTimer);
  s.networkTimer = null;
  s.networkRetryAt = null;
  s.networkWait = false;
  s.networkTries = 0;
  return pending;
}

/** دور انتهى بخطأ اتصال: يجدول الإكمال ويرجع true (الجلسة تبقى تعمل). false = النهاية العادية */
export function resumeAfterNetwork(s: Session, result: TurnResult): boolean {
  const giveUp = () => {
    clearNetworkWait(s);
    return false;
  };
  if (!isConnectionFailure(result) || s.stopRequested || s.delegationRun) return giveUp();
  const delay = networkRetry.delaysMs[s.networkTries];
  if (delay === undefined || s.networkTotal >= networkRetry.maxPerPrompt) {
    s.publish({ type: "notice", sessionId: s.id, text: NETWORK_GAVE_UP_NOTICE });
    return giveUp();
  }
  if (!s.networkTotal) s.publish({ type: "notice", sessionId: s.id, text: NETWORK_LOST_NOTICE });
  s.networkTries++;
  s.networkTotal++;
  s.networkWait = true;
  s.networkTimer = setTimeout(() => void resume(s), delay);
  s.networkTimer.unref?.();
  s.networkRetryAt = Date.now() + delay;
  s.turnStartedAt = Date.now();
  s.log.warn("انقطع الاتصال في منتصف الدور؛ ستتم المتابعة بعد مهلة", { data: { attempt: s.networkTries, total: s.networkTotal, delayMs: delay } });
  s.setStatus("running");
  return true;
}

async function resume(s: Session) {
  const timer = s.networkTimer;
  // المستخدم أوقف أو أرسل رسالة أو انقفلت الجلسة ونحن ننتظر
  const stale = () => s.closed || !timer || s.networkTimer !== timer;
  let sending = false;
  try {
    const problem = s.unusable ?? s.adapter.blocked?.() ?? (await s.adapter.preflight?.()) ?? null;
    if (stale()) return;
    if (problem) throw new Error(problem);
    sending = true;
    s.networkTimer = null;
    s.networkRetryAt = null;
    s.log.info("متابعة الدور بعد انقطاع الشبكة", { data: { attempt: s.networkTries } });
    s.adapter.send(RESUME_PROMPT, []);
    // نبث إن المحاولة بدأت (العدّ التنازلي يختفي)
    s.setStatus(s.status);
  } catch (err) {
    if (stale() && !sending) return;
    clearNetworkWait(s);
    s.turnStartedAt = null;
    if (s.queue.length) s.queuePaused = true;
    s.publish({ type: "error", sessionId: s.id, message: (err as Error).message, engineFailure: true });
    s.setStatus("error");
  }
}
