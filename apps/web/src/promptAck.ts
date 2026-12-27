import type { ClientCommand, ServerEvent } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { newMsgId } from "./outbox";

export const OFFLINE_MESSAGE = "غير متصل، جاري إعادة الاتصال…";
export const NOT_SENT_MESSAGE = "غير متصل، ما انرسلت الرسالة. نصّك باقٍ؛ أرسله بعد ما يرجع الاتصال.";
export const LOST_BEFORE_ACK_MESSAGE = "انقطع الاتصال قبل ما يأكّد الخادم استلام الرسالة. نصّك باقٍ؛ تأكد من المحادثة قبل ما تعيد إرساله.";
export const ACK_TIMEOUT_MESSAGE = "ما وصل تأكيد من الخادم إنه استلم الرسالة. نصّك باقٍ؛ تأكد من المحادثة قبل ما تعيد إرساله.";
/** نفس الرسائل بالإنجليزي، بنفس الترتيب */
export const OFFLINE_MESSAGE_EN = "Offline, reconnecting…";
export const NOT_SENT_MESSAGE_EN = "Offline, the message wasn't sent. Your text is kept; send it once the connection is back.";
const LOST_BEFORE_ACK_MESSAGE_EN = "The connection dropped before the server confirmed the message. Your text is kept; check the chat before sending it again.";
const ACK_TIMEOUT_MESSAGE_EN = "The server didn't confirm it received the message. Your text is kept; check the chat before sending it again.";
/** مهلة التأكيد: الخادم يحفظ المرفقات قبل ما يأكّد، فنعطيه وقتاً كافياً */
export const ACK_TIMEOUT_MS = 60_000;

/** WebSocket.OPEN؛ ثابت هنا حتى يشتغل في الاختبارات بدون WebSocket المتصفح */
const OPEN = 1;

type Socket = { readyState: number; send(data: string): void };
type Prompt = Omit<Extract<ClientCommand, { type: "prompt" }>, "clientId">;
/** بدء جلسة برسالتها الأولى (صفحة المشروع): نفس التأكيد بنفس clientId */
type StartWithPrompt = Omit<Extract<ClientCommand, { type: "start-session" }>, "clientId"> & { prompt: { text: string } };

/**
 * يرسل فقط والاتصال مفتوح. false = ما انرسل: الاتصال يتصل (send() كان يرمي InvalidStateError)
 * أو مقفل (المتصفح كان يتجاهل الرسالة بصمت)
 */
export function sendIfOpen(ws: Socket | null, cmd: ClientCommand): boolean {
  if (!ws || ws.readyState !== OPEN) return false;
  ws.send(JSON.stringify(cmd));
  return true;
}

/** تأكيد الخادم: queued = رسالة توجيه ما وصلت للدور فراحت لقائمة الانتظار؛ sessionId = الجلسة اللي استلمتها */
export type PromptAck = { queued?: true; sessionId?: string };

/** رسائل المستخدم اللي أرسلناها وننتظر تأكيد الخادم (prompt-ack) أو رفضه (error بنفس clientId) */
export class PromptTracker {
  private pending = new Map<string, { cmd: ClientCommand & { clientId: string }; resolve: (ack: PromptAck) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(private timeoutMs = ACK_TIMEOUT_MS) {}

  /** ينحل بعد تأكيد الخادم، ويُرفض برسالة عربية لو ما انرسلت أو رفضها الخادم أو انقطع الاتصال قبل التأكيد */
  send(ws: Socket | null, prompt: Prompt | StartWithPrompt): Promise<PromptAck> {
    // نفس المعرّف للتأكيد (clientId) ولمنع التكرار في الخادم (clientMsgId)
    const clientId = newMsgId();
    const cmd = { ...prompt, clientId, clientMsgId: clientId };
    return new Promise<PromptAck>((resolve, reject) => {
      if (!sendIfOpen(ws, cmd)) return reject(new Error(tx(NOT_SENT_MESSAGE, NOT_SENT_MESSAGE_EN)));
      const timer = setTimeout(() => this.settle(clientId, new Error(tx(ACK_TIMEOUT_MESSAGE, ACK_TIMEOUT_MESSAGE_EN))), this.timeoutMs);
      this.pending.set(clientId, { cmd, resolve, reject, timer });
    });
  }

  /** رسالة بهذا المعرّف تنتظر تأكيدها هنا (لتوجيه التأكيد بين أكثر من متتبّع) */
  has(clientId: string): boolean {
    return this.pending.has(clientId);
  }

  /** true = الحدث يخص رسالة ننتظرها (تأكيد أو رفض) وما يحتاج يمر على باقي الواجهة */
  handle(event: ServerEvent): boolean {
    if (event.type === "prompt-ack") {
      // تأكيد متأخر بعد المهلة ما له أحد ينتظره، وما يخص باقي الواجهة
      this.settle(event.clientId, undefined, { sessionId: event.sessionId, ...(event.queued ? { queued: true as const } : {}) });
      return true;
    }
    if (event.type === "error" && event.clientId) {
      const error = new Error(event.message);
      return this.settle(event.clientId, event.engineFailure ? Object.assign(error, { engineFailure: true }) : error);
    }
    return false;
  }

  /**
   * انقطع الاتصال قبل التأكيد. مع handOff: الرسالة تكمّل من صندوق الصادر (تنعاد بنفس المعرّف لما يرجع الاتصال)
   * والوعد ينحل (المربع ينمسح، والنص في فقاعة الصندوق). بدونه: نرفض ونبقي النص في المربع
   */
  disconnected(handOff?: (cmd: ClientCommand & { clientId: string }) => void) {
    for (const [id, p] of [...this.pending]) {
      if (!handOff) {
        this.settle(id, new Error(tx(LOST_BEFORE_ACK_MESSAGE, LOST_BEFORE_ACK_MESSAGE_EN)));
        continue;
      }
      handOff(p.cmd);
      this.settle(id);
    }
  }

  private settle(clientId: string, err?: Error, ack: PromptAck = {}): boolean {
    const p = this.pending.get(clientId);
    if (!p) return false;
    this.pending.delete(clientId);
    clearTimeout(p.timer);
    if (err) p.reject(err);
    else p.resolve(ack);
    return true;
  }
}
