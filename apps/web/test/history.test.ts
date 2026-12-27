import { describe, expect, it } from "vitest";
import { emptyUsage, type ServerEvent, type SessionInfo } from "@seework/shared";
import { emptyState, reducer, type State } from "../src/useServer";

const session = (id: string, costUsd = 0.5): SessionInfo => ({ id, cwd: "C:\\tmp\\p", workspace: { mode: "direct", originalDir: "C:\\tmp\\p", git: true }, engine: "claude-code", status: "idle", usage: { ...emptyUsage(), costUsd }, createdAt: 1, lastActivity: 2 });
const ev = (event: ServerEvent) => ({ type: "event" as const, event });

describe("سجل الجلسة المحفوظ", () => {
  it("keeps approval submissions local until a server decision or refreshed history arrives", () => {
    const request = { type: "tool-request", sessionId: "a", request: { id: "r", tool: "Shell", input: { command: "pnpm test" } } } as const;
    const original = reducer(emptyState(), ev(request));
    const sent = reducer(original, { type: "approval-submitted", sessionId: "a", id: "r" });
    expect(sent.feeds.a[0]).toMatchObject({ state: "pending", submitted: true });
    const resolved = reducer(sent, ev({ type: "approval-resolved", sessionId: "a", id: "r", approved: false }));
    expect(resolved.feeds.a[0]).toMatchObject({ state: "rejected", submitted: undefined });
    const reloaded = reducer(sent, ev({ type: "history", sessionId: "a", events: [request] }));
    expect(reloaded.feeds.a[0]).toMatchObject({ state: "pending" });
    expect(reloaded.feeds.a[0]).not.toHaveProperty("submitted");
  });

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

  it("بطاقة تغييرات أمر shell ونتيجة التراجع ترجع من السجل، بمفتاح مختلف عن بطاقة الطلب", () => {
    let s: State = reducer(emptyState(), ev({ type: "session", session: session("a") }));
    s = reducer(
      s,
      ev({
        type: "history",
        sessionId: "a",
        events: [
          { type: "tool-request", sessionId: "a", request: { id: "r1", tool: "Shell", input: { command: "Set-Content a.txt x" } } },
          { type: "approval-resolved", sessionId: "a", id: "r1", approved: true },
          { type: "shell-changes", sessionId: "a", id: "r1", command: "Set-Content a.txt x", note: "changed", files: [{ path: "a.txt", status: "modified", before: "a\n", after: "x\n" }], trees: { before: "b".repeat(40), after: "c".repeat(40) } },
          { type: "shell-undone", sessionId: "a", id: "r1", ok: true, message: "رجّعت 1 ملف" },
        ],
      }),
    );
    const feed = s.feeds.a;
    expect(feed.map((i) => i.kind)).toEqual(["request", "shell"]);
    expect(feed[0]).toMatchObject({ key: "r1", state: "approved" });
    expect(feed[1]).toMatchObject({ key: "shell-r1", note: "changed", files: [{ path: "a.txt" }], undo: { ok: true } });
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
