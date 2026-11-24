import type { GithubRemoteRepo, GithubRemoteState, ProjectEntry, ProjectGithubMeta } from "@seework/shared";
import { GithubError, NODE_ID, assertOwner, assertRepo, ghStatus, githubSlug, readGithubSettings, writeGithubSettings, type GhStatus } from "./github.js";
import { GithubRateLimitError, ghApi, ghApiPaged, parseJson } from "./githubApi.js";
import { scope } from "./log.js";

/**
 * القائمة التلقائية لمستودعات GitHub في صفحة المشاريع: لما gh يكون مسجّل دخول، مستودعات المستخدم
 * ومنظماته تظهر بدون استيراد. الجلب من الخادم فقط (gh api)، مرة كل 5 دقائق كحد أقصى، وكل صفحة بكاش ETag.
 */

const log = scope("project");

export const REMOTE_REFRESH_MS = 5 * 60_000;
export const FORCE_REFRESH_MIN_MS = 10_000;

interface RawRepo {
  node_id?: unknown;
  full_name?: unknown;
  name?: unknown;
  owner?: { login?: unknown } | null;
  private?: unknown;
  default_branch?: unknown;
  pushed_at?: unknown;
  description?: unknown;
  html_url?: unknown;
  permissions?: { admin?: unknown; maintain?: unknown; push?: unknown } | null;
}

/** يحوّل مستودع REST لحقول محددة (أي شي غير متوقع = null) */
export function toRemote(x: RawRepo, keyFor: (id: string) => string): GithubRemoteRepo | null {
  const id = typeof x.node_id === "string" && NODE_ID.test(x.node_id) ? x.node_id : null;
  const full = typeof x.full_name === "string" ? x.full_name : "";
  if (!id) return null;
  let repo: ReturnType<typeof assertRepo>;
  try {
    repo = assertRepo(full);
  } catch {
    return null;
  }
  const url = typeof x.html_url === "string" && x.html_url.startsWith("https://github.com/") ? x.html_url : `https://github.com/${repo.full}`;
  return {
    id,
    key: keyFor(id),
    nameWithOwner: repo.full,
    owner: repo.owner,
    name: repo.name,
    isPrivate: x.private === true,
    ...(typeof x.default_branch === "string" && x.default_branch ? { defaultBranch: x.default_branch.slice(0, 255) } : {}),
    pushedAt: typeof x.pushed_at === "string" ? Date.parse(x.pushed_at) || 0 : 0,
    ...(typeof x.description === "string" && x.description ? { description: x.description.slice(0, 300) } : {}),
    htmlUrl: url,
    ...(x.permissions ? { canPush: x.permissions.admin === true || x.permissions.maintain === true || x.permissions.push === true } : {}),
  };
}

/** يدمج قوائم المصادر بدون تكرار (بالمعرّف) */
export function dedupeRepos(lists: GithubRemoteRepo[][]): GithubRemoteRepo[] {
  const seen = new Map<string, GithubRemoteRepo>();
  for (const l of lists) for (const r of l) if (!seen.has(r.id)) seen.set(r.id, r);
  return [...seen.values()];
}

export interface LocalRef {
  key: string;
  /** رابط ويب آمن لـ origin */
  remoteUrl?: string;
}

/**
 * يطابق المستودعات بالمشاريع المحلية المسجّلة: أولاً ربط الهوية المحفوظ (معرّف GitHub → مفتاح المشروع،
 * يبقى صحيحاً لو تغيّر origin أو انتقل المستودع)، ثم origin على github.com بنفس owner/repo (بدون حساسية حروف).
 * كل مستودع ينربط بمشروع واحد بالأكثر والعكس، والمطابَق يظهر مرة وحدة كمشروع محلي.
 */
