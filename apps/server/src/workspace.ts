import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import type { ChangedFile, FolderInfo, WorkspaceInfo } from "@kecode/shared";
import { userDataDir } from "./datadir.js";
import { assertBranchName, assertSafePath, assertSessionBranch, assertSha, git, GitError, gitText, splitZ } from "./git.js";
import { describeChanges, diffTrees, locateRepo, takeSnapshot, type RepoLocation } from "./snapshot.js";

/**
 * نسخة الجلسة (git worktree):
 *   المكان: <مجلد البيانات>/worktrees/<معرّف قصير>/<اسم المستودع>  (خارج المشروع، فما تشوفها أدواته ولا وكلاؤه)
 *   الفرع:  kecode/<معرّف قصير>  من HEAD الحالي للمجلد الأصلي
 *
 * على المجلد الأصلي ما نشغّل إلا أوامر قراءة، وwortree add/remove، وmerge بشروطه (المجلد نظيف وعلى نفس الفرع)،
 * وmerge --abort لو صار تعارض. ما في reset ولا clean ولا checkout ولا push ولا أي force.
 */

export const worktreesRoot = () => path.join(userDataDir(), "worktrees");

/** مهلة العمليات الثقيلة (إنشاء نسخة لمستودع كبير، أو commit بـ hooks) */
const LONG_MS = 5 * 60_000;

export class WorkspaceError extends Error {}

/** عدد الملفات المعدّلة أو غير المتتبَّعة (بدون المتجاهلة) */
async function dirtyCount(dir: string): Promise<number> {
  const out = await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none"], { cwd: dir, timeoutMs: 60_000 });
  // في -z: سطر الإعادة تسمية يتبعه المسار القديم كعنصر مستقل؛ نعد الأسطر اللي تبدأ برمز حالة
  return splitZ(out.stdout).filter((l) => /^[ MADRCTU?!]{2} /.test(l)).length;
}

/** الفرع الحالي، أو null لو HEAD منفصل */
async function currentBranch(dir: string): Promise<string | null> {
  const r = await git(["symbolic-ref", "-q", "--short", "HEAD"], { cwd: dir, allowFail: true, timeoutMs: 10_000 });
  const name = r.stdout.toString("utf8").trim();
  return r.code === 0 && name ? assertBranchName(name) : null;
}

