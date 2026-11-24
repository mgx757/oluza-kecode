import { canPushPermission, parseGithubRepoInput, type GithubLinkInfo, type RepoPermission } from "@seework/shared";
import { GithubError, NODE_ID, ghStatus } from "./github.js";
import { ghApi, parseJson } from "./githubApi.js";

/**
 * «إضافة من رابط GitHub»: يتحقق من الرابط ويجلب بيانات المستودع وصلاحيتك عليه عبر gh api فقط.
 * الصلاحية تجي من حقل permissions في رد GitHub لحسابك المسجّل في gh.
 */

interface RawRepo {
  node_id?: unknown;
  full_name?: unknown;
  private?: unknown;
  default_branch?: unknown;
  description?: unknown;
  html_url?: unknown;
  permissions?: { admin?: unknown; maintain?: unknown; push?: unknown; triage?: unknown; pull?: unknown } | null;
}

export function permissionOf(p: RawRepo["permissions"]): RepoPermission {
  if (!p) return "none";
  if (p.admin === true) return "admin";
  if (p.maintain === true) return "maintain";
  if (p.push === true) return "write";
  if (p.triage === true) return "triage";
  if (p.pull === true) return "read";
  return "none";
}

const NOT_FOUND = "ما لقينا المستودع: إما غير موجود، أو خاص وحسابك في gh ما عنده صلاحية عليه. تأكد من الرابط ومن الحساب (gh auth status).";

async function fetchRaw(owner: string, name: string): Promise<RawRepo> {
  try {
    // بدون كاش: الصلاحية لازم تكون طازجة
    return parseJson<RawRepo>((await ghApi(`repos/${owner}/${name}`)).body);
  } catch (err) {
    if (err instanceof GithubError && /غير موجود/.test(err.message)) throw new GithubError(NOT_FOUND);
    throw err;
  }
}

/** صلاحيتك على مستودع owner/repo (يرمي GithubError لو تعذّر) */
export async function repoPermission(full: string): Promise<RepoPermission> {
  const p = parseGithubRepoInput(full);
  if (!p) throw new GithubError("اسم المستودع غير صالح.");
  return permissionOf((await fetchRaw(p.owner, p.name)).permissions);
}

export async function resolveRepo(input: string): Promise<GithubLinkInfo> {
  const p = parseGithubRepoInput(input);
  if (!p) throw new GithubError("الرابط غير مفهوم. اكتب https://github.com/owner/repo أو owner/repo أو git@github.com:owner/repo.git");
  const st = await ghStatus();
  if (st.state !== "ready") throw new GithubError(st.state === "missing" ? "GitHub CLI (gh) غير مثبّت." : "اربط GitHub أولاً (gh auth login).");
  const raw = await fetchRaw(p.owner, p.name);
  const id = typeof raw.node_id === "string" && NODE_ID.test(raw.node_id) ? raw.node_id : null;
  const full = typeof raw.full_name === "string" ? parseGithubRepoInput(raw.full_name) : null;
  if (!id || !full) throw new GithubError("رد غير متوقع من GitHub.");
  const permission = permissionOf(raw.permissions);
  const url = typeof raw.html_url === "string" && raw.html_url.startsWith("https://github.com/") ? raw.html_url : `https://github.com/${full.full}`;
  return {
    id,
    nameWithOwner: full.full,
    owner: full.owner,
    name: full.name,
    isPrivate: raw.private === true,
    ...(typeof raw.default_branch === "string" && raw.default_branch ? { defaultBranch: raw.default_branch.slice(0, 255) } : {}),
    ...(typeof raw.description === "string" && raw.description ? { description: raw.description.slice(0, 300) } : {}),
    htmlUrl: url,
    permission,
    canPush: canPushPermission(permission),
  };
}
