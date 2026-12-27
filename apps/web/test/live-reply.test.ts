import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { Feed } from "../src/Chat";
import { liveReplies, LiveReplyStore } from "../src/liveReply";
import { stickAfterScroll } from "../src/useStickToEnd";
import type { FeedItem } from "../src/useServer";

const delta = (at: number, text: string): ServerEvent => ({ type: "assistant-delta", sessionId: "s", at, text });
const final = (text: string, sub?: string): ServerEvent => ({ type: "assistant-text", sessionId: "s", text, ...(sub ? { sub } : {}) });
const idle = { type: "session", session: { id: "s", status: "idle" } } as unknown as ServerEvent;

describe("الرد وهو ينكتب", () => {
  it("الأجزاء تنضم بترتيبها، والبداية من صفر نص جديد", () => {
    const store = new LiveReplyStore();
    expect(store.handle(delta(0, "أهلاً"))).toBe(true);
    store.handle(delta(5, " وسهلاً"));
    expect(store.get("s")).toEqual({ text: "أهلاً وسهلاً" });
    store.handle(delta(0, "غيره"));
    expect(store.get("s")).toEqual({ text: "غيره" });
  });

  it("اتصال فاته أول النص: ما يعرض نصاً مبتوراً، وينتظر النهائي", () => {
    const store = new LiveReplyStore();
    store.handle(delta(40, "نص من الوسط"));
    expect(store.get("s")).toBeUndefined();
    store.handle(delta(0, "ab"));
    store.handle(delta(9, "zz"));
    expect(store.get("s")).toBeUndefined();
  });

  it("النهائي يحل محله وما يبلعه المخزن، ونص الوكيل الفرعي ما يلمسه", () => {
    const store = new LiveReplyStore();
    store.handle(delta(0, "نص"));
    expect(store.handle(final("فرعي", "d1"))).toBe(false);
    expect(store.get("s")).toEqual({ text: "نص" });
    expect(store.handle(final("نص كامل"))).toBe(false);
    expect(store.get("s")).toEqual({ text: "نص كامل", done: true });
    store.handle(idle);
    expect(store.get("s")).toBeUndefined();
  });

  it("رد ما انبث: النهائي ما ينشئ له شي", () => {
    const store = new LiveReplyStore();
    store.handle(final("كامل"));
    expect(store.get("s")).toBeUndefined();
  });
});

describe("عرضه في المحادثة", () => {
  afterEach(() => void liveReplies.handle(idle));
  const feed = (items: FeedItem[]) => renderToStaticMarkup(createElement(Feed, { feed: items, sessionId: "s", cwd: "/p", engine: "claude-code", worktree: false, running: true, send: () => true }));
  const user = { kind: "user", key: "u", text: "سؤال" } as FeedItem;

  it("ينعرض والدور شغّال، والحالة «يكتب»", () => {
    expect(feed([user])).toContain("يفكّر");
    liveReplies.handle(delta(0, "جواب **أول**"));
    const html = feed([user]);
    expect(html).toContain("data-live-reply");
    expect(html).toContain("<strong>أول</strong>");
    expect(html).toContain("يكتب");
  });

  it("لما يظهر النهائي في المحادثة ما يتكرر", () => {
    liveReplies.handle(delta(0, "جواب"));
    liveReplies.handle(final("جواب كامل"));
    expect(feed([user])).toContain("data-live-reply");
    const html = feed([user, { kind: "assistant", key: "a", text: "جواب كامل" }]);
    expect(html).not.toContain("data-live-reply");
    expect(html.match(/جواب كامل/g)).toHaveLength(1);
  });
});

describe("المتابعة لآخر المحادثة", () => {
  it("عند الآخر يتابع، ولو طلع المستخدم يوقف، والنزول المتحرك ما ينحسب طلوعاً", () => {
    expect(stickAfterScroll({ top: 0, height: 2000 }, { top: 1450, height: 2000, view: 500 })).toBe(true);
    expect(stickAfterScroll({ top: 1500, height: 2000 }, { top: 900, height: 2000, view: 500 })).toBe(false);
    expect(stickAfterScroll({ top: 900, height: 2000 }, { top: 1100, height: 2000, view: 500 })).toBeNull();
    // المحتوى قصر (بطاقة انطوت): مو المستخدم اللي طلع
    expect(stickAfterScroll({ top: 1500, height: 2600 }, { top: 1300, height: 2300, view: 500 })).toBeNull();
    // المحادثة تنفتح والمستخدم ما لمسها: تمرير لفوق مو منه، فما يوقف المتابعة
    expect(stickAfterScroll({ top: 900, height: 2000 }, { top: 300, height: 2600, view: 400 }, true)).toBeNull();
    expect(stickAfterScroll({ top: 900, height: 2000 }, { top: 300, height: 2600, view: 400 })).toBe(false);
  });
});
