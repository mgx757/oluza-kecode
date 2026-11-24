import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { SESSION_BRANCH, type MergeCommit, type MergePlan, type MergeTarget, type MergeWhere, type WorkspaceInfo } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { assertBranchName, assertRepoPath, assertSafePath, assertSessionBranch, assertSha, git, gitText, splitZ } from "./git.js";
import { locateRepo, takeSnapshot } from "./snapshot.js";

/**
 * الدمج من صفحة المراجعة في فرع يختاره المستخدم (git merge --no-ff). القواعد:
 *  - لو الفرع الهدف مفتوح في مجلد المشروع: ندمج هناك بشرط إن المجلد نظيف تماماً (ولا ملف غير متتبَّع، ولا عملية git معلّقة).
 *    غير كذا ما نلمس المجلد أبداً.
 *  - لو الهدف مو مفتوح في أي مكان: ندمج في نسخة مؤقتة له (worktree) داخل مجلد بياناتنا، تنحذف بعد النهاية.
 *  - لو الهدف مفتوح في مجلد ثاني (worktree ثاني للمستخدم): نرفض.
 *  - التعارض: الدمج يبقى معلّقاً في مجلده، والإلغاء = merge --abort. الإكمال يتحقق إن الـ tree اللي بينحفظ
 *    هو نفسه بصمة النتيجة اللي اعتمدها المستخدم.
 *  - كل وسيط يدخل كعنصر مستقل بدون shell، والفروع والمسارات تتحقق قبل الاستخدام.
 */

export const mergesRoot = () => path.join(userDataDir(), "merges");

const LONG_MS = 5 * 60_000;
const MAX_COMMITS = 200;

/** رفض بسبب عربي؛ files = ملفات للعرض (غير نظيفة أو متعارضة) */
export class MergeError extends Error {
  constructor(
    message: string,
    readonly files: string[] = [],
  ) {
    super(message);
  }
}

const listLines = (names: string[]) => names.slice(0, 10).map((n) => `• ${n}`).join("\n") + (names.length > 10 ? `\n… و${names.length - 10} غيرها` : "");

/** نفس المسار (بعد حل الروابط؛ بدون فرق حروف في ويندوز) */
function samePath(a: string, b: string) {
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const x = path.resolve(real(a));
  const y = path.resolve(real(b));
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** الفروع المفتوحة في worktrees المستودع: الفرع ← المجلد */
async function checkedOut(top: string): Promise<Map<string, string>> {
  const out = await gitText(["worktree", "list", "--porcelain"], { cwd: top, timeoutMs: 30_000 });
  const map = new Map<string, string>();
  let dir = "";
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) dir = line.slice(9);
    else if (line.startsWith("branch refs/heads/") && dir) map.set(line.slice(18), dir);
  }
  return map;
}

/** الفروع المحلية اللي تصلح هدفاً (بدون فروع الجلسات) */
export async function listTargets(top: string): Promise<MergeTarget[]> {
  const text = (await git(["for-each-ref", "--format=%(refname:short)%00%(objectname)", "refs/heads"], { cwd: top, timeoutMs: 30_000 })).stdout.toString("utf8");
  const wt = await checkedOut(top);
  const out: MergeTarget[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [name, head] = line.split("\0");
    if (!name || !head) continue;
    if (name.startsWith("seework/") || SESSION_BRANCH.test(name)) continue;
    try {
      assertBranchName(name);
    } catch {
      continue;
    }
    const at = wt.get(name);
    out.push({ name, head, ...(at ? (samePath(at, top) ? { inProject: true } : { elsewhere: at }) : {}) });
  }
  return out;
}

/** أسماء الملفات غير النظيفة (معدّلة أو staged أو غير متتبَّعة) */
async function dirtyFiles(dir: string): Promise<string[]> {
  const out = await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none"], { cwd: dir, timeoutMs: 60_000 });
  const parts = splitZ(out.stdout);
  const names: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const m = /^([ MADRCTU?!]{2}) (.*)$/s.exec(parts[i]);
    if (!m) continue;
    names.push(m[2]);
    if (/[RC]/.test(m[1])) i++;
  }
  return names;
}

/** عملية git معلّقة في المجلد (دمج، rebase، cherry-pick، revert) */
async function pendingOperation(dir: string): Promise<string | null> {
  for (const [ref, name] of [["MERGE_HEAD", "دمج"], ["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"]] as const) {
    const r = await git(["rev-parse", "-q", "--verify", ref], { cwd: dir, allowFail: true, timeoutMs: 10_000 });
    if (r.code === 0) return name;
  }
  for (const d of ["rebase-merge", "rebase-apply"]) {
    const p = path.resolve(dir, await gitText(["rev-parse", "--git-path", d], { cwd: dir, timeoutMs: 10_000 }));
    if (existsSync(p)) return "rebase";
  }
  return null;
}

