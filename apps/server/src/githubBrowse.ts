import type { GithubBrowseResult, GithubBrowseWhat } from "@seework/shared";
import { GithubError, assertRepo } from "./github.js";
import { ghApi, ghApiPaged, parseJson } from "./githubApi.js";

/**
 * تصفح مستودع GitHub عن بعد بدون نسخ (قراءة فقط): الفروع، شجرة الملفات (git trees API، مجلد مجلد)،
 * عرض ملف (blobs API، حد 256 كيلوبايت، كشف الملفات الثنائية)، آخر commits، وPRs المفتوحة.
 * كل شي مرتبط بـ sha ثابت (شجرة، blob، commits من commit) ينخزّن بالـ sha؛ الفروع وPRs بكاش ETag.
 */

export const BLOB_MAX_BYTES = 256 * 1024;
const SHA = /^[0-9a-f]{40}$/;
const MAX_TREE_ENTRIES = 5000;

/** كاش LRU بسيط بالحجم */
class Lru<T> {
  private readonly map = new Map<string, T>();
  constructor(private readonly max: number) {}
  get(k: string) {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: T) {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
}

/** نص UTF-8 أو null لو الملف ثنائي (بايت صفر في أول 8000 أو ترميز غير صالح) */
export function decodeText(buf: Buffer): string | null {
  if (buf.subarray(0, 8000).includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

const assertSha = (sha: unknown): string => {
  if (typeof sha !== "string" || !SHA.test(sha)) throw new GithubError("معرّف git غير صالح.");
  return sha;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const firstLine = (s: string) => s.split(/\r?\n/)[0]!.slice(0, 300);

export class RemoteBrowser {
  private readonly bySha = new Lru<GithubBrowseResult>(400);
  /** أحجام الـ blobs من الأشجار المعروضة: نرفض الملف الكبير قبل ما ننزّله */
  private readonly blobSizes = new Lru<number>(20_000);
  private readonly inflight = new Map<string, Promise<GithubBrowseResult>>();

  browse(repoSpec: string, what: GithubBrowseWhat, sha?: unknown): Promise<GithubBrowseResult> {
    const repo = assertRepo(repoSpec);
    const base = `repos/${repo.owner}/${repo.name}`;
    const shaKey = what === "branches" || what === "pulls" ? null : `${repo.full.toLowerCase()}|${what}|${assertSha(sha)}`;
    if (shaKey) {
      const hit = this.bySha.get(shaKey);
      if (hit) return Promise.resolve(hit);
    }
    const key = shaKey ?? `${repo.full.toLowerCase()}|${what}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.load(base, repo.full.toLowerCase(), what, sha as string)
      .then((r) => {
        if (shaKey) this.bySha.set(shaKey, r);
        return r;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async load(base: string, repoKey: string, what: GithubBrowseWhat, sha: string): Promise<GithubBrowseResult> {
    switch (what) {
      case "branches": {
        const { items, truncated } = await ghApiPaged<{ name?: unknown; commit?: { sha?: unknown }; protected?: unknown }>(`${base}/branches?per_page=100`, { maxPages: 5 });
        const branches = items.flatMap((b) => (typeof b.name === "string" && SHA.test(str(b.commit?.sha)) ? [{ name: b.name.slice(0, 255), sha: str(b.commit?.sha), protected: b.protected === true }] : []));
        return { what, branches, truncated };
      }
      case "tree": {
        const res = await ghApi(`${base}/git/trees/${sha}`);
        const raw = parseJson<{ sha?: unknown; tree?: unknown; truncated?: unknown }>(res.body);
        if (!Array.isArray(raw.tree)) throw new GithubError("رد غير متوقع من GitHub.");
        const entries: Extract<GithubBrowseResult, { what: "tree" }>["entries"] = [];
        for (const e of raw.tree as { path?: unknown; type?: unknown; sha?: unknown; size?: unknown }[]) {
          const name = str(e.path);
          const type = e.type === "blob" || e.type === "tree" || e.type === "commit" ? e.type : null;
          if (!name || name.includes("/") || !type || !SHA.test(str(e.sha))) continue;
          const size = typeof e.size === "number" ? e.size : undefined;
          if (type === "blob" && size !== undefined) this.blobSizes.set(`${repoKey}|${str(e.sha)}`, size);
          entries.push({ name, type, sha: str(e.sha), ...(size !== undefined ? { size } : {}) });
          if (entries.length >= MAX_TREE_ENTRIES) break;
        }
        // المجلدات أولاً ثم الأسماء
        entries.sort((a, b) => (a.type === "tree" ? 0 : 1) - (b.type === "tree" ? 0 : 1) || a.name.localeCompare(b.name));
        return { what, sha, entries, truncated: raw.truncated === true || entries.length >= MAX_TREE_ENTRIES };
      }
      case "blob": {
        const size = this.blobSizes.get(`${repoKey}|${sha}`);
        if (size === undefined) throw new GithubError("افتح المجلد اللي فيه الملف أولاً.");
        if (size > BLOB_MAX_BYTES) return { what, sha, size, tooLarge: true };
        const raw = parseJson<{ content?: unknown; encoding?: unknown; size?: unknown }>((await ghApi(`${base}/git/blobs/${sha}`)).body);
        if (typeof raw.content !== "string" || raw.encoding !== "base64") throw new GithubError("رد غير متوقع من GitHub.");
        const buf = Buffer.from(raw.content, "base64");
        if (buf.length > BLOB_MAX_BYTES) return { what, sha, size: buf.length, tooLarge: true };
        const text = decodeText(buf);
        return text === null ? { what, sha, size: buf.length, binary: true } : { what, sha, size: buf.length, text };
      }
      case "commits": {
        const raw = parseJson<unknown>((await ghApi(`${base}/commits?sha=${sha}&per_page=30`)).body);
        if (!Array.isArray(raw)) throw new GithubError("رد غير متوقع من GitHub.");
        const commits = (raw as { sha?: unknown; html_url?: unknown; commit?: { message?: unknown; author?: { name?: unknown; date?: unknown } }; author?: { login?: unknown } | null }[]).flatMap((c) =>
          SHA.test(str(c.sha))
            ? [{ sha: str(c.sha), message: firstLine(str(c.commit?.message)), author: str(c.author?.login) || str(c.commit?.author?.name).slice(0, 100), date: Date.parse(str(c.commit?.author?.date)) || 0, url: str(c.html_url).startsWith("https://github.com/") ? str(c.html_url) : "" }]
            : [],
        );
        return { what, sha, commits };
      }
      case "pulls": {
        const res = await ghApi(`${base}/pulls?state=open&per_page=50&sort=updated&direction=desc`, { cache: true });
        const raw = parseJson<unknown>(res.body);
        if (!Array.isArray(raw)) throw new GithubError("رد غير متوقع من GitHub.");
        const pulls = (raw as { number?: unknown; title?: unknown; html_url?: unknown; draft?: unknown; updated_at?: unknown; user?: { login?: unknown } | null; head?: { ref?: unknown } }[]).flatMap((p) =>
          typeof p.number === "number" && str(p.html_url).startsWith("https://github.com/")
            ? [{ number: p.number, title: str(p.title).slice(0, 300), author: str(p.user?.login), url: str(p.html_url), draft: p.draft === true, updatedAt: Date.parse(str(p.updated_at)) || 0, head: str(p.head?.ref).slice(0, 255) }]
            : [],
        );
        return { what, pulls };
      }
      default:
        throw new GithubError("طلب تصفح غير معروف.");
    }
  }
}
