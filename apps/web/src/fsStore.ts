import type { ClientCommand, FsCommand, FsEvent, ServerEvent } from "@seework/shared";

/**
 * طلبات ملفات مساحة العمل: كل أمر fs-* له reqId، والرد بنفس المعرّف يحل الوعد.
 * خارج الـ reducer (مثل الطرفيات): الردود للطالب فقط وما لها مكان في حالة التطبيق.
 */

export const FS_TIMEOUT_MS = 30_000;

type Send = (cmd: ClientCommand) => boolean;
/** أمر بدون reqId (المخزن يضيفه) */
export type FsRequest = { [K in FsCommand["type"]]: Omit<Extract<FsCommand, { type: K }>, "reqId"> }[FsCommand["type"]];
/** نوع الرد لكل أمر */
export type FsReply<C extends FsRequest> = C["type"] extends "fs-list" ? Extract<FsEvent, { type: "fs-list" }> : C["type"] extends "fs-read" ? Extract<FsEvent, { type: "fs-file" }> : C["type"] extends "fs-write" ? Extract<FsEvent, { type: "fs-saved" }> : Extract<FsEvent, { type: "fs-status" }>;

const FS_EVENTS = new Set(["fs-list", "fs-file", "fs-saved", "fs-status"]);

export class FsStore {
  private seq = 0;
  private pending = new Map<string, { resolve: (e: FsEvent) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private send: Send | null = null;

  setSender(send: Send | null) {
    this.send = send;
  }

  request<C extends FsRequest>(cmd: C): Promise<FsReply<C>> {
    const reqId = `fs${++this.seq}`;
    return new Promise((resolve, reject) => {
      if (!this.send || !this.send({ ...cmd, reqId } as ClientCommand)) return reject(new Error("غير متصل بالخادم."));
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error("الخادم ما رد."));
      }, FS_TIMEOUT_MS);
      this.pending.set(reqId, { resolve: resolve as (e: FsEvent) => void, reject, timer });
    });
  }

  /** يرجع true لو الحدث رد ملفات (ولو ما له طلب معلّق) */
  handle(e: ServerEvent): boolean {
    if (!FS_EVENTS.has(e.type)) return false;
    const ev = e as FsEvent;
    const p = this.pending.get(ev.reqId);
    if (p) {
      clearTimeout(p.timer);
      this.pending.delete(ev.reqId);
      p.resolve(ev);
    }
    return true;
  }

  /** انقطع الاتصال: الطلبات المعلّقة ما راح يجيها رد */
  disconnected() {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("انقطع الاتصال بالخادم."));
      this.pending.delete(id);
    }
  }
}

export const fsStore = new FsStore();
