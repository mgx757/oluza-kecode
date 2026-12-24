/** كم ننتظر قبل ما نبث اللي تجمّع: النموذج يرسل كلمة كلمة، والواجهة ما تحتاج حدثاً لكل كلمة */
export const LIVE_BATCH_MS = 50;

/**
 * نص الرد وهو ينكتب. ينبث أجزاءً بدون حفظ ولا رقم (seq)، والنص النهائي يجي بعده حدثاً عادياً محفوظاً.
 * at = مكان الجزء من بداية النص: اتصال فاته أول النص يعرف إن الجزء ناقص، فيتجاهله وينتظر النهائي.
 */
export class LiveText {
  private text = "";
  private sent = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly emit: (at: number, text: string) => void) {}

  /** first = بداية نص جديد: أي نص قبله ما اكتمل (المحرّك أعاد المحاولة) ينرمى */
  add(delta: string, first: boolean) {
    if (first) this.clear();
    if (!delta) return;
    this.text += delta;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const at = this.sent;
      this.sent = this.text.length;
      if (this.sent > at) this.emit(at, this.text.slice(at));
    }, LIVE_BATCH_MS);
    this.timer.unref?.();
  }

  /** وصل النص النهائي، أو ما عاد له لازم */
  clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.text = "";
    this.sent = 0;
  }

  /** انتهى الدور والنص ما اكتمل (أوقفه المستخدم مثلاً): يرجّع اللي وصل عشان ينحفظ بدل ما يختفي من الشاشة */
  take(): string {
    const text = this.text;
    this.clear();
    return text;
  }
}
