import { describe, expect, it } from "vitest";
import type { ClientCommand } from "@seework/shared";
import { LOST_UNCONFIRMED_MESSAGE, Outbox, SESSION_GONE_MESSAGE, STALE_MESSAGE, newMsgId } from "../src/outbox";
import { PromptTracker } from "../src/promptAck";
import { emptyState, reducer } from "../src/useServer";

const OPEN = 1;
const CLOSED = 3;
const socket = (readyState: number) => {
  const sent: Record<string, unknown>[] = [];
  return { readyState, sent, send: (d: string) => void sent.push(JSON.parse(d)) };
};
const alive = () => true;

function decision(box: Outbox, ws: ReturnType<typeof socket> | null, kind: "approve" | "reject", requestId = "r1") {
  const id = newMsgId();
  const cmd: ClientCommand = { type: kind, sessionId: "s1", id: requestId, clientMsgId: id };
  return box.add(ws, { id, sessionId: "s1", kind, cmd, requestId });
}

describe("صندوق الصادر", () => {
  it("معرّف الأمر: معرّف التبويب من crypto.randomUUID + عدّاد", () => {
    const a = newMsgId();
    const b = newMsgId();
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:\d+$/;
    expect(a).toMatch(uuid);
    expect(b.split(":")[0]).toBe(a.split(":")[0]);
    expect(Number(b.split(":")[1])).toBe(Number(a.split(":")[1]) + 1);
  });

  it("قرار والاتصال مقطوع: ينتظر، قرار واحد لكل بطاقة، وينرسل لما يرجع الاتصال بنفس المعرّف", () => {
    const box = new Outbox();
    const item = decision(box, socket(CLOSED), "approve");
    expect(item.state).toBe("waiting");
    expect(box.hasDecision("s1", "r1")).toBe(true);
    expect(box.hasDecision("s1", "r2")).toBe(false);
    const ws = socket(OPEN);
    box.flush(ws, true, alive);
    expect(ws.sent).toEqual([{ type: "approve", sessionId: "s1", id: "r1", clientMsgId: item.id }]);
    expect(box.list()[0]).toMatchObject({ state: "sending", sent: true });
    // ack: انتهى، والبطاقة تقبل قرار جديد (لو رجع طلب بنفس المعرّف)
    expect(box.handle({ type: "ack", clientMsgId: item.id, ok: true })).toMatchObject({ done: true });
    expect(box.list()).toEqual([]);
  });

  it("انرسل وانقطع قبل الـ ack: نفس الخادم ينعاد بنفس المعرّف؛ خادم أعيد تشغيله: «تأكد من المحادثة» بدون إعادة", () => {
    for (const same of [true, false]) {
      const box = new Outbox();
      const first = socket(OPEN);
      const item = decision(box, first, "reject");
      expect(first.sent).toHaveLength(1);
      box.disconnected();
      expect(box.list()[0]).toMatchObject({ state: "waiting", sent: true });
      const ws = socket(OPEN);
      box.flush(ws, same, alive);
      if (same) {
        expect(ws.sent).toEqual(first.sent);
        expect(box.list()[0]!.state).toBe("sending");
      } else {
        expect(ws.sent).toEqual([]);
        expect(box.list()[0]).toMatchObject({ state: "failed", error: LOST_UNCONFIRMED_MESSAGE });
        expect(box.hasDecision("s1", item.requestId!)).toBe(false);
      }
    }
  });

  it("خادم أعيد تشغيله: اللي ما انرسل أبداً ينرسل؛ وجلسة ما عادت موجودة تفشل", () => {
    const box = new Outbox();
    decision(box, null, "approve", "r1");
    const other = box.add(null, { id: newMsgId(), sessionId: "gone", kind: "prompt", cmd: { type: "prompt", sessionId: "gone", text: "hi" }, text: "hi" });
    const ws = socket(OPEN);
    box.flush(ws, false, (id) => id === "s1");
    expect(ws.sent).toHaveLength(1);
    expect(box.list().find((i) => i.id === other.id)).toMatchObject({ state: "failed", error: SESSION_GONE_MESSAGE });
  });

  it("قرار وصل بعد ما انحلّت الموافقة: «انحلّت قبل وصول قرارك»، وack بعد خطأ ما يمسح الفاشل", () => {
    const box = new Outbox();
    const item = decision(box, socket(OPEN), "approve");
    expect(box.handle({ type: "ack", clientMsgId: item.id, ok: false, error: "x", code: "stale" })).toMatchObject({ done: false });
    expect(box.list()[0]).toMatchObject({ state: "failed", stale: true, error: STALE_MESSAGE });
    const p = box.add(socket(OPEN), { id: newMsgId(), sessionId: "s1", kind: "prompt", cmd: { type: "prompt", sessionId: "s1", text: "t" }, text: "t" });
    box.handle({ type: "error", sessionId: "s1", message: "مرفوضة", clientId: p.id });
    box.handle({ type: "ack", clientMsgId: p.id, ok: true });
    expect(box.list().find((i) => i.id === p.id)).toMatchObject({ state: "failed", error: "مرفوضة" });
    expect(box.handle({ type: "ack", clientMsgId: "unknown", ok: true })).toBeNull();
    expect(box.remove(p.id)?.text).toBe("t");
  });

  it("رسالة انرسلت وانقطع قبل التأكيد: تنتقل للصندوق بنفس المعرّف والمربع ينمسح", async () => {
    const t = new PromptTracker();
    const ws = socket(OPEN);
    const p = t.send(ws, { type: "prompt", sessionId: "s1", text: "مرحبا" });
    expect(ws.sent[0]!.clientMsgId).toBe(ws.sent[0]!.clientId);
    const box = new Outbox();
    t.disconnected((cmd) => box.adopt({ id: cmd.clientId, sessionId: "s1", kind: "prompt", cmd, text: "مرحبا" }));
    await expect(p).resolves.toEqual({});
    expect(box.list()[0]).toMatchObject({ id: ws.sent[0]!.clientId, state: "waiting", sent: true });
    const again = socket(OPEN);
    box.flush(again, true, alive);
    expect(again.sent).toEqual(ws.sent);
  });

  it("الـ reducer: approval-unsubmitted يرجّع البطاقة تقبل قرار", () => {
    let st = reducer(emptyState(), { type: "event", event: { type: "tool-request", sessionId: "s1", request: { id: "r1", tool: "Bash", input: {} } } as never });
    st = reducer(st, { type: "approval-submitted", sessionId: "s1", id: "r1" });
    expect(st.feeds.s1![0]).toMatchObject({ submitted: true });
    st = reducer(st, { type: "approval-unsubmitted", sessionId: "s1", id: "r1" });
    expect(st.feeds.s1![0]).not.toHaveProperty("submitted", true);
  });
});

