import { unmergedCount } from "./workspace.js";
import { withTimeout } from "./sessionSupport.js";
import type { Session } from "./session.js";

/**
 * عدد الملفات اللي في نسخة الجلسة وما انضمت للمشروع الأصلي: شريط المحادثة وعلامة القائمة.
 * ينحسب بعد كل دور ولما تنفتح الجلسة، بالخلفية: حسابه لقطة git على index مؤقت، فما يلمس شغل الوكيل.
 */
type Job = { again: boolean; done: Promise<void> };
const counting = new WeakMap<Session, Job>();
/** أقصى انتظار لعدّ شغّال قبل الدمج أو الإغلاق: مستودع ضخم ما يعلّقهم */
const SETTLE_MS = 8_000;

export function countUnmerged(s: Session): Promise<void> {
  const current = counting.get(s);
  // طلب ثاني وصل والأول شغّال: الأول ممكن يكون صوّر قبل آخر تعديل، فيعيد مرة بعد ما يخلص
  if (current) {
    current.again = true;
    return current.done;
  }
  const job: Job = { again: true, done: Promise.resolve() };
  counting.set(s, job);
  job.done = run(s, job);
  return job.done;
}

/** git العدّ يشتغل من داخل النسخة، وويندوز يرفض حذف مجلد فيه عملية: ننتظره قبل الدمج أو الحذف أو الإغلاق */
export async function countSettled(s: Session): Promise<void> {
  const jobs = [s, ...s.sharers()].flatMap((o) => counting.get(o)?.done ?? []);
  if (jobs.length) await withTimeout(Promise.all(jobs), SETTLE_MS, "").catch(() => {});
}

async function run(s: Session, job: Job): Promise<void> {
  try {
    while (job.again) {
      job.again = false;
      // أثناء الدمج أو الحذف النسخة نفسها تتغيّر: نتيجتهم هي المرجع
      if (s.closed || s.workspaceOp || !s.hasActiveWorktree) return;
      const count = await unmergedCount(s.workspace);
      if (s.closed || s.workspaceOp || !s.hasActiveWorktree) return;
      for (const o of [s, ...s.sharers()]) setUnmerged(o, count);
    }
  } catch (err) {
    s.log.warn("تعذّر عدّ التعديلات اللي ما اندمجت", { err });
  } finally {
    counting.delete(s);
  }
}

function setUnmerged(s: Session, count: number) {
  if (s.unmerged === count) return;
  s.unmerged = count;
  // تغيّر شي بعد «حفظ ودمج»: شغلها ما عاد كله في الفرع الأصلي
  if (count > 0) delete s.workspace.mergedAt;
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
}
