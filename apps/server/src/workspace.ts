import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import type { ChangedFile, FolderInfo, LineEndingsOnly, MergeReview, WorkspaceInfo } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { assertBranchName, assertSafePath, assertSessionBranch, assertSha, git, GitError, gitText, repoDefinesFilters, splitZ } from "./git.js";
import { addExcludes, evaluate, excludeSpec, pendingEntries, readExcludes, trackedDirs } from "./mergeGuard.js";
import { dropPackagesLink } from "./packages.js";
import { copyConfiguredFiles, copyInfo, readMergeGuard, type CopyResult } from "./projects.js";
import { scanCode } from "./codeScan.js";
import { scanSecrets } from "./secretScan.js";
import { scanPackages } from "./vulnScan.js";
import { describeChanges, diffTrees, locateRepo, reservedNameExcludes, takeSnapshot, type RepoLocation } from "./snapshot.js";

/**
 * نسخة الجلسة (git worktree):
 *   المكان: <مجلد البيانات>/worktrees/<معرّف قصير>/<اسم المستودع>  (خارج المشروع، فما تشوفها أدواته ولا وكلاؤه)
 *   الفرع:  seework/<معرّف قصير>  من HEAD الحالي للمجلد الأصلي
 *
 * على المجلد الأصلي ما نشغّل إلا أوامر قراءة، وwortree add/remove، وmerge بشروطه (ما فيه تعديلات على ملفات متتبَّعة وعلى نفس الفرع)،
 * وmerge --abort لو صار تعارض. ما في reset ولا clean ولا checkout ولا push ولا أي force.
 */

export const worktreesRoot = () => path.join(userDataDir(), "worktrees");

/** مهلة العمليات الثقيلة (إنشاء نسخة لمستودع كبير، أو commit بـ hooks) */
const LONG_MS = 5 * 60_000;

export class WorkspaceError extends Error {}

/**
 * عدد الملفات المعدّلة أو غير المتتبَّعة (بدون المتجاهلة). ينحسب قبل ما يوافق المستخدم على المجلد، فما نشغّل شي من إعداد المستودع:
 * لو يعرّف فلاتره بنفسه ما ينحسب العدد (undefined)، وما ندخل المستودعات الفرعية (dirty): git يشغّل status داخلها بإعدادها هي.
 */
async function dirtyCount(dir: string): Promise<number | undefined> {
  if (await repoDefinesFilters(dir)) return;
  let out;
  try {
    out = await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"], { cwd: dir, offline: true, timeoutMs: 60_000 });
  } catch (err) {
    // مثل نسخة جزئية ناقصها كائن: العدد معلومة إضافية، وما يمنع فتح المجلد
    if (err instanceof GitError) return;
    throw err;
  }
  // في -z: سطر الإعادة تسمية يتبعه المسار القديم كعنصر مستقل؛ نعد الأسطر اللي تبدأ برمز حالة
  return splitZ(out.stdout).filter((l) => /^[ MADRCTU?!]{2} /.test(l)).length;
}

/** مسارات الملفات المتتبَّعة اللي فيها تعديل أو staged (غير المتتبَّعة ما تُحسب) */
async function trackedChanges(dir: string): Promise<string[]> {
  const out = await git(["status", "--porcelain=v1", "-z", "--untracked-files=no", "--ignore-submodules=none"], { cwd: dir, timeoutMs: 60_000 });
  const parts = splitZ(out.stdout);
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const m = /^([ MADRCTU?!]{2}) (.*)$/s.exec(parts[i]);
    if (!m) continue;
    paths.push(m[2]);
    // إعادة التسمية والنسخ: المسار القديم يجي بعدها كعنصر مستقل
    if (/[RC]/.test(m[1])) i++;
  }
  return paths;
}

/** فوق هذا العدد نكتفي برسالة الرفض: كل ملف أمر git لحاله */
const MAX_LINE_ENDING_CHECKS = 200;

