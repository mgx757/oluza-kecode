import { createCipheriv, createECDH, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";

/**
 * Web Push بدون مكتبة: تشفير الرسالة لمتصفح الجهاز (RFC 8291 وaes128gcm من RFC 8188) وتوقيع الخادم (VAPID، RFC 8292).
 * خدمة الإشعارات (Google أو Apple أو Mozilla أو Microsoft) توصّل بيانات مشفّرة ما تقدر تقراها؛ المفتاح عند متصفح الجهاز بس.
 */

export interface PushSubscriptionData {
  endpoint: string;
  /** مفتاح المتصفح العام (P-256، 65 بايت) */
  p256dh: string;
  /** سر المصادقة (16 بايت) */
  auth: string;
}

export interface VapidKeys {
  publicKey: string;
  /** PKCS8 PEM */
  privateKey: string;
}

/** خدمات الإشعارات المعروفة بس: العنوان يجي من الجهاز، وما نخلي الخادم يتصل بأي عنوان ثاني (SSRF) */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];

const b64 = (b: Buffer) => b.toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url");

/** اشتراك صالح من بيانات غير موثوقة، أو null */
export function parseSubscription(x: unknown): PushSubscriptionData | null {
  const s = x as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s !== "object" || typeof s.endpoint !== "string" || s.endpoint.length > 1000) return null;
  const { p256dh, auth } = s.keys ?? {};
  if (typeof p256dh !== "string" || typeof auth !== "string" || !/^[\w-]{80,100}={0,2}$/.test(p256dh) || !/^[\w-]{16,40}={0,2}$/.test(auth)) return null;
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password || !PUSH_HOSTS.some((re) => re.test(url.hostname))) return null;
  const key = unb64(p256dh);
  if (key.length !== 65 || key[0] !== 4 || unb64(auth).length !== 16) return null;
  return { endpoint: url.href, p256dh: b64(key), auth: b64(unb64(auth)) };
}

const hmac = (key: Buffer, ...data: Buffer[]) => {
  const h = createHmac("sha256", key);
  for (const d of data) h.update(d);
  return h.digest();
};
/** HKDF بخرج 32 بايت أو أقل (بلوك واحد) */
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, length: number) => hmac(hmac(salt, ikm), info, Buffer.from([1])).subarray(0, length);

/** جسم الطلب المشفّر. fixed للاختبار بمثال RFC 8291 بس */
export function encryptPush(sub: Pick<PushSubscriptionData, "p256dh" | "auth">, plaintext: Buffer, fixed?: { privateKey: Buffer; salt: Buffer }): Buffer {
  const ecdh = createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fixed.privateKey);
  else ecdh.generateKeys();
  const mine = ecdh.getPublicKey();
  const theirs = unb64(sub.p256dh);
  const salt = fixed?.salt ?? randomBytes(16);
  const ikm = hkdf(unb64(sub.auth), ecdh.computeSecret(theirs), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, mine]), 32);
  const key = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(plaintext), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(5);
  head.writeUInt32BE(4096, 0);
  head[4] = mine.length;
  return Buffer.concat([salt, head, mine, body]);
}

export function createVapidKeys(): VapidKeys {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  return {
    publicKey: b64(Buffer.concat([Buffer.from([4]), unb64(jwk.x!), unb64(jwk.y!)])),
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/** المفتاحان لبعض (ملف تالف أو معدّل ينرفض) */
export function validVapid(k: unknown): k is VapidKeys {
  const v = k as VapidKeys | null;
  if (!v || typeof v.publicKey !== "string" || typeof v.privateKey !== "string") return false;
  try {
    const jwk = createPublicKey(createPrivateKey(v.privateKey)).export({ format: "jwk" });
    return b64(Buffer.concat([Buffer.from([4]), unb64(jwk.x!), unb64(jwk.y!)])) === v.publicKey;
  } catch {
    return false;
  }
}

/**
 * خدمات الإشعارات تطلب وسيلة تواصل في التوقيع. ما نرسل بريد المستخدم ولا اسم جهازه: عنوان عام،
 * واللي يبي يحط بريده يستخدم SEEWORK_PUSH_CONTACT (mailto: أو https:).
 */
const contact = () => {
  const own = process.env.SEEWORK_PUSH_CONTACT ?? "";
  return /^(mailto:\S+@\S+|https:\/\/\S+)$/.test(own) ? own : "mailto:seework@example.com";
};

export function vapidHeader(endpoint: string, keys: VapidKeys, now = Date.now()): string {
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact() })}`;
  const sig = sign("sha256", Buffer.from(unsigned), { key: keys.privateKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64(sig)}, k=${keys.publicKey}`;
}

/** gone = الاشتراك انتهى من جهة المتصفح وينحذف */
export type PushResult = { ok: true } | { ok: false; gone: boolean; status?: number };

export type PushSender = (sub: PushSubscriptionData, payload: object, keys: VapidKeys, opts: { ttlSec: number; urgent: boolean }) => Promise<PushResult>;

export const sendPush: PushSender = async (sub, payload, keys, opts) => {
  try {
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: { Authorization: vapidHeader(sub.endpoint, keys), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(opts.ttlSec), Urgency: opts.urgent ? "high" : "normal" },
      body: new Uint8Array(encryptPush(sub, Buffer.from(JSON.stringify(payload)))),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    await res.body?.cancel();
    return res.ok ? { ok: true } : { ok: false, gone: res.status === 404 || res.status === 410, status: res.status };
  } catch {
    return { ok: false, gone: false };
  }
};
