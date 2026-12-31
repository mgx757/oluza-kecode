import { checksFailurePrompt, type CheckRun, type ChecksConfig } from "@seework/shared";
import type { Session } from "./session.js";

/**
 * حلقة الإصلاح التلقائية: فشلت الفحوص التلقائية بعد الدور، فنرسل الفشل للوكيل يصلحه ونعيد الفحص بعد دوره.
 * الإصلاح رسالة عادية تظهر في المحادثة وتمر بنفس الموافقات. مطفّية لين يفعّلها المستخدم للمشروع.
 * توقف لما: تنجح الفحوص، أو تخلص المحاولات، أو يتكرر نفس الخطأ، أو ما يغيّر الوكيل شي، أو يتدخل المستخدم.
 */
export const MAX_FIX_ROUNDS = 3;

export interface FixState {
  round: number;
  /** نص رسالة الإصلاح: أي رسالة غيرها تعني إن المستخدم تدخّل، والحلقة توقف */
  prompt: string;
  signature: string;
}

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g");

/** بصمة الفشل: نفس الأوامر بنفس المخرجات. الأوقات والمدد تتغيّر كل تشغيل، فما تنحسب */
export const failureSignature = (results: readonly CheckRun[]): string =>
  JSON.stringify(
    fixable(results).map((r) => [
      r.command,
      r.code,
      r.output.replace(ANSI, "").replace(/\d+(?::\d+){1,2}(?:\.\d+)?/g, "").replace(/\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds|m|min)\b/gi, "").replace(/\s+/g, " ").trim(),
    ]),
  );

/** أمر اشتغل وطلع بكود فشل. أمر ما انوجد أو علّق أو وقفه المستخدم مو شي يصلحه الوكيل في الكود */
const fixable = (results: readonly CheckRun[]) => results.filter((r) => !r.ok && r.code !== undefined);

const notice = (s: Session, text: string) => s.publish({ type: "notice", sessionId: s.id, text });

export function endFix(s: Session, text?: string) {
  if (!s.fix) return;
  s.log.info("انتهى الإصلاح التلقائي", { data: { rounds: s.fix.round } });
  s.fix = null;
  if (s.closed) return;
  if (text) notice(s, text);
  s.emitLive({ type: "session", session: s.info() });
}

/** دور الإصلاح خلص والوكيل ما غيّر أي ملف: الفحص بيطلع بنفس النتيجة */
export function fixChangedNothing(s: Session) {
  if (s.fix) endFix(s, `توقف الإصلاح التلقائي: لم يغيّر الوكيل أي ملف في المحاولة ${s.fix.round}.`);
}

/** بعد الفحوص التلقائية: يبدأ محاولة إصلاح، أو ينهي الحلقة */
export async function fixAfterChecks(s: Session, config: ChecksConfig, r: { ok: boolean; results: CheckRun[]; stopped: boolean } | null): Promise<void> {
  const round = s.fix?.round ?? 0;
  if (!r || s.closed) return;
  if (r.ok) return endFix(s, `نجحت الفحوص بعد الإصلاح التلقائي. عدد المحاولات: ${round}.`);
  // المستخدم أوقف الدور أو الفحوص، أو أرسل رسالة، أو عنده رسائل تنتظر: هو اللي يقود الحين
  if (!config.fix || !fixable(r.results).length || r.stopped || s.stopRequested || s.work?.hit || s.busy || s.inFlight > 0 || s.queue.length || s.planning || s.delegationRun || s.workspaceOp || s.unusable) return endFix(s);
  const signature = failureSignature(r.results);
  if (s.fix?.signature === signature) return endFix(s, `توقف الإصلاح التلقائي: تكرر الخطأ نفسه بعد المحاولة ${round}.`);
  if (round >= MAX_FIX_ROUNDS) return endFix(s, `توقف الإصلاح التلقائي: لم تنجح الفحوص بعد ${round} محاولات. راجع آخر نتيجة.`);
  const prompt = checksFailurePrompt(r.results, config.lang === "en", true);
  s.fix = { round: round + 1, prompt, signature };
  s.log.info("بدأت محاولة إصلاح تلقائية", { data: { round: round + 1, max: MAX_FIX_ROUNDS } });
  notice(s, `الإصلاح التلقائي: المحاولة ${round + 1} من ${MAX_FIX_ROUNDS}.`);
  try {
    await s.send(prompt);
  } catch (err) {
    s.log.warn("تعذّر إرسال محاولة الإصلاح", { err });
    s.fix = null;
    if (!s.closed) s.publish({ type: "error", sessionId: s.id, message: `توقف الإصلاح التلقائي: ${(err as Error).message}` });
  }
}