/** من الملفات اللي منعت الدمج: اللي محتواها نفسه وتغيّرت نهايات أسطرها بس (قراءة فقط، ما يغيّر شي) */
async function lineEndingsOnly(top: string, files: string[]): Promise<LineEndingsOnly | undefined> {
  if (files.length > MAX_LINE_ENDING_CHECKS) return;
  const same: string[] = [];
  try {
    for (let i = 0; i < files.length; i += 8) {
      const part = files.slice(i, i + 8);
      // المجلد والمجهّز (staged) الاثنين: الأمر المقترح يرجّعهم مع بعض، فلازم ما يكون في أي واحد منهم تعديل حقيقي
      const results = await Promise.all(part.map(async (f) => {
        for (const staged of [[], ["--cached"]]) {
          const r = await git(["--literal-pathspecs", "diff", "--quiet", "--no-ext-diff", "--ignore-cr-at-eol", ...staged, "HEAD", "--", f], { cwd: top, allowFail: true, timeoutMs: 20_000 });
          if (r.code !== 0) return false;
        }
        return true;
      }));
      results.forEach((ok, k) => ok && same.push(part[k]));
    }
  } catch {
    return;
  }
  if (!same.length) return;
  // علامة تنصيص مفردة: نفس المعنى في PowerShell وbash، وما ينفتح فيها متغير ولا أمر
  // أسماء مثل [id].tsx: git يقرأها كنمط بدون هذا الخيار
  const literal = same.some((f) => /[*?[\]\\]|^:/.test(f)) ? " --literal-pathspecs" : "";
  const command = `git -C '${top}'${literal} restore --staged --worktree -- ${same.map((f) => `'${f}'`).join(" ")}`;
  const safe = command.length <= 1500 && ![top, ...same].some((p) => /['"\u0000-\u001f]/.test(p));
  return { count: same.length, ...(safe ? { command } : {}), attributes: existsSync(path.join(top, ".gitattributes")) };
}

/** حالة المجلد الكاملة (مع غير المتتبَّع) للمقارنة قبل الدمج وبعده */
async function fullStatus(dir: string): Promise<string> {
  return (await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none"], { cwd: dir, timeoutMs: 60_000 })).stdout.toString("utf8");
}

/** أسماء الملفات غير المتتبَّعة اللي git رفض الدمج عشانها، من مخرجات الخطأ (بيئة C فالنص ثابت) */
export function parseOverwriteList(stderr: string): string[] {
  const lines = stderr.split(/\r?\n/);
  const start = lines.findIndex((l) => /untracked working tree files? would be overwritten by merge/i.test(l));
  if (start < 0) return [];
  const names: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (!l.startsWith("\t")) break;
    names.push(l.slice(1));
  }
  return names;
}

/**
 * الملفات غير المتتبَّعة في المجلد الأصلي اللي الفرع بيكتب فوقها (يضيف ملفاً بنفس المسار).
 * حساب مسبق بدون لمس شي؛ المرجع الأخير رفض git نفسه (parseOverwriteList).
 */
async function overwriteCandidates(top: string, baseBranch: string, branch: string): Promise<string[]> {
  const added = splitZ((await git(["diff", "--name-only", "-z", "--diff-filter=A", `refs/heads/${baseBranch}...refs/heads/${branch}`], { cwd: top, allowFail: true, timeoutMs: 60_000 })).stdout);
  if (!added.length) return [];
  const untracked = new Set(splitZ((await git(["ls-files", "-z", "-o", "--exclude-standard"], { cwd: top, allowFail: true, timeoutMs: 60_000 })).stdout));
  return added.filter((f) => untracked.has(f));
}

const listLines = (names: string[]) => names.slice(0, 10).map((n) => `• ${n}`).join("\n") + (names.length > 10 ? `\n… و${names.length - 10} غيرها` : "");

/** الفرع الحالي، أو null لو HEAD منفصل */
async function currentBranch(dir: string): Promise<string | null> {
  const r = await git(["symbolic-ref", "-q", "--short", "HEAD"], { cwd: dir, allowFail: true, offline: true, timeoutMs: 10_000 });
  const name = r.stdout.toString("utf8").trim();
  return r.code === 0 && name ? assertBranchName(name) : null;
}

async function headCommit(dir: string): Promise<string | null> {
  const r = await git(["rev-parse", "-q", "--verify", "HEAD^{commit}"], { cwd: dir, allowFail: true, offline: true, timeoutMs: 10_000 });
  return r.code === 0 ? assertSha(r.stdout.toString("utf8").trim()) : null;
}

/** فحص المجلد لنافذة بدء الجلسة. gitProblem = سبب من فحص git (غير مثبّت أو إصداره قديم) */
export async function inspectFolder(dir: string, gitProblem?: string): Promise<FolderInfo> {
  if (gitProblem) return { path: dir, git: false, reason: gitProblem };
  let loc: RepoLocation | null;
  try {
    loc = await locateRepo(dir);
  } catch (err) {
    return { path: dir, git: false, reason: (err as Error).message };
  }
  if (!loc) return { path: dir, git: false, reason: "المجلد ليس مستودع git." };
  if (!(await headCommit(dir))) return { path: dir, git: false, reason: "لا يحتوي المستودع على أي commit بعد، فلا يمكن إنشاء نسخة منه." };
  return { path: dir, git: true, branch: await currentBranch(dir), dirtyFiles: await dirtyCount(loc.top), copy: await copyInfo(loc.top), mergeGuard: readMergeGuard(loc.top) };
}

/** اسم مجلد آمن من اسم المستودع (يظهر للمحرّك كاسم المشروع) */
const safeName = (top: string) => {
  const n = path.basename(top).replace(/[^\w.-]/g, "_").replace(/^[.-]+/, "");
  return n.slice(0, 60) || "repo";
};

/**
 * ينشئ نسخة للجلسة. shortId = 8 حروف hex. يرجع معلومات النسخة ومجلد الجلسة داخلها
 * (لو المستخدم اختار مجلداً فرعياً في المستودع، الجلسة تشتغل في نفس المجلد الفرعي داخل النسخة).
 */
export async function createWorktree(dir: string, shortId: string): Promise<{ workspace: WorkspaceInfo; cwd: string; copy: CopyResult }> {
  const loc = await locateRepo(dir);
  if (!loc) throw new WorkspaceError("المجلد ليس مستودع git.");
  const base = await headCommit(dir);
  if (!base) throw new WorkspaceError("لا يحتوي المستودع على أي commit بعد، فلا يمكن إنشاء نسخة منه.");
  const branch = assertSessionBranch(`seework/${shortId}`);
  const holder = path.join(worktreesRoot(), shortId);
  const worktreePath = assertSafePath(path.join(holder, safeName(loc.top)));
  if (existsSync(holder)) throw new WorkspaceError("مجلد النسخة موجود من قبل؛ حاول مرة أخرى.");
  const exists = await git(["rev-parse", "-q", "--verify", `refs/heads/${branch}`], { cwd: loc.top, allowFail: true, timeoutMs: 10_000 });
  if (exists.code === 0) throw new WorkspaceError(`الفرع ${branch} موجود من قبل؛ حاول مرة أخرى.`);
  const baseBranch = await currentBranch(dir);
  await git(["worktree", "add", "-b", branch, "--", worktreePath, base], { cwd: loc.top, timeoutMs: LONG_MS });
  // ملفات المشروع المتجاهلة اللي طلبها المستخدم (مثل .env): ما تجي مع الـ commit فننسخها من الأصل
  const copy = await copyConfiguredFiles(loc.top, worktreePath);
  return {
    copy,
    workspace: { mode: "worktree", originalDir: dir, git: true, worktreePath, branch, baseCommit: base, baseBranch, state: "active" },
    // resolve يشيل الشرطة الأخيرة من البادئة (sub/)
    cwd: path.resolve(worktreePath, loc.prefix || "."),
  };
}

/** يتحقق من بيانات النسخة المحفوظة قبل أي أمر عليها (ملف الجلسة ممكن يكون انعدّل يدوياً) */
function checked(ws: WorkspaceInfo) {
  if (ws.mode !== "worktree" || !ws.worktreePath || !ws.branch || !ws.baseCommit) throw new WorkspaceError("ليست للجلسة نسخة.");
  const worktreePath = assertSafePath(ws.worktreePath);
  // النسخة لازم تكون داخل مجلد worktrees حقنا: ما نحذف أو نعدّل أي مجلد ثاني
  const rel = path.relative(worktreesRoot(), worktreePath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel.split(/[\\/]/).length !== 2) throw new WorkspaceError("مسار النسخة غير صالح.");
  return { worktreePath, holder: path.dirname(worktreePath), branch: assertSessionBranch(ws.branch), baseCommit: assertSha(ws.baseCommit), originalDir: assertSafePath(ws.originalDir) };
}

/** جذر المستودع الأصلي */
async function originalTop(originalDir: string): Promise<string> {
  if (!existsSync(originalDir)) throw new WorkspaceError(`المجلد الأصلي غير موجود: ${originalDir}`);
  const loc = await locateRepo(originalDir);
  if (!loc) throw new WorkspaceError("المجلد الأصلي لم يعد مستودع git.");
  return loc.top;
}

/** كل ما تغيّر في النسخة مقارنة بنقطة البداية (commits الجلسة + غير المحفوظ + الملفات الجديدة)، داخل مجلد الجلسة */
export async function workspaceChanges(ws: WorkspaceInfo, cwd: string): Promise<{ files: ChangedFile[]; count: number }> {
  const { baseCommit } = checked(ws);
  const loc = await locateRepo(cwd);
  if (!loc) throw new WorkspaceError("نسخة الجلسة لم تعد مستودع git.");
  const now = await takeSnapshot(cwd, LONG_MS);
  const changes = await diffTrees(loc, `${baseCommit}^{tree}`, now);
  return { files: await describeChanges(loc, changes), count: changes.length };
}

/** عدد الملفات اللي تغيّرت في النسخة كلها (مو بس مجلد الجلسة) وما اندمجت */
export async function unmergedCount(ws: WorkspaceInfo): Promise<number> {
  const { worktreePath, baseCommit } = checked(ws);
  if (!existsSync(worktreePath)) return 0;
  const loc = await locateRepo(worktreePath);
  if (!loc) return 0;
  const now = await takeSnapshot(worktreePath, LONG_MS);
  return (await diffTrees({ top: loc.top, prefix: "" }, `${baseCommit}^{tree}`, now)).length;
}

/**
 * «حفظ ودمج». بالترتيب، ونوقف عند أول شرط ما تحقق بدون ما نغيّر المجلد الأصلي:
 *   1. المجلد الأصلي على نفس الفرع اللي بدأت منه الجلسة، وبدون تعديلات على ملفات متتبَّعة (ولا staged)؛
 *      الملفات غير المتتبَّعة ما توقف الدمج، إلا لو الدمج بيكتب فوق واحد منها (نرفض ونعرض أسماءها)
 *   2. فحص اللي بيدخل الـ commit (mergeGuard.ts، بدون لمس index): لو فيه مشبوه نوقف بـ MergeNeedsReview،
 *      والمستخدم يرد بـ review: exclude (يستبعد المشبوهة ونعيد الفحص) أو asis (بشرط إن البصمة ما تغيّرت)
 *   3. commit في النسخة لكل التغييرات (لو فيه) برسالة المستخدم، بدون المستبعدة
 *   4. merge في المجلد الأصلي؛ لو فشل وفيه دمج معلّق: merge --abort ونتأكد إن HEAD وحالة الملفات رجعت زي ما كانت
 * حذف النسخة بعد النجاح خطوة منفصلة (removeMergedWorktree) بعد ما يتوقف المحرّك.
 */
/** الدمج انرفض قبل ما يغيّر شي؛ files = أسماء الملفات اللي منعته (للعرض) */
export class MergeRefused extends WorkspaceError {
  constructor(
    message: string,
    readonly files: string[] = [],
    readonly lineEndings?: LineEndingsOnly,
  ) {
    super(message);
  }
}

/** الدمج توقف قبل الـ commit عشان المستخدم يراجع اللي بيدخله؛ ما تغيّر شي */
export class MergeNeedsReview extends WorkspaceError {
  constructor(
    message: string,
    readonly review: MergeReview,
  ) {
    super(message);
  }
}

export const REVIEW_MESSAGE = "توقف الدمج قبل الحفظ للمراجعة: توجد ملفات مشبوهة ستدخل الـ commit. لم يتغيّر شيء في النسخة ولا في المجلد الأصلي.";
export const REVIEW_SECRET_MESSAGE = "توقف الدمج قبل الحفظ للمراجعة: يوجد سر محتمل سيدخل الـ commit. لم يتغيّر شيء في النسخة ولا في المجلد الأصلي.";
export const REVIEW_PACKAGE_MESSAGE = "توقف الدمج قبل الحفظ للمراجعة: توجد حزمة جديدة فيها ثغرة معروفة. لم يتغيّر شيء في النسخة ولا في المجلد الأصلي.";
export const REVIEW_CODE_MESSAGE = "توقف الدمج قبل الحفظ للمراجعة: يوجد كود جديد قد يكون ثغرة. لم يتغيّر شيء في النسخة ولا في المجلد الأصلي.";
export const REVIEW_STALE_MESSAGE = "تغيّرت ملفات النسخة منذ آخر مراجعة، فلم يتم الدمج. راجع القائمة الجديدة.";
export const REVIEW_AFTER_EXCLUDE_MESSAGE = "استُبعدت الملفات المشبوهة الجديدة، لكن ما زال هناك ما يحتاج إلى مراجعة قبل الدمج.";

/** فيه تعارض: الدمج انلغى والمجلد الأصلي رجع زي ما كان. files = الملفات المتعارضة */
export class MergeConflict extends WorkspaceError {
  constructor(
    message: string,
    readonly files: string[],
  ) {
    super(message);
  }
}

export type MergeReviewReply = { action: "exclude" | "asis"; fingerprint: string };

export async function mergeWorktree(ws: WorkspaceInfo, message: string, reply?: MergeReviewReply): Promise<{ merged: boolean; message: string; commits: number; unscanned?: boolean }> {
  const { worktreePath, branch, originalDir } = checked(ws);
  const msg = message.replace(/\r\n/g, "\n").trim();
  if (!msg) throw new WorkspaceError("اكتب رسالة للـ commit.");
  assertNoConflicts(ws);
  if (msg.length > 5000 || msg.includes("\0")) throw new WorkspaceError("رسالة الـ commit غير صالحة.");
  if (!existsSync(worktreePath)) throw new WorkspaceError("نسخة الجلسة مفقودة (حُذفت من الخارج).");
  const top = await originalTop(originalDir);

  if (!ws.baseBranch) throw new WorkspaceError("كان المجلد الأصلي على HEAD منفصل (بدون فرع) عند بدء الجلسة، فلا يوجد فرع للدمج فيه. الفرع " + branch + " باقٍ ويمكنك دمجه بنفسك.");
  const baseBranch = assertBranchName(ws.baseBranch);
  const now = await currentBranch(top);
  if (now !== baseBranch) {
    throw new WorkspaceError(`المجلد الأصلي الآن على ${now ? `الفرع ${now}` : "HEAD منفصل"}، والجلسة بدأت من ${baseBranch}. عُد إلى الفرع ${baseBranch} بنفسك ثم حاول مرة أخرى؛ لا نغيّر الفرع نيابةً عنك.`);
  }
  // الملفات غير المتتبَّعة ما توقف الدمج (git نفسه يرفض لو بيكتب فوق واحد منها)؛ المعدّلة والـ staged توقفه
  const tracked = await trackedChanges(top);
  if (tracked.length) {
    const eol = await lineEndingsOnly(top, tracked);
    // كلها نهايات أسطر: نصيحة «احفظها commit» تلخبط، والتوضيح والحل ينعرضون تحت الرسالة
    if (eol?.count === tracked.length) throw new MergeRefused(`توقف الدمج: يرى git أن ${tracked.length} من ملفات المجلد الأصلي معدّلة.\n${listLines(tracked)}`, tracked, eol);
    throw new MergeRefused(
      `المجلد الأصلي فيه ${tracked.length} ${tracked.length === 1 ? "ملف متتبَّع معدّل أو staged" : "ملفات متتبَّعة معدّلة أو staged"}. احفظها (commit) أو انقلها بنفسك أولاً؛ لا يتم الدمج إلا وملفاتك المتتبَّعة نظيفة (الملفات الجديدة غير المتتبَّعة لا تمنع الدمج).
${listLines(tracked)}`,
      tracked,
      eol,
    );
  }

  const { unscanned } = await commitCopy(ws, worktreePath, top, msg, reply);

  const commits = Number(await gitText(["rev-list", "--count", `refs/heads/${baseBranch}..refs/heads/${branch}`], { cwd: top, timeoutMs: 60_000 }));
  if (!commits) return { merged: false, commits: 0, message: "لا توجد تغييرات للدمج: النسخة مطابقة للفرع الأصلي." };

  // غير المتتبَّع اللي بيندهس: نكتشفه قبل الدمج، فالمجلد الأصلي ما يتلمس أصلاً
  const clobber = await overwriteCandidates(top, baseBranch, branch);
  if (clobber.length) throw overwriteRefused(clobber, branch);

  const before = await headCommit(top);
  const statusBefore = await fullStatus(top);
  // LC_ALL=C: نص أخطاء git ثابت فنقدر نقرأ أسماء الملفات منه؛ quotepath=false: أسماء غير ASCII تطلع كما هي
  const merge = await git(["-c", "core.quotepath=false", "merge", "--no-edit", `refs/heads/${branch}`], { cwd: top, env: { LC_ALL: "C", LANGUAGE: "C" }, allowFail: true, timeoutMs: LONG_MS });
  if (merge.code !== 0) {
    const conflicted = splitZ((await git(["diff", "--name-only", "-z", "--diff-filter=U"], { cwd: top, allowFail: true, timeoutMs: 60_000 })).stdout);
    const pending = await git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: top, allowFail: true, timeoutMs: 10_000 });
    if (pending.code === 0) await git(["merge", "--abort"], { cwd: top, timeoutMs: LONG_MS });
    const after = await headCommit(top);
    // «زي ما كان» = نفس HEAD ونفس حالة الملفات (بما فيها غير المتتبَّعة اللي كانت موجودة قبل الدمج)
    const restored = after === before && (await fullStatus(top)) === statusBefore;
    const refused = parseOverwriteList(merge.stderr);
    if (refused.length) {
      if (!restored) throw new WorkspaceError(`رفض git الدمج لأنه سيكتب فوق ${refused.length} ملف غير متتبَّع، لكن المجلد الأصلي لم يعد تماماً كما كان؛ راجعه بـ git status.\n${listLines(refused)}`);
      throw overwriteRefused(refused, branch);
    }
    const list = conflicted.slice(0, 10).join("، ");
    const why = conflicted.length ? `يوجد تعارض في ${conflicted.length} ${conflicted.length === 1 ? "ملف" : "ملفات"}: ${list}` : `رفض git الدمج: ${merge.stderr.trim().split(/\r?\n/).slice(0, 3).join(" / ")}`;
    if (!restored) throw new WorkspaceError(`${why}. حاولت إلغاء الدمج لكن المجلد الأصلي لم يعد تماماً كما كان؛ راجعه بـ git status.`);
    const text = `${why}. أُلغي الدمج وعاد المجلد الأصلي كما كان. تغييراتك محفوظة في الفرع ${branch} (والنسخة باقية)؛ حلّ التعارض بنفسك أو أكمل الجلسة.`;
    throw conflicted.length ? new MergeConflict(text, conflicted) : new WorkspaceError(text);
  }

  return { merged: true, commits, unscanned, message: `حُفظت التغييرات ودُمجت في الفرع ${baseBranch} (${commits} commit).` };
}