export function matchRepos(repos: GithubRemoteRepo[], locals: LocalRef[], idMap: Record<string, string> = {}): { byLocal: Map<string, GithubRemoteRepo>; unmatched: GithubRemoteRepo[] } {
  const localKeys = new Set(locals.map((l) => l.key));
  const bySlug = new Map<string, string>();
  for (const l of locals) {
    const s = githubSlug(l.remoteUrl);
    if (s && !bySlug.has(s)) bySlug.set(s, l.key);
  }
  const byLocal = new Map<string, GithubRemoteRepo>();
  const matched = new Set<string>();
  // جولتين: ربط الهوية يغلب origin لو الاثنين يشيرون لمشاريع مختلفة
  for (const r of repos) {
    const k = idMap[r.id];
    if (k && localKeys.has(k) && !byLocal.has(k)) {
      byLocal.set(k, r);
      matched.add(r.id);
    }
  }
  for (const r of repos) {
    if (matched.has(r.id)) continue;
    const k = bySlug.get(r.nameWithOwner.toLowerCase());
    if (k && !byLocal.has(k)) {
      byLocal.set(k, r);
      matched.add(r.id);
    }
  }
  return { byLocal, unmatched: repos.filter((r) => !matched.has(r.id)) };
}

/** بيانات GitHub اللي تنضاف لبطاقة المشروع المحلي المطابق */
export function metaOf(r: GithubRemoteRepo): ProjectGithubMeta {
  return {
    id: r.id,
    owner: r.owner,
    isPrivate: r.isPrivate,
    pushedAt: r.pushedAt,
    ...(r.defaultBranch ? { defaultBranch: r.defaultBranch } : {}),
    ...(r.description ? { description: r.description } : {}),
    ...(r.canPush !== undefined ? { canPush: r.canPush } : {}),
    ...(r.openPrs !== undefined ? { openPrs: r.openPrs } : {}),
    ...(r.openIssues !== undefined ? { openIssues: r.openIssues } : {}),
  };
}

const COUNT_BATCH = 100;

/** استعلام العدّادات: المعرّفات متحقق منها بنمط NODE_ID (ما فيها علامات تنصيص) */
export function countsQuery(ids: string[]): string {
  const list = ids.filter((id) => NODE_ID.test(id)).map((id) => `"${id}"`).join(",");
  return `query{nodes(ids:[${list}]){... on Repository{id pullRequests(states:OPEN){totalCount} issues(states:OPEN){totalCount}}}}`;
}

export function parseCounts(body: string): { id: string; prs: number; issues: number }[] {
  const nodes = parseJson<{ data?: { nodes?: unknown } }>(body).data?.nodes;
  if (!Array.isArray(nodes)) return [];
  const out: { id: string; prs: number; issues: number }[] = [];
  for (const n of nodes as ({ id?: unknown; pullRequests?: { totalCount?: unknown }; issues?: { totalCount?: unknown } } | null)[]) {
    const prs = n?.pullRequests?.totalCount;
    const issues = n?.issues?.totalCount;
    if (typeof n?.id === "string" && typeof prs === "number" && typeof issues === "number") out.push({ id: n.id, prs, issues });
  }
  return out;
}

export const byPushed = (a:{ pushedAt: number }, b: { pushedAt: number }) => b.pushedAt - a.pushedAt;

export interface CatalogDeps {
  status?: () => Promise<GhStatus>;
  /** يُستدعى بعد أي تغيّر (جلب، بدء/نهاية تحديث، إعداد) */
  changed: () => void;
  keyFor: (id: string) => string;
  /** المشاريع المحلية المسجّلة (للمطابقة) */
  locals?: () => LocalRef[];
  /** ربط الهوية: معرّف GitHub → مفتاح المشروع المحلي */
  idMap?: () => Record<string, string>;
  /** مطابقة بـ origin لمستودع ما له ربط هوية بعد (انسخ برا SeeWork): نحفظ الربط وننقل المخازن */
  link?: (id: string, localKey: string, dir: string) => void;
  now?: () => number;
}

