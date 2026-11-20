// رابط/اسم مستودع GitHub: التحليل (مشترك بين الواجهة والخادم) وبيانات المعاينة.

export interface ParsedRepo {
  owner: string;
  name: string;
  full: string;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;

/**
 * يقبل: https://github.com/owner/repo (ومعه .git أو /tree/… أو ?…)، وgithub.com/owner/repo،
 * وgit@github.com:owner/repo(.git)، وssh://git@github.com/owner/repo، وowner/repo.
 * أي شي غير هذا (مسافات، مضيف ثاني، رموز غريبة) يرجّع null.
 */
export function parseGithubRepoInput(input: string): ParsedRepo | null {
  const s = (typeof input === "string" ? input : "").trim();
  if (!s || s.length > 300 || /\s/.test(s)) return null;
  let rest: string | null = null;
  let strict = false;
  const web = /^(?:https?:\/\/)?(?:www\.)?github\.com\/(.+)$/i.exec(s);
  const ssh = /^(?:ssh:\/\/)?git@github\.com[:/](.+)$/i.exec(s);
  if (web) rest = web[1]!;
  else if (ssh) {
    rest = ssh[1]!;
    strict = true;
  } else if (/^[^/:@\\]+\/[^/:@\\]+$/.test(s)) {
    rest = s;
    strict = true;
  }
  if (!rest) return null;
  rest = rest.split(/[?#]/)[0]!;
  const parts = rest.split("/").filter(Boolean);
  if (parts.length < 2 || (strict && parts.length !== 2)) return null;
  const owner = parts[0]!;
  const name = parts[1]!.replace(/\.git$/i, "");
  if (!OWNER.test(owner) || !REPO.test(name) || name === "." || name === "..") return null;
  return { owner, name, full: `${owner}/${name}` };
}

/** صلاحية المستخدم على المستودع (مقابلة لـ viewerPermission في GitHub) */
export type RepoPermission = "admin" | "maintain" | "write" | "triage" | "read" | "none";

/** يقدر يدفع (فروع) للمستودع؟ */
export const canPushPermission = (p: RepoPermission | undefined) => p === "admin" || p === "maintain" || p === "write";

/** بيانات معاينة مستودع من رابط (من gh؛ ما فيها توكن) */
export interface GithubLinkInfo {
  id: string;
  nameWithOwner: string;
  owner: string;
  name: string;
  isPrivate: boolean;
  defaultBranch?: string;
  description?: string;
  htmlUrl: string;
  permission: RepoPermission;
  canPush: boolean;
  /** موجود عندنا مشروعاً (مفتاحه) */
  localKey?: string;
}
