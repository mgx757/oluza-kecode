import type { WorkLimits } from "@seework/shared";
import type { EngineUsage } from "./engines/types.js";
import type { Session } from "./session.js";
import { endFix } from "./sessionFix.js";
import { addUsage } from "./sessionSupport.js";
import { readTasks, taskSessions } from "./tasks.js";
import { cleanLimits, readLimits } from "./workLimits.js";

/**
 * سقف التكلفة والوقت: يحمي من شغل يطوّل أو يكلّف والمستخدم مو موجود.
 * العدّ من آخر رسالة أرسلها المستخدم بنفسه، ويشمل كل اللي يمشي بعدها لحاله: الإصلاح التلقائي، والإكمال بعد انقطاع
 * الشبكة، والرسائل المنتظرة. رسالة جديدة منه تبدأ عدّ جديد، فالوصول للحد ما يقفل الجلسة.
 * سقف المهمة يغلب سقف المشروع (كل حد لحاله)، وكل محاولة لها عدّها.
 */
export interface WorkRun {
  limits: WorkLimits;
  costStart: number;
  /** وقت العمل الفعلي: بدون انتظار المستخدم أو الشبكة */
  workedMs: number;
  since: number | null;
  timer: NodeJS.Timeout | null;
  hit: "cost" | "time" | null;
}

/** طول الدقيقة؛ قابل للتبديل في الاختبارات */
export const limitClock = { minuteMs: 60_000 };

function limitsFor(s: Session): WorkLimits {
  const { scope } = s.memory;
  const task = readTasks(scope).find((t) => taskSessions(t).includes(s.id));
  return { ...readLimits(scope), ...cleanLimits(task?.limits), ...cleanLimits(s.ownLimits) };
}

/** قبل كل رسالة. own = المستخدم أرسلها الحين، مو من القائمة ولا من الإصلاح التلقائي */
export function startWork(s: Session, own: boolean) {
  if (s.work && !s.work.hit && !own) return;
  stopWork(s);
  s.work = { limits: limitsFor(s), costStart: s.usage.costUsd ?? 0, workedMs: 0, since: null, timer: null, hit: null };
}

export function stopWork(s: Session) {
  if (s.work?.timer) clearTimeout(s.work.timer);
  s.work = null;
}

/** وقت الشغل الفعلي من بداية الجلسة، ومعه الجزء اللي يمشي الحين */
export const workedMs = (s: Session) => s.workMs + (s.workSince === null ? 0 : Date.now() - s.workSince);

/** مع كل تغيّر حالة: يحسب الوقت اللي مر، ويشغّل المؤقّت لو الوكيل يعمل فعلاً */
export function trackWork(s: Session) {
  s.workMs = workedMs(s);
  s.workSince = s.closed || s.status !== "running" || s.networkWait ? null : Date.now();
  const w = s.work;
  if (!w) return;
  if (w.timer) clearTimeout(w.timer);
  w.timer = null;
  if (w.since !== null) w.workedMs += Date.now() - w.since;
  w.since = null;
  if (s.closed || w.hit || !w.limits.minutes || s.status !== "running" || s.networkWait) return;
  w.since = Date.now();
  w.timer = setTimeout(() => stopAtLimit(s, "time"), Math.max(0, w.limits.minutes * limitClock.minuteMs - w.workedMs));
  w.timer.unref?.();
}

const money = (n: number) => `$${n.toFixed(2)}`;

/** تكلفة الشغل من بدايته لو وصلت الحد، وإلا null */
function overCost(s: Session, total: number | undefined): number | null {
  const w = s.work;
  if (!w || w.hit || w.limits.costUsd === undefined || total === undefined) return null;
  const spent = total - w.costStart;
  return spent >= w.limits.costUsd ? spent : null;
}

/** المحرّك بلّغ عن استخدامه وسط الدور (تراكمي منذ بدايته): نوقف قبل ما يكمل الدور */
export function costDuringTurn(s: Session, usage: EngineUsage) {
  const spent = overCost(s, addUsage(s.usageBase, { ...s.engineUsage, ...usage }).costUsd);
  if (spent !== null && s.busy) stopAtLimit(s, "cost", spent);
}

/** الدور خلص والتكلفة وصلت الحد: ما فيه شي نوقفه، بس ما نبدأ شي بعده لحالنا */
export function costAfterTurn(s: Session) {
  const w = s.work;
  const spent = overCost(s, s.usage.costUsd);
  if (!w || spent === null) return;
  w.hit = "cost";
  s.log.info("وصلت التكلفة إلى الحد بعد الدور", { data: { spent, limit: w.limits.costUsd } });
  endFix(s);
  if (s.queue.length && !s.queuePaused) {
    s.queuePaused = true;
    s.queueChanged();
  }
  s.publish({ type: "notice", sessionId: s.id, text: `وصلت التكلفة إلى ${money(spent)} والحد ${money(w.limits.costUsd ?? 0)}، فلن نبدأ شيئاً جديداً تلقائياً. أرسل رسالة إذا أردت المتابعة.` });
}

function stopAtLimit(s: Session, kind: "cost" | "time", spent = 0) {
  const w = s.work;
  if (!w || w.hit || s.closed) return;
  w.hit = kind;
  if (w.timer) clearTimeout(w.timer);
  w.timer = null;
  s.log.warn("وصل العمل إلى الحد؛ جارٍ إيقافه", { data: { kind, spent, maxUsd: w.limits.costUsd, maxMinutes: w.limits.minutes } });
  const text =
    kind === "time"
      ? `أوقف SeeWork العمل: وصل حد الوقت (${w.limits.minutes} دقيقة). أرسل رسالة إذا أردت المتابعة.`
      : `أوقف SeeWork العمل: وصلت التكلفة إلى ${money(spent)} والحد ${money(w.limits.costUsd ?? 0)}. أرسل رسالة إذا أردت المتابعة.`;
  s.publish({ type: "notice", sessionId: s.id, text });
  s.interrupt().catch((err) => {
    s.log.error("تعذّر إيقاف الدور عند الحد", { err });
    if (!s.closed) s.publish({ type: "error", sessionId: s.id, message: `وصل العمل إلى الحد وتعذّر إيقافه: ${(err as Error).message}` });
  });
}
