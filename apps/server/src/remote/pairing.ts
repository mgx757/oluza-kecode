import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { pairingCode, type PairingInfo, type RemoteLimits } from "@kecode/shared";
import { getLogger, scope } from "../log.js";
import { parseDeviceKey } from "./challenges.js";

const log = scope("remote");

type RequestStatus = "pending" | "approved" | "rejected" | "cancelled" | "expired" | "race";

interface PairRequest {
  id: string;
  spki: string;
  kind: string;
  name: string;
  address: string;
  code: string;
  at: number;
  status: RequestStatus;
  deviceId?: string;
  decidedAt?: number;
}

interface Active {
  secret: string;
  url: string;
  expiresAt: number;
  /** السر انستخدم مرة (أول محاولة صحيحة)؛ أي محاولة ثانية بنفسه = سباق أو إعادة */
  burned: boolean;
  request?: PairRequest;
}

/** نتيجة طلب إقران من الجوال: كود HTTP ورد عام (التفاصيل في السجل بس) */
export type SubmitResult = { status: 200; requestId: string; code: string } | { status: 400 | 403 | 409 | 410 | 429; error: string };

/** خطوة الموافقة: يضيف الجهاز ويرجّع معرّفه (DeviceStore.add) */
export type AddDevice = (input: { name: string; kind: string; spki: string }, address: string) => { id: string };

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/** أنواع الطلبات اللي تخلص وتبقى قابلة للاستعلام من الجوال لهالمدة */
const FINISHED_KEEP_MS = 10 * 60_000;

/**
 * إقران جهاز جديد: رمز واحد نشط (256 بت، لمرة وحدة، بمهلة)، وطلب واحد معلّق ينتظر قرار الكمبيوتر.
 * - محاولة ثانية بسر محروق والطلب معلّق = سباق: الطلب ينلغي، وتحذير على الكمبيوتر، والمستخدم يبدأ من جديد.
 * - سر غلط: يُحسب. الحد العام يقفل الإقران كله ويلغي الرمز النشط، وحد العنوان يقفل العنوان.
 * السر ما ينكتب في أي سجل (مسجّل كسر عند المسجّل).
 */
export class PairingManager {
  private active: Active | null = null;
  /** آخر رمز انتهى بدون استخدام: صاحبه ياخذ «انتهى» (410) بدل ما ينحسب عليه فشل */
  private expired: { secret: string; until: number } | null = null;
  private requests = new Map<string, PairRequest>();
  private failures: { at: number; ip: string }[] = [];
  private lockedUntil = 0;
  private ipLocks = new Map<string, number>();
  /** آخر نتيجة تنعرض على الكمبيوتر (سباق، قفل، انتهاء...) */
  private outcome: PairingInfo["outcome"];
  private listeners = new Set<(info: PairingInfo | null) => void>();

  constructor(
    private readonly limits: Pick<RemoteLimits, "pairTtlMs" | "pairFailMax" | "pairFailPerIpMax" | "pairFailWindowMs" | "pairLockMs" | "pairDecisionTtlMs">,
    private readonly addDevice: AddDevice,
    private readonly now: () => number = Date.now,
  ) {}

