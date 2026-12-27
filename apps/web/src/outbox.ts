import type { Attachment, ClientCommand, ServerEvent } from "@seework/shared";
import { composerText as tx } from "./composerLocale";

/** WebSocket.OPEN؛ ثابت هنا حتى يشتغل في الاختبارات بدون WebSocket المتصفح */
const OPEN = 1;

let tabId: string | null = null;
let counter = 0;

/**
 * معرّف أمر فريد: معرّف التبويب (crypto.randomUUID، مو وقت ولا رقم عشوائي ضعيف) + عدّاد.
 * الخادم ينفّذ الأمر مرة وحدة لو انعاد إرساله بنفس المعرّف
 */
export function newMsgId(): string {
  tabId ??= crypto.randomUUID();
  return `${tabId}:${++counter}`;
}

export const STALE_MESSAGE = "انحلّت قبل وصول قرارك.";
const STALE_MESSAGE_EN = "It was settled before your decision arrived.";
export const LOST_UNCONFIRMED_MESSAGE = "انقطع الاتصال قبل ما يأكّد الخادم، وأعيد تشغيله بعدها؛ تأكد من المحادثة قبل ما تعيد الإرسال.";
const LOST_UNCONFIRMED_MESSAGE_EN = "The connection dropped before the server confirmed, and it restarted since; check the chat before sending again.";
export const SESSION_GONE_MESSAGE = "الجلسة ما عادت موجودة في الخادم.";
const SESSION_GONE_MESSAGE_EN = "The session no longer exists on the server.";

export type OutboxKind = "prompt" | "approve" | "reject" | "answer";

export interface OutboxItem {
  /** clientMsgId (ولرسالة: clientId كمان) */
  id: string;
  sessionId: string;
  kind: OutboxKind;
  cmd: ClientCommand;
  /** قرار: معرّف الطلب (البطاقة) */
  requestId?: string;
  /** رسالة: نصها ومرفقاتها، عشان «رجّعها للمربع» */
  text?: string;
  attachments?: Attachment[];
  /** waiting = تنتظر الاتصال، sending = انرسلت وننتظر ack، failed = ما تنفّذت (error فيه السبب) */
  state: "waiting" | "sending" | "failed";
  /** انرسلت مرة على الأقل (ممكن وصلت الخادم) */
  sent: boolean;
  error?: string;
  /** قرار وصل بعد ما انحل طلبه */
  stale?: boolean;
}

type Socket = { readyState: number; send(data: string): void } | null;

/**
 * صندوق الصادر: رسائل وقرارات (موافقة، رفض، جواب) انكتبت والاتصال مقطوع، أو انرسلت وانقطع قبل الـ ack.
 * تنرسل لما يرجع الاتصال بنفس clientMsgId، والخادم يمنع تنفيذها مرتين. في ذاكرة التبويب بس
 */
export class Outbox {
  private items: OutboxItem[] = [];

  constructor(private readonly onChange: (items: readonly OutboxItem[]) => void = () => {}) {}

  list(): readonly OutboxItem[] {
    return this.items;
  }

  /** قرار لنفس البطاقة في الصندوق (ما انحل بعد): ما ينضاف ثاني */
  hasDecision(sessionId: string, requestId: string): boolean {
    return this.items.some((i) => i.requestId === requestId && i.sessionId === sessionId && i.state !== "failed");
  }

  /** يضيف الأمر (معه clientMsgId)، ويرسله حالاً لو الاتصال مفتوح */
  add(ws: Socket, item: Omit<OutboxItem, "state" | "sent">): OutboxItem {
    const entry: OutboxItem = { ...item, state: "waiting", sent: false };
    this.items = [...this.items, entry];
    if (ws && ws.readyState === OPEN) this.transmit(ws, entry);
    this.changed();
    return entry;
  }

  /** رسالة انرسلت (بمتتبّع التأكيد) وانقطع الاتصال قبل تأكيدها: تكمّل من الصندوق */
  adopt(item: Omit<OutboxItem, "state" | "sent">) {
    this.items = [...this.items, { ...item, state: "waiting", sent: true }];
    this.changed();
  }

  /**
   * اتصال جديد (بعد sync وresume). نفس تشغيل الخادم: كل شي ينرسل بنفس المعرّف (المكرر ما يتنفّذ).
   * تشغيل جديد: ذاكرة منع التكرار راحت، فاللي انرسل قبل ما ينعاد (ممكن تنفّذ)، واللي ما انرسل أبداً ينرسل
   */
  flush(ws: Socket, sameServer: boolean, alive: (sessionId: string) => boolean) {
    for (const item of this.items) {
      if (item.state === "failed") continue;
      if (!alive(item.sessionId)) Object.assign(item, { state: "failed", error: tx(SESSION_GONE_MESSAGE, SESSION_GONE_MESSAGE_EN) });
      else if (item.sent && !sameServer) Object.assign(item, { state: "failed", error: tx(LOST_UNCONFIRMED_MESSAGE, LOST_UNCONFIRMED_MESSAGE_EN) });
      else if (ws && ws.readyState === OPEN) this.transmit(ws, item);
    }
    this.items = [...this.items];
    this.changed();
  }

  /** انقطع الاتصال: اللي ينتظر ack يرجع ينتظر الاتصال */
  disconnected() {
    let any = false;
    for (const item of this.items) {
      if (item.state !== "sending") continue;
      item.state = "waiting";
      any = true;
    }
    if (any) {
      this.items = [...this.items];
      this.changed();
    }
  }

  /** ack أو prompt-ack أو error يخص عنصر في الصندوق. يرجع العنصر اللي تغيّر (أو null لو الحدث ما يخصه) */
  handle(event: ServerEvent): { item: OutboxItem; done: boolean } | null {
    const id = event.type === "ack" ? event.clientMsgId : event.type === "prompt-ack" ? event.clientId : event.type === "error" ? event.clientId : undefined;
    if (!id) return null;
    const item = this.items.find((i) => i.id === id);
    if (!item) return null;
    if (event.type === "error") {
      this.fail(item, event.message);
      return { item, done: false };
    }
    if (event.type === "ack" && !event.ok) {
      if (item.state !== "failed") this.fail(item, event.code === "stale" ? tx(STALE_MESSAGE, STALE_MESSAGE_EN) : event.error ?? "", event.code === "stale");
      return { item, done: false };
    }
    // تأكيد: انتهى (ack بعد خطأ ما يمسح العنصر الفاشل)
    if (item.state === "failed") return { item, done: false };
    this.remove(item.id);
    return { item, done: true };
  }

  remove(id: string): OutboxItem | undefined {
    const item = this.items.find((i) => i.id === id);
    if (!item) return undefined;
    this.items = this.items.filter((i) => i !== item);
    this.changed();
    return item;
  }

  private fail(item: OutboxItem, error: string, stale = false) {
    Object.assign(item, { state: "failed", error, ...(stale ? { stale: true } : {}) });
    this.items = [...this.items];
    this.changed();
  }

  private transmit(ws: NonNullable<Socket>, item: OutboxItem) {
    ws.send(JSON.stringify(item.cmd));
    item.state = "sending";
    item.sent = true;
  }

  private changed() {
    this.onChange(this.items);
  }
}
