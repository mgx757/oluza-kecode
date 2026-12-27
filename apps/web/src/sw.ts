/**
 * Service worker لواجهة SeeWork: يكاش واجهة التطبيق (الـ shell) بس.
 *
 * ما يكاش أبداً: /api، /__seework (رمز الاتصال)، أي WebSocket، أي طلب بـ query، أي أصل ثاني، أي طلب غير GET.
 * بيانات الجلسات والمحادثات تمشي على WebSocket وما تمر بالـ service worker أصلاً، وما تنحفظ هنا.
 *
 * vite.config.ts (pwaPlugin) يحوّل هذا الملف لـ dist/sw.js وقت البناء ويعوّض __SW_VERSION__ و__SW_SHELL__.
 * الدوال المصدّرة صافية عشان تنختبر (test/pwa.test.ts)؛ التسجيل تحت يشتغل داخل الـ service worker بس.
 */

declare const __SW_VERSION__: string;
declare const __SW_SHELL__: string[];

export const CACHE_PREFIX = "seework-shell-";

/** مسارات ما تنكاش ولا تنخدم من الكاش حتى لو صادف إنها في القائمة */
const NEVER = [/^\/api(\/|$)/, /^\/__seework(\/|$)/, /^\/ws(\/|$)/];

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

/** كاشات الإصدارات القديمة اللي تنحذف عند التفعيل، ومنها كاش الاسم السابق (العنوان كله للتطبيق) */
export function staleCaches(names: readonly string[], version: string): string[] {
  return names.filter((n) => /^[a-z]+-shell-/.test(n) && n !== cacheName(version));
}

/** محتوى إشعار الخادم (PushPayload في shared؛ الملف هذا ينبني لحاله بدون استيراد) */
interface SwPush {
  title: string;
  body: string;
  tag: string;
  sessionId?: string;
  test?: boolean;
  action?: { token: string; approve?: string; reject: string; failed: string };
}

/** خيارات showNotification، أو null لو المحتوى مو مفهوم */
export function pushNotification(data: unknown): { title: string; options: Record<string, unknown> } | null {
  const p = data as SwPush | null;
  if (!p || typeof p.title !== "string" || typeof p.body !== "string" || typeof p.tag !== "string") return null;
  const a = p.action;
  return {
    title: p.title,
    options: {
      body: p.body,
      tag: p.tag,
      renotify: true,
      dir: "auto",
      icon: "/seework-icon-192.png",
      data: { sessionId: p.sessionId, ...(a ? { token: a.token, failed: a.failed, title: p.title } : {}) },
      ...(a ? { actions: [...(a.approve ? [{ action: "approve", title: a.approve }] : []), { action: "reject", title: a.reject }] } : {}),
    },
  };
}

/** رابط فتح الجلسة من الإشعار */
export const sessionUrl = (sessionId: unknown) => (typeof sessionId === "string" ? `/?session=${encodeURIComponent(sessionId)}` : "/");

// ===== داخل الـ service worker فقط =====
interface SwClient {
  visibilityState: string;
  focus(): Promise<unknown>;
  postMessage(message: unknown): void;
}
interface SwScope {
  location: { origin: string };
  addEventListener(type: string, fn: (e: any) => void): void; // eslint-disable-line @typescript-eslint/no-explicit-any
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void>; matchAll(o: { type: "window"; includeUncontrolled: boolean }): Promise<SwClient[]>; openWindow(url: string): Promise<unknown> };
  registration: { showNotification(title: string, options: Record<string, unknown>): Promise<void> };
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

  scope.addEventListener("push", (e) => {
    let data: unknown = null;
    try {
      data = e.data?.json();
    } catch {
      // محتوى غير مفهوم
    }
    // المتصفح يلزمنا نعرض إشعار مع كل رسالة، وإلا يلغي الاشتراك
    const n = pushNotification(data) ?? { title: "SeeWork", options: { tag: "seework" } };
    e.waitUntil(scope.registration.showNotification(n.title, n.options));
  });

  const windows = () => scope.clients.matchAll({ type: "window", includeUncontrolled: true });
  const openSession = async (sessionId: unknown) => {
    const open = await windows();
    const client = open.find((c) => c.visibilityState === "visible") ?? open[0];
    if (!client) return void (await scope.clients.openWindow(sessionUrl(sessionId)));
    client.postMessage({ type: "OPEN_SESSION", sessionId });
    await client.focus();
  };
  const decide = async (d: { token: string; sessionId?: string; failed: string; title: string }, approve: boolean) => {
    const ok = await fetch("/api/push-action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: d.token, approve }), cache: "no-store", credentials: "omit" }).then((r) => r.ok, () => false);
    if (!ok) await scope.registration.showNotification(d.title, { body: d.failed, tag: `seework-${d.sessionId ?? "action"}`, dir: "auto", icon: "/seework-icon-192.png", data: { sessionId: d.sessionId } });
  };

  scope.addEventListener("notificationclick", (e) => {
    e.notification.close();
    const d = e.notification.data ?? {};
    const decision = e.action === "approve" || e.action === "reject";
    e.waitUntil(decision && typeof d.token === "string" ? decide(d, e.action === "approve") : openSession(d.sessionId));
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
