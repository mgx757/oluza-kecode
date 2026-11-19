import type { GithubRemoteRepo, GithubRemoteState } from "@kecode/shared";
import { GithubError, NODE_ID, assertOwner, assertRepo, ghStatus, readGithubSettings, writeGithubSettings, type GhStatus } from "./github.js";
import { GithubRateLimitError, ghApiPaged } from "./githubApi.js";
import { scope } from "./log.js";

/**
 * القائمة التلقائية لمستودعات GitHub في صفحة المشاريع: لما gh يكون مسجّل دخول، مستودعات المستخدم
 * ومنظماته تظهر بدون استيراد. الجلب من الخادم فقط (gh api)، مرة كل 5 دقائق كحد أقصى، وكل صفحة بكاش ETag.
 */

const log = scope("project");

export const REMOTE_REFRESH_MS = 5 * 60_000;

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
  };
}

/** يدمج قوائم المصادر بدون تكرار (بالمعرّف) */
export function dedupeRepos(lists: GithubRemoteRepo[][]): GithubRemoteRepo[] {
  const seen = new Map<string, GithubRemoteRepo>();
  for (const l of lists) for (const r of l) if (!seen.has(r.id)) seen.set(r.id, r);
  return [...seen.values()];
}

export const byPushed = (a: { pushedAt: number }, b: { pushedAt: number }) => b.pushedAt - a.pushedAt;

export interface CatalogDeps {
  status?: () => Promise<GhStatus>;
  /** يُستدعى بعد أي تغيّر (جلب، بدء/نهاية تحديث، إعداد) */
  changed: () => void;
  keyFor: (id: string) => string;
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

  /** يجلب من GitHub لو مرّت 5 دقائق على آخر محاولة (فتح الصفحة و«تحديث» نفس الحد) */
  refresh(): Promise<void> {
    if (this.running) return this.running;
    if (this.attemptAt && this.now() - this.attemptAt < REMOTE_REFRESH_MS) return Promise.resolve();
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
      for (const src of sources) {
        const { items } = await ghApiPaged<RawRepo>(src);
        lists.push(items.map((x) => toRemote(x, this.deps.keyFor)).filter((r): r is GithubRemoteRepo => !!r));
      }
      this.all = dedupeRepos(lists).sort(byPushed);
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

  /** الحالة للواجهة: المستودعات بدون المخفية والملّاك المستبعدين، الأحدث push أولاً */
  state(): GithubRemoteState {
    const s = readGithubSettings();
    const hidden = new Set(s.hiddenRepos);
    const excluded = new Set(s.excludedOwners.map((o) => o.toLowerCase()));
    return {
      repos: this.all.filter((r) => !hidden.has(r.id) && !excluded.has(r.owner.toLowerCase())).sort(byPushed),
      owners: this.owners,
      excludedOwners: s.excludedOwners,
      hidden: s.hiddenRepos.map((id) => ({ id, nameWithOwner: this.byId(id)?.nameWithOwner ?? id })),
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