async function refSha(top: string, ref: string): Promise<string | null> {
  const r = await git(["rev-parse", "-q", "--verify", `${ref}^{commit}`], { cwd: top, allowFail: true, timeoutMs: 10_000 });
  return r.code === 0 ? assertSha(r.stdout.toString("utf8").trim()) : null;
}

export const headOf = (dir: string) => refSha(dir, "HEAD");
export const mergeHeadOf = (dir: string) => refSha(dir, "MERGE_HEAD");

/** بيانات الجلسة المتحقق منها */
export function sessionRepo(ws: WorkspaceInfo) {
  if (ws.mode !== "worktree" || ws.state !== "active" || !ws.worktreePath || !ws.branch) throw new MergeError("الدمج لجلسات النسخة المستقلة النشطة فقط.");
  const worktreePath = assertSafePath(ws.worktreePath);
  if (!existsSync(worktreePath)) throw new MergeError("نسخة الجلسة مفقودة (انحذفت من برا).");
  return { worktreePath, branch: assertSessionBranch(ws.branch), originalDir: assertSafePath(ws.originalDir) };
}

export async function projectTop(originalDir: string): Promise<string> {
  if (!existsSync(originalDir)) throw new MergeError(`مجلد المشروع غير موجود: ${originalDir}`);
  const loc = await locateRepo(originalDir);
  if (!loc) throw new MergeError("مجلد المشروع ما عاد مستودع git.");
  return loc.top;
}

/** لكل هدف: كم commit يسبق فرع الجلسة وكم commit يتأخر عنه (أول 40 هدفاً؛ الفشل يترك الأعداد فاضية) */
async function withCounts(top: string, targets: MergeTarget[], branch: string): Promise<MergeTarget[]> {
  return Promise.all(
    targets.map(async (t, i) => {
      if (i >= 40) return t;
      const r = await git(["rev-list", "--left-right", "--count", `refs/heads/${t.name}...refs/heads/${branch}`], { cwd: top, allowFail: true, timeoutMs: 10_000 });
      const m = r.code === 0 ? /^(\d+)\s+(\d+)/.exec(r.stdout.toString("utf8").trim()) : null;
      return m ? { ...t, behind: Number(m[1]), ahead: Number(m[2]) } : t;
    }),
  );
}

/** commits فرع الجلسة اللي مو في الهدف (الأحدث أولاً) */
async function commitsBetween(top: string, target: string, branch: string): Promise<MergeCommit[]> {
  const out = await git(["log", "-z", `--max-count=${MAX_COMMITS}`, "--format=%H%x1f%s%x1f%an%x1f%at", `refs/heads/${target}..refs/heads/${branch}`], { cwd: top, timeoutMs: 60_000 });
  return splitZ(out.stdout).map((rec) => {
    const [sha, subject, author, at] = rec.replace(/^\n/, "").split("\x1f");
    return { sha, subject: subject ?? "", author: author ?? "", at: Number(at) * 1000 || 0 };
  });
}

/**
 * خطة الدمج لهدف (أو فرع البداية): الفروع، والـ commits، ووين بيصير، وحالة الهدف.
 * ما تغيّر أي شي (أوامر قراءة فقط).
 */