export class GithubCatalog {
  private all: GithubRemoteRepo[] = [];
  private owners: string[] = [];
  private fetchedAt = 0;
  private attemptAt = 0;
  private error: string | undefined;
  private signedOut = false;
  private running: Promise<void> | null = null;

  constructor(private readonly deps: CatalogDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** كل المستودعات المجلوبة (بدون تصفية) */
  repos(): GithubRemoteRepo[] {
    return this.all;
  }

  byId(id: string) {
    return this.all.find((r) => r.id === id);
  }

  byName(full: string) {
    const f = full.toLowerCase();
    return this.all.find((r) => r.nameWithOwner.toLowerCase() === f);
  }

  /** معرّف المستودع من القائمة، وإلا من GitHub (مستودع نُسخ قبل أول جلب) */
  async nodeIdOf(full: string): Promise<string | null> {
    const known = this.byName(full)?.id;
    if (known) return known;
    const { owner, name } = assertRepo(full);
    const res = await ghApi(`repos/${owner}/${name}`, { cache: true });
    const id = (parseJson<{ node_id?: unknown }>(res.body)).node_id;
    return typeof id === "string" && NODE_ID.test(id) ? id : null;
  }

  /** يجلب من GitHub لو مرّت 5 دقائق على آخر محاولة (فتح الصفحة و«تحديث» نفس الحد) */
  refresh(force = false): Promise<void> {
    if (this.running) return this.running;
    // force (بعد نسخ أو إضافة): نتجاوز حد الـ 5 دقائق، بحد أدنى 10 ثواني حتى ما نكرّر الطلب؛ كاش ETag يخفف الكلفة
    const gap = force ? FORCE_REFRESH_MIN_MS : REMOTE_REFRESH_MS;
    if (this.attemptAt && this.now() - this.attemptAt < gap) return Promise.resolve();
    this.attemptAt = this.now();
    this.running = this.fetchAll().finally(() => {
      this.running = null;
      this.deps.changed();
    });
    this.deps.changed();
    return this.running;
  }

  private async fetchAll() {
    try {
      const st = await (this.deps.status ?? ghStatus)();
      if (st.state !== "ready") {
        this.all = [];
        this.owners = [];
        this.signedOut = st.state === "logged-out";
        this.error = st.state === "missing" ? undefined : st.error;
        return;
      }
      this.signedOut = false;
      const { excludedOwners } = readGithubSettings();
      const excluded = new Set(excludedOwners.map((o) => o.toLowerCase()));
      const orgs = (st.orgs ?? []).filter((o) => !excluded.has(o.toLowerCase()));
      const sources = ["user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator", ...orgs.map((o) => `orgs/${assertOwner(o)}/repos?per_page=100&sort=pushed&type=all`)];
      const lists: GithubRemoteRepo[][] = [];
      // المستودع المربوط بنسخة محلية مفتاحه مفتاح المشروع المحلي (العقل والمهام نفسها)
      const idMap = this.deps.idMap?.() ?? {};
      const keyFor = (id: string) => idMap[id] ?? this.deps.keyFor(id);
      for (const src of sources) {
        const { items } = await ghApiPaged<RawRepo>(src);
        lists.push(items.map((x) => toRemote(x, keyFor)).filter((r): r is GithubRemoteRepo => !!r));
      }
      this.all = dedupeRepos(lists).sort(byPushed);
      await this.fillCounts();
      this.owners = [...new Set([...(st.login ? [st.login] : []), ...(st.orgs ?? []), ...this.all.map((r) => r.owner)])];
      this.fetchedAt = this.now();
      this.error = undefined;
      log.info("انجلبت مستودعات GitHub", { data: { repos: this.all.length, sources: sources.length } });
    } catch (err) {
      if (!(err instanceof GithubError)) throw err;
      // نخلي آخر قائمة ناجحة ونعرض السبب؛ الخطأ غير حد الطلبات يسمح بإعادة المحاولة فوراً
      this.error = err.message;
      if (!(err instanceof GithubRateLimitError)) this.attemptAt = 0;
      log.warn("تعذّر جلب مستودعات GitHub", { data: { reason: err.message } });
    }
  }

  /** المطابقة مع المحلي (المطابَق ما يظهر في القائمة البعيدة) */
  match(locals: LocalRef[]) {
    return matchRepos(this.all, locals, this.deps.idMap?.() ?? {});
  }

  /** يضيف بيانات GitHub لبطاقات المشاريع المحلية المطابقة */
  decorate(entries: ProjectEntry[]): ProjectEntry[] {
    if (!this.all.length) return entries;
    const idMap = this.deps.idMap?.() ?? {};
    const { byLocal } = matchRepos(this.all, entries, idMap);
    return entries.map((e) => {
      const r = byLocal.get(e.key);
      if (!r) return e;
      if (idMap[r.id] !== e.key) this.deps.link?.(r.id, e.key, e.dir);
      return { ...e, github: metaOf(r) };
    });
  }

  /** عدد PRs والقضايا المفتوحة: GraphQL (nodes) بدفعات 100، طلب واحد لكل دفعة. الفشل ما يمنع القائمة */
  private async fillCounts() {
    const byId = new Map(this.all.map((r) => [r.id, r]));
    const ids = [...byId.keys()];
    for (let i = 0; i < ids.length; i += COUNT_BATCH) {
      const batch = ids.slice(i, i + COUNT_BATCH);
      try {
        const res = await ghApi("graphql", { graphql: countsQuery(batch) });
        for (const c of parseCounts(res.body)) {
          const r = byId.get(c.id);
          if (r) Object.assign(r, { openPrs: c.prs, openIssues: c.issues });
        }
      } catch (err) {
        if (!(err instanceof GithubError)) throw err;
        log.warn("تعذّر حساب PRs والقضايا المفتوحة", { data: { reason: err.message } });
        if (err instanceof GithubRateLimitError) return;
      }
    }
  }

  /** الحالة للواجهة: غير المطابقة بدون المخفية والملّاك المستبعدين، الأحدث push أولاً */
  state(): GithubRemoteState {
    const s = readGithubSettings();
    const hidden = new Set(s.hiddenRepos);
    const excluded = new Set(s.excludedOwners.map((o) => o.toLowerCase()));
    const remote = this.deps.locals ? this.match(this.deps.locals()).unmatched : this.all;
    return {
      repos: remote.filter((r) => !hidden.has(r.id) && !excluded.has(r.owner.toLowerCase())).sort(byPushed),
      owners: this.owners,
      excludedOwners: s.excludedOwners,
      hidden: s.hiddenRepos.map((id) => ({ id, nameWithOwner: this.byId(id)?.nameWithOwner ?? id })),
      cleanupDays: s.cleanupDays,
      fetchedAt: this.fetchedAt,
      refreshing: !!this.running,
      ...(this.error ? { error: this.error } : {}),
      ...(this.signedOut ? { signedOut: true } : {}),
    };
  }

  /** إعداد القائمة؛ تغيير الملّاك يجلب من جديد (المنظمة المضافة تحتاج جلب) */
  settings(patch: { excludedOwners?: unknown; hide?: unknown; unhide?: unknown }) {
    const s = readGithubSettings();
    if (Array.isArray(patch.excludedOwners)) {
      const owners = patch.excludedOwners.filter((o): o is string => typeof o === "string").map((o) => assertOwner(o));
      writeGithubSettings({ excludedOwners: [...new Set(owners)] });
      this.attemptAt = 0;
      void this.refresh();
    }
    if (typeof patch.hide === "string" && NODE_ID.test(patch.hide) && !s.hiddenRepos.includes(patch.hide)) writeGithubSettings({ hiddenRepos: [...readGithubSettings().hiddenRepos, patch.hide] });
    if (typeof patch.unhide === "string") writeGithubSettings({ hiddenRepos: readGithubSettings().hiddenRepos.filter((id) => id !== patch.unhide) });
    this.deps.changed();
  }
}
