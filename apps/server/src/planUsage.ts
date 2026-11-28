import type { PlanLimit } from "@seework/shared";
import type { ScopedLogger } from "./log.js";

export type Plan = { subscription: string | null; limits: PlanLimit[] };
export interface PlanUsageResult {
  plan: Plan | null;
  error?: string;
  at: number;
}

export interface PlanUsageCacheOptions {
  /** يجيب حدود الخطة (عادةً عملية Claude قصيرة تنقتل بعدها). null = ما تنطبق. signal ينطلق عند انتهاء المهلة */
  probe: (signal: AbortSignal) => Promise<Plan | null>;
  /** true = الاتصال بمفتاح API: ما فيه خطة، فنرجع null بدون تشغيل أي عملية */
  apiKey: () => boolean;
  log: ScopedLogger;
  ttlMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

export const PLAN_USAGE_TTL_MS = 60_000;
export const PLAN_USAGE_TIMEOUT_MS = 15_000;
const TIMEOUT_MESSAGE = "Claude ما رد بحدود الخطة";

/**
 * حدود خطة الاشتراك بدون جلسة: كاش 60 ثانية، والطلبات المتزامنة تشارك نفس الفحص.
 * الفشل يُسجّل ويرجع plan: null مع error، ويُكاش مثل النجاح حتى ما نشغّل عملية مع كل طلب.
 */
export class PlanUsageCache {
  private last: PlanUsageResult | null = null;
  private inflight: Promise<PlanUsageResult> | null = null;
  private readonly ttl: number;
  private readonly timeout: number;
  private readonly now: () => number;

  constructor(private readonly opts: PlanUsageCacheOptions) {
    this.ttl = opts.ttlMs ?? PLAN_USAGE_TTL_MS;
    this.timeout = opts.timeoutMs ?? PLAN_USAGE_TIMEOUT_MS;
    this.now = opts.now ?? Date.now;
  }

  get(): Promise<PlanUsageResult> {
    if (this.opts.apiKey()) return Promise.resolve({ plan: null, at: this.now() });
    if (this.last && this.now() - this.last.at < this.ttl) return Promise.resolve(this.last);
    return (this.inflight ??= this.fetch().finally(() => (this.inflight = null)));
  }

  /** طريقة الاتصال تغيّرت: الكاش القديم ما يصلح */
  invalidate() {
    this.last = null;
  }

  private async fetch(): Promise<PlanUsageResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    try {
      const timedOut = new Promise<never>((_, reject) => (timer = setTimeout(() => {
        abort.abort();
        reject(new Error(TIMEOUT_MESSAGE));
      }, this.timeout)));
      const plan = await Promise.race([this.opts.probe(abort.signal), timedOut]);
      return (this.last = { plan, at: this.now() });
    } catch (err) {
      this.opts.log.warn("تعذّر جلب حدود خطة الاشتراك", { err });
      return (this.last = { plan: null, error: (err as Error).message, at: this.now() });
    } finally {
      clearTimeout(timer);
    }
  }
}