export async function planMerge(ws: WorkspaceInfo, target?: string): Promise<Omit<MergePlan, "github">> {
  const { worktreePath, branch, originalDir } = sessionRepo(ws);
  const top = await projectTop(originalDir);
  const targets = await withCounts(top, await listTargets(top), branch);
  const want = target ?? (ws.baseBranch && targets.some((t) => t.name === ws.baseBranch) ? ws.baseBranch : targets[0]?.name) ?? null;
  const uncommitted = (await dirtyFiles(worktreePath)).length;
  const empty = { targets, uncommitted, commits: [], dirty: [], where: null, targetHead: null };
  if (!want) return { ...empty, target: null, targetProblem: "المستودع ما فيه فروع غير فروع الجلسات." };
  const t = targets.find((x) => x.name === want);
  if (!t) return { ...empty, target: want, targetProblem: `الفرع ${want} غير موجود (أو فرع جلسة).` };
  const commits = await commitsBetween(top, t.name, branch);
  const base = { targets, uncommitted, commits, target: t.name, targetHead: t.head };
  if (t.elsewhere) return { ...base, where: null, dirty: [], targetProblem: `الفرع ${t.name} مفتوح في مجلد ثاني (${t.elsewhere})؛ ما ندمج فيه. اقفله هناك أو اختر فرعاً ثانياً.` };
  if (!t.inProject) return { ...base, where: "temp", dirty: [] };
  const pending = await pendingOperation(top);
  if (pending) return { ...base, where: "project", dirty: [], targetProblem: `فيه ${pending} معلّق في مجلد المشروع؛ خلّصه أو ألغه بنفسك أولاً.` };
  const dirty = await dirtyFiles(top);
  if (dirty.length) return { ...base, where: "project", dirty, targetProblem: `الفرع ${t.name} مفتوح في مجلد المشروع، والمجلد فيه ${dirty.length} ${dirty.length === 1 ? "ملف غير نظيف" : "ملفات غير نظيفة"}. احفظها أو انقلها بنفسك أولاً؛ ما ندمج في مجلد فيه تعديلات.` };
  return { ...base, where: "project", dirty: [] };
}

/** يحفظ تغييرات النسخة commit في فرع الجلسة (لو فيه)؛ الـ tree ما يتغيّر فبصمة الـ diff تبقى نفسها */
export async function commitSession(worktreePath: string, message: string): Promise<boolean> {
  await git(["add", "-A"], { cwd: worktreePath, timeoutMs: LONG_MS });
  const staged = await git(["diff", "--cached", "--quiet"], { cwd: worktreePath, allowFail: true, timeoutMs: 60_000 });
  if (staged.code === 0) return false;
  if (staged.code !== 1) throw new MergeError("تعذّر فحص تغييرات النسخة.");
  await git(["commit", "-q", "-m", oneLine(message)], { cwd: worktreePath, timeoutMs: LONG_MS });
  return true;
}

const oneLine = (s: string) => s.replace(/[\r\n\0]+/g, " ").trim().slice(0, 250) || "SeeWork";

const safeName = (top: string) => path.basename(top).replace(/[^\w.-]/g, "_").replace(/^[.-]+/, "").slice(0, 60) || "repo";

/** مسار نسخة مؤقتة لنا فقط: <مجلد البيانات>/merges/<معرّف>/<اسم المستودع> */
export function isTempMergeDir(dir: string): boolean {
  const rel = path.relative(mergesRoot(), dir);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel) && rel.split(/[\\/]/).length === 2;
}

