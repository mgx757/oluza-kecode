import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import type { ChangedFile, FolderInfo, WorkspaceInfo } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { assertBranchName, assertSafePath, assertSessionBranch, assertSha, git, GitError, splitZ } from "./git.js";
import { copyConfiguredFiles, copyInfo, type CopyResult } from "./projects.js";
import { describeChanges, diffTrees, locateRepo, takeSnapshot, type RepoLocation, type TreeChange } from "./snapshot.js";

/**
 * نسخة الجلسة (git worktree):
 *   المكان: <مجلد البيانات>/worktrees/<معرّف قصير>/<اسم المستودع>  (خارج المشروع، فما تشوفها أدواته ولا وكلاؤه)
 *   الفرع:  seework/<معرّف قصير>  من HEAD الحالي للمجلد الأصلي
 *
 * على المجلد الأصلي ما نشغّل إلا أوامر قراءة، وwortree add/remove، وmerge الخاضع لبوابة المراجعة (merge.ts). ما في reset ولا clean ولا checkout ولا force. الدفع (push) الوحيد في pullRequest.ts، بطلب صريح من المستخدم.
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
  return { path: dir, git: true, branch: await currentBranch(dir), dirtyFiles: await dirtyCount(loc.top), copy: await copyInfo(loc.top) };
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
  if (!loc) throw new WorkspaceError("المجلد مو مستودع git.");
  const base = await headCommit(dir);
  if (!base) throw new WorkspaceError("المستودع ما فيه أي commit بعد، فما نقدر ننشئ نسخة منه.");
  const branch = assertSessionBranch(`seework/${shortId}`);
  const holder = path.join(worktreesRoot(), shortId);
  const worktreePath = assertSafePath(path.join(holder, safeName(loc.top)));
  if (existsSync(holder)) throw new WorkspaceError("مجلد النسخة موجود من قبل؛ جرّب مرة ثانية.");
  const exists = await git(["rev-parse", "-q", "--verify", `refs/heads/${branch}`], { cwd: loc.top, allowFail: true, timeoutMs: 10_000 });
  if (exists.code === 0) throw new WorkspaceError(`الفرع ${branch} موجود من قبل؛ جرّب مرة ثانية.`);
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

/**
 * بصمة الـ diff: sha256 لقائمة التغييرات (الحالة والمسار ومعرّفا الـ blob قبل وبعد) مرتّبة بالمسار.
 * من معرّفات git نفسها، فتتغيّر مع أي تعديل حتى في الملفات الكبيرة اللي ما ينعرض محتواها.
 */
export function diffHashOf(changes: readonly Pick<TreeChange, "status" | "repoPath" | "oldBlob" | "newBlob">[]): string {
  const lines = changes.map((c) => `${c.status}\0${c.repoPath}\0${c.oldBlob}\0${c.newBlob}`).sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** تغييرات النسخة للمراجعة: الملفات المعروضة وبصمة الـ diff */
export async function workspaceReview(ws: WorkspaceInfo, cwd: string): Promise<{ files: ChangedFile[]; hash: string; paths: { path: string; status: ChangedFile["status"] }[] }> {
  const { baseCommit } = checked(ws);
  const loc = await locateRepo(cwd);
  if (!loc) throw new WorkspaceError("نسخة الجلسة ما عادت مستودع git.");
  const now = await takeSnapshot(cwd, LONG_MS);
  const changes = await diffTrees(loc, `${baseCommit}^{tree}`, now);
  return { files: await describeChanges(loc, changes), hash: diffHashOf(changes), paths: changes.map((c) => ({ path: c.path, status: c.status })) };
}

/** مسارات الملفات المتغيّرة فقط (بدون المحتوى) وبصمتها: لكشف الملفات المشتركة بين الجلسات */
export async function workspacePaths(ws: WorkspaceInfo, cwd: string): Promise<{ hash: string; paths: { path: string; status: ChangedFile["status"] }[] }> {
  const { baseCommit } = checked(ws);
  const loc = await locateRepo(cwd);
  if (!loc) throw new WorkspaceError("نسخة الجلسة ما عادت مستودع git.");
  const changes = await diffTrees(loc, `${baseCommit}^{tree}`, await takeSnapshot(cwd, LONG_MS));
  return { hash: diffHashOf(changes), paths: changes.map((c) => ({ path: c.path, status: c.status })) };
}

/** أقصى حجم patch للتنزيل */
export const MAX_PATCH_BYTES = 10 * 1024 * 1024;

/** الـ diff كـ patch (git diff --binary) من نقطة البداية لحالة النسخة الحين، داخل مجلد الجلسة؛ المسارات من جذر المستودع */
export async function workspacePatch(ws: WorkspaceInfo, cwd: string): Promise<string> {
  const { baseCommit } = checked(ws);
  const loc = await locateRepo(cwd);
  if (!loc) throw new WorkspaceError("نسخة الجلسة ما عادت مستودع git.");
  const now = await takeSnapshot(cwd, LONG_MS);
  const r = await git(["diff", "--binary", "--no-color", "--no-ext-diff", "--no-renames", `${baseCommit}^{tree}`, assertSha(now), "--", loc.prefix || "."], { cwd: loc.top, timeoutMs: LONG_MS });
  if (r.stdout.length > MAX_PATCH_BYTES) throw new WorkspaceError(`الـ patch أكبر من ${MAX_PATCH_BYTES / 1024 / 1024} ميجابايت؛ ادمج أو افتح PR من صفحة المراجعة.`);
  return r.stdout.toString("utf8");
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

/**
 * هل نقدر نحذف النسخة وفرعها بعد دمج أو PR بدون ما يضيع شغل؟ null = نقدر، وإلا السبب.
 * بعد دمج: فرع الجلسة كله لازم يكون داخل الهدف. بعد PR: فرع الجلسة لازم يكون مدفوعاً (origin/<الفرع>) بنفس الـ commit.
 * وفي الحالتين النسخة بدون ملفات ما انحفظت.
 */
export async function cleanupProblem(ws: WorkspaceInfo, after: { merged: string } | { pushed: true }): Promise<string | null> {
  const { worktreePath, branch, originalDir } = checked(ws);
  const top = await originalTop(originalDir);
  const ref = `refs/heads/${branch}`;
  const tip = await git(["rev-parse", "-q", "--verify", ref], { cwd: top, allowFail: true, timeoutMs: 10_000 });
  if (tip.code !== 0) return null;
  if (existsSync(worktreePath)) {
    const st = await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none"], { cwd: worktreePath, timeoutMs: 60_000 });
    if (st.stdout.length) return "في النسخة ملفات ما انحفظت بعد الدمج أو الـ PR (تغيّرت بعده)؛ راجعها وادمجها أو افتح PR جديد قبل الحذف.";
  }
  if ("merged" in after) {
    const target = assertBranchName(after.merged);
    const inside = await git(["merge-base", "--is-ancestor", ref, `refs/heads/${target}`], { cwd: top, allowFail: true, timeoutMs: 30_000 });
    return inside.code === 0 ? null : `فرع الجلسة فيه commits ما اندمجت في ${target} (شغل جاء بعد الدمج)؛ ادمجه من جديد قبل الحذف.`;
  }
  const remote = await git(["rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}`], { cwd: top, allowFail: true, timeoutMs: 10_000 });
  return remote.code === 0 && remote.stdout.toString("utf8").trim() === tip.stdout.toString("utf8").trim() ? null : "فرع الجلسة فيه commits ما اندفعت إلى origin؛ افتح PR من جديد قبل الحذف.";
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