describe("بدء جلسة برسالتها الأولى: التأكيد", () => {
  it("التأكيد يحمل معرّف الجلسة الجديدة، والرفض بنفس المعرّف يرجّع رسالة الخادم، وhas يوجّه التأكيد لمتتبّعه", async () => {
    const starts = new PromptTracker();
    const prompts = new PromptTracker();
    const ws = socket(OPEN);
    const ok = starts.send(ws, { type: "start-session", cwd: "C:\\p", prompt: { text: "ابدأ" } });
    const sent = ws.sent[0]!;
    expect(sent).toMatchObject({ type: "start-session", prompt: { text: "ابدأ" } });
    expect(sent.clientMsgId).toBe(sent.clientId);
    const id = sent.clientId as string;
    expect(starts.has(id)).toBe(true);
    expect(prompts.has(id)).toBe(false);
    expect(starts.handle({ type: "prompt-ack", sessionId: "s-new", clientId: id })).toBe(true);
    await expect(ok).resolves.toEqual({ sessionId: "s-new" });
    expect(starts.has(id)).toBe(false);

    const bad = starts.send(ws, { type: "start-session", cwd: "C:\\p", prompt: { text: "ابدأ" } });
    const badId = ws.sent[1]!.clientId as string;
    starts.handle({ type: "error", message: "الرسالة فارغة.", clientId: badId });
    await expect(bad).rejects.toThrow("الرسالة فارغة.");
  });
});
