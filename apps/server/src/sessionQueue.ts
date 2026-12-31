import { randomUUID } from "node:crypto";
import { MAX_QUEUE, MAX_QUEUED_CHARS, PLAN_READ_ONLY, type AgentSender, type QueuedPrompt } from "@seework/shared";
import type { SavedAttachment } from "./engines/types.js";
import { normalizeModel } from "./sessionSupport.js";
import type { Session } from "./session.js";
import { autoCompact } from "./sessionContext.js";

export function queueChanged(s: Session) {
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
}

export function queuedText(s: Session, text: unknown): string {
  const t = String(text ?? "").trim();
  if (!t) throw new Error("الرسالة فارغة.");
  if (t.length > MAX_QUEUED_CHARS) throw new Error("الرسالة أطول من الحد.");
  if (s.planning && /^\s*[!/]/.test(t)) throw new Error(PLAN_READ_ONLY);
  return t;
}

/** يضيف رسالة لآخر القائمة ويرجع معرّفها؛ لو الجلسة فاضية تنرسل على طول. from = أرسلها وكيل محادثة ثانية */
export function queueAdd(s: Session, text: unknown, model?: unknown, from?: AgentSender, files?: SavedAttachment[]): string {
  if (s.queue.length >= MAX_QUEUE) throw new Error(`أقصى عدد ${MAX_QUEUE} رسالة في الانتظار.`);
  const item: QueuedPrompt = { id: randomUUID(), text: s.queuedText(text), createdAt: Date.now() };
  const m = normalizeModel(model);
  if (m) item.model = m;
  if (from) item.from = from;
  if (files?.length) item.files = files.map(({ name, mime, path }) => ({ name, mime, path }));
  s.queue.push(item);
  s.log.info("أُضيفت رسالة إلى قائمة الانتظار", { data: { chars: item.text.length, queued: s.queue.length } });
  s.queueChanged();
  s.drainQueue();
  return item.id;
}

export function queueUpdate(s: Session, id: unknown, patch: { text?: unknown; model?: unknown }) {
  const item = s.queue.find((q) => q.id === id);
  if (!item) throw new Error("الرسالة لم تعد في الانتظار (ربما أُرسلت).");
  if (patch.text !== undefined) item.text = s.queuedText(patch.text);
  if (patch.model !== undefined) {
    const m = normalizeModel(patch.model);
    if (m) item.model = m;
    else delete item.model;
  }
  s.queueChanged();
}

export function queueRemove(s: Session, id: unknown) {
  const before = s.queue.length;
  s.queue = s.queue.filter((q) => q.id !== id);
  if (s.queue.length !== before) {
    if (!s.queue.length) s.queuePaused = false;
    s.queueChanged();
  }
}

export function queueClear(s: Session) {
  if (!s.queue.length && !s.queuePaused) return;
  s.log.info("مسح المستخدم قائمة الانتظار", { data: { queued: s.queue.length } });
  s.queue = [];
  s.queuePaused = false;
  s.queueChanged();
}

export function queueResume(s: Session) {
  if (!s.queuePaused) return;
  s.queuePaused = false;
  s.queueChanged();
  s.drainQueue();
}

/** يرسل أول رسالة في القائمة لو الجلسة جاهزة؛ فشل الإرسال يرجعها مكانها ويوقف القائمة */
export function drainQueue(s: Session) {
  if (autoCompact(s)) return;
  if (!s.queue.length || s.queuePaused || s.queueBlocked) return;
  const next = s.queue.shift()!;
  s.draining = true;
  s.queueChanged();
  s.log.info("أُرسلت رسالة من قائمة الانتظار", { data: { chars: next.text.length, left: s.queue.length } });
  void (async () => {
    try {
      if (next.model && next.model !== s.model && s.adapter.setModel) s.setModel(next.model);
      if (next.from) await s.track(() => s.submit(next.text, [], false, [], next.from));
      else if (next.files?.length) {
        // رسالة توجيه رجعت للانتظار: مرفقاتها محفوظة من قبل
        const files: SavedAttachment[] = next.files;
        if (s.planning && /^\s*[!/]/.test(next.text)) throw new Error(PLAN_READ_ONLY);
        await s.track(() => s.submit(next.text, [], false, files));
      } else await s.send(next.text);
    } catch (err) {
      s.log.warn("تعذّر إرسال رسالة من قائمة الانتظار", { err });
      if (!s.closed) {
        s.queue.unshift(next);
        s.queuePaused = true;
        s.publish({ type: "error", sessionId: s.id, message: `لم تُرسل الرسالة التي في الانتظار، وأُوقفت القائمة: ${(err as Error).message}` });
      }
    } finally {
      s.draining = false;
      if (!s.closed) s.queueChanged();
    }
  })();
}