/** يحذف نسخة الدمج المؤقتة (داخل مجلد بياناتنا فقط) ويلغي تسجيلها من المستودع */
export async function removeTempWorktree(top: string, dir: string): Promise<void> {
  if (!isTempMergeDir(dir)) throw new MergeError("مسار نسخة الدمج غير صالح.");
  const holder = path.dirname(dir);
  for (let attempt = 0; ; attempt++) {
    try {
      rmSync(holder, { recursive: true, force: true });
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (attempt >= 40 || !["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"].includes(code)) throw new MergeError(`تعذّر حذف نسخة الدمج المؤقتة (${code}).`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  await git(["worktree", "remove", "--", dir], { cwd: top, allowFail: true, timeoutMs: 60_000 });
  await git(["worktree", "prune"], { cwd: top, allowFail: true, timeoutMs: 60_000 });
}

/** الملفات المتعارضة الحين في مجلد الدمج */
export async function conflictedFiles(dir: string): Promise<string[]> {
  return splitZ((await git(["-c", "core.quotepath=false", "diff", "--name-only", "-z", "--diff-filter=U"], { cwd: dir, allowFail: true, timeoutMs: 60_000 })).stdout);
}

export interface StartedMerge {
  where: MergeWhere;
  dir: string;
  top: string;
  targetHead: string;
  branchHead: string;
}

export type StartResult = ({ kind: "merged"; commit: string } | { kind: "conflicts"; files: string[] }) & StartedMerge;

/**
 * «دمج»: الخطة تُعاد حسابها هنا (ما نثق بالواجهة)، والهدف لازم ما تغيّر عن targetHead.
 * التغييرات غير المحفوظة في النسخة تنحفظ commit أولاً (sessionMessage)، ثم merge --no-ff في مكانه.
 */
export async function startMerge(ws: WorkspaceInfo, opts: { target: string; targetHead: string; sessionMessage: string; title?: string }): Promise<StartResult> {
  const { worktreePath, branch, originalDir } = sessionRepo(ws);
  const target = assertBranchName(opts.target);
  const plan = await planMerge(ws, target);
  if (plan.targetProblem) throw new MergeError(plan.targetProblem, plan.dirty);
  if (!plan.where || !plan.targetHead) throw new MergeError("ما تحقّقنا من الفرع الهدف.");
  if (plan.targetHead !== opts.targetHead) throw new MergeError(`الفرع ${target} تغيّر من بعد ما فتحت خطة الدمج؛ حدّثها وراجعها.`);
  const top = await projectTop(originalDir);

  await commitSession(worktreePath, opts.sessionMessage);
  const branchHead = await refSha(top, `refs/heads/${branch}`);
  if (!branchHead) throw new MergeError(`فرع الجلسة ${branch} غير موجود.`);
  const ahead = Number(await gitText(["rev-list", "--count", `refs/heads/${target}..refs/heads/${branch}`], { cwd: top, timeoutMs: 60_000 }));
  if (!ahead) throw new MergeError(`ما فيه شي يندمج: ${target} فيه كل تغييرات الجلسة.`);

  let dir: string;
  if (plan.where === "project") {
    dir = top;
    // آخر تحقق قبل اللمس مباشرة: نفس الفرع، ونفس الـ commit، ونظيف
    const now = await gitText(["symbolic-ref", "-q", "--short", "HEAD"], { cwd: top, timeoutMs: 10_000 }).catch(() => "");
    if (now !== target || (await headOf(top)) !== opts.targetHead) throw new MergeError(`مجلد المشروع ما عاد على ${target} @ ${opts.targetHead.slice(0, 8)}؛ حدّث الخطة.`);
    const dirty = await dirtyFiles(top);
    if (dirty.length) throw new MergeError(`مجلد المشروع صار فيه ملفات غير نظيفة؛ ما ندمج فيه.\n${listLines(dirty)}`, dirty);
  } else {
    const holder = path.join(mergesRoot(), `${branch.slice(7)}-${randomBytes(3).toString("hex")}`);
    dir = assertSafePath(path.join(holder, safeName(top)));
    mkdirSync(holder, { recursive: true });
    const add = await git(["worktree", "add", "--", dir, target], { cwd: top, allowFail: true, timeoutMs: LONG_MS });
    if (add.code !== 0) {
      rmSync(holder, { recursive: true, force: true });
      throw new MergeError(`تعذّر تجهيز نسخة مؤقتة للفرع ${target}: ${add.stderr.trim().split(/\r?\n/).slice(0, 2).join(" / ")}`);
    }
    if ((await headOf(dir)) !== opts.targetHead) {
      await removeTempWorktree(top, dir);
      throw new MergeError(`الفرع ${target} تغيّر في نفس اللحظة؛ حدّث الخطة.`);
    }
  }

  const started: StartedMerge = { where: plan.where, dir, top, targetHead: opts.targetHead, branchHead };
  const msg = ["-m", `Merge ${branch} into ${target}`, ...(opts.title ? ["-m", oneLine(opts.title)] : [])];
  const merge = await git(["-c", "core.quotepath=false", "merge", "--no-ff", "--no-edit", ...msg, branchHead], { cwd: dir, env: { LC_ALL: "C", LANGUAGE: "C" }, allowFail: true, timeoutMs: LONG_MS });
  if (merge.code === 0) {
    const commit = (await headOf(dir))!;
    if (plan.where === "temp") await removeTempWorktree(top, dir).catch(() => {});
    return { kind: "merged", commit, ...started };
  }
  const files = await conflictedFiles(dir);
  if (files.length && (await mergeHeadOf(dir))) return { kind: "conflicts", files, ...started };
  // فشل لسبب ثاني (hook مثلاً): نرجّع كل شي زي ما كان
  if (await mergeHeadOf(dir)) await git(["merge", "--abort"], { cwd: dir, allowFail: true, timeoutMs: LONG_MS });
  if (plan.where === "temp") await removeTempWorktree(top, dir).catch(() => {});
  throw new MergeError(`رفض git الدمج: ${merge.stderr.trim().split(/\r?\n/).slice(0, 3).join(" / ") || `الكود ${merge.code}`}`);
}

/** يتحقق إن مجلد الدمج المحفوظ ما زال فيه نفس الدمج المعلّق */
export async function stillPending(m: { dir: string; branchHead: string; targetHead: string }): Promise<boolean> {
  if (!existsSync(m.dir)) return false;
  return (await mergeHeadOf(m.dir)) === m.branchHead && (await headOf(m.dir)) === m.targetHead;
}

/** بصمة نتيجة الدمج الحالية: tree لمجلد الدمج كله (مع الحلول غير المحفوظة) */
export const resultHashOf = (dir: string) => takeSnapshot(dir, LONG_MS);

const MARKER = /^(<{7}|>{7})(?: |$)/m;

/**
 * يحل ملفاً متعارضاً: ours = نسخة الهدف («اعتماد نسختي»)، theirs = نسخة فرع الجلسة («نسخة الوكيل»)،
 * manual = المستخدم حله في المحرر (نرفض لو فيه علامات تعارض باقية). الملف لازم يكون في قائمة المتعارض.
 */
export async function resolveConflict(dir: string, file: string, side: "ours" | "theirs" | "manual"): Promise<void> {
  const rel = assertRepoPath(file);
  const list = await conflictedFiles(dir);
  if (!list.includes(rel)) throw new MergeError("الملف مو في قائمة التعارض (يمكن انحل).");
  if (side === "manual") {
    const abs = path.join(dir, rel);
    if (existsSync(abs) && MARKER.test(readFileSync(abs, "utf8"))) throw new MergeError(`الملف ${rel} فيه علامات تعارض باقية (<<<<<<< أو >>>>>>>).`, [rel]);
    await git(["add", "-A", "--", rel], { cwd: dir, timeoutMs: 60_000 });
    return;
  }
  const stage = side === "ours" ? "2" : "3";
  const stages = splitZ((await git(["ls-files", "-u", "-z", "--", rel], { cwd: dir, timeoutMs: 30_000 })).stdout).map((l) => l.split(/\s+/)[2]);
  if (stages.includes(stage)) {
    await git(["checkout", side === "ours" ? "--ours" : "--theirs", "--", rel], { cwd: dir, timeoutMs: 60_000 });
    await git(["add", "-A", "--", rel], { cwd: dir, timeoutMs: 60_000 });
  } else {
    // الملف محذوف في هذا الطرف
    await git(["rm", "-q", "--", rel], { cwd: dir, timeoutMs: 60_000 });
  }
}

/**
 * «إكمال الدمج»: ما فيه تعارض باقي، ونفس الدمج المعلّق، والـ tree اللي بينحفظ = النتيجة المعتمدة؛ ثم commit.
 * يرجّع الـ commit. نسخة مؤقتة تنحذف بعدها.
 */
export async function completeMerge(m: { dir: string; top: string; where: MergeWhere; branchHead: string; targetHead: string }, approvedHash: string): Promise<string> {
  if (!(await stillPending(m))) throw new MergeError("ما عاد فيه دمج معلّق في مجلده (انتهى أو انلغى من برا).");
  const left = await conflictedFiles(m.dir);
  if (left.length) throw new MergeError(`باقي ملفات فيها تعارض:\n${listLines(left)}`, left);
  await git(["add", "-A", "--", "."], { cwd: m.dir, timeoutMs: LONG_MS });
  const tree = assertSha(await gitText(["write-tree"], { cwd: m.dir, timeoutMs: 60_000 }));
  if (tree !== assertSha(approvedHash)) throw new MergeError("نتيجة الدمج تغيّرت بعد الاعتماد؛ راجعها وشغّل الفحوص واعتمدها من جديد.");
  await git(["commit", "-q", "--no-edit", "--cleanup=strip"], { cwd: m.dir, timeoutMs: LONG_MS });
  const commit = (await headOf(m.dir))!;
  if (m.where === "temp") await removeTempWorktree(m.top, m.dir).catch(() => {});
  return commit;
}

/** «إلغاء الدمج»: merge --abort ثم نتأكد إن HEAD رجع للهدف؛ النسخة المؤقتة تنحذف. يرجع مشكلة (لو فيه) بدل ما يرمي */
export async function abortMerge(m: { dir: string; top: string; where: MergeWhere; targetHead: string }): Promise<string | null> {
  let problem: string | null = null;
  if (existsSync(m.dir)) {
    if (await mergeHeadOf(m.dir)) {
      const r = await git(["merge", "--abort"], { cwd: m.dir, allowFail: true, timeoutMs: LONG_MS });
      if (r.code !== 0) problem = `تعذّر إلغاء الدمج: ${r.stderr.trim().split(/\r?\n/)[0]}`;
    }
    if (!problem && m.where === "project" && (await headOf(m.dir)) !== m.targetHead) problem = "انلغى الدمج لكن HEAD مجلد المشروع مو نفسه قبل الدمج؛ راجعه بـ git status.";
  }
  if (m.where === "temp") await removeTempWorktree(m.top, m.dir).catch((err) => (problem ??= (err as Error).message));
  return problem;
}
