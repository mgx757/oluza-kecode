import { MAX_PR_FIX_ROUNDS, type PrFailure } from "@seework/shared";
import { gitText } from "./git.js";
import { errorLines, type GhRunner } from "./pr.js";
import { fixPrBlock, fixPrPrompt, prFailures } from "./prFailure.js";
import type { Session } from "./session.js";

/**
 * الإصلاح التلقائي لفحوص طلب الدمج: فشلت الفحوص، فنرسل السبب للوكيل، وبعد ما يخلص نرفع إصلاحه على نفس
 * الطلب بدون مراجعة، فتنعاد الفحوص. مطفّي لين يفعّله المستخدم لهذا الطلب.
 * ينطفي لما: تخلص المحاولات، أو يتكرر نفس الخطأ، أو ما يغيّر الوكيل شي، أو يوقف دوره، أو يوصل الشغل حده،
 * أو تفشل الفحوص المحلية. رسالة من المستخدم وسط الإصلاح تلغي الرفع، والقرار يرجع له.
 */
export interface PrFixRun {
  prompt: string;
  at: number;
  /** آخر دور خلص بنجاح */
  done: boolean;
}

const VIEW_TIMEOUT_MS = 60_000;
const stepping = new WeakSet<Session>();

const save = (s: Session) => {
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
};
const notice = (s: Session, text: string) => s.publish({ type: "notice", sessionId: s.id, text });

export function setPrAutoFix(s: Session, on: boolean, english = false) {
  const pr = s.workspace.pr;
  if (!pr) throw new Error("لا يوجد طلب دمج لهذه المحادثة.");
  if (on === !!pr.auto) return;
  if (on) pr.auto = { round: 0, ...(english ? { lang: "en" as const } : {}) };
  else {
    delete pr.auto;
    s.prFix = null;
  }
  s.log.info(on ? "فُعّل إصلاح طلب الدمج التلقائي" : "عُطّل إصلاح طلب الدمج التلقائي");
  save(s);
}

function turnOff(s: Session, why: string) {
  s.prFix = null;
  if (s.workspace.pr) delete s.workspace.pr.auto;
  s.log.info("توقف إصلاح طلب الدمج التلقائي", { data: { why } });
  if (s.closed) return;
  notice(s, `عُطّل إصلاح طلب الدمج: ${why}`);
  save(s);
}

/** بصمة الفشل: الأرقام تتغيّر كل تشغيل (المدد، وأسماء المجلدات المؤقتة)، فما تنحسب */
const signatureOf = (failures: readonly PrFailure[]) =>
  JSON.stringify(failures.map((f) => [f.name, f.step, (f.log ?? "").split("\n").slice(-12).join("\n").replace(/\d+/g, "")]).sort());

/** الجلسة فاضية فعلاً: لا دور ولا فحوص محلية ولا تثبيت ولا انتظار شبكة */
const idle = (s: Session) => fixPrBlock(s) === null && !s.checksRun && !s.installProc && !s.networkWait;

/** فيه شي ينرفع: ملفات ما انحفظت، أو commit سواه الوكيل بنفسه */
async function changedSince(cwd: string, head: string): Promise<boolean> {
  if ((await gitText(["status", "--porcelain"], { cwd, timeoutMs: 60_000 })).trim()) return true;
  return (await gitText(["rev-parse", "HEAD"], { cwd, timeoutMs: 60_000 })).trim() !== head;
}

/** ينادى كل دورة متابعة: يبدأ محاولة، أو يرفع إصلاح اللي خلصت، أو ما يسوي شي */
export async function prAutoStep(s: Session, gh: GhRunner, changed = changedSince): Promise<void> {
  if (!s.workspace.pr?.auto || s.closed || !s.hasActiveWorktree || stepping.has(s)) return;
  stepping.add(s);
  try {
    await (s.prFix ? finish(s, gh, changed) : begin(s, gh));
  } catch (err) {
    s.log.warn("تعذّر إصلاح طلب الدمج التلقائي", { err });
    turnOff(s, (err as Error).message);
  } finally {
    stepping.delete(s);
  }
}

