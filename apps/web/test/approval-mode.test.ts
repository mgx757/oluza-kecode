import { afterEach, describe, expect, it, vi } from "vitest";
import { ackFullAccess, defaultApprovalMode, needsFullAccessConfirm, sessionMode } from "../src/approvalMode";
import type { ServerEvent } from "@seework/shared";
import { emptyState, reducer, type State } from "../src/useServer";

afterEach(() => vi.unstubAllGlobals());

const stubStorage = () => {
  const data: Record<string, string> = {};
  vi.stubGlobal("localStorage", { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: () => {} });
  return data;
};

describe("وضع الموافقات في الواجهة", () => {
  it("new chats start with partial access, unless the agent's settings say otherwise", () => {
    const data = stubStorage();
    expect(defaultApprovalMode()).toBe("partial");
    expect(defaultApprovalMode("codex")).toBe("partial");
    data["seework.agentDefaults"] = JSON.stringify({ codex: { mode: "partial" }, opencode: { mode: "yolo" } });
    expect(defaultApprovalMode("codex")).toBe("partial");
    expect(defaultApprovalMode("opencode")).toBe("partial");
  });

  it("saved chats keep their own mode; none saved means partial", () => {
    expect(sessionMode({})).toBe("partial");
    expect(sessionMode({ approvalMode: "partial" })).toBe("partial");
    expect(sessionMode({ approvalMode: "full" })).toBe("full");
  });

  it("الوصول الكامل يطلب تأكيداً مرة وحدة لكل جلسة", () => {
    stubStorage();
    expect(needsFullAccessConfirm("s1", "partial")).toBe(false);
    expect(needsFullAccessConfirm("s1", "full")).toBe(true);
    ackFullAccess("s1");
    expect(needsFullAccessConfirm("s1", "full")).toBe(false);
    expect(needsFullAccessConfirm("s2", "full")).toBe(true);
  });

  it("approval-resolved مع auto يعلّم البطاقة «وافق تلقائياً»", () => {
    let s: State = emptyState();
    const ev = (event: ServerEvent) => (s = reducer(s, { type: "event", event }));
    ev({ type: "tool-request", sessionId: "x", request: { id: "r1", tool: "Bash", input: { command: "npm test" } } });
    ev({ type: "tool-request", sessionId: "x", request: { id: "r2", tool: "Bash", input: { command: "rm -rf a" } } });
    ev({ type: "approval-resolved", sessionId: "x", id: "r1", approved: true, auto: true });
    ev({ type: "approval-resolved", sessionId: "x", id: "r2", approved: true });
    const [a, b] = s.feeds.x;
    expect(a).toMatchObject({ kind: "request", state: "approved", auto: true });
    expect(b).toMatchObject({ kind: "request", state: "approved" });
    expect("auto" in b).toBe(false);
  });
});