  onChange(fn: (info: PairingInfo | null) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** رمز جديد (يلغي أي رمز أو طلب سابق). baseUrl = https://<host>:<port> */
  start(baseUrl: string): PairingInfo {
    this.expireStale();
    if (this.lockedUntil > this.now()) throw new Error("الإقران مقفول مؤقتاً بعد محاولات فاشلة. جرّب بعد شوي.");
    this.cancelRequest("cancelled");
    const secret = randomBytes(32).toString("base64url");
    getLogger().addSecret(secret);
    this.active = { secret, url: `${baseUrl}/pair#${secret}`, expiresAt: this.now() + this.limits.pairTtlMs, burned: false };
    this.outcome = undefined;
    log.info("بدأ إقران جهاز جديد", { data: { expiresInSec: Math.round(this.limits.pairTtlMs / 1000) } });
    return this.emit()!;
  }

  cancel(): void {
    if (!this.active) return;
    this.cancelRequest("cancelled");
    this.active = null;
    this.outcome = undefined;
    log.info("انلغى الإقران من الكمبيوتر");
    this.emit();
  }

  /** طلب الجوال (POST /api/pair) */
  async submit(input: { secret?: unknown; spki?: unknown; kind?: unknown; name?: unknown }, ip: string): Promise<SubmitResult> {
    this.expireStale();
    const t = this.now();
    if (this.lockedUntil > t || (this.ipLocks.get(ip) ?? 0) > t) {
      log.warn("طلب إقران وصل والإقران مقفول", { data: { ip } });
      return { status: 429, error: "locked" };
    }
    const secret = typeof input.secret === "string" ? input.secret : "";
    if (!this.active && this.expired && this.expired.until > t && secret && same(secret, this.expired.secret)) {
      log.info("طلب إقران برمز منتهي", { data: { ip } });
      return { status: 410, error: "expired" };
    }
    const a = this.active;
    if (!a || !secret || secret.length > 100 || !same(secret, a.secret)) {
      this.fail(ip, "رمز غلط");
      return { status: 403, error: "denied" };
    }
    if (a.expiresAt <= t && !a.burned) {
      this.active = null;
      this.outcome = "expired";
      log.info("طلب إقران برمز منتهي", { data: { ip } });
      this.emit();
      return { status: 410, error: "expired" };
    }
    if (a.burned) {
      const pending = a.request?.status === "pending" ? a.request : undefined;
      if (pending) {
        // محاولتين بنفس السر: واحد منهم مو جوالك. ما نخمّن مين، نلغي ونبدأ من جديد
        pending.status = "race";
        pending.decidedAt = t;
        this.active = null;
        this.outcome = "race";
        log.warn("سباق إقران: محاولتين بنفس الرمز؛ انلغى الطلب المعلّق", { data: { ip, firstIp: pending.address, requestId: pending.id } });
        this.emit();
        return { status: 409, error: "race" };
      }
      this.fail(ip, "رمز مستخدم");
      return { status: 403, error: "denied" };
    }
    const spki = typeof input.spki === "string" ? input.spki : "";
    if (!parseDeviceKey(spki)) {
      log.warn("طلب إقران بمفتاح غير صالح", { data: { ip } });
      return { status: 400, error: "bad-key" };
    }
    const kind = typeof input.kind === "string" ? input.kind.slice(0, 80) : "";
    const name = typeof input.name === "string" ? input.name.slice(0, 80) : "";
    a.burned = true;
    const code = await pairingCode(secret, spki);
    const req: PairRequest = { id: randomBytes(16).toString("base64url"), spki, kind: kind || "جهاز", name, address: ip, code, at: t, status: "pending" };
    a.request = req;
    this.requests.set(req.id, req);
    log.info("جهاز يطلب الإقران", { data: { requestId: req.id, ip, kind: req.kind } });
    this.emit();
    return { status: 200, requestId: req.id, code };
  }

  /** قرار الكمبيوتر */
  decide(requestId: string, approve: boolean): { deviceId?: string } {
    this.expireStale();
    const req = this.active?.request;
    if (!req || req.id !== requestId || req.status !== "pending") throw new Error("طلب الإقران انتهى أو انلغى. ابدأ من جديد.");
    req.decidedAt = this.now();
    if (approve) {
      const device = this.addDevice({ name: req.name || req.kind, kind: req.kind, spki: req.spki }, req.address);
      req.status = "approved";
      req.deviceId = device.id;
      this.outcome = "approved";
      log.info("انقرن جهاز جديد", { data: { requestId, deviceId: device.id, ip: req.address, kind: req.kind } });
    } else {
      req.status = "rejected";
      this.outcome = "rejected";
      log.info("رُفض طلب إقران من الكمبيوتر", { data: { requestId, ip: req.address } });
    }
    this.active = null;
    this.emit();
    return req.deviceId ? { deviceId: req.deviceId } : {};
  }

  /** الجوال يسأل عن طلبه (GET /api/pair/<id>) */
  poll(requestId: string): { status: RequestStatus; deviceId?: string } | null {
    this.expireStale();
    const req = this.requests.get(requestId);
    if (!req) return null;
    return { status: req.status, ...(req.deviceId ? { deviceId: req.deviceId } : {}) };
  }

  /** حالة الإقران للكمبيوتر */
  info(): PairingInfo | null {
    this.expireStale();
    return this.snapshot();
  }

  /** الإطفاء: كل شي يروح */
  reset(): void {
    this.cancelRequest("cancelled");
    this.active = null;
    this.outcome = undefined;
    this.requests.clear();
    this.emit();
  }

  private fail(ip: string, reason: string) {
    const t = this.now();
    this.failures = this.failures.filter((f) => t - f.at < this.limits.pairFailWindowMs);
    this.failures.push({ at: t, ip });
    log.warn("محاولة إقران فاشلة", { data: { ip, reason, recent: this.failures.length } });
    if (this.failures.filter((f) => f.ip === ip).length >= this.limits.pairFailPerIpMax) {
      this.ipLocks.set(ip, t + this.limits.pairLockMs);
      log.warn("انقفل الإقران لهذا العنوان مؤقتاً", { data: { ip, minutes: Math.round(this.limits.pairLockMs / 60_000) } });
    }
    if (this.failures.length >= this.limits.pairFailMax) {
      this.lockedUntil = t + this.limits.pairLockMs;
      this.failures = [];
      this.cancelRequest("cancelled");
      this.active = null;
      this.outcome = "locked";
      log.warn("انقفل الإقران مؤقتاً بعد محاولات فاشلة؛ انلغى الرمز النشط", { data: { minutes: Math.round(this.limits.pairLockMs / 60_000) } });
      this.emit();
    }
  }

  private cancelRequest(status: RequestStatus) {
    const req = this.active?.request;
    if (req?.status === "pending") {
      req.status = status;
      req.decidedAt = this.now();
    }
  }

  /** الرمز المنتهي (ما انستخدم) ينشال، والطلب اللي ما انحسم خلال المهلة ينتهي، والطلبات القديمة تنمسح */
  private expireStale() {
    const t = this.now();
    let changed = false;
    if (this.active && !this.active.burned && this.active.expiresAt <= t) {
      this.expired = { secret: this.active.secret, until: t + FINISHED_KEEP_MS };
      this.active = null;
      this.outcome = "expired";
      changed = true;
    }
    const req = this.active?.request;
    if (req?.status === "pending" && t - req.at > this.limits.pairDecisionTtlMs) {
      req.status = "expired";
      req.decidedAt = t;
      this.active = null;
      this.outcome = "expired";
      changed = true;
    }
    for (const [id, r] of this.requests) if (r.status !== "pending" && t - (r.decidedAt ?? r.at) > FINISHED_KEEP_MS) this.requests.delete(id);
    for (const [ip, until] of this.ipLocks) if (until <= t) this.ipLocks.delete(ip);
    if (changed) this.emit();
  }

  private emit(): PairingInfo | null {
    const info = this.snapshot();
    for (const fn of this.listeners) fn(info);
    return info;
  }

  private snapshot(): PairingInfo | null {
    const t = this.now();
    const locked = this.lockedUntil > t ? { lockedUntil: this.lockedUntil } : {};
    if (!this.active) return this.outcome || locked.lockedUntil ? { ...(this.outcome ? { outcome: this.outcome } : {}), ...locked } : null;
    const req = this.active.request;
    return {
      ...(this.active.burned ? {} : { url: this.active.url, expiresAt: this.active.expiresAt }),
      ...(req?.status === "pending" ? { request: { id: req.id, kind: req.kind, address: req.address, code: req.code, at: req.at } } : {}),
      ...(this.outcome ? { outcome: this.outcome } : {}),
      ...locked,
    };
  }
}
