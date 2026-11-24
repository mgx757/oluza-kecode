import { spawn } from "node:child_process";
import { setting } from "./settings.js";
import { existsSync } from "node:fs";
import { PR_MAX_BODY, PR_MAX_TITLE, type WorkspaceInfo } from "@seework/shared";
import { killTree } from "./engines/check.js";
import { assertBranchName, assertSafePath, assertSessionBranch, git } from "./git.js";
import { ghEnv, scrub } from "./github.js";
import { toolPath } from "./toolPath.js";
import { WorkspaceError } from "./workspace.js";

/**
 * «Pull request» لجلسة نسخة مستقلة (worktree). من صفحة المراجعة فقط وبعد تحقق شروطها، وبالترتيب:
 *   1. commit لتغييرات النسخة في فرع الجلسة (seework/xxxx) برسالة = عنوان الـ PR
 *   2. git push -u origin <فرع الجلسة>  (دفع عادي، بدون force)
 *   3. gh pr create --head <فرع الجلسة> --base <الفرع الأصلي>
 * المجلد الأصلي ما يتلمس، والنسخة تبقى والجلسة تكمّل (بدون دمج). كل وسيط يدخل كعنصر مستقل بدون shell.
 */

const LONG_MS = 5 * 60_000;
const GH_TIMEOUT_MS = 2 * 60_000;

export interface GhResult {
  kind: "done" | "not-found" | "timeout" | "failed";
  code?: number;
  stdout?: string;
  stderr?: string;
  message?: string;
}

export type GhRunner = (args: readonly string[], cwd: string) => Promise<GhResult>;

export const runGh: GhRunner = (args, cwd) => {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(toolPath("gh") ?? "gh", [...args], { cwd, shell: false, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], env: ghEnv({ GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" }) });
    } catch (err) {
      return resolve({ kind: "failed", message: (err as Error).message });
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (r: GhResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      if (child.pid) killTree(child.pid);
      finish({ kind: "timeout" });
    }, GH_TIMEOUT_MS);
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    child.on("error", (err) => finish((err as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "not-found" } : { kind: "failed", message: err.message }));
    child.on("close", (code) => finish({ kind: "done", code: code ?? -1, stdout, stderr }));
  });
};

const clip = (s: string, n = 400) => (s.length > n ? s.slice(0, n) + "…" : s);
const lastLines = (s: string, n = 3) => s.trim().split(/\r?\n/).filter(Boolean).slice(-n).join(" / ");

/** أول رابط https في المخرجات (gh يطبع رابط الـ PR) */
export const findUrl = (s: string) => /https:\/\/[^\s]+/.exec(s)?.[0];

/** رفض صلاحيات من git push أو gh (403، Permission denied، Resource not accessible…) */
export const isPermissionError = (s: string) => /permission to \S+ denied|returned error: 403|\b403\b|resource not accessible|does not have the correct permissions|must have (push|write|admin) access|must be a collaborator|permission denied \(publickey\)|not authorized|forbidden/i.test(s);

const permissionMessage = (what: string, detail: string) =>
  `${what}: الحساب المسجّل في gh/git ما عنده صلاحية كافية على المستودع (تحتاج صلاحية كتابة). تأكد من صلاحيتك، أو سجّل بحساب ثاني بـ gh auth login، أو افتح الـ PR من fork. التفاصيل: ${clip(scrub(lastLines(detail)))}`;

export interface PrOptions {
  /** الفرع اللي ينفتح عليه الـ PR */
  base: string;
  title: string;
  body: string;
}

/**
 * «رفع الفرع وفتح PR»: commit في النسخة، ثم push لفرع الجلسة، ثم gh pr create على base.
 * العنوان والنص يدخلان بصيغة --title=… و--body=… (وسيط واحد لكل خيار)، فما ينقرأ أي نص يبدأ بشرطة كخيار.
 */
/** الفرع المدفوع هو الفرع الافتراضي (main/master أو origin/HEAD) */
export const isDefaultBranch = (branch: string, originHead: string) => branch === originHead || (!originHead && (branch === "main" || branch === "master"));

