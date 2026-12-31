import { spawn } from "node:child_process";
import type { ChangedFile, WorkspaceInfo } from "@seework/shared";
import { resolveCommand } from "./engines/check.js";
import { assertBranchName, assertSessionBranch, assertSha, git, gitText } from "./git.js";
import { assertNoConflicts, mergePending } from "./workspace.js";
import { scanCode } from "./codeScan.js";
import type { Scans } from "./mergeGuard.js";
import { scanSecrets } from "./secretScan.js";
import { scanPackages } from "./vulnScan.js";
import { reservedNameExcludes } from "./snapshot.js";

/**
 * «افتح طلب دمج (PR)» من نسخة الجلسة، بأداة gh حقت المستخدم نفسه (تسجيل دخوله هو، SeeWork ما يلمس أي رمز):
 * 1. تجهيز: نتأكد إن gh مثبّت ومسجّل، ونعرف المستودع والفرع الأساسي، ونقترح عنواناً ووصفاً
 * 2. بعد ما يؤكد المستخدم في النافذة (ويعدّل العنوان والوصف): commit لغير المحفوظ في النسخة، push لفرع الجلسة، وgh pr create
 * ما يصير أي push أو PR بدون التأكيد.
 */

export class PrError extends Error {}

/** وقفنا قبل أي commit أو رفع لأن فيه سراً محتملاً أو حزمة أو كوداً فيه ثغرة؛ يكمل لو رجع المستخدم ببصمته */
export class PrNeedsReview extends PrError {
  constructor(readonly scans: Required<Scans>, readonly fingerprint: string) {
    super(
      scans.secrets.findings.length ? "لم يُرفع شيء: يوجد سر محتمل سيُرفع مع الطلب. راجعه أدناه."
      : scans.packages.findings.length ? "لم يُرفع شيء: توجد حزمة جديدة فيها ثغرة معروفة. راجعها أدناه."
      : "لم يُرفع شيء: يوجد كود جديد قد يكون ثغرة. راجعه أدناه.",
    );
  }
}

export const MAX_PR_TITLE = 256;
export const MAX_PR_BODY = 60_000;
/** الملفات اللي تنذكر في الوصف المقترح */
export const PR_BODY_FILES = 30;
const GH_TIMEOUT_MS = 60_000;
const PUSH_TIMEOUT_MS = 5 * 60_000;

export interface GhResult {
  code: number;
  stdout: string;
  stderr: string;
}
/** يشغّل gh بوسائط ثابتة (بدون shell)؛ code = -1 لو gh مو موجود. يُستبدل في الاختبارات بـ gh وهمي */
export type GhRunner = (args: readonly string[], opts: { cwd: string; input?: string; timeoutMs?: number }) => Promise<GhResult>;

/** gh الحقيقي: بدون أسئلة تفاعلية ولا تنبيه تحديث ولا ألوان */
export const runGh: GhRunner = (args, { cwd, input, timeoutMs = GH_TIMEOUT_MS }) =>
  new Promise((resolve) => {
    const file = resolveCommand("gh");
    if (!file) return resolve({ code: -1, stdout: "", stderr: "gh not found" });
    const child = spawn(file, [...args], {
      cwd,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", GH_SPINNER_DISABLED: "1" },
      shell: false,
      windowsHide: true,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (r: GhResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ code: -2, stdout, stderr: `${stderr}\ntimeout` });
    }, timeoutMs);
    // setEncoding: حرف عربي ممكن ينقسم بين دفعتين
    child.stdout?.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr?.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("error", (err) => finish({ code: (err as NodeJS.ErrnoException).code === "ENOENT" ? -1 : -3, stdout, stderr: err.message }));
    child.on("close", (code) => finish({ code: code ?? -3, stdout, stderr }));
    if (input !== undefined) child.stdin?.end(input, "utf8");
  });

/** أول سطرين من خطأ أداة، بدون بيانات دخول في الروابط (https://user:token@host) */
export function errorLines(s: string, n = 3): string {
  return s
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, n)
    .join(" / ")
    .slice(0, 500);
}

export interface PrTarget {
  /** owner/name للمستودع اللي ينفتح فيه الطلب */
  repo: string;
  /** فرع الجلسة (وفي fork: owner:branch) */
  head: string;
  /** الفرع اللي بيندمج فيه */
  base: string;
}