async function begin(s: Session, gh: GhRunner) {
  const pr = s.workspace.pr!;
  const auto = pr.auto!;
  const st = pr.status;
  if (!st || st.stale || !st.head) return;
  if (st.state !== "open") {
    delete pr.auto;
    return save(s);
  }
  // ننتظر كل الفحوص عشان الوكيل يشوف كل الأسباب مرة وحدة
  if (st.pending) return;
  if (!st.failed) {
    if (st.passed && auto.round) {
      notice(s, `نجحت فحوص طلب الدمج بعد الإصلاح التلقائي. عدد المحاولات: ${auto.round}.`);
      pr.auto = { round: 0, ...(auto.lang ? { lang: auto.lang } : {}) };
      save(s);
    }
    return;
  }
  if (auto.handled === st.head || !idle(s)) return;
  if (s.work?.hit) return turnOff(s, "وصل العمل إلى حد التكلفة أو الوقت.");
  if (auto.round >= MAX_PR_FIX_ROUNDS) return turnOff(s, `لم تنجح الفحوص بعد ${auto.round} محاولات.`);
  const failures = await prFailures(pr.url, st.failures, gh, s.workspace.worktreePath!);
  // الجلب ياخذ ثواني: المستخدم ممكن أطفأه أو أرسل رسالة، أو الطلب تحدّث
  if (s.closed || s.workspace.pr !== pr || pr.auto !== auto || pr.status?.head !== st.head || !idle(s)) return;
  if (!failures.some((f) => f.log)) return turnOff(s, "تعذّر جلب سجل الفشل من GitHub.");
  const signature = signatureOf(failures);
  if (auto.signature === signature) return turnOff(s, `تكرر الخطأ نفسه بعد المحاولة ${auto.round}.`);
  const round = auto.round + 1;
  pr.auto = { ...auto, round, handled: st.head, signature };
  const prompt = fixPrPrompt(failures, auto.lang === "en");
  s.prFix = { prompt, at: Date.now(), done: false };
  save(s);
  notice(s, `إصلاح طلب الدمج: المحاولة ${round} من ${MAX_PR_FIX_ROUNDS}. عندما ينتهي الوكيل يرفع SeeWork الإصلاح إلى الطلب.`);
  s.log.info("بدأت محاولة إصلاح لطلب الدمج", { data: { round } });
  await s.send(prompt);
}

async function finish(s: Session, gh: GhRunner, changed: typeof changedSince) {
  if (!idle(s)) return;
  const run = s.prFix!;
  const pr = s.workspace.pr!;
  const auto = pr.auto!;
  const cwd = s.workspace.worktreePath!;
  if (s.work?.hit) return turnOff(s, "وصل العمل إلى حد التكلفة أو الوقت.");
  if (!run.done || s.stopRequested) return turnOff(s, "توقف دور الوكيل قبل أن ينتهي، ولم يُرفع شيء.");
  if (s.lastChecks && !s.lastChecks.ok && s.lastChecks.at >= run.at) return turnOff(s, "فشلت الفحوص المحلية بعد الإصلاح، ولم يُرفع شيء.");
  if (!(await changed(cwd, auto.handled!))) return turnOff(s, "لم يغيّر الوكيل شيئاً. اقرأ رده، فقد لا يكون السبب في الكود.");
  // طلب مقفول: الرفع بيفتح طلب جديد. وcommit من شخص ثاني: المستخدم يقرر
  const view = await gh(["pr", "view", pr.url, "--json", "state,headRefOid"], { cwd, timeoutMs: VIEW_TIMEOUT_MS });
  if (view.code !== 0) throw new Error(errorLines(view.stderr) || `gh exit ${view.code}`);
  const now = JSON.parse(view.stdout) as { state?: string; headRefOid?: string };
  if (now.state !== "OPEN" || now.headRefOid !== auto.handled) return turnOff(s, "أُغلق الطلب أو تغيّر على GitHub، ولم يُرفع شيء.");
  const draft = await s.preparePr(gh);
  // رسالة وصلت وإحنا نجهّز: المستخدم تدخّل
  if (s.prFix !== run || !idle(s)) return;
  s.prFix = null;
  await s.createPr(draft.draftId, "Fix failing checks", draft.body, gh);
  notice(s, `رفع SeeWork إصلاح المحاولة ${auto.round} إلى طلب الدمج، وتُعاد الفحوص على GitHub.`);
}
