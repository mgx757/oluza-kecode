import { createPublicKey, randomBytes, verify, type KeyObject } from "node:crypto";
import { authMessage, fromBase64Url, type RemoteLimits } from "@seework/shared";

interface Pending {
  ip: string;
  expiresAt: number;
}

/**
 * challenges لمرة وحدة: لكل عنوان حد (أقدم واحد له ينشال لو وصل حدّه)، وحد عام (لو امتلى، طلب جديد ينرفض).
 * الاستهلاك يحذف الـ challenge مع أي محاولة، ناجحة أو فاشلة: ما فيه إعادة استخدام.
 */
export class ChallengeStore {
  private pending = new Map<string, Pending>();

  constructor(private readonly limits: Pick<RemoteLimits, "challengesPerIp" | "challengesTotal" | "challengeTtlMs">, private readonly now: () => number = Date.now) {}

  /** challenge جديد لهذا العنوان، أو null لو الحد العام ممتلي */
  issue(ip: string): string | null {
    this.prune();
    const mine = [...this.pending.entries()].filter(([, p]) => p.ip === ip);
    if (mine.length >= this.limits.challengesPerIp) {
      // أقدم challenge لهذا العنوان يروح (Map بترتيب الإضافة)، فعنوان واحد ما يعبّي الحد على الباقين
      for (const [c] of mine.slice(0, mine.length - this.limits.challengesPerIp + 1)) this.pending.delete(c);
    }
    if (this.pending.size >= this.limits.challengesTotal) return null;
    const challenge = randomBytes(32).toString("base64url");
    this.pending.set(challenge, { ip, expiresAt: this.now() + this.limits.challengeTtlMs });
    return challenge;
  }

  /** يستهلك الـ challenge (يحذفه دائماً)؛ true لو كان موجود وصالح */
  consume(challenge: string): boolean {
    const p = this.pending.get(challenge);
    if (!p) return false;
    this.pending.delete(challenge);
    return p.expiresAt > this.now();
  }

  get size() {
    this.prune();
    return this.pending.size;
  }

  countFor(ip: string) {
    this.prune();
    return [...this.pending.values()].filter((p) => p.ip === ip).length;
  }

  clear() {
    this.pending.clear();
  }

  private prune() {
    const t = this.now();
    for (const [c, p] of this.pending) if (p.expiresAt <= t) this.pending.delete(c);
  }
}

/** مفتاح P-256 عام من SPKI (base64url)؛ null لو مو مفتاح EC P-256 صالح */
export function parseDeviceKey(spki: string): KeyObject | null {
  const der = fromBase64Url(spki);
  if (!der || der.length < 60 || der.length > 200) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(der), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    return key;
  } catch {
    return null;
  }
}

/** يتحقق من توقيع ECDSA P-256/SHA-256 بصيغة WebCrypto (r‖s، 64 بايت) على نص المصادقة */
export function verifyDeviceSignature(spki: string, challenge: string, host: string, deviceId: string, signature: string): boolean {
  const key = parseDeviceKey(spki);
  const sig = fromBase64Url(signature);
  if (!key || !sig || sig.length !== 64) return false;
  try {
    return verify("sha256", Buffer.from(authMessage(challenge, host, deviceId), "utf8"), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig));
  } catch {
    return false;
  }
}

/** يفك البروتوكول الفرعي seework.dev.<deviceId>.<challenge>.<signature> */
export function parseDeviceProof(value: string, prefix: string): { deviceId: string; challenge: string; signature: string } | null {
  if (!value.startsWith(prefix)) return null;
  const parts = value.slice(prefix.length).split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]{1,200}$/.test(p))) return null;
  const [deviceId, challenge, signature] = parts as [string, string, string];
  return { deviceId, challenge, signature };
}
