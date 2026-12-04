import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isPendingApproval, pendingCardKeys, type RequestItem } from "../src/chatModel";
import { adjacentApproval, PendingApprovalBar } from "../src/PendingApprovalBar";
import { num } from "../src/sessionUi";
import { emptyState, reducer, type FeedItem } from "../src/useServer";

const read = (key: string): RequestItem => ({ key, kind: "request", state: "pending", request: { id: key, tool: "Read", input: { file_path: "notes.md" } } });
const question: FeedItem = { key: "q", kind: "question", state: "pending", questions: [] };
const render = (feed: FeedItem[], lock: string | null = null) => renderToStaticMarkup(createElement(PendingApprovalBar, { feed, cwd: process.cwd(), lock, onApprove() {} }));

describe("Pending approval bar", () => {
  it("counts individual requests and navigates to the actual grouped card", () => {
    const feed = [{ ...read("first"), state: "approved" } as const, read("second"), read("third"), question];
    expect(pendingCardKeys(feed, isPendingApproval)).toEqual(["first"]);
    const html = render(feed);
    expect(html).toContain(`<strong>${num(2)}</strong>`);
    expect(html).toMatch(/aria-label="الانتقال إلى الموافقة المعلّقة"[^>]*><svg/);
    expect(html).not.toContain("الموافقة المعلّقة السابقة");
  });

  it("wraps in both directions and skips a target that has resolved", () => {
    const keys = ["first", "last"];
    expect(adjacentApproval(keys, null, 1)).toBe("first");
    expect(adjacentApproval(keys, "first", -1)).toBe("last");
    expect(adjacentApproval(keys, "last", 1)).toBe("first");
    expect(adjacentApproval(keys, "resolved", -1)).toBe("last");
    expect(adjacentApproval([], null, 1)).toBeUndefined();
    const html = render([read("first"), question, read("last")], "غير متصل");
    expect(html).toMatch(/aria-label="الموافقة المعلّقة السابقة"[^>]*><svg/);
    expect(html).toMatch(/aria-label="الموافقة المعلّقة التالية"[^>]*><svg/);
    expect(html).toMatch(/class="[^"]*approval-action approve"[^>]*disabled=""/);
  });

  it.each([
    { approved: true },
    { approved: false },
    { approved: false, cancelled: true },
    { approved: false, cancelled: true, restart: true },
  ])("hides the last request after resolution %j", (result) => {
    const state = reducer(emptyState(), { type: "event", event: { type: "tool-request", sessionId: "s", request: read("r").request } });
    expect(render(state.feeds.s)).toContain("pending-approval-bar");
    const done = reducer(state, { type: "event", event: { type: "approval-resolved", sessionId: "s", id: "r", ...result } });
    expect(render([...done.feeds.s, question])).toBe("");
  });

  it("hides locally submitted decisions while waiting for the response", () => {
    expect(render([{ ...read("r"), submitted: true }, question])).toBe("");
  });
});
