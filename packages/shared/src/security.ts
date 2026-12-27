/** أقصى عدد رسائل client-log في الدقيقة؛ الواجهة تلتزم به قبل الإرسال والخادم يفرضه لكل اتصال */
export const CLIENT_LOG_LIMIT_PER_MIN = 20;

/** يبني محدّد معدّل بنافذة منزلقة: allow() ترجع false إذا تجاوز العدد المسموح داخل النافذة */
export function createRateLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  let hits: number[] = [];
  return {
    allow(): boolean {
      const t = now();
      hits = hits.filter((h) => t - h < windowMs);
      if (hits.length >= max) return false;
      hits.push(t);
      return true;
    },
  };
}

/** الأصول المسموح لها تضمين الواجهة في iframe واستقبال رسائل الانتباه (SeeWork Shell على Tauri/ويندوز) */
export const ALLOWED_PARENT_ORIGINS = ["http://tauri.localhost", "https://tauri.localhost"] as const;

/** أصل أب إضافي للتطوير (SEEWORK_EXTRA_PARENT_ORIGIN): فقط http://127.0.0.1:<منفذ> أو http://localhost:<منفذ> بالضبط؛ أي قيمة ثانية تُتجاهل */
export function parseExtraParentOrigin(value: string | undefined | null): string | null {
  const v = value?.trim();
  if (!v) return null;
  const m = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d{1,5})$/.exec(v);
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 65535) return null;
  return v;
}

/** الأصول المسموحة مع الأصل الإضافي (إن وُجد وصحّ) */
export function allowedParentOrigins(extra?: string | null): string[] {
  const e = parseExtraParentOrigin(extra);
  return e && !(ALLOWED_PARENT_ORIGINS as readonly string[]).includes(e) ? [...ALLOWED_PARENT_ORIGINS, e] : [...ALLOWED_PARENT_ORIGINS];
}

/** ترويسة CSP ضد التضمين من مواقع أخرى (clickjacking): نفس الأصل + الأصول المسموحة فقط */
export const frameAncestorsCsp = (extra?: string | null): string => `frame-ancestors 'self' ${allowedParentOrigins(extra).join(" ")}`;
export const FRAME_ANCESTORS_CSP = frameAncestorsCsp();

/** ترويسات الأمان اللي يقدّمها Vite (dev وpreview) */
export const securityHeaders = (extra?: string | null): Record<string, string> => ({ "Content-Security-Policy": frameAncestorsCsp(extra) });
export const SECURITY_HEADERS: Record<string, string> = securityHeaders();
