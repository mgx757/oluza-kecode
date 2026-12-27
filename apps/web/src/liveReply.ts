/**
 * الرد وهو ينكتب (assistant-delta): خارج الـ reducer، فالمحادثة ما تنرسم كاملة مع كل كلمة.
 * النص النهائي (assistant-text) يدخل المحادثة عادي، وهذا المخزن يعلّم نصّه «انتهى» والمكوّن يختفي
 * لما يظهر النهائي في المحادثة نفسها: لا وميض ولا نص مكرر.
 */
import type { ServerEvent } from "@seework/shared";

export interface LiveReply {
  text: string;
  /** وصل النهائي، وينتظر ظهوره في المحادثة */
  done?: true;
}

export class LiveReplyStore {
  private replies = new Map<string, LiveReply>();
  private listeners = new Set<() => void>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = (sessionId: string): LiveReply | undefined => this.replies.get(sessionId);

  private set(sessionId: string, reply: LiveReply | undefined) {
    if (reply) this.replies.set(sessionId, reply);
    else if (!this.replies.delete(sessionId)) return;
    for (const fn of this.listeners) fn();
  }

  /** يرجع true للأجزاء بس؛ باقي الأحداث يكمل بها الـ reducer */
  handle(e: ServerEvent): boolean {
    switch (e.type) {
      case "assistant-delta": {
        const now = this.replies.get(e.sessionId);
        const have = now && !now.done ? now.text : "";
        // جزء ناقص أوله (الاتصال انقطع أو تأخر وسط النص): ما نعرض نصاً مبتوراً، والنهائي جاي
        if (e.at !== 0 && e.at !== have.length) this.set(e.sessionId, undefined);
        else if (e.at === 0 || have) this.set(e.sessionId, { text: (e.at === 0 ? "" : have) + e.text });
        return true;
      }
      case "assistant-text":
        if (!e.sub && this.replies.has(e.sessionId)) this.set(e.sessionId, { text: e.text, done: true });
        return false;
      case "session":
        if (e.session.status === "idle" || e.session.status === "error") this.set(e.session.id, undefined);
        return false;
      case "turn-done":
      case "history":
      case "resync":
      case "session-deleted":
        this.set(e.sessionId, undefined);
        return false;
      default:
        return false;
    }
  }
}

export const liveReplies = new LiveReplyStore();