/**
 * يحفظ كل تغييرات النسخة في commit على فرعها، بعد فحص اللي بيدخله (MergeNeedsReview لو فيه مشبوه).
 * لو فيه دمج معلّق في النسخة (تحديث من الفرع الأصلي انحل تعارضه) فالـ commit يكمّله، والفحص على شغل الجلسة بس
 */
async function commitCopy(ws: WorkspaceInfo, worktreePath: string, top: string, msg: string, reply?: MergeReviewReply): Promise<{ unscanned: boolean }> {
  // فحص اللي بيدخل الـ commit قبل add -A (قراءة فقط)
  const guard = readMergeGuard(top).settings;
  const dirs = await trackedDirs(worktreePath);
  let excludes = await readExcludes(worktreePath);
  if (reply?.action === "exclude") {
    const { excludable } = evaluate(await pendingEntries(worktreePath, excludes), guard, dirs);
    if (excludable.length) {
      const next = await addExcludes(worktreePath, excludable);
      if (!next) throw new WorkspaceError("المسارات المشبوهة أكثر من أن تُستبعد تلقائياً؛ استبعدها بنفسك (احذفها من النسخة أو أضفها إلى .gitignore) أو ادمج كما هي.");
      excludes = next;
    }
  }
  const base = assertSha(ws.baseCommit!);
  const merging = await mergePending(worktreePath);
  const secrets = await scanSecrets(worktreePath, base, excludes, msg);
  const code = await scanCode(worktreePath, [base], excludes);
  const packages = await scanPackages(worktreePath, base, excludes);
  let entries = await pendingEntries(worktreePath, excludes);
  if (merging) {
    // اللي جاء من الفرع الأصلي زي ما هو مو من شغل الجلسة، وهو أصلاً في مشروع المستخدم
    const own = new Set(splitZ((await git(["diff", "--name-only", "-z", "--no-renames", base], { cwd: worktreePath, timeoutMs: 60_000 })).stdout));
    entries = entries.filter((e) => e.untracked || own.has(e.path));
  }
  const { review } = evaluate(entries, guard, dirs, { secrets, packages, code });
  if (review && !(reply?.action === "asis" && reply.fingerprint === review.fingerprint)) {
    const why = reply?.action === "asis" ? REVIEW_STALE_MESSAGE : reply?.action === "exclude" ? REVIEW_AFTER_EXCLUDE_MESSAGE : review.reasons.every((r) => r === "secret") ? REVIEW_SECRET_MESSAGE : review.reasons.every((r) => r === "package") ? REVIEW_PACKAGE_MESSAGE : review.reasons.every((r) => r === "code") ? REVIEW_CODE_MESSAGE : REVIEW_MESSAGE;
    throw new MergeNeedsReview(why, review);
  }

  // commit في النسخة (index النسخة حقها هي، مو index المجلد الأصلي)؛ المستبعد يبقى غير متتبَّع في النسخة
  await git(["add", "-A", "--", ":/", ...excludes.map(excludeSpec), ...reservedNameExcludes()], { cwd: worktreePath, timeoutMs: LONG_MS });
  const staged = await git(["diff", "--cached", "--quiet"], { cwd: worktreePath, allowFail: true, timeoutMs: 60_000 });
  if (staged.code !== 0 && staged.code !== 1) throw new WorkspaceError("تعذّر فحص تغييرات النسخة.");
  // دمج معلّق ينحفظ حتى لو محتواه نفس فرع الجلسة، وإلا يرجع التعارض مع الدمج الجاي
  if (staged.code === 1 || merging) await git(["commit", "-q", "-m", msg], { cwd: worktreePath, timeoutMs: LONG_MS });
  return { unscanned: packages.failed };
}

