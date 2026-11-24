/** فحص إصدار جديد من GitHub (من المتصفح مباشرة، بدون الخادم). المستودع الرسمي للتطبيق: */
export const UPDATE_REPO = "saleh0x1/oluza-seework";

export type UpdateResult =
  | { kind: "latest"; current: string }
  | { kind: "available"; current: string; latest: string; url: string }
  | { kind: "none"; current: string }
  | { kind: "error"; message: string };

/** "v1.2.3" أو "1.2.3-beta.1" → [1,2,3]؛ null لو مو إصدار مفهوم */
export function parseVersion(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** موجب لو a أحدث من b، سالب لو أقدم، 0 لو متساويين؛ null لو أحدهم مو مفهوم */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

interface GhRelease {
  tag_name?: unknown;
  html_url?: unknown;
}

/** من رد GitHub (release أو أول tag) إلى النتيجة */
export function interpret(current: string, data: GhRelease | null): UpdateResult {
  const tag = data && typeof data.tag_name === "string" ? data.tag_name : typeof (data as { name?: unknown } | null)?.name === "string" ? ((data as { name: string }).name) : null;
  if (!tag) return { kind: "none", current };
  const cmp = compareVersions(tag, current);
  if (cmp === null) return { kind: "error", message: `رقم الإصدار «${tag}» غير مفهوم.` };
  if (cmp <= 0) return { kind: "latest", current };
  const url = typeof data?.html_url === "string" && data.html_url.startsWith("https://github.com/") ? data.html_url : `https://github.com/${UPDATE_REPO}/releases`;
  return { kind: "available", current, latest: tag.replace(/^v/, ""), url };
}

async function getJson(url: string, signal: AbortSignal): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { signal, headers: { Accept: "application/vnd.github+json" } });
  return { status: res.status, body: res.ok ? await res.json() : null };
}

/** آخر إصدار منشور (Release)، وإلا آخر tag */
export async function checkForUpdate(current: string): Promise<UpdateResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  try {
    const rel = await getJson(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, ctl.signal);
    if (rel.status === 200) return interpret(current, rel.body as GhRelease);
    if (rel.status === 404) {
      const tags = await getJson(`https://api.github.com/repos/${UPDATE_REPO}/tags?per_page=1`, ctl.signal);
      if (tags.status === 200 && Array.isArray(tags.body) && tags.body.length) return interpret(current, { ...(tags.body[0] as object), html_url: `https://github.com/${UPDATE_REPO}/releases` } as GhRelease);
      if (tags.status === 200 || tags.status === 404) return { kind: "none", current };
    }
    if (rel.status === 403 || rel.status === 429) return { kind: "error", message: "GitHub رفض الطلب مؤقتاً (حد الطلبات). جرّب بعد شوي." };
    return { kind: "error", message: `رد GitHub بحالة ${rel.status}.` };
  } catch (err) {
    return { kind: "error", message: (err as Error).name === "AbortError" ? "انتهت مهلة الاتصال بـ GitHub." : "تعذّر الاتصال بـ GitHub." };
  } finally {
    clearTimeout(timer);
  }
}
