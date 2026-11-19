import { GithubError, ghRun, scrub } from "./github.js";

/**
 * GitHub REST/GraphQL عبر «gh api» فقط: gh يدير التوكن، والخادم ما يقرأه ولا يرسله للواجهة.
 *  - وسائط مصفوفة بدون shell، والمسار (endpoint) يُبنى داخلياً من أجزاء متحقق منها.
 *  - «-i» عشان نقرأ الحالة وETag وLink وحدود الطلبات من الرؤوس.
 *  - كاش ETag: الطلب المشروط (If-None-Match) لو رجع 304 ما ينحسب من حد الطلبات ونستخدم الجسم المخزّن.
 */

export const GH_API_TIMEOUT_MS = 20_000;
/** أقصى صفحات لقائمة واحدة (100 لكل صفحة) */
export const MAX_PAGES = 20;

export class GithubRateLimitError extends GithubError {
  constructor(readonly resetAt: number | null) {
    super(rateLimitMessage(resetAt));
  }
}

export function rateLimitMessage(resetAt: number | null, now = Date.now()): string {
  if (!resetAt) return "تجاوزت حد طلبات GitHub. حاول بعد شوي.";
  const mins = Math.max(1, Math.ceil((resetAt - now) / 60_000));
  return `تجاوزت حد طلبات GitHub؛ يتجدد بعد ${mins === 1 ? "دقيقة" : mins === 2 ? "دقيقتين" : `${mins} دقيقة`}.`;
}

export interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** يقسم مخرجات «gh api -i»: سطر الحالة، الرؤوس (بحروف صغيرة)، سطر فاضي، الجسم */
export function parseIncludeOutput(out: string): ApiResponse | null {
  const m = /^HTTP\/[\d.]+\s+(\d{3})[^\n]*\n/.exec(out);
  if (!m) return null;
  const rest = out.slice(m[0].length);
  const sep = /\r?\n\r?\n/.exec(rest);
  const head = sep ? rest.slice(0, sep.index) : rest;
  const body = sep ? rest.slice(sep.index + sep[0].length) : "";
  const headers: Record<string, string> = {};
  for (const line of head.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { status: Number(m[1]), headers, body };
}

/** رابط الصفحة التالية من رأس Link (مسار نسبي لـ api.github.com) أو null */
export function nextPage(link: string | undefined): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (!m) continue;
    try {
      const u = new URL(m[1]);
      if (u.origin !== "https://api.github.com") return null;
      return `${u.pathname.replace(/^\//, "")}${u.search}`;
    } catch {
      return null;
    }
  }
  return null;
}

const isRateLimited = (r: ApiResponse) => (r.status === 403 || r.status === 429) && (r.headers["x-ratelimit-remaining"] === "0" || /rate limit/i.test(r.body) || "retry-after" in r.headers);

function resetOf(r: ApiResponse): number | null {
  const reset = Number(r.headers["x-ratelimit-reset"]);
  if (Number.isFinite(reset) && reset > 0) return reset * 1000;
  const after = Number(r.headers["retry-after"]);
  return Number.isFinite(after) && after > 0 ? Date.now() + after * 1000 : null;
}

/** endpoint مقبول: مسار API نسبي بحروف آمنة فقط (يُبنى داخلياً، والتحقق حماية إضافية) */
const ENDPOINT = /^(?:graphql|[A-Za-z0-9._~\-/]+(?:\?[A-Za-z0-9._~\-=&,%:]*)?)$/;

interface CacheEntry {
  etag: string;
  body: string;
  headers: Record<string, string>;
}

