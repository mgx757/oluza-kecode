import type { GithubRemoteState, GithubRepo, ServerEvent } from "@kecode/shared";

export type GithubStatus = Extract<ServerEvent, { type: "github-status" }>;
export type CloneState = Extract<ServerEvent, { type: "github-clone" }>;

/** حالة الاستيراد من GitHub كما تحفظها الواجهة (ما فيها توكن: الخادم ما يرسله أصلاً) */
export interface GithubState {
  status: GithubStatus | null;
  /** مستودعات كل مالك (المفتاح فاضي = المستخدم) */
  repos: Record<string, { repos: GithubRepo[]; error?: string }>;
  /** آخر حالة نسخ لكل مستودع (owner/repo) */
  clones: Record<string, CloneState>;
  /** القائمة التلقائية (null = ما وصلت بعد) */
  remote: GithubRemoteState | null;
}
export const emptyGithub = (): GithubState => ({ status: null, repos: {}, clones: {}, remote: null });

/** نسخ جارٍ (ما انتهى) */
export const cloneBusy = (c: CloneState | undefined) => c?.state === "running";

/** بحث باسم المستودع أو وصفه، والأحدث تحديثاً أولاً */
export function filterRepos(repos: GithubRepo[], query: string): GithubRepo[] {
  const q = query.trim().toLowerCase();
  return repos
    .filter((r) => !q || r.nameWithOwner.toLowerCase().includes(q) || (r.description ?? "").toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** المجلد الأب المقترح: اللي اختاره المستخدم الحين، وإلا الافتراضي المحفوظ */
export const effectiveParent = (chosen: string | null, status: GithubStatus | null) => chosen ?? status?.defaultParent ?? "";

/** يطبّق حدثاً من الخادم على حالة GitHub (يرجّع نفس الكائن لو الحدث مو لها) */
export function applyGithubEvent(state: GithubState, e: ServerEvent): GithubState {
  if (e.type === "github-status") return { ...state, status: e };
  if (e.type === "github-repos") return { ...state, repos: { ...state.repos, [e.owner]: { repos: e.repos, ...(e.error ? { error: e.error } : {}) } } };
  if (e.type === "github-clone") return { ...state, clones: { ...state.clones, [e.repo]: e } };
  if (e.type === "github-remote") {
    const { type: _t, ...remote } = e;
    void _t;
    return { ...state, remote };
  }
  return state;
}