/** owner/name من رابط remote على github.com (https أو ssh) */
export function githubRepoOf(url: string): string | null {
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** يتأكد إن gh مثبّت ومسجّل، ويعرف مستودع المجلد على GitHub وفرعه الأساسي */
export async function githubRepo(cwd: string, gh: GhRunner): Promise<{ repo: string; defaultBranch?: string }> {
  const version = await gh(["--version"], { cwd });
  if (version.code === -1) throw new PrError("أداة GitHub CLI (gh) غير مثبّتة. ثبّتها من cli.github.com وسجّل دخولك بـ gh auth login، ثم حاول مرة أخرى.");
  const auth = await gh(["auth", "status"], { cwd });
  if (auth.code !== 0) throw new PrError("gh غير مسجّل الدخول. شغّل gh auth login بنفسك في الطرفية، ثم حاول مرة أخرى.");
  const view = await gh(["repo", "view", "--json", "nameWithOwner,defaultBranchRef"], { cwd });
  if (view.code !== 0) throw new PrError(`تعذّر تحديد مستودع GitHub لهذا المشروع (يحتاج إلى remote على GitHub): ${errorLines(view.stderr)}`);
  try {
    const j = JSON.parse(view.stdout) as { nameWithOwner?: unknown; defaultBranchRef?: { name?: unknown } };
    if (typeof j.nameWithOwner !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(j.nameWithOwner)) throw new Error("repo");
    return { repo: j.nameWithOwner, ...(typeof j.defaultBranchRef?.name === "string" ? { defaultBranch: j.defaultBranchRef.name } : {}) };
  } catch {
    throw new PrError("رد gh على معلومات المستودع غير مفهوم.");
  }
}

/** المستودع والفرع الأساسي وفرع الجلسة (في fork: owner:branch) */
export async function prTarget(ws: WorkspaceInfo, gh: GhRunner): Promise<PrTarget> {
  if (ws.mode !== "worktree" || !ws.worktreePath || !ws.branch) throw new PrError("يحتاج طلب الدمج إلى جلسة بنسخة مستقلة (فرعها الخاص).");
  const branch = assertSessionBranch(ws.branch);
  const cwd = ws.worktreePath;
  const { repo, defaultBranch } = await githubRepo(cwd, gh);
  const baseName = ws.baseBranch ?? defaultBranch;
  if (!baseName) throw new PrError("تعذّر تحديد الفرع الأساسي للطلب.");
  const base = assertBranchName(baseName);
  // fork: الفرع ينرفع لـ origin (نسخة المستخدم)، والطلب في المستودع الأصلي برأس owner:branch
  const origin = await git(["remote", "get-url", "origin"], { cwd, allowFail: true, timeoutMs: 10_000 });
  if (origin.code !== 0) throw new PrError("ليس للمشروع remote باسم origin لرفع فرع الجلسة إليه.");
  const originRepo = githubRepoOf(origin.stdout.toString("utf8"));
  const head = originRepo && originRepo.toLowerCase() !== repo.toLowerCase() ? `${originRepo.split("/")[0]}:${branch}` : branch;
  return { repo, head, base };
}

/** عنوان مقترح: أول سطر من أول رسالة في الجلسة */
export function suggestTitle(firstPrompt: string | undefined, branch: string): string {
  const line = (firstPrompt ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  const t = line.length > 72 ? `${line.slice(0, 71)}…` : line;
  return t || `Changes from ${branch}`;
}

/** وصف مقترح: الملفات اللي تغيّرت (بالإنجليزي، لغة GitHub الغالبة؛ المستخدم يعدّله قبل الفتح) */
export function suggestBody(files: readonly Pick<ChangedFile, "path" | "status">[]): string {
  const lines = files.slice(0, PR_BODY_FILES).map((f) => `- \`${f.path}\` (${f.status})`);
  const more = files.length - lines.length;
  const parts = ["## Changes", "", ...(lines.length ? lines : ["- (no file changes)"])];
  if (more > 0) parts.push(`- …and ${more} more`);
  parts.push("", "---", "Opened from SeeWork.");
  return parts.join("\n");
}

export function cleanPrText(title: unknown, body: unknown): { title: string; body: string } {
  const t = String(title ?? "").replace(/\s+/g, " ").trim();
  if (!t) throw new PrError("اكتب عنواناً لطلب الدمج.");
  if (t.length > MAX_PR_TITLE) throw new PrError(`العنوان أطول من ${MAX_PR_TITLE} حرف.`);
  const b = String(body ?? "").replace(/\r\n/g, "\n");
  if (b.length > MAX_PR_BODY || b.includes("\0")) throw new PrError("الوصف طويل جداً أو غير صالح.");
  return { title: t, body: b };
}

/**
 * يفتح الطلب بعد التأكيد: commit لغير المحفوظ في النسخة (بالعنوان)، push لفرع الجلسة على origin، ثم gh pr create.
 * لو فيه طلب مفتوح من قبل لنفس الفرع نرجّع رابطه.
 */
export async function openPr(ws: WorkspaceInfo, target: PrTarget, text: { title: string; body: string }, gh: GhRunner, allow?: string): Promise<{ url: string; existed: boolean; commits: number; unscanned: boolean }> {
  if (!ws.worktreePath || !ws.branch || !ws.baseCommit) throw new PrError("ليست للجلسة نسخة.");
  const cwd = ws.worktreePath;
  const branch = assertSessionBranch(ws.branch);
  const baseCommit = assertSha(ws.baseCommit);
  assertNoConflicts(ws);
  const secrets = await scanSecrets(cwd, baseCommit, [], `${text.title}\n${text.body}`);
  // تحديث طلب مفتوح: اللي انرفع قبل راجعه المستخدم، فما نوقفه عليه كل مرة
  const pushed = await git(["rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}^{commit}`], { cwd, allowFail: true, timeoutMs: 10_000 });
  const bases = pushed.code === 0 ? [baseCommit, pushed.stdout.toString("utf8").trim()] : [baseCommit];
  const packages = await scanPackages(cwd, bases);
  const code = await scanCode(cwd, bases);
  const seen = `${secrets.digest}${packages.digest}${code.digest}`;
  if ((secrets.findings.length || packages.findings.length || code.findings.length) && seen !== allow) throw new PrNeedsReview({ secrets, packages, code }, seen);
  await git(["add", "-A", "--", ":/", ...reservedNameExcludes()], { cwd, timeoutMs: PUSH_TIMEOUT_MS });
  const staged = await git(["diff", "--cached", "--quiet"], { cwd, allowFail: true, timeoutMs: 60_000 });
  if (staged.code !== 0 && staged.code !== 1) throw new PrError("تعذّر فحص تغييرات النسخة.");
  if (staged.code === 1 || (await mergePending(cwd))) await git(["commit", "-q", "-m", text.title], { cwd, timeoutMs: PUSH_TIMEOUT_MS });
  const commits = Number(await gitText(["rev-list", "--count", `${baseCommit}..refs/heads/${branch}`], { cwd, timeoutMs: 60_000 }));
  if (!commits) throw new PrError("لا توجد تغييرات في نسخة الجلسة لفتح طلب دمج لها.");
  const push = await git(["push", "-u", "origin", `refs/heads/${branch}:refs/heads/${branch}`], { cwd, allowFail: true, env: { LC_ALL: "C" }, timeoutMs: PUSH_TIMEOUT_MS });
  if (push.code !== 0) throw new PrError(`تعذّر رفع الفرع ${branch} إلى origin: ${errorLines(push.stderr)}`);
  const created = await gh(["pr", "create", "--repo", target.repo, "--base", target.base, "--head", target.head, "--title", text.title, "--body-file", "-"], { cwd, input: text.body, timeoutMs: GH_TIMEOUT_MS * 2 });
  const url = (s: string) => /https:\/\/\S+\/pull\/\d+/.exec(s)?.[0];
  if (created.code === 0 && url(created.stdout)) return { url: url(created.stdout)!, existed: false, commits, unscanned: packages.failed };
  // gh يرفض لو فيه طلب مفتوح لنفس الفرع، ويذكر رابطه
  const existing = url(created.stderr);
  if (existing && /already exists/i.test(created.stderr)) return { url: existing, existed: true, commits, unscanned: packages.failed };
  throw new PrError(`رُفع الفرع ${branch} لكن gh لم يفتح الطلب: ${errorLines(created.stderr || created.stdout)}`);
}
