/** حكم حدث له seq: apply = طبّقه، drop = وصل قبل كذا، gap = فاتنا قبله شي (اطلب resume) */
export type SeqVerdict = "apply" | "drop" | "gap";

/**
 * آخر seq طبّقناه لكل جلسة محمّلة (وصلها سجلها). نتتبّع المحمّلة بس: غير المحمّلة سجلها ينطلب كامل لما تنفتح
 * ويحل محل اللي عندنا. الأحداث لازم تنطبق بالترتيب بالضبط: اللي بعد فجوة ما ينطبق، وينعاد بالـ resume
 */
export class SeqTracker {
  private last = new Map<string, number>();
  /** جلسات طلبنا لها resume وننتظر resumed أو resync (ما نكرر الطلب) */
  private pending = new Set<string>();

  accept(sessionId: string, seq: number): SeqVerdict {
    const last = this.last.get(sessionId);
    if (last === undefined) return "apply";
    if (seq <= last) return "drop";
    if (seq === last + 1) {
      this.last.set(sessionId, seq);
      return "apply";
    }
    return "gap";
  }

  lastOf(sessionId: string): number | undefined {
    return this.last.get(sessionId);
  }

  /** فجوة: true = أول مرة (أرسل resume)، false = طلبناه وننتظر */
  requestResume(sessionId: string): boolean {
    if (this.pending.has(sessionId)) return false;
    this.pending.add(sessionId);
    return true;
  }

  /** وصل السجل كامل لين lastSeq، أو انتهى resume */
  set(sessionId: string, lastSeq: number) {
    this.last.set(sessionId, lastSeq);
    this.pending.delete(sessionId);
  }

  forget(sessionId: string) {
    this.last.delete(sessionId);
    this.pending.delete(sessionId);
  }

  clear() {
    this.last.clear();
    this.pending.clear();
  }

  /** طلب resume بعد إعادة الاتصال: كل جلسة محمّلة وآخر seq فيها */
  resumeList(isLoaded: (sessionId: string) => boolean): { sessionId: string; lastSeq: number }[] {
    const out: { sessionId: string; lastSeq: number }[] = [];
    for (const [sessionId, lastSeq] of this.last) {
      if (!isLoaded(sessionId)) continue;
      out.push({ sessionId, lastSeq });
      this.pending.add(sessionId);
    }
    return out;
  }
}