function overwriteRefused(files: string[], branch: string): MergeRefused {
  return new MergeRefused(
    `لم يتم الدمج: الدمج سيكتب فوق ${files.length === 1 ? "ملف غير متتبَّع لديك" : "ملفات غير متتبَّعة لديك"} في المجلد الأصلي، ولم يتغيّر المجلد الأصلي. انقل ${files.length === 1 ? "هذا الملف" : "هذه الملفات"} أو غيّر اسمها أو احذفها بنفسك ثم حاول مرة أخرى (تغييراتك محفوظة في الفرع ${branch} والنسخة باقية).\n${listLines(files)}`,
    files,
  );
}

/**
 * بعد الدمج الناجح: النسخة وفرعها يتقدمون لآخر الفرع الأصلي (فيه شغلهم كله)، فالجلسة تكمل عليها. يرجع البداية الجديدة.
 * لو git رفض (ملف مستبعد من الدمج بنفس اسم ملف جديد في الفرع الأصلي) تبقى على آخر commit لها، وهو مدموج أصلاً.
 */
export async function advanceCopy(ws: WorkspaceInfo): Promise<string> {
  const { worktreePath } = checked(ws);
  const ref = `refs/heads/${assertBranchName(ws.baseBranch!)}`;
  await git(["merge", "--ff-only", "-q", ref], { cwd: worktreePath, allowFail: true, timeoutMs: LONG_MS });
  const base = await headCommit(worktreePath);
  if (!base) throw new WorkspaceError("تعذّر تحديث نسخة الجلسة بعد الدمج.");
  return base;
}