export async function openPullRequest(ws: WorkspaceInfo, opts: PrOptions, runGhCmd: GhRunner = runGh): Promise<{ ok: boolean; message: string; url?: string }> {
  if (ws.mode !== "worktree" || ws.state !== "active" || !ws.worktreePath || !ws.branch) throw new WorkspaceError("الـ pull request متوفر لجلسات النسخة المستقلة (worktree) الشغّالة فقط.");
  const t = opts.title.replace(/[\r\n]+/g, " ").trim();
  if (!t) throw new WorkspaceError("اكتب عنواناً للـ pull request.");
  if (t.length > PR_MAX_TITLE || t.includes("\0")) throw new WorkspaceError("عنوان الـ pull request غير صالح.");
  const body = opts.body.replace(/\0/g, "");
  if (body.length > PR_MAX_BODY) throw new WorkspaceError("نص الـ pull request طويل.");
  if (!opts.base) throw new WorkspaceError("اختر الفرع اللي ينفتح عليه الـ PR.");
  const cwd = assertSafePath(ws.worktreePath);
  const branch = assertSessionBranch(ws.branch);
  let base: string;
  try {
    base = assertBranchName(opts.base);
  } catch {
    throw new WorkspaceError("اسم الفرع الهدف غير صالح.");
  }
  if (base === branch) throw new WorkspaceError("الفرع الهدف هو فرع الجلسة نفسه.");
  if (!existsSync(cwd)) throw new WorkspaceError("نسخة الجلسة مفقودة (انحذفت من برا).");

  // gh أولاً: ما ندفع شي لو ما نقدر نكمّل بعده
  const probe = await runGhCmd(["--version"], cwd);
  if (probe.kind === "not-found") throw new WorkspaceError("أداة GitHub CLI (gh) مو مثبّتة. ثبّتها من https://cli.github.com ثم سجّل الدخول بـ gh auth login.");
  if (probe.kind !== "done" || probe.code !== 0) throw new WorkspaceError("تعذّر تشغيل gh.");
  const auth = await runGhCmd(["auth", "status"], cwd);
  if (auth.kind === "done" && auth.code !== 0) throw new WorkspaceError("gh ما هو مسجّل دخول. شغّل في الطرفية: gh auth login");

  const remote = await git(["remote", "get-url", "origin"], { cwd, allowFail: true, timeoutMs: 30_000 });
  if (remote.code !== 0) throw new WorkspaceError("المستودع ما له remote اسمه origin، فما في وين ندفع الفرع.");

  // commit في النسخة (index النسخة حقها)
  await git(["add", "-A"], { cwd, timeoutMs: LONG_MS });
  const staged = await git(["diff", "--cached", "--quiet"], { cwd, allowFail: true, timeoutMs: 60_000 });
  if (staged.code === 1) await git(["commit", "-q", "-m", t], { cwd, timeoutMs: LONG_MS });
  else if (staged.code !== 0) throw new WorkspaceError("تعذّر فحص تغييرات النسخة.");

  const baseRef = (await git(["rev-parse", "-q", "--verify", `refs/heads/${base}`], { cwd, allowFail: true, timeoutMs: 10_000 })).code === 0 ? `refs/heads/${base}` : `refs/remotes/origin/${base}`;
  const ahead = Number((await git(["rev-list", "--count", `${baseRef}..refs/heads/${branch}`], { cwd, allowFail: true, timeoutMs: 60_000 })).stdout.toString("utf8").trim() || "1");
  if (!ahead) return { ok: false, message: `ما فيه تغييرات للـ pull request: ${base} فيه كل تغييرات الجلسة.` };

  // ما ندفع أبداً للفرع الافتراضي على origin (حتى لو فرع الجلسة تسمّى باسمه)
  const head = await git(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"], { cwd, allowFail: true, timeoutMs: 10_000 });
  const defaultBranch = head.code === 0 ? head.stdout.toString("utf8").trim().replace(/^origin\//, "") : "";
  if (isDefaultBranch(branch, defaultBranch)) throw new WorkspaceError(`ما ندفع للفرع الافتراضي ${defaultBranch} مباشرة؛ التغييرات ترجع بـ PR من فرع الجلسة.`);

  // صلاحيتك على المستودع: بدون صلاحية دفع ما ندفع للأصل أبداً؛ نرفع الفرع على fork في حسابك ونفتح PR منه
  const access = await repoAccess(runGhCmd, cwd);
  if (access && !access.canPush) return openViaFork({ access, branch, base, title: t, body, cwd }, runGhCmd);

  const push = await git(["push", "-u", "origin", `refs/heads/${branch}:refs/heads/${branch}`], { cwd, allowFail: true, timeoutMs: LONG_MS });
  if (push.code !== 0) {
    if (isPermissionError(push.stderr)) throw new WorkspaceError(permissionMessage(`تعذّر دفع الفرع ${branch}`, push.stderr));
    throw new WorkspaceError(`تعذّر دفع الفرع ${branch} إلى origin: ${clip(scrub(lastLines(push.stderr)))}`);
  }

  const pr = await runGhCmd(["pr", "create", "--head", branch, "--base", base, `--title=${t}`, `--body=${body}`, ...(setting<boolean>("github.prDraft") ? ["--draft"] : [])], cwd);
  if (pr.kind === "timeout") throw new WorkspaceError(`انتهت مهلة gh. الفرع ${branch} اندفع، تقدر تفتح الـ PR بنفسك.`);
  if (pr.kind !== "done") throw new WorkspaceError(`تعذّر تشغيل gh: ${pr.message ?? "خطأ غير معروف"}`);
  const out = `${pr.stdout ?? ""}\n${pr.stderr ?? ""}`;
  const url = findUrl(pr.stdout ?? "") ?? findUrl(out);
  if (pr.code !== 0) {
    // فيه PR مفتوح للفرع نفسه: gh يرجع رابطه في الخطأ، فنعرضه
    if (/already exists/i.test(out) && url) return { ok: true, url, message: `الفرع ${branch} اندفع، وفيه pull request مفتوح له من قبل.` };
    if (isPermissionError(pr.stderr ?? "")) throw new WorkspaceError(permissionMessage(`اندفع الفرع ${branch} لكن تعذّر إنشاء الـ pull request`, pr.stderr ?? ""));
    throw new WorkspaceError(`اندفع الفرع ${branch} لكن تعذّر إنشاء الـ pull request: ${clip(scrub(lastLines(pr.stderr ?? "")))}`);
  }
  return { ok: true, url, message: `اندفع الفرع ${branch} وانفتح pull request على ${base}.` };
}

// ---------------------------------------------------------------- fork وفتح PR (بدون صلاحية دفع)

export interface RepoAccess {
  /** owner/repo للأصل (origin) */
  full: string;
  permission: string;
  canPush: boolean;
}

/** صلاحيتك على origin عبر gh (null = ما قدرنا نعرف، فنكمل بالمسار العادي) */
export async function repoAccess(run: GhRunner, cwd: string): Promise<RepoAccess | null> {
  const r = await run(["repo", "view", "--json", "nameWithOwner,viewerPermission"], cwd);
  if (r.kind !== "done" || r.code !== 0) return null;
  try {
    const j = JSON.parse(r.stdout ?? "") as { nameWithOwner?: unknown; viewerPermission?: unknown };
    if (typeof j.nameWithOwner !== "string" || typeof j.viewerPermission !== "string") return null;
    const permission = j.viewerPermission.toUpperCase();
    return { full: j.nameWithOwner, permission, canPush: permission === "ADMIN" || permission === "MAINTAIN" || permission === "WRITE" };
  } catch {
    return null;
  }
}

const FORK_REMOTE = "seework-fork";
const SAFE_SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;

/**
 * «fork وفتح PR»: gh repo fork (بدون نسخ) في حسابك، دفع فرع الجلسة للـ fork فقط (remote اسمه seework-fork)،
 * ثم gh pr create على الأصل بـ --head <حسابك>:<الفرع>. ما يلمس origin ولا يدفع له.
 */
export async function openViaFork(o: { access: RepoAccess; branch: string; base: string; title: string; body: string; cwd: string }, run: GhRunner): Promise<{ ok: boolean; message: string; url?: string }> {
  const { access, branch, base, cwd } = o;
  if (!SAFE_SLUG.test(access.full)) throw new WorkspaceError("اسم المستودع الأصلي غير صالح.");
  const name = access.full.split("/")[1]!;
  const fork = await run(["repo", "fork", access.full, "--clone=false", "--remote=false"], cwd);
  if (fork.kind !== "done") throw new WorkspaceError(`تعذّر إنشاء fork: ${fork.message ?? fork.kind}`);
  const forkOut = `${fork.stdout ?? ""}\n${fork.stderr ?? ""}`;
  if (fork.code !== 0 && !/already exists/i.test(forkOut)) throw new WorkspaceError(`تعذّر إنشاء fork في حسابك: ${clip(scrub(lastLines(fork.stderr ?? "")))}`);
  const me = await run(["api", "user", "--jq", ".login"], cwd);
  const login = (me.stdout ?? "").trim();
  if (me.kind !== "done" || me.code !== 0 || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(login)) throw new WorkspaceError("تعذّر معرفة اسم حسابك في GitHub.");
  const forkFull = `${login}/${name}`;
  // نتأكد أن المستودع fork من الأصل فعلاً قبل أي دفع
  const parent = await run(["api", `repos/${forkFull}`, "--jq", ".parent.full_name"], cwd);
  if (parent.kind !== "done" || parent.code !== 0 || (parent.stdout ?? "").trim().toLowerCase() !== access.full.toLowerCase()) throw new WorkspaceError(`المستودع ${forkFull} في حسابك مو fork من ${access.full}؛ ما ندفع عليه.`);

  const url = `https://github.com/${forkFull}.git`;
  const has = await git(["remote", "get-url", FORK_REMOTE], { cwd, allowFail: true, timeoutMs: 10_000 });
  await git(has.code === 0 ? ["remote", "set-url", FORK_REMOTE, url] : ["remote", "add", FORK_REMOTE, url], { cwd, timeoutMs: 10_000 });
  const push = await git(["push", "-u", FORK_REMOTE, `refs/heads/${branch}:refs/heads/${branch}`], { cwd, allowFail: true, timeoutMs: LONG_MS });
  if (push.code !== 0) throw new WorkspaceError(`تعذّر دفع الفرع ${branch} إلى fork حسابك: ${clip(scrub(lastLines(push.stderr)))}`);

  const pr = await run(["pr", "create", "--repo", access.full, "--head", `${login}:${branch}`, "--base", base, `--title=${o.title}`, `--body=${o.body}`, ...(setting<boolean>("github.prDraft") ? ["--draft"] : [])], cwd);
  if (pr.kind === "timeout") throw new WorkspaceError(`انتهت مهلة gh. الفرع ${branch} اندفع على الـ fork، تقدر تفتح الـ PR بنفسك.`);
  if (pr.kind !== "done") throw new WorkspaceError(`تعذّر تشغيل gh: ${pr.message ?? "خطأ غير معروف"}`);
  const out = `${pr.stdout ?? ""}\n${pr.stderr ?? ""}`;
  const prUrl = findUrl(pr.stdout ?? "") ?? findUrl(out);
  if (pr.code !== 0) {
    if (/already exists/i.test(out) && prUrl) return { ok: true, url: prUrl, message: `الفرع ${branch} اندفع على الـ fork، وفيه pull request مفتوح له من قبل.` };
    throw new WorkspaceError(`اندفع الفرع ${branch} على الـ fork لكن تعذّر إنشاء الـ pull request: ${clip(scrub(lastLines(pr.stderr ?? "")))}`);
  }
  return { ok: true, url: prUrl, message: `رُفع الفرع ${branch} على fork حسابك (${forkFull}) وانفتح pull request على ${access.full}.` };
}
