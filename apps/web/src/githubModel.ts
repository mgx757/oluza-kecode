import type { GithubBrowseResult, GithubLinkInfo, GithubBrowseWhat, GithubRemoteState, GithubRepo, ManagedCloneState, ServerEvent } from "@seework/shared";

export type GithubStatus = Extract<ServerEvent, { type: "github-status" }>;
export type CloneState = Extract<ServerEvent, { type: "github-clone" }>;

/** رد تصفح عن بعد: النتيجة أو الخطأ */
export interface BrowseEntry {
  result?: GithubBrowseResult;
  error?: string;
}

/** حالة الاستيراد من GitHub كما تحفظها الواجهة (ما فيها توكن: الخادم ما يرسله أصلاً) */
export interface GithubState {
  status: GithubStatus | null;
  /** مستودعات كل مالك (المفتاح فاضي = المستخدم) */
  repos: Record<string, { repos: GithubRepo[]; error?: string }>;
  /** آخر حالة نسخ لكل مستودع (owner/repo) */
  clones: Record<string, CloneState>;
  /** القائمة التلقائية (null = ما وصلت بعد) */
  remote: GithubRemoteState | null;
  /** ردود التصفح عن بعد بمعرّف الطلب (browseId) */
  browse: Record<string, BrowseEntry>;
  /** النسخ المُدارة الجارية/الأخيرة بـ owner/repo (حروف صغيرة) */
  managed: Record<string, ManagedCloneState>;
  /** ردود «إضافة من رابط» بمعرّف الطلب (آخر 20) */
  links: Record<string, { repo?: GithubLinkInfo; error?: string }>;
}
export const emptyGithub = (): GithubState => ({ status: null, repos: {}, clones: {}, remote: null, browse: {}, managed: {}, links: {} });

/** معرّف طلب تصفح ثابت: نفس الطلب = نفس الرد المخزّن */
export const browseId = (repo: string, what: GithubBrowseWhat, sha?: string) => `${repo.toLowerCase()}|${what}|${sha ?? ""}`;

/** أقصى ردود تصفح نحتفظ فيها بالواجهة (الأقدم يطلع) */
const MAX_BROWSE = 300;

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
  if (e.type === "github-managed") {
    const { type: _t, ...m } = e;
    void _t;
    return { ...state, managed: { ...state.managed, [e.repo.toLowerCase()]: m } };
  }
  if (e.type === "github-link") {
    const kept = Object.entries(state.links).filter(([k]) => k !== e.reqId).slice(-19);
    return { ...state, links: { ...Object.fromEntries(kept), [e.reqId]: e.error ? { error: e.error } : { ...(e.repo ? { repo: e.repo } : {}) } } };
  }
  if (e.type === "github-browse") {
    const entries = Object.entries(state.browse).filter(([k]) => k !== e.reqId);
    const kept = entries.slice(Math.max(0, entries.length - MAX_BROWSE + 1));
    return { ...state, browse: { ...Object.fromEntries(kept), [e.reqId]: e.error ? { error: e.error } : { ...(e.result ? { result: e.result } : {}) } } };
  }
  return state;
}

/** حجم بايتات مختصر */
export function sizeLabel(n: number): string {
  if (n < 1024) return `${n} بايت`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} ك.ب`;
  return `${(n / 1024 / 1024).toFixed(1)} م.ب`;
}