/**
 * جلسة انحذفت نسختها بعد الدمج (إصدار قديم): نسخة جديدة من آخر الفرع الأصلي بنفس المسار والفرع، لأن المحرّك
 * يستأنف محادثته من نفس المجلد.
 */
export async function reopenCopy(ws: WorkspaceInfo): Promise<{ base: string; copy: CopyResult }> {
  const { worktreePath, holder, branch, originalDir } = checked(ws);
  const top = await originalTop(originalDir);
  if (existsSync(holder)) throw new WorkspaceError(`تعذّر فتح نسخة جديدة للجلسة: المجلد ${holder} موجود. احذفه وحاول مرة أخرى.`);
  const from = ws.baseBranch ? `refs/heads/${assertBranchName(ws.baseBranch)}` : "HEAD";
  const found = await git(["rev-parse", "-q", "--verify", `${from}^{commit}`], { cwd: top, allowFail: true, timeoutMs: 10_000 });
  if (found.code !== 0) throw new WorkspaceError(`الفرع ${ws.baseBranch ?? "HEAD"} لم يعد موجوداً في المشروع الأصلي.`);
  const base = assertSha(found.stdout.toString("utf8").trim());
  // نسخة انحذف مجلدها من برا وبقى تسجيلها تمنع نسخة ثانية بنفس المسار
  await git(["worktree", "prune"], { cwd: top, allowFail: true, timeoutMs: 60_000 });
  // -d يرفض فرعاً فيه شغل ما اندمج، فما يضيع: وقتها git يرفض إنشاء الفرع وتطلع رسالته
  await git(["branch", "-d", branch], { cwd: top, allowFail: true, timeoutMs: 60_000 });
  await git(["worktree", "add", "-b", branch, "--", worktreePath, base], { cwd: top, timeoutMs: LONG_MS });
  return { base, copy: await copyConfiguredFiles(top, worktreePath) };
}