/** كاش ETag لكل endpoint (محدود الحجم، الأقدم يطلع أول) */
export class EtagCache {
  private readonly map = new Map<string, CacheEntry>();
  constructor(private readonly max = 500) {}
  get(k: string) {
    const v = this.map.get(k);
    if (v) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: CacheEntry) {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
  clear() {
    this.map.clear();
  }
}

export const etags = new EtagCache();

/** بعد رد «تجاوزت الحد» ما نرسل طلبات لين وقت التجدد (كل طلب زيادة يمدّد الحظر الثانوي) */
let blockedUntil = 0;
/** للاختبارات فقط */
export function resetRateLimitForTests() {
  blockedUntil = 0;
}

export interface ApiOpts {
  timeoutMs?: number;
  /** GraphQL: الاستعلام يمرّ كوسيط -f query=... */
  graphql?: string;
  /** يستخدم كاش ETag (GET فقط) */
  cache?: boolean;
  accept?: string;
}

/** طلب واحد عبر gh؛ يرمي GithubError بسبب عربي (وGithubRateLimitError لحد الطلبات) */
export async function ghApi(endpoint: string, opts: ApiOpts = {}): Promise<ApiResponse & { notModified?: boolean }> {
  if (!ENDPOINT.test(endpoint) || endpoint.startsWith("-") || endpoint.includes("..")) throw new GithubError("طلب GitHub غير صالح.");
  if (Date.now() < blockedUntil) throw new GithubRateLimitError(blockedUntil);
  const args = ["api", "-i", endpoint];
  if (opts.accept) args.push("-H", `Accept: ${opts.accept}`);
  const cached = opts.cache && !opts.graphql ? etags.get(endpoint) : undefined;
  if (cached) args.push("-H", `If-None-Match: ${cached.etag}`);
  if (opts.graphql) args.push("-f", `query=${opts.graphql}`);
  const r = await ghRun(args, opts.timeoutMs ?? GH_API_TIMEOUT_MS);
  if (r.missing) throw new GithubError("gh غير مثبّت.");
  if (r.code === null) throw new GithubError("انتهت مهلة الاتصال بـ GitHub.");
  const res = parseIncludeOutput(r.stdout.replace(/^﻿/, ""));
  if (!res) {
    const line = r.stderr.trim().split(/\r?\n/)[0] || "تعذّر الاتصال بـ GitHub.";
    if (/rate limit/i.test(line)) throw new GithubRateLimitError(null);
    throw new GithubError(scrub(line));
  }
  if (res.status === 304 && cached) return { status: 200, headers: { ...cached.headers, ...pick(res.headers) }, body: cached.body, notModified: true };
  if (isRateLimited(res)) {
    const reset = resetOf(res);
    // بدون وقت تجدد معروف نوقف دقيقة (الحد الثانوي)
    blockedUntil = Math.min(reset ?? Date.now() + 60_000, Date.now() + 60 * 60_000);
    throw new GithubRateLimitError(reset);
  }
  if (res.status === 401) throw new GithubError("جلسة gh انتهت؛ سجّل دخول من جديد (gh auth login).");
  if (res.status === 404) throw new GithubError("المستودع أو المسار غير موجود (أو ما عندك صلاحية).");
  if (res.status >= 400) throw new GithubError(scrub(messageOf(res.body) ?? `GitHub رد بخطأ ${res.status}.`));
  if (opts.cache && !opts.graphql && res.headers.etag) etags.set(endpoint, { etag: res.headers.etag, body: res.body, headers: pick(res.headers) });
  return res;
}

/** الرؤوس اللي نحتاجها فقط (ما نخزّن أي شي ثاني) */
function pick(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["link", "etag", "x-ratelimit-remaining", "x-ratelimit-reset"]) if (h[k]) out[k] = h[k];
  return out;
}

function messageOf(body: string): string | null {
  try {
    const m = (JSON.parse(body) as { message?: unknown }).message;
    return typeof m === "string" ? m.slice(0, 200) : null;
  } catch {
    return null;
  }
}

export function parseJson<T>(body: string): T {
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new GithubError("رد غير متوقع من GitHub.");
  }
}

/** كل صفحات قائمة (رأس Link)، كل صفحة بكاش ETag خاص؛ truncated = وقفنا عند الحد */
export async function ghApiPaged<T>(first: string, opts: { maxPages?: number; timeoutMs?: number } = {}): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let next: string | null = first;
  let pages = 0;
  const max = opts.maxPages ?? MAX_PAGES;
  while (next) {
    if (pages >= max) return { items, truncated: true };
    const res = await ghApi(next, { cache: true, timeoutMs: opts.timeoutMs });
    const page = parseJson<unknown>(res.body);
    if (!Array.isArray(page)) throw new GithubError("رد غير متوقع من GitHub.");
    items.push(...(page as T[]));
    pages++;
    next = nextPage(res.headers.link);
  }
  return { items, truncated: false };
}
