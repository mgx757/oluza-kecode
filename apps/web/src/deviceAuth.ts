import { composerText as tx2 } from "./composerLocale";
import { authMessage, LEGACY_NAME, pairingCode, REMOTE_API, REMOTE_WS_PATH, toBase64Url, WS_DEVICE_PREFIX, WS_PROTOCOL, WS_RESUME_PROTOCOL } from "@seework/shared";

/**
 * هوية الجهاز البعيد (الجوال): مفتاح ECDSA P-256 غير قابل للاستخراج، محفوظ في IndexedDB كـ CryptoKey.
 * ما فيه أي رمز أو token محفوظ: كل اتصال يوقّع challenge جديد من الخادم.
 */

/** الواجهة مفتوحة من المستمع البعيد (https وبدون رمز محقون من Electron) */
export function isRemoteMode(win: { location: { protocol: string }; seework?: { token?: string } } | undefined = typeof window === "undefined" ? undefined : (window as never)): boolean {
  // بدون window (عرض على الخادم في الاختبارات) = محلي
  return !!win && win.location.protocol === "https:" && !win.seework?.token;
}

export const remoteWsUrl = () => `wss://${location.host}${REMOTE_WS_PATH}`;

/** Host اللي يوقّع عليه الجهاز (مثل ما يشوفه الخادم: الاسم والمنفذ) */
const signedHost = () => `${location.hostname.toLowerCase()}:${location.port || "443"}`;

interface DeviceRecord {
  keyPair: CryptoKeyPair;
  spki: string;
  /** يتعبّى بعد موافقة الكمبيوتر */
  deviceId?: string;
  createdAt: number;
}

const DB = "seework-device";
const STORE = "device";
const KEY = "current";

function openDb(name = DB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, name = DB): Promise<T> {
  const db = await openDb(name);
  try {
    return await new Promise<T>((resolve, reject) => {
      const r = fn(db.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}

const readDevice = (name?: string) => tx<DeviceRecord | undefined>("readonly", (s) => s.get(KEY) as IDBRequest<DeviceRecord | undefined>, name);
const LEGACY_DB = `${LEGACY_NAME}-device`;
/** المفتاح المحفوظ؛ وجهاز اقترن قبل تغيير الاسم ينتقل مفتاحه مرة، فما يحتاج إقران جديد */
export async function loadDevice(): Promise<DeviceRecord | undefined> {
  const now = await readDevice();
  if (now) return now;
  const old = await readDevice(LEGACY_DB);
  if (old) {
    await saveDevice(old);
    await tx("readwrite", (s) => s.delete(KEY), LEGACY_DB);
  }
  return old;
}
const saveDevice = (r: DeviceRecord) => tx("readwrite", (s) => s.put(r, KEY));
/** السحب أو إعادة الإقران: المفتاح يروح من الجهاز */
export async function forgetDevice() {
  await tx("readwrite", (s) => s.delete(KEY), LEGACY_DB);
  return tx("readwrite", (s) => s.delete(KEY));
}

/** هل هذا الجهاز مقترن (عنده مفتاح ومعرّف)؟ */
export async function pairedDeviceId(): Promise<string | null> {
  try {
    return (await loadDevice())?.deviceId ?? null;
  } catch {
    return null;
  }
}

/** نوع الجهاز والمتصفح للكمبيوتر (بدون أي معرّف ثابت) */
export function deviceKind(ua = navigator.userAgent): string {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : tx2("جهاز", "Device");
  const browser = /EdgA?\//.test(ua) ? "Edge" : /SamsungBrowser\//.test(ua) ? "Samsung Internet" : /Firefox\/|FxiOS\//.test(ua) ? "Firefox" : /CriOS\/|Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : tx2("متصفح", "Browser");
  return `${os} · ${browser}`;
}

export type PairResult = { ok: true; requestId: string; code: string } | { ok: false; reason: "expired" | "denied" | "locked" | "race" | "bad-key" | "failed" };

/** يبدأ الإقران: مفتاح جديد، ويرسل السر والمفتاح العام. الرمز المعروض محسوب هنا من مفتاحنا، مو من رد الخادم */
export async function startPairing(secret: string): Promise<PairResult> {
  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", keyPair.publicKey)));
  await saveDevice({ keyPair, spki, createdAt: Date.now() });
  const res = await fetch(REMOTE_API.pair, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret, spki, kind: deviceKind() }), cache: "no-store", credentials: "omit" });
  if (!res.ok) {
    const reason = ({ 410: "expired", 403: "denied", 429: "locked", 409: "race", 400: "bad-key" } as const)[res.status as 410] ?? "failed";
    return { ok: false, reason };
  }
  const { requestId } = (await res.json()) as { requestId: string };
  return { ok: true, requestId, code: await pairingCode(secret, spki) };
}

export type PollStatus = "pending" | "approved" | "rejected" | "cancelled" | "expired" | "race" | "unknown";

/** حالة الطلب؛ approved يحفظ معرّف الجهاز */
export async function pollPairing(requestId: string): Promise<PollStatus> {
  const res = await fetch(`${REMOTE_API.pair}/${encodeURIComponent(requestId)}`, { cache: "no-store", credentials: "omit" });
  if (!res.ok) return "unknown";
  const r = (await res.json()) as { status: PollStatus; deviceId?: string };
  if (r.status === "approved" && r.deviceId) {
    const current = await loadDevice();
    if (!current) return "unknown";
    await saveDevice({ ...current, deviceId: r.deviceId });
  }
  return r.status;
}

/** البروتوكولات الفرعية لاتصال جديد: challenge جديد من الخادم موقّع بمفتاح الجهاز */
export async function deviceProtocols(): Promise<string[]> {
  const device = await loadDevice();
  if (!device?.deviceId) throw new Error(tx2("هذا الجهاز غير مربوط.", "This device isn't linked."));
  const res = await fetch(REMOTE_API.challenge, { cache: "no-store", credentials: "omit" });
  if (!res.ok) throw new Error(tx2(`تعذّر بدء الاتصال (${res.status})`, `Couldn't start the connection (${res.status})`));
  const { challenge } = (await res.json()) as { challenge: string };
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, device.keyPair.privateKey, new TextEncoder().encode(authMessage(challenge, signedHost(), device.deviceId))));
  return [WS_PROTOCOL, `${WS_DEVICE_PREFIX}${device.deviceId}.${challenge}.${toBase64Url(sig)}`, WS_RESUME_PROTOCOL];
}

/** iOS: التطبيق المثبّت على الشاشة الرئيسية له تخزين منفصل عن Safari */
export const isIosBrowserTab = () => /iPhone|iPad/.test(navigator.userAgent) && !(navigator as { standalone?: boolean }).standalone && !matchMedia("(display-mode: standalone)").matches;
