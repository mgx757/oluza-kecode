import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyUsage, type ServerEvent } from "@seework/shared";
import { FeedEntry } from "../src/Chat";
import { buildBlocks } from "../src/chatModel";
import { emptyState, reducer, type FeedItem } from "../src/useServer";

const ev = (event: ServerEvent) => ({ type: "event" as const, event });

describe("تفكير النموذج في المحادثة", () => {
  it("حدث assistant-thinking يصير عنصر thinking، ويرجع من السجل المحفوظ", () => {
    let s = emptyState();
    s = reducer(s, ev({ type: "assistant-thinking", sessionId: "a", text: "أفكّر" }));
    expect(s.feeds.a).toMatchObject([{ kind: "thinking", text: "أفكّر" }]);
    const replay = reducer(emptyState(), { type: "event", event: { type: "history", sessionId: "a", events: [{ type: "assistant-thinking", sessionId: "a", text: "من السجل" }] } as ServerEvent });
    expect(replay.feeds.a).toMatchObject([{ kind: "thinking", text: "من السجل" }]);
  });

  it("ينعرض مطوياً (details مقفل) بعنوان «التفكير»، وبالإنجليزي «Thinking»", () => {
    const item: FeedItem = { kind: "thinking", key: "k", text: "**خطة** قصيرة" };
    const html = renderToStaticMarkup(createElement(FeedEntry, { item, sessionId: "a", send: () => {} }));
    expect(html).toMatch(/^<details class="msg thinking"><summary>التفكير<\/summary>/);
    expect(html).not.toContain("open");
    expect(html).toContain("<strong>خطة</strong>");
    vi.stubGlobal("document", { documentElement: { lang: "en", dir: "ltr" } });
    try {
      expect(renderToStaticMarkup(createElement(FeedEntry, { item, sessionId: "a", send: () => {} }))).toContain("<summary>Thinking</summary>");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("نسخ الرد في نهاية الدور ما يشمل التفكير", () => {
    const feed: FeedItem[] = [
      { kind: "user", key: "u", text: "سؤال" },
      { kind: "thinking", key: "t", text: "تفكير داخلي" },
      { kind: "assistant", key: "r", text: "الجواب" },
      { kind: "turn", key: "d", costUsd: 0, usage: emptyUsage() } as FeedItem,
    ];
    const turn = buildBlocks(feed).find((b) => b.kind === "turn");
    expect(turn).toMatchObject({ reply: "الجواب" });
  });
});