/**
 * يحذف مجلد النسخة (داخل مجلد بياناتنا فقط) ثم يشيل تسجيلها من المستودع بـ worktree remove،
 * اللي يقبل نسخة مجلدها انحذف بدون force.
 */
async function removeWorktree(top: string, worktreePath: string, holder: string) {
  // في ويندوز عملية المحرّك (اللي مجلدها الحالي هو النسخة) تمسك المجلد لحظات بعد قتلها؛
  // نعيد المحاولة بانتظار غير حاجب (rmSync بإعادة محاولات متزامنة يوقف الخادم كله وهو ينتظر)
  for (let attempt = 0; ; attempt++) {
    try {
      rmSync(holder, { recursive: true, force: true });
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 40 || !["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"].includes(code ?? "")) throw new WorkspaceError(`تعذّر حذف مجلد النسخة (${code}): هل هناك ملف مفتوح في برنامج آخر؟ أغلقه وحاول مرة أخرى.`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const r = await git(["worktree", "remove", "--", worktreePath], { cwd: top, allowFail: true, timeoutMs: 60_000 });
  if (r.code !== 0 && !/is not a working tree/i.test(r.stderr)) throw new GitError(`تعذّر إلغاء تسجيل النسخة: ${r.stderr.trim()}`, r.code, r.stderr);
}

/** «حذف النسخة»: يحذف المجلد ثم الفرع (update-ref -d بالمعرّف المتوقع: ما يحذف لو تغيّر الفرع في نفس اللحظة) */
export async function discardWorktree(ws: WorkspaceInfo): Promise<void> {
  const { worktreePath, holder, branch, originalDir } = checked(ws);
  const top = await originalTop(originalDir);
  // رابط node_modules للمشروع الأصلي ينفك أولاً، فما يمشي الحذف داخله
  dropPackagesLink(ws);
  await removeWorktree(top, worktreePath, holder);
  const ref = `refs/heads/${branch}`;
  const sha = await git(["rev-parse", "-q", "--verify", ref], { cwd: top, allowFail: true, timeoutMs: 10_000 });
  if (sha.code === 0) await git(["update-ref", "-d", ref, assertSha(sha.stdout.toString("utf8").trim())], { cwd: top, timeoutMs: 60_000 });
}

/** هل مسار النسخة المحفوظ ما عاد موجوداً */
export const worktreeMissing = (ws: WorkspaceInfo) => ws.mode === "worktree" && ws.state === "active" && (!ws.worktreePath || !existsSync(ws.worktreePath));

// ------------------------------------------------------------------ تحديث النسخة من الفرع الأصلي

/** دمج بدأ في المجلد وما انحفظ */
export async function mergePending(dir: string): Promise<boolean> {
  return (await git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: dir, allowFail: true, timeoutMs: 10_000 })).code === 0;
}

