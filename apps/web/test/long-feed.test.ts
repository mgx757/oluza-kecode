import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FEED_WINDOW, blockKey, buildBlocks, feedWindowStart } from "../src/chatModel";
import { Feed } from "../src/Chat";
import type { FeedItem } from "../src/useServer";

const users = (n: number): FeedItem[] => Array.from({ length: n }, (_, i) => ({ kind: "user", key: `u${i}`, text: `رسالة ${i}` }));
const pending: FeedItem = { kind: "request", key: "r0", request: { id: "r0", tool: "Bash", input: { command: "npm install left-pad" } }, state: "pending" };
const render = (feed: FeedItem[]) => renderToStaticMarkup(createElement(Feed, { feed, sessionId: "a", cwd: "C:\p", engine: "claude-code", worktree: false, running: false, send: () => true }));

describe("محادثة طويلة: عرض آخر جزء فقط", () => {
  it("feedWindowStart: آخر limit كتلة، وتنزل لأقدم كتلة لازم تبقى (طلب معلّق)", () => {
    const blocks = buildBlocks(users(10));
    expect(feedWindowStart(blocks, 20, () => false)).toBe(0);
    expect(feedWindowStart(blocks, 4, () => false)).toBe(6);
    expect(feedWindowStart(blocks, 4, (k) => k === "u2")).toBe(2);
    expect(feedWindowStart(blocks, 4, (k) => k === "u8")).toBe(6);
    expect(blocks.map(blockKey).slice(0, 2)).toEqual(["u0", "u1"]);
  });

  it("محادثة قصيرة تنعرض كاملة بدون زر «عرض الأقدم»", () => {
    const html = render(users(5));
    expect(html).not.toContain("feed-earlier");
    expect(html).toContain("رسالة 0");
  });

  it(`أكثر من ${FEED_WINDOW} كتلة: آخرها بس وزر يقول كم مخفي`, () => {
    const html = render(users(FEED_WINDOW + 30));
    expect(html).toContain("عرض الأقدم (30 مخفية)");
    expect(html).not.toContain(">رسالة 29<");
    expect(html).toContain(">رسالة 30<");
    expect(html).toContain(`>رسالة ${FEED_WINDOW + 29}<`);
  });

  it("طلب موافقة معلّق قديم يبقى ظاهراً (التنقّل للموافقات المعلّقة يلقاه)", () => {
    const html = render([pending, ...users(FEED_WINDOW + 30)]);
    expect(html).toContain('id="card-r0"');
    expect(html).not.toContain("feed-earlier");
  });
});
