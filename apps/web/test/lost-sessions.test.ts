import { describe, expect, it } from "vitest";
import { emptyUsage, type ServerEvent, type SessionInfo } from "@seework/shared";
import { LOST_MESSAGE, emptyState, reducer, type State } from "../src/useServer";

const session = (id: string, status: SessionInfo["status"]): SessionInfo => ({ id, cwd: "C:\tmp\p", workspace: { mode: "direct", originalDir: "C:\tmp\p", git: false }, engine: "claude-code", status, usage: emptyUsage(), createdAt: 0, lastActivity: 0 });
const ev = (event: ServerEvent) => ({ type: "event" as const, event });

function withSessions(): State {
  let s: State = emptyState();
  s = reducer(s, ev({ type: "session", session: session("a", "running") }));
  s = reducer(s, ev({ type: "session", session: session("b", "idle") }));
  s = reducer(s, ev({ type: "tool-request", sessionId: "a", request: { id: "r1", tool: "Bash", input: {} } }));
  return s;
}

describe("جلسات ضاعت بإعادة تشغيل الخادم", () => {
  it("الجلسة الغائبة من sync تتحول لمنقطعة: يتوقف مؤشر العمل وتُقفل الموافقات وتظهر الرسالة", () => {
    const s = reducer(withSessions(), ev({ type: "sync", sessionIds: ["b"] }));
    expect(s.lost).toEqual({ a: true });
    expect(s.sessions.a.status).toBe("idle");
    expect(s.sessions.b.status).toBe("idle");
    const feed = s.feeds.a;
    expect(feed.find((i) => i.kind === "request")).toMatchObject({ state: "cancelled" });
    expect(feed.at(-1)).toMatchObject({ kind: "error", text: LOST_MESSAGE });
    expect(LOST_MESSAGE).toBe("انقطعت الجلسة بسبب إعادة تشغيل الخادم");
  });

  it("الجلسة الموجودة في sync تبقى كما هي، وتكرار sync لا يكرر الرسالة", () => {
    const keep = reducer(withSessions(), ev({ type: "sync", sessionIds: ["a", "b"] }));
    expect(keep.lost).toEqual({});
    expect(keep.sessions.a.status).toBe("running");
    const once = reducer(withSessions(), ev({ type: "sync", sessionIds: [] }));
    const twice = reducer(once, ev({ type: "sync", sessionIds: [] }));
    expect(twice.feeds.a.filter((i) => i.kind === "error")).toHaveLength(1);
  });
});
