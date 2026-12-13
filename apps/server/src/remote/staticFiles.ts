import { realpathSync, statSync } from "node:fs";
import path from "node:path";

/** المسارات اللي تقدّم index.html (صفحات الواجهة)؛ أي مسار ثاني بدون ملف = 404 */
export const APP_PAGES = new Set(["/", "/pair"]);

export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

export type StaticResult = { status: 200; file: string; mime: string } | { status: 400 | 404 };

/**
 * يحوّل مسار URL لملف داخل webRoot، أو يرفض:
 * فك الترميز (فشل = 400)، ثم أي \ أو NUL أو : = 400 (شرطات ويندوز وأقراص وADS)، وأي جزء يبدأ بنقطة = 404
 * (.. والملفات المخفية)، وsource maps = 404، ثم الحصر داخل webRoot قبل وبعد realpath (روابط رمزية)، وملف عادي بس (لا مجلدات).
 */
export function resolveStatic(webRoot: string, rawPath: string): StaticResult {
  const q = rawPath.indexOf("?");
  const encoded = q >= 0 ? rawPath.slice(0, q) : rawPath;
  let p: string;
  try {
    p = decodeURIComponent(encoded);
  } catch {
    return { status: 400 };
  }
  if (!p.startsWith("/") || /[\\\0:]/.test(p) || /%/.test(p)) return { status: 400 };
  if (APP_PAGES.has(p)) p = "/index.html";
  const parts = p.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((s) => s.startsWith("."))) return { status: 404 };
  if (p.endsWith(".map")) return { status: 404 };
  const mime = MIME[path.extname(p).toLowerCase()];
  if (!mime) return { status: 404 };
  const root = path.resolve(webRoot);
  const file = path.resolve(root, ...parts);
  if (!file.startsWith(root + path.sep)) return { status: 404 };
  try {
    const realRoot = realpathSync(root);
    const real = realpathSync(file);
    if (!real.startsWith(realRoot + path.sep)) return { status: 404 };
    if (!statSync(real).isFile()) return { status: 404 };
    return { status: 200, file: real, mime };
  } catch {
    return { status: 404 };
  }
}
