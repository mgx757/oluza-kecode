/** إعداد النبض: ping كل intervalMs، وقطع لو ما وصل pong (أو أي رسالة) خلال timeoutMs */
export interface HeartbeatOptions {
  intervalMs: number;
  timeoutMs: number;
}

export const DEFAULT_HEARTBEAT: HeartbeatOptions = { intervalMs: 20_000, timeoutMs: 40_000 };

/**
 * نبض على مستوى التطبيق (رسالة ping وجوابها pong) مو ping بروتوكول ws: المتصفح يرد على ping البروتوكول
 * حتى والتبويب مجمّد، وهذا بالضبط اللي نبي نكشفه؛ وJS في المتصفح ما يشوف إطارات ping عشان يكتشف هو موت الاتصال
 */
export class Heartbeat {
  private last: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly ping: () => void,
    /** ما وصل شي من العميل خلال المهلة */
    private readonly dead: (silentMs: number) => void,
    private readonly opts: HeartbeatOptions = DEFAULT_HEARTBEAT,
    private readonly now: () => number = Date.now,
  ) {
    this.last = now();
  }

  start() {
    this.timer ??= setInterval(() => this.tick(), this.opts.intervalMs);
  }

  /** pong أو أي رسالة من العميل: الاتصال حي */
  alive() {
    this.last = this.now();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick() {
    const silent = this.now() - this.last;
    if (silent >= this.opts.timeoutMs) {
      this.stop();
      this.dead(silent);
      return;
    }
    this.ping();
  }
}
