import { useSyncExternalStore } from "react";
import { fromBase64Url, type ServerEvent } from "@seework/shared";
import { isIosBrowserTab } from "./deviceAuth";

/** إشعارات الجوال من جهة المتصفح: الاشتراك عند المتصفح، والخادم يحفظ نسخته لهذا الجهاز بس */

export type PushInfo = Extract<ServerEvent, { type: "push-info" }>;

/** آخر رد من الخادم عن هذا الجهاز */
class PushStore {
  info: PushInfo | null = null;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.info;
  /** true = الحدث له */
  handle(event: ServerEvent): boolean {
    if (event.type !== "push-info") return false;
    this.info = event;
    for (const fn of this.listeners) fn();
    return true;
  }
}
export const pushStore = new PushStore();
export const usePushInfo = () => useSyncExternalStore(pushStore.subscribe, pushStore.get, pushStore.get);

/** ios-install = الإشعارات في iPhone تشتغل من التطبيق المضاف للشاشة الرئيسية بس */
export type PushSupport = "ok" | "ios-install" | "unsupported";

export function pushSupport(): PushSupport {
  if (isIosBrowserTab()) return "ios-install";
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window ? "ok" : "unsupported";
}

const sameKey = (a: ArrayBuffer | null, b: Uint8Array) => {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
};

const registration = async () => (await navigator.serviceWorker.getRegistration("/")) ?? null;

/** اشتراك المتصفح الحالي على مفتاح هذا الخادم، أو null */
export async function currentSubscription(publicKey: string): Promise<PushSubscriptionJSON | null> {
  const key = fromBase64Url(publicKey);
  const sub = await (await registration())?.pushManager.getSubscription();
  return sub && key && sameKey(sub.options.applicationServerKey, key) ? sub.toJSON() : null;
}

export type SubscribeResult = { ok: true; subscription: PushSubscriptionJSON } | { ok: false; reason: "denied" | "no-worker" | "failed" };

/** يطلب الإذن ويشترك. ينادى من ضغطة المستخدم مباشرة (المتصفح يرفض الطلب بدونها) */
export async function subscribePush(publicKey: string): Promise<SubscribeResult> {
  try {
    if ((await Notification.requestPermission()) !== "granted") return { ok: false, reason: "denied" };
    const reg = await registration();
    if (!reg?.active) return { ok: false, reason: "no-worker" };
    const existing = await currentSubscription(publicKey);
    if (existing) return { ok: true, subscription: existing };
    // اشتراك قديم على مفتاح ثاني يمنع الجديد
    await (await reg.pushManager.getSubscription())?.unsubscribe();
    const key = fromBase64Url(publicKey);
    if (!key) return { ok: false, reason: "failed" };
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: new Uint8Array(key) });
    return { ok: true, subscription: sub.toJSON() };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

export async function unsubscribePush(): Promise<void> {
  try {
    await (await (await registration())?.pushManager.getSubscription())?.unsubscribe();
  } catch {
    // الخادم يحذف نسخته على كل حال، فما عاد يرسل
  }
}

/** ضغطة على إشعار: التطبيق المفتوح يستقبل رسالة من الـ service worker */
export function onPushOpen(fn: (sessionId: string) => void): () => void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return () => {};
  const handler = (e: MessageEvent) => {
    const d = e.data as { type?: unknown; sessionId?: unknown } | null;
    if (d?.type === "OPEN_SESSION" && typeof d.sessionId === "string") fn(d.sessionId);
  };
  navigator.serviceWorker.addEventListener("message", handler);
  return () => navigator.serviceWorker.removeEventListener("message", handler);
}

/** ?session= من إشعار فتح التطبيق وهو مقفول: نقراه مرة وننظف الرابط */
export function takeSessionParam(): string | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  const id = url.searchParams.get("session");
  if (id === null) return null;
  url.searchParams.delete("session");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  return /^[\w-]{1,100}$/.test(id) ? id : null;
}
