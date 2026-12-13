/** إعادة الاتصال: تأخير يتضاعف من البداية لين الحد، مع jitter، ويرجع للبداية بعد اتصال ناجح */
export const RECONNECT = { baseMs: 500, maxMs: 30_000 } as const;

/** ما وصل شي من الخادم (والخادم ينبض كل 20 ثانية) = الاتصال ميت */
export const DEAD_AFTER_MS = 45_000;

/**
 * تأخير المحاولة رقم attempt (من 0): نصف السقف ثابت والنصف الثاني عشوائي («equal jitter»)،
 * حتى ما ترجع كل النوافذ بنفس اللحظة بعد إعادة تشغيل الخادم، وبدون محاولات فورية متتالية
 */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const cap = Math.min(RECONNECT.maxMs, RECONNECT.baseMs * 2 ** Math.max(0, Math.min(attempt, 30)));
  return Math.round(cap / 2 + random() * (cap / 2));
}

type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void; now: () => number };
const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>), now: () => Date.now() };

/**
 * مراقب حياة الاتصال: كل رسالة تصفّر المؤقّت، ولو ما وصل شي DEAD_AFTER_MS يستدعي onDead.
 * stale() يفيد لما ترجع الصفحة من الخلفية (المتصفح يبطّئ مؤقّتات التبويب المخفي)
 */
export class Liveness {
  private timer: unknown = null;
  private last: number;

  constructor(
    private readonly onDead: () => void,
    private readonly ms = DEAD_AFTER_MS,
    private readonly timers: Timers = realTimers,
  ) {
    this.last = timers.now();
  }

  touch() {
    this.last = this.timers.now();
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.onDead();
    }, this.ms);
  }

  /** مضى أكثر من المهلة بدون رسالة (حتى لو المؤقّت ما اشتغل لأن التبويب كان مخفي) */
  stale(): boolean {
    return this.timers.now() - this.last >= this.ms;
  }

  stop() {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }
}

/** حالة الاتصال للواجهة */
export type ConnectionState =
  | { state: "connected" }
  /** retryAt = وقت المحاولة الجاية (ملي ثانية) */
  | { state: "reconnecting"; retryAt: number; attempt: number }
  /** الجهاز بدون شبكة (navigator.onLine)؛ نرجع أول ما تجي */
  | { state: "offline" };
