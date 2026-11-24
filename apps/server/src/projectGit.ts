import { git, GitError, GitTimeout } from "./git.js";
import type { ProjectGitInfo, ProjectSource } from "@seework/shared";

/**
 * حالة git لمجلد مشروع، من القراءة المحلية فقط (بدون fetch إلا بطلب صريح من زر الصفحة).
 * الأوامر الثلاثة تشتغل بالتوازي بمهلة 5 ثوانٍ لكل منها، ولا تكتب شي (GIT_OPTIONAL_LOCKS=0 في git.ts).
 */

export const GIT_STATUS_TIMEOUT_MS = 5000;

/** رابط ويب آمن للمستودع (بدون بيانات دخول)، أو null لو الرابط ما يتحوّل لرابط ويب */
export function webUrl(remote: string): string | null {
  const raw = remote.trim();
  if (!raw) return null;
  let host = "";
  let repoPath = "";
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(raw);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      if (!["http:", "https:", "ssh:", "git:"].includes(u.protocol)) return null;
      host = u.hostname;
      repoPath = u.pathname;
    } catch {
      return null;
    }
  } else if (scp && !/^[a-zA-Z]:[\/]/.test(raw)) {
    host = scp[1];
    repoPath = scp[2];
  } else return null; // مسار محلي
  repoPath = repoPath.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/i, "");
  if (!host || !repoPath || /[\s"'<>\\]/.test(host + repoPath)) return null;
  return `https://${host.toLowerCase()}/${repoPath}`;
}

/** مصدر المشروع: GitHub لو origin على github.com، Git لأي remote ثاني، محلي بدون remote */
export function detectSource(remote: string | undefined | null): ProjectSource {
  const r = (remote ?? "").trim();
  if (!r) return "local";
  const url = webUrl(r);
  if (url && new URL(url).hostname === "github.com") return "github";
  return "git";
}

export interface ParsedStatus {
  branch?: string;
  detached?: boolean;
  changed: number;
  ahead?: number;
  behind?: number;
  hasUpstream: boolean;
}

/** يقرأ مخرجات git status --porcelain=v2 --branch */
export function parseStatus(text: string): ParsedStatus {
  const out: ParsedStatus = { changed: 0, hasUpstream: false };
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length).trim();
      if (head === "(detached)") out.detached = true;
      else out.branch = head;
    } else if (line.startsWith("# branch.upstream ")) out.hasUpstream = true;
    else if (line.startsWith("# branch.ab ")) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) {
        out.ahead = Number(m[1]);
        out.behind = Number(m[2]);
      }
    } else if (!line.startsWith("#")) out.changed++;
  }
  return out;
}

const notRepo = (err: unknown) => err instanceof GitError && /not a git repository/i.test(err.stderr);

/** حالة git لمجلد؛ ما ترمي أبداً: المهلة والأخطاء تنرجع في error */
export async function readGitInfo(dir: string, opts: { timeoutMs?: number; fetch?: boolean } = {}): Promise<ProjectGitInfo> {
  const timeoutMs = opts.timeoutMs ?? GIT_STATUS_TIMEOUT_MS;
  const base = { checkedAt: Date.now() };
  try {
    if (opts.fetch) {
      // الفحص الشبكي بطلب الزر فقط؛ فشله (بدون شبكة أو remote) ما يمنع قراءة الحالة المحلية
      await git(["fetch", "--quiet"], { cwd: dir, timeoutMs: Math.max(timeoutMs, 30_000), allowFail: true }).catch(() => undefined);
    }
    const [status, remote, last] = await Promise.all([
      git(["status", "--porcelain=v2", "--branch"], { cwd: dir, timeoutMs }),
      git(["config", "--get", "remote.origin.url"], { cwd: dir, timeoutMs, allowFail: true }),
      git(["log", "-1", "--format=%ct"], { cwd: dir, timeoutMs, allowFail: true }),
    ]);
    const parsed = parseStatus(status.stdout.toString("utf8"));
    const remoteUrl = remote.code === 0 ? remote.stdout.toString("utf8").trim() : "";
    const ts = last.code === 0 ? Number(last.stdout.toString("utf8").trim()) : NaN;
    return {
      ...base,
      isRepo: true,
      ...(parsed.branch ? { branch: parsed.branch } : {}),
      ...(parsed.detached ? { detached: true } : {}),
      changed: parsed.changed,
      hasUpstream: parsed.hasUpstream,
      ...(parsed.ahead !== undefined ? { ahead: parsed.ahead, behind: parsed.behind } : {}),
      ...(Number.isFinite(ts) && ts > 0 ? { lastCommitAt: ts * 1000 } : {}),
      ...(remoteUrl ? { remote: remoteUrl } : {}),
    };
  } catch (err) {
    if (notRepo(err)) return { ...base, isRepo: false };
    if (err instanceof GitTimeout) return { ...base, isRepo: true, error: "timeout" };
    return { ...base, isRepo: true, error: err instanceof Error ? err.message : String(err) };
  }
}

/** يقرأ حالة عدة مجلدات بالتوازي */
export async function readGitInfos(dirs: string[], opts: { timeoutMs?: number; fetch?: boolean } = {}): Promise<ProjectGitInfo[]> {
  return Promise.all(dirs.map((d) => readGitInfo(d, opts)));
}