async function headCommit(dir: string): Promise<string | null> {
  const r = await git(["rev-parse", "-q", "--verify", "HEAD^{commit}"], { cwd: dir, allowFail: true, timeoutMs: 10_000 });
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
  if (!loc) return { path: dir, git: false, reason: "المجلد مو مستودع git." };
  if (!(await headCommit(dir))) return { path: dir, git: false, reason: "المستودع ما فيه أي commit بعد، فما نقدر ننشئ نسخة منه." };
  return { path: dir, git: true, branch: await currentBranch(dir), dirtyFiles: await dirtyCount(loc.top) };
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
export async function createWorktree(dir: string, shortId: string): Promise<{ workspace: WorkspaceInfo; cwd: string }> {
  const loc = await locateRepo(dir);
  if (!loc) throw new WorkspaceError("المجلد مو مستودع git.");
  const base = await headCommit(dir);
  if (!base) throw new WorkspaceError("المستودع ما فيه أي commit بعد، فما نقدر ننشئ نسخة منه.");
  const branch = assertSessionBranch(`kecode/${shortId}`);
  const holder = path.join(worktreesRoot(), shortId);
  const worktreePath = assertSafePath(path.join(holder, safeName(loc.top)));
  if (existsSync(holder)) throw new WorkspaceError("مجلد النسخة موجود من قبل؛ جرّب مرة ثانية.");
  const exists = await git(["rev-parse", "-q", "--verify", `refs/heads/${branch}`], { cwd: loc.top, allowFail: true, timeoutMs: 10_000 });
  if (exists.code === 0) throw new WorkspaceError(`الفرع ${branch} موجود من قبل؛ جرّب مرة ثانية.`);
  const baseBranch = await currentBranch(dir);
  await git(["worktree", "add", "-b", branch, "--", worktreePath, base], { cwd: loc.top, timeoutMs: LONG_MS });
  return {
    workspace: { mode: "worktree", originalDir: dir, git: true, worktreePath, branch, baseCommit: base, baseBranch, state: "active" },
    // resolve يشيل الشرطة الأخيرة من البادئة (sub/)
    cwd: path.resolve(worktreePath, loc.prefix || "."),
  };
}

/** يتحقق من بيانات النسخة المحفوظة قبل أي أمر عليها (ملف الجلسة ممكن يكون انعدّل يدوياً) */
function checked(ws: WorkspaceInfo) {
  if (ws.mode !== "worktree" || !ws.worktreePath || !ws.branch || !ws.baseCommit) throw new WorkspaceError("الجلسة ما لها نسخة.");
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
  if (!loc) throw new WorkspaceError("المجلد الأصلي ما عاد مستودع git.");
  return loc.top;
}

/** كل ما تغيّر في النسخة مقارنة بنقطة البداية (commits الجلسة + غير المحفوظ + الملفات الجديدة)، داخل مجلد الجلسة */
export async function workspaceChanges(ws: WorkspaceInfo, cwd: string): Promise<{ files: ChangedFile[]; count: number }> {
  const { baseCommit } = checked(ws);
  const loc = await locateRepo(cwd);
  if (!loc) throw new WorkspaceError("نسخة الجلسة ما عادت مستودع git.");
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
 *   1. المجلد الأصلي على نفس الفرع اللي بدأت منه الجلسة، ونظيف (بدون تعديلات ولا ملفات غير متتبَّعة)
 *   2. commit في النسخة لكل التغييرات (لو فيه) برسالة المستخدم
 *   3. merge في المجلد الأصلي؛ لو فشل وفيه دمج معلّق: merge --abort ونتأكد إن HEAD والملفات رجعت زي ما كانت
 * حذف النسخة بعد النجاح خطوة منفصلة (removeMergedWorktree) بعد ما يتوقف المحرّك.
 */
export async function mergeWorktree(ws: WorkspaceInfo, message: string): Promise<{ merged: boolean; message: string; commits: number }> {
  const { worktreePath, branch, originalDir } = checked(ws);
  const msg = message.replace(/\r\n/g, "\n").trim();
  if (!msg) throw new WorkspaceError("اكتب رسالة للـ commit.");
  if (msg.length > 5000 || msg.includes("\0")) throw new WorkspaceError("رسالة الـ commit غير صالحة.");
  if (!existsSync(worktreePath)) throw new WorkspaceError("نسخة الجلسة مفقودة (انحذفت من برا).");
  const top = await originalTop(originalDir);

  if (!ws.baseBranch) throw new WorkspaceError("المجلد الأصلي كان على HEAD منفصل (بدون فرع) لما بدأت الجلسة، فما في فرع ندمج فيه. الفرع " + branch + " باقي تقدر تدمجه بنفسك.");
  const baseBranch = assertBranchName(ws.baseBranch);
  const now = await currentBranch(top);
  if (now !== baseBranch) {
    throw new WorkspaceError(`المجلد الأصلي الحين على ${now ? `الفرع ${now}` : "HEAD منفصل"}، والجلسة بدأت من ${baseBranch}. ارجع للفرع ${baseBranch} بنفسك ثم جرّب مرة ثانية؛ ما نغيّر الفرع عنك.`);
  }
  const dirty = await dirtyCount(top);
  if (dirty) throw new WorkspaceError(`المجلد الأصلي فيه ${dirty} ${dirty === 1 ? "ملف معدّل أو غير محفوظ" : "ملفات معدّلة أو غير محفوظة"}. احفظها (commit) أو انقلها بنفسك أولاً؛ الدمج ما يصير إلا والمجلد نظيف.`);

  // commit في النسخة (index النسخة حقها هي، مو index المجلد الأصلي)
  await git(["add", "-A"], { cwd: worktreePath, timeoutMs: LONG_MS });
  const staged = await git(["diff", "--cached", "--quiet"], { cwd: worktreePath, allowFail: true, timeoutMs: 60_000 });
  if (staged.code === 1) await git(["commit", "-q", "-m", msg], { cwd: worktreePath, timeoutMs: LONG_MS });
  else if (staged.code !== 0) throw new WorkspaceError("تعذّر فحص تغييرات النسخة.");

  const commits = Number(await gitText(["rev-list", "--count", `refs/heads/${baseBranch}..refs/heads/${branch}`], { cwd: top, timeoutMs: 60_000 }));
  if (!commits) return { merged: false, commits: 0, message: "ما فيه تغييرات للدمج: النسخة مطابقة للفرع الأصلي." };

  const before = await headCommit(top);
  const merge = await git(["merge", "--no-edit", `refs/heads/${branch}`], { cwd: top, allowFail: true, timeoutMs: LONG_MS });
  if (merge.code !== 0) {
    const conflicted = splitZ((await git(["diff", "--name-only", "-z", "--diff-filter=U"], { cwd: top, allowFail: true, timeoutMs: 60_000 })).stdout);
    const pending = await git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: top, allowFail: true, timeoutMs: 10_000 });
    if (pending.code === 0) await git(["merge", "--abort"], { cwd: top, timeoutMs: LONG_MS });
    const after = await headCommit(top);
    const clean = (await dirtyCount(top)) === 0;
    const restored = after === before && clean;
    const list = conflicted.slice(0, 10).join("، ");
    const why = conflicted.length ? `فيه تعارض في ${conflicted.length} ${conflicted.length === 1 ? "ملف" : "ملفات"}: ${list}` : `رفض git الدمج: ${merge.stderr.trim().split(/\r?\n/).slice(0, 3).join(" / ")}`;
    throw new WorkspaceError(
      restored
        ? `${why}. ألغيت الدمج والمجلد الأصلي رجع زي ما كان. تغييراتك محفوظة في الفرع ${branch} (والنسخة باقية)؛ حلّ التعارض بنفسك أو كمّل الجلسة.`
        : `${why}. حاولت ألغي الدمج لكن المجلد الأصلي ما رجع بالضبط زي ما كان؛ راجعه بـ git status.`,
    );
  }

  return { merged: true, commits, message: `حُفظت التغييرات ودُمجت في الفرع ${baseBranch} (${commits} commit).` };
}

