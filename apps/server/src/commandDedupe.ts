import type { ServerEvent } from "@kecode/shared";

/** الردود اللي تنحفظ لأمر عشان تنعاد لنسخته المكررة: تأكيد الرسالة أو رفضها، والـ ack */
const KEPT = new Set<ServerEvent["type"]>(["prompt-ack", "error", "ack"]);
const MAX_KEPT_REPLIES = 4;

interface Entry {
  at: number;
  done: boolean;
  replies: ServerEvent[];
  /** نسخ مكررة وصلت والأصل لسا شغّال: تاخذ نفس الردود لما يخلص */
  waiters: ((replies: ServerEvent[]) => void)[];
}

/** معرّف أمر من الواجهة: نص قصير بدون أحرف تحكم */
export function validMsgId(id: unknown): string | null {
  return typeof id === "string" && id.length > 0 && id.length <= 100 && !/[\u0000-\u001f]/.test(id) ? id : null;
}

/**
 * منع تنفيذ أمر مرتين: كل أمر فيه clientMsgId ينحفظ معرّفه (لكل الاتصالات) لمدة windowMs وبحد max.
 * النسخة المكررة ما تتنفّذ: تاخذ ردود الأصل (لو خلص) أو تنتظرها (لو لسا شغّال)
 */
export class CommandDedupe {
  private entries = new Map<string, Entry>();

  constructor(
    private readonly windowMs = 10 * 60_000,
    private readonly max = 5000,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * null = أمر جديد (انسجّل، ونفّذه ثم finish). غير كذا مكرر: الدالة تستلم ردود الأصل (حالاً أو لما يخلص)
   */
  begin(id: string, onDuplicate: (replies: ServerEvent[]) => void): "new" | "duplicate" {
    this.prune();
    const e = this.entries.get(id);
    if (e) {
      if (e.done) onDuplicate(e.replies);
      else e.waiters.push(onDuplicate);
      return "duplicate";
    }
    this.entries.set(id, { at: this.now(), done: false, replies: [], waiters: [] });
    return "new";
  }

  /** رد على الأمر الأصلي: نحفظ المهم منه للنسخ المكررة */
  record(id: string, event: ServerEvent) {
    const e = this.entries.get(id);
    if (e && !e.done && KEPT.has(event.type) && e.replies.length < MAX_KEPT_REPLIES) e.replies.push(event);
  }

  finish(id: string) {
    const e = this.entries.get(id);
    if (!e || e.done) return;
    e.done = true;
    for (const w of e.waiters.splice(0)) w(e.replies);
  }

  get size() {
    return this.entries.size;
  }

  private prune() {
    const cutoff = this.now() - this.windowMs;
    for (const [id, e] of this.entries) {
      // الأقدم أولاً (ترتيب الإدراج)؛ الشغّال ما ينشال
      if (e.at > cutoff && this.entries.size <= this.max) break;
      if (e.done) this.entries.delete(id);
    }
  }
}
