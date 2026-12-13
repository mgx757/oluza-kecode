/**
 * Service worker لواجهة Kecode: يكاش واجهة التطبيق (الـ shell) بس.
 *
 * ما يكاش أبداً: /api، /__kecode (رمز الاتصال)، أي WebSocket، أي طلب بـ query، أي أصل ثاني، أي طلب غير GET.
 * بيانات الجلسات والمحادثات تمشي على WebSocket وما تمر بالـ service worker أصلاً، وما تنحفظ هنا.
 *
 * vite.config.ts (pwaPlugin) يحوّل هذا الملف لـ dist/sw.js وقت البناء ويعوّض __SW_VERSION__ و__SW_SHELL__.
 * الدوال المصدّرة صافية عشان تنختبر (test/pwa.test.ts)؛ التسجيل تحت يشتغل داخل الـ service worker بس.
 */

declare const __SW_VERSION__: string;
declare const __SW_SHELL__: string[];

export const CACHE_PREFIX = "kecode-shell-";

/** مسارات ما تنكاش ولا تنخدم من الكاش حتى لو صادف إنها في القائمة */
const NEVER = [/^\/api(\/|$)/, /^\/__kecode(\/|$)/, /^\/ws(\/|$)/];

export type SwRoute = "network" | "navigate" | "shell";

/**
 * وش نسوي بالطلب:
 * - network: ما نلمسه (المتصفح يكمل عادي، وما ينحفظ شي)
 * - navigate: فتح صفحة: من الشبكة، ولو مقطوع index.html من الكاش
 * - shell: ملف من واجهة التطبيق بنفس الإصدار: من الكاش أولاً
 */
export function routeRequest(req: { method: string; url: string; mode?: string }, origin: string, shell: ReadonlySet<string>): SwRoute {
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return "network";
  }
  if (req.method !== "GET") return "network";
  if (url.protocol !== "http:" && url.protocol !== "https:") return "network";
  if (url.origin !== origin) return "network";
  if (NEVER.some((re) => re.test(url.pathname))) return "network";
  if (url.search) return "network";
  if (req.mode === "navigate") return "navigate";
  return shell.has(url.pathname) ? "shell" : "network";
}

export function cacheName(version: string): string {
  return CACHE_PREFIX + version;
}

/** كاشات الإصدارات القديمة اللي تنحذف عند التفعيل */
export function staleCaches(names: readonly string[], version: string): string[] {
  return names.filter((n) => n.startsWith(CACHE_PREFIX) && n !== cacheName(version));
}

// ===== داخل الـ service worker فقط =====
interface SwScope {
  location: { origin: string };
  addEventListener(type: string, fn: (e: any) => void): void; // eslint-disable-line @typescript-eslint/no-explicit-any
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
}

const scope = globalThis as unknown as SwScope & { ServiceWorkerGlobalScope?: unknown };
if (typeof scope.ServiceWorkerGlobalScope !== "undefined" && typeof __SW_VERSION__ === "string") {
  const version = __SW_VERSION__;
  const shell = new Set(__SW_SHELL__);
  const name = cacheName(version);

  scope.addEventListener("install", (e) => {
    // ما فيه skipWaiting تلقائي: الإصدار الجديد ينتظر لين المستخدم يضغط «تحديث» في الشريط
    e.waitUntil(caches.open(name).then((c) => c.addAll([...shell])));
  });

  scope.addEventListener("activate", (e) => {
    e.waitUntil(caches.keys().then((keys) => Promise.all(staleCaches(keys, version).map((k) => caches.delete(k)))).then(() => scope.clients.claim()));
  });

  scope.addEventListener("message", (e) => {
    if (e.data?.type === "SKIP_WAITING") void scope.skipWaiting();
  });

  scope.addEventListener("fetch", (e) => {
    const req = e.request as Request;
    const route = routeRequest(req, scope.location.origin, shell);
    if (route === "network") return;
    if (route === "shell") {
      e.respondWith(caches.open(name).then(async (c) => (await c.match(req)) ?? fetch(req)));
      return;
    }
    // فتح صفحة: الشبكة أولاً (ما نحفظ الرد)، والكاش لما ما فيه اتصال
    e.respondWith(fetch(req).catch(async () => (await (await caches.open(name)).match("/index.html")) ?? Response.error()));
  });
}