/**
 * بعد الدمج الناجح: يحذف النسخة وفرعها. يُستدعى بعد إيقاف المحرّك (عمليته مجلدها الحالي هو النسخة).
 * الفرع بـ branch -d (مو -D): يرفض لو الفرع ما اندمج فعلاً. يرجع رسالة مشكلة لو ما قدر، وما يرمي.
 */
export async function removeMergedWorktree(ws: WorkspaceInfo): Promise<string | null> {
  try {
    const { worktreePath, holder, branch, originalDir } = checked(ws);
    const top = await originalTop(originalDir);
    await removeWorktree(top, worktreePath, holder);
    const r = await git(["branch", "-d", branch], { cwd: top, allowFail: true, timeoutMs: 60_000 });
    return r.code === 0 ? null : `ما انحذف الفرع ${branch}: ${r.stderr.trim()}`;
  } catch (err) {
    return (err as Error).message;
  }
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
      if (attempt >= 40 || !["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"].includes(code ?? "")) throw new WorkspaceError(`تعذّر حذف مجلد النسخة (${code}): ملف مفتوح في برنامج ثاني؟ أغلقه وجرّب مرة ثانية.`);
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
  await removeWorktree(top, worktreePath, holder);
  const ref = `refs/heads/${branch}`;
  const sha = await git(["rev-parse", "-q", "--verify", ref], { cwd: top, allowFail: true, timeoutMs: 10_000 });
  if (sha.code === 0) await git(["update-ref", "-d", ref, assertSha(sha.stdout.toString("utf8").trim())], { cwd: top, timeoutMs: 60_000 });
}

/** هل مسار النسخة المحفوظ ما عاد موجوداً */
export const worktreeMissing = (ws: WorkspaceInfo) => ws.mode === "worktree" && ws.state === "active" && (!ws.worktreePath || !existsSync(ws.worktreePath));
