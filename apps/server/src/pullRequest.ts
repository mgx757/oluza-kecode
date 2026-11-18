import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { WorkspaceInfo } from "@kecode/shared";
import { killTree } from "./engines/check.js";
import { assertBranchName, assertSafePath, assertSessionBranch, git, gitText } from "./git.js";
import { WorkspaceError } from "./workspace.js";

/**
 * «Pull request» لجلسة نسخة مستقلة (worktree). بطلب صريح من المستخدم فقط، وبالترتيب:
 *   1. commit لتغييرات النسخة في فرع الجلسة (keycode/xxxx) برسالة = عنوان الـ PR
 *   2. git push -u origin <فرع الجلسة>  (دفع عادي، بدون force)
 *   3. gh pr create --head <فرع الجلسة> --base <الفرع الأصلي>
 * المجلد الأصلي ما يتلمس، والنسخة تبقى والجلسة تكمّل (على عكس «حفظ ودمج»). كل وسيط يدخل كعنصر مستقل بدون shell.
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
      child = spawn("gh", [...args], { cwd, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" } });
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

export async function createPullRequest(ws: WorkspaceInfo, title: string, runGhCmd: GhRunner = runGh): Promise<{ ok: boolean; message: string; url?: string }> {
  if (ws.mode !== "worktree" || ws.state !== "active" || !ws.worktreePath || !ws.branch) throw new WorkspaceError("الـ pull request متوفر لجلسات النسخة المستقلة (worktree) الشغّالة فقط.");
  const t = title.replace(/\r?\n/g, " ").trim();
  if (!t) throw new WorkspaceError("اكتب عنواناً للـ pull request.");
  if (t.length > 250 || t.includes("\0")) throw new WorkspaceError("عنوان الـ pull request غير صالح.");
  if (!ws.baseBranch) throw new WorkspaceError("المجلد الأصلي كان على HEAD منفصل (بدون فرع) لما بدأت الجلسة، فما في فرع نفتح PR عليه.");
  const cwd = assertSafePath(ws.worktreePath);
  const branch = assertSessionBranch(ws.branch);
  const base = assertBranchName(ws.baseBranch);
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

  const ahead = Number(await gitText(["rev-list", "--count", `refs/heads/${base}..refs/heads/${branch}`], { cwd, timeoutMs: 60_000 }));
  if (!ahead) return { ok: false, message: "ما فيه تغييرات للـ pull request: النسخة مطابقة للفرع الأصلي." };

  const push = await git(["push", "-u", "origin", `refs/heads/${branch}:refs/heads/${branch}`], { cwd, allowFail: true, timeoutMs: LONG_MS });
  if (push.code !== 0) throw new WorkspaceError(`تعذّر دفع الفرع ${branch} إلى origin: ${clip(lastLines(push.stderr))}`);

  const pr = await runGhCmd(["pr", "create", "--head", branch, "--base", base, "--title", t, "--body", "أُنشئ من KeyCode."], cwd);
  if (pr.kind === "timeout") throw new WorkspaceError(`انتهت مهلة gh. الفرع ${branch} اندفع، تقدر تفتح الـ PR بنفسك.`);
  if (pr.kind !== "done") throw new WorkspaceError(`تعذّر تشغيل gh: ${pr.message ?? "خطأ غير معروف"}`);
  const out = `${pr.stdout ?? ""}\n${pr.stderr ?? ""}`;
  const url = findUrl(pr.stdout ?? "") ?? findUrl(out);
  if (pr.code !== 0) {
    // فيه PR مفتوح للفرع نفسه: gh يرجع رابطه في الخطأ، فنعرضه
    if (/already exists/i.test(out) && url) return { ok: true, url, message: `الفرع ${branch} اندفع، وفيه pull request مفتوح له من قبل.` };
    throw new WorkspaceError(`اندفع الفرع ${branch} لكن تعذّر إنشاء الـ pull request: ${clip(lastLines(pr.stderr ?? ""))}`);
  }
  return { ok: true, url, message: `اندفع الفرع ${branch} وانفتح pull request على ${base}.` };
}
