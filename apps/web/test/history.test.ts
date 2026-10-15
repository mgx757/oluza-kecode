import { describe, expect, it } from "vitest";
import { emptyUsage, type ServerEvent, type SessionInfo } from "@kecode/shared";
import { emptyState, reducer, type State } from "../src/useServer";

const session = (id: string, costUsd = 0.5): SessionInfo => ({ id, cwd: "C:\\tmp\\p", engine: "claude-code", status: "idle", usage: { ...emptyUsage(), costUsd }, createdAt: 1, lastActivity: 2 });
const ev = (event: ServerEvent) => ({ type: "event" as const, event });

describe("سجل الجلسة المحفوظ", () => {
  it("history يبني المحادثة كاملة: رسالة المستخدم، والملغى بإعادة التشغيل، والسطر التوضيحي، والتعديل المقطوع", () => {
    let s: State = reducer(emptyState(), ev({ type: "session", session: session("a") }));
    s = reducer(
      s,
      ev({
        type: "history",
        sessionId: "a",
        events: [
          { type: "user-text", sessionId: "a", text: "مرحبا", files: [{ name: "x.png", path: "C:\\tmp\\x.png" }, { name: "old.txt", path: "C:\\tmp\\old.txt", missing: true }] },
          { type: "tool-request", sessionId: "a", request: { id: "r1", tool: "Bash", input: { command: "ls" } } },
          { type: "edit-request", sessionId: "a", edit: { id: "e1", tool: "Write", filePath: "big.txt", before: "", after: "", truncated: { added: 9, removed: 0, newFile: true } } },
          { type: "approval-resolved", sessionId: "a", id: "e1", approved: true },
          { type: "turn-done", sessionId: "a", usage: { ...emptyUsage(), costUsd: 0.1 }, turnCostUsd: 0.1 },
          { type: "notice", sessionId: "a", text: "انقطع الدور بسبب إعادة تشغيل الخادم." },
          { type: "approval-resolved", sessionId: "a", id: "r1", approved: false, cancelled: true, restart: true },
        ],
      }),
    );
    const feed = s.feeds.a;
    expect(feed.map((i) => i.kind)).toEqual(["user", "request", "edit", "turn", "notice"]);
    expect(feed[0]).toMatchObject({ text: "مرحبا", files: [{ name: "x.png" }, { name: "old.txt", missing: true }] });
    expect(feed[1]).toMatchObject({ state: "restart" });
    expect(feed[2]).toMatchObject({ state: "approved", edit: { truncated: { added: 9 } } });
    expect(s.loaded.a).toBe(true);
    // تكلفة الجلسة الحالية ما تتغير بأحداث قديمة
    expect(s.sessions.a.usage.costUsd).toBe(0.5);
  });

  it("history يستبدل ما عند الواجهة (ما يكرر)، وsync يخلي السجل يُطلب من جديد", () => {
    let s: State = reducer(emptyState(), ev({ type: "session", session: session("a") }));
    s = reducer(s, ev({ type: "assistant-text", sessionId: "a", text: "رد" }));
    const h = ev({ type: "history", sessionId: "a", events: [{ type: "assistant-text", sessionId: "a", text: "رد" }] });
    s = reducer(reducer(s, h), h);
    expect(s.feeds.a).toHaveLength(1);
    s = reducer(s, ev({ type: "sync", sessionIds: ["a"] }));
    expect(s.loaded).toEqual({});
    expect(s.lost).toEqual({});
  });

  it("session-deleted يشيل الجلسة، وforget يشيل المنقطعة محلياً", () => {
    let s: State = reducer(emptyState(), ev({ type: "session", session: session("a") }));
    s = reducer(s, ev({ type: "session", session: session("b") }));
    s = reducer(s, ev({ type: "session-deleted", sessionId: "a" }));
    expect(Object.keys(s.sessions)).toEqual(["b"]);
    s = reducer(s, ev({ type: "sync", sessionIds: [] }));
    expect(s.lost).toEqual({ b: true });
    s = reducer(s, { type: "forget", sessionId: "b" });
    expect(s).toEqual(emptyState());
  });
});