const MARKERS_MAX_BYTES = 20 * 1024 * 1024;

/** الملفات اللي باقي فيها علامات تعارض (<<<<<<< و>>>>>>>)، من ملفات آخر تحديث */
export function conflictsLeft(ws: WorkspaceInfo): string[] {
  const { worktreePath } = checked(ws);
  return [...new Set([...(ws.conflicts ?? []), ...(ws.resolved ?? [])])].filter((f) => {
    const st = lstatSync(path.join(worktreePath, ...f.split("/")), { throwIfNoEntry: false });
    if (!st?.isFile() || st.size > MARKERS_MAX_BYTES) return false;
    const text = readFileSync(path.join(worktreePath, ...f.split("/")), "latin1");
    return /^<{7}(?: |\r?$)/m.test(text) && /^>{7}(?: |\r?$)/m.test(text);
  });
}

/** الدمج وطلب الدمج ممنوعين والتعارض باقي: علامات التعارض ما تدخل مشروع المستخدم */
export function assertNoConflicts(ws: WorkspaceInfo): void {
  const left = ws.conflicts?.length ? ws.conflicts : conflictsLeft(ws);
  if (left.length) throw new WorkspaceError(`ما زال هناك تعارض لم يُحل في نسخة الجلسة: ${left.slice(0, 10).join("، ")}`);
}

export type BaseUpdate = { state: "current" } | { state: "updated" | "conflict"; base: string; files: string[] };

/**
 * يدمج آخر commit في الفرع الأصلي داخل نسخة الجلسة؛ مجلد المستخدم ما ينلمس. تغييرات النسخة تنحفظ قبله في commit.
 * تعارض: علامات git تبقى في ملفات النسخة والدمج معلّق فيها، وينحفظ مع «حفظ ودمج» بعد ما ينحل.
 * base = البداية الجديدة للجلسة، فتغييراتها تنحسب عليها وما يظهر فيها شغل الفرع الأصلي
 */
