import type { HistoryEvent } from "@seework/shared";

/** حدود مخزن الإعادة: لكل جلسة (عدد وحجم)، وحد إجمالي لكل الجلسات */
export interface ReplayLimits {
  perSessionEvents: number;
  perSessionBytes: number;
  totalBytes: number;
}

export const DEFAULT_REPLAY_LIMITS: ReplayLimits = { perSessionEvents: 2000, perSessionBytes: 4 * 1024 * 1024, totalBytes: 64 * 1024 * 1024 };

interface Entry {
  event: HistoryEvent;
  bytes: number;
}

interface Buffer {
  entries: Entry[];
  bytes: number;
}

/**
 * آخر أحداث كل جلسة في الذاكرة، للإعادة بعد الانقطاع بدون قراءة القرص.
 * فوق حد الجلسة يطلع أقدم أحداثها. فوق الحد الإجمالي تطلع أول الجلسات اللي ما لها عميل مفتوح (watched)،
 * ولو ما كفى يطلع أقدم أحداث الجلسات المفتوحة. اللي طلع ينقرا من القرص وقت الحاجة.
 */
export class ReplayPool {
  /** ترتيب الإدراج = الأقدم نشاطاً أولاً (كل إضافة تنقل الجلسة للآخر) */
  private buffers = new Map<string, Buffer>();
  private total = 0;
  private watched: (sessionId: string) => boolean = () => false;

  constructor(readonly limits: ReplayLimits = DEFAULT_REPLAY_LIMITS) {}

  /** مين عنده عميل مفتوح على الجلسة (يحدده الخادم) */
  setWatched(fn: (sessionId: string) => boolean) {
    this.watched = fn;
  }

  get totalBytes() {
    return this.total;
  }

  add(sessionId: string, event: HistoryEvent) {
    if (typeof event.seq !== "number") return;
    let b = this.buffers.get(sessionId);
    if (b) this.buffers.delete(sessionId);
    else b = { entries: [], bytes: 0 };
    this.buffers.set(sessionId, b);
    const bytes = JSON.stringify(event).length;
    b.entries.push({ event, bytes });
    b.bytes += bytes;
    this.total += bytes;
    while (b.entries.length > 1 && (b.entries.length > this.limits.perSessionEvents || b.bytes > this.limits.perSessionBytes)) this.shift(b);
    this.enforceTotal(sessionId);
  }

  /**
   * الأحداث بعد seq. null = الذاكرة ما تغطي (أقدم حدث فيها بعد seq+1، أو ما فيه شي لهالجلسة)، فالمستدعي يقرأ القرص
   */
  since(sessionId: string, seq: number): HistoryEvent[] | null {
    const b = this.buffers.get(sessionId);
    const first = b?.entries[0]?.event.seq;
    if (!b || first === undefined || first > seq + 1) return null;
    return b.entries.filter((e) => e.event.seq! > seq).map((e) => e.event);
  }

  drop(sessionId: string) {
    const b = this.buffers.get(sessionId);
    if (!b) return;
    this.total -= b.bytes;
    this.buffers.delete(sessionId);
  }

  /** عدد الأحداث المحفوظة لجلسة (للاختبارات والسجل) */
  size(sessionId: string): number {
    return this.buffers.get(sessionId)?.entries.length ?? 0;
  }

  private shift(b: Buffer) {
    const e = b.entries.shift()!;
    b.bytes -= e.bytes;
    this.total -= e.bytes;
  }

  private enforceTotal(current: string) {
    if (this.total <= this.limits.totalBytes) return;
    // أول الجلسات اللي ما لها عميل مفتوح (الأقدم نشاطاً أولاً)، كاملة
    for (const id of [...this.buffers.keys()]) {
      if (this.total <= this.limits.totalBytes) return;
      if (id !== current && !this.watched(id)) this.drop(id);
    }
    // ما كفى: أقدم أحداث الجلسات المفتوحة، والجلسة الحالية آخر شي
    for (const [id, b] of [...this.buffers]) {
      if (id === current) continue;
      while (this.total > this.limits.totalBytes && b.entries.length) this.shift(b);
      if (!b.entries.length) this.buffers.delete(id);
    }
    const b = this.buffers.get(current);
    while (b && this.total > this.limits.totalBytes && b.entries.length > 1) this.shift(b);
  }
}
