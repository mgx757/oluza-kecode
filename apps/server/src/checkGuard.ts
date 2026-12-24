import { readChecks } from "./checks.js";
import { changedCheckFiles, checkFiles, type CheckFiles } from "./guardedFiles.js";
import type { Session } from "./session.js";

/**
 * الفحوص المعتمدة تشتغل بدون بطاقة، لكن المستخدم وافق على «pnpm test» بمعناه وقتها. لو تغيّر تعريفه بعدها
 * (سكربت test في package.json، أو vitest.config.ts) صار أمراً ثانياً، فنسأل مرة قبل أول تشغيل.
 *
 * المعتمد (s.checksSeen) = حالة الملفات مع أول رسالة في الجلسة، ثم آخر حالة وافق عليها المستخدم: بطاقة run_checks،
 * أو حفظ إعداد الفحوص، أو ضغطة «شغّل الفحوص». الوصول الكامل ما يسأل عن شي، فما ينفحص فيه.
 */
export interface SeenChecks {
  /** فاضية = ما نعرف وش كانت الحالة، فنسأل */
  digest: string;
  /** لأسماء الملفات في البطاقة؛ ما تنحفظ على القرص */
  files?: CheckFiles["files"];
}

/** جواب البطاقة، سواء من askApproval أو من أداة مغلّفة */
interface Decision {
  approved: boolean;
  reason?: string;
}

const NAMES_SHOWN = 6;

function accept(s: Session, now: CheckFiles) {
  const same = s.checksSeen?.digest === now.digest;
  s.checksSeen = now;
  if (!same && !s.closed) s.saveMeta();
}

/** قبل أول رسالة: الحالة اللي بدأ منها الوكيل. مشروع بدون فحوص محفوظة ما يحتاجها (المقترحة تمر على بطاقة أصلاً) */
export async function noteCheckFiles(s: Session): Promise<void> {
  if (s.checksSeen) return;
  if (s.workspace.scratch || !readChecks(s.memory.scope)?.commands.length) s.checksSeen = { digest: "" };
  else accept(s, await checkFiles(s.cwd));
}

/** المستخدم نفسه شغّل الفحوص أو حفظ إعدادها: الحالة الحالية معتمدة */
export async function acceptCheckFiles(s: Session): Promise<void> {
  accept(s, await checkFiles(s.cwd));
}

/** أسماء الملفات اللي تغيّرت من آخر موافقة؛ null = ما تغيّر شي. القائمة فاضية لو ما نعرف الأسماء (بعد إعادة تشغيل الخادم) */
function changedSince(s: Session, now: CheckFiles): string[] | null {
  if (s.checksSeen?.digest === now.digest) {
    s.checksSeen.files ??= now.files;
    return null;
  }
  return s.checksSeen?.files ? changedCheckFiles(s.checksSeen.files, now.files) : [];
}

const list = (names: string[]) => names.slice(0, NAMES_SHOWN).join(", ") + (names.length > NAMES_SHOWN ? ` (+${names.length - NAMES_SHOWN})` : "");

/** للفحص التلقائي بعد الدور: نص التنبيه لو لازم المستخدم يشغّله بنفسه، أو null */
export async function autoChecksBlocked(s: Session): Promise<string | null> {
  if (s.approvalMode === "full") return null;
  const names = changedSince(s, await checkFiles(s.cwd));
  if (!names) return null;
  return `ما شغّلت الفحوص تلقائياً: تغيّرت ملفات تحدد وش تشغّل الفحوص${names.length ? ` (${list(names)})` : ""}. راجعها، وبعدها شغّل الفحوص بنفسك.`;
}

/**
 * قبل ما تشغّل أداة من أدوات الوكيل فحصاً معتمداً. ask = بطاقة أمر عادية بالسبب.
 * tool = أداة تشغّل جزءاً من الفحوص (اختبارات متأثرة، ESLint): الموافقة عليها ما تعتمد باقي الفحوص.
 */
export async function confirmCheckFiles(s: Session, ask: (why: string) => Promise<Decision>, tool?: "tests" | "lint"): Promise<{ asked: boolean; refused?: Decision }> {
  let asked = false;
  while (s.approvalMode !== "full") {
    // بعد الموافقة نعيد الحساب: الوكيل ممكن غيّر الملفات والبطاقة معروضة
    const now = await checkFiles(s.cwd);
    if (tool && s.checkToolsSeen.get(tool) === now.digest) break;
    const names = changedSince(s, now);
    if (!names) break;
    const d = await ask(`Files that decide what the checks run have changed${names.length ? `: ${list(names)}` : " since you approved them"}`);
    asked = true;
    if (!d.approved) return { asked, refused: d };
    if (tool) s.checkToolsSeen.set(tool, now.digest);
    else accept(s, now);
  }
  return { asked };
}