export async function updateWorktree(ws: WorkspaceInfo, message: string, reply?: MergeReviewReply): Promise<BaseUpdate> {
  const { worktreePath, originalDir } = checked(ws);
  if (!existsSync(worktreePath)) throw new WorkspaceError("نسخة الجلسة مفقودة (حُذفت من الخارج).");
  if (!ws.baseBranch) throw new WorkspaceError("بدأت الجلسة بدون فرع، فلا يوجد فرع لتحديث النسخة منه.");
  const ref = `refs/heads/${assertBranchName(ws.baseBranch)}`;
  const top = await originalTop(originalDir);
  assertNoConflicts(ws);
  // تحديث سابق انحل تعارضه: ينحفظ مع commit النسخة تحت. دمج بدأه أحد في الطرفية ما نعرف حالته، فما نحفظه عنه
  if (!ws.resolved?.length && (await mergePending(worktreePath))) throw new WorkspaceError("يوجد دمج لم يكتمل في نسخة الجلسة. احفظه أو ألغه أولاً.");
  const found = await git(["rev-parse", "-q", "--verify", `${ref}^{commit}`], { cwd: worktreePath, allowFail: true, timeoutMs: 10_000 });
  if (found.code !== 0) throw new WorkspaceError(`الفرع ${ws.baseBranch} لم يعد موجوداً في المشروع الأصلي.`);
  const base = assertSha(found.stdout.toString("utf8").trim());
  if (await contains(worktreePath, base)) return { state: "current" };

  await commitCopy(ws, worktreePath, top, message, reply);
  const before = await headCommit(worktreePath);
  const merge = await git(["-c", "core.quotepath=false", "-c", "merge.ff=true", "merge", "--no-edit", ref], { cwd: worktreePath, env: { LC_ALL: "C", LANGUAGE: "C" }, allowFail: true, timeoutMs: LONG_MS });
  if (merge.code === 0) return { state: "updated", base, files: [] };
  const files = splitZ((await git(["diff", "--name-only", "-z", "--diff-filter=U"], { cwd: worktreePath, allowFail: true, timeoutMs: 60_000 })).stdout);
  const pending = await mergePending(worktreePath);
  if (pending && files.length) {
    // الـ index ينظف من حالة التعارض (اللقطات والفحوص تحتاجه)، والعلامات تبقى في الملفات والدمج معلّق
    await git(["add", "-u", "--", ":/"], { cwd: worktreePath, timeoutMs: LONG_MS });
    return { state: "conflict", base, files };
  }
  if (pending) await git(["merge", "--abort"], { cwd: worktreePath, allowFail: true, timeoutMs: LONG_MS });
  const why = merge.stderr.trim().split(/\r?\n/).slice(0, 3).join(" / ");
  throw new WorkspaceError((await headCommit(worktreePath)) === before ? `تعذّر على git تحديث النسخة، ولم يتغيّر فيها شيء: ${why}` : `تعذّر على git تحديث النسخة: ${why}`);
}

/** الـ commit داخل تاريخ النسخة */
async function contains(worktreePath: string, commit: string): Promise<boolean> {
  return (await git(["merge-base", "--is-ancestor", commit, "HEAD"], { cwd: worktreePath, allowFail: true, timeoutMs: 60_000 })).code === 0;
}

/** بداية الجلسة الصحيحة لو الدمج المعلّق انلغى (من هنا أو من الوكيل في الطرفية)؛ null = التحديث قائم */
export async function cancelledBase(ws: WorkspaceInfo): Promise<string | null> {
  const { worktreePath, baseCommit } = checked(ws);
  if ((await mergePending(worktreePath)) || (await contains(worktreePath, baseCommit))) return null;
  return assertSha(await gitText(["merge-base", "HEAD", baseCommit], { cwd: worktreePath, timeoutMs: 60_000 }));
}

/** يلغي التحديث المعلّق: النسخة ترجع لآخر commit قبله (وكل شغل الجلسة كان محفوظ فيه). يرجع بداية الجلسة السابقة */
export async function abortUpdate(ws: WorkspaceInfo): Promise<string> {
  const { worktreePath } = checked(ws);
  if (!(await mergePending(worktreePath))) throw new WorkspaceError("لا يوجد تحديث معلّق في نسخة الجلسة.");
  const r = await git(["merge", "--abort"], { cwd: worktreePath, allowFail: true, timeoutMs: LONG_MS });
  // الوكيل عدّل ملفات ثانية وهو يحل التعارض: git ما يلغي فوقها، والمستخدم أكّد إن حل التعارض يضيع
  if (r.code !== 0) await git(["reset", "-q", "--hard", "HEAD"], { cwd: worktreePath, timeoutMs: LONG_MS });
  const base = await cancelledBase(ws);
  if (!base) throw new WorkspaceError("لم يُلغَ التحديث؛ راجع نسخة الجلسة بـ git status.");
  return base;
}
