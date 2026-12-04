import type { ClientCommand, ServerEvent } from "@kecode/shared";

export const OFFLINE_MESSAGE = "غير متصل، جاري إعادة الاتصال…";
export const NOT_SENT_MESSAGE = "غير متصل، ما انرسلت الرسالة. نصّك باقٍ؛ أرسله بعد ما يرجع الاتصال.";
export const LOST_BEFORE_ACK_MESSAGE = "انقطع الاتصال قبل ما يأكّد الخادم استلام الرسالة. نصّك باقٍ؛ تأكد من المحادثة قبل ما تعيد إرساله.";
export const ACK_TIMEOUT_MESSAGE = "ما وصل تأكيد من الخادم إنه استلم الرسالة. نصّك باقٍ؛ تأكد من المحادثة قبل ما تعيد إرساله.";
/** مهلة التأكيد: الخادم يحفظ المرفقات قبل ما يأكّد، فنعطيه وقتاً كافياً */
export const ACK_TIMEOUT_MS = 60_000;

/** WebSocket.OPEN؛ ثابت هنا حتى يشتغل في الاختبارات بدون WebSocket المتصفح */
const OPEN = 1;

type Socket = { readyState: number; send(data: string): void };
type Prompt = Omit<Extract<ClientCommand, { type: "prompt" }>, "clientId">;

/**
 * يرسل فقط والاتصال مفتوح. false = ما انرسل: الاتصال يتصل (send() كان يرمي InvalidStateError)
 * أو مقفل (المتصفح كان يتجاهل الرسالة بصمت)
 */
export function sendIfOpen(ws: Socket | null, cmd: ClientCommand): boolean {
  if (!ws || ws.readyState !== OPEN) return false;
  ws.send(JSON.stringify(cmd));
  return true;
}

/** رسائل المستخدم اللي أرسلناها وننتظر تأكيد الخادم (prompt-ack) أو رفضه (error بنفس clientId) */
export class PromptTracker {
  private pending = new Map<string, { resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private seq = 0;

  constructor(private timeoutMs = ACK_TIMEOUT_MS) {}

  /** ينحل بعد تأكيد الخادم، ويُرفض برسالة عربية لو ما انرسلت أو رفضها الخادم أو انقطع الاتصال قبل التأكيد */
  send(ws: Socket | null, prompt: Prompt): Promise<void> {
    const clientId = `p${Date.now().toString(36)}-${++this.seq}`;
    return new Promise<void>((resolve, reject) => {
      if (!sendIfOpen(ws, { ...prompt, clientId })) return reject(new Error(NOT_SENT_MESSAGE));
      const timer = setTimeout(() => this.settle(clientId, new Error(ACK_TIMEOUT_MESSAGE)), this.timeoutMs);
      this.pending.set(clientId, { resolve, reject, timer });
    });
  }

  /** true = الحدث يخص رسالة ننتظرها (تأكيد أو رفض) وما يحتاج يمر على باقي الواجهة */
  handle(event: ServerEvent): boolean {
    if (event.type === "prompt-ack") {
      // تأكيد متأخر بعد المهلة ما له أحد ينتظره، وما يخص باقي الواجهة
      this.settle(event.clientId);
      return true;
    }
    if (event.type === "error" && event.clientId) {
      const error = new Error(event.message);
      return this.settle(event.clientId, event.engineFailure ? Object.assign(error, { engineFailure: true }) : error);
    }
    return false;
  }

  /** انقطع الاتصال: ما نعرف هل وصلت الرسائل المعلّقة، فنبقي نصها عند المستخدم */
  disconnected() {
    for (const id of [...this.pending.keys()]) this.settle(id, new Error(LOST_BEFORE_ACK_MESSAGE));
  }

  private settle(clientId: string, err?: Error): boolean {
    const p = this.pending.get(clientId);
    if (!p) return false;
    this.pending.delete(clientId);
    clearTimeout(p.timer);
    if (err) p.reject(err);
    else p.resolve();
    return true;
  }
}
