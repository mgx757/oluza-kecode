import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// الخطأ خلف علامة «!»: نعرضه مفتوح عشان نشوف أزراره
vi.mock("../src/AlertMark", () => ({ AlertMark: (p: { children: unknown }) => p.children }));
import { Feed } from "../src/Chat";
import { retryableError } from "../src/TurnStatus";
import type { FeedItem } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const user: FeedItem = { kind: "user", key: "u1", text: "fix it" };
const fail = (text: string, key = "e1"): FeedItem => ({ kind: "error", key, text, engineFailure: true });
const LOST = "connect ECONNRESET";
const feed = (items: FeedItem[], extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(Feed, { feed: items, sessionId: "s", cwd: "/p", engine: "codex", worktree: false, running: false, canRetry: true, send: () => {}, ...extra } as never));

describe("زر إعادة المحاولة", () => {
  it("يطلع تحت خطأ مؤقت بس، وتحت آخر واحد", () => {
    expect(retryableError([user, fail(LOST)])).toBe("e1");
    expect(retryableError([user, fail(LOST), { kind: "notice", key: "n", text: "x" } as FeedItem])).toBe("e1");
    expect(retryableError([user, fail(LOST), { ...user, key: "u2" }])).toBeNull();
    expect(retryableError([user, fail(LOST), { kind: "assistant", key: "a", text: "done" } as FeedItem])).toBeNull();
    // ما فيه رسالة تنعاد، أو خطأ من SeeWork نفسه، أو خطأ يحتاج تسجيل دخول
    expect(retryableError([fail(LOST)])).toBeNull();
    expect(retryableError([user, { kind: "error", key: "k", text: LOST } as FeedItem])).toBeNull();
    expect(retryableError([user, fail("Please run /login: authentication required")])).toBeNull();
  });

  it("في المحادثة: يختفي والدور شغّال أو الجلسة ما تقبل رسائل", () => {
    stubLang("en");
    expect(feed([user, fail(LOST)])).toContain("Try again");
    expect(feed([user, fail(LOST)], { running: true })).not.toContain("Try again");
    expect(feed([user, fail(LOST)], { canRetry: false })).not.toContain("Try again");
  });
});

describe("حالة الدور الشغّال", () => {
  it("يفكّر، ينتظر الشبكة، أو ساكت", () => {
    stubLang("en");
    expect(feed([user], { running: true })).toContain("is thinking…");
    expect(feed([user, { kind: "tool", key: "t", tool: "Bash", summary: "ls" } as FeedItem], { running: true })).toContain("is working…");
    const waiting = feed([user], { running: true, networkWait: true, networkRetryAt: Date.now() + 45_000, quietSince: Date.now() });
    expect(waiting).toContain("Connection lost");
    expect(waiting).toContain("Try now");
    expect(waiting).not.toContain("No activity");
    // المحرّك يعيد الاتصال بنفسه: ما فيه محاولة نقدر نقدّمها
    expect(feed([user], { running: true, networkWait: true })).not.toContain("Try now");
    const quiet = feed([user], { running: true, quietSince: Date.now() - 240_000 });
    expect(quiet).toContain("No activity for");
    expect(quiet).toContain("Stop");
    expect(quiet).toContain("may be stuck");
    expect(quiet).not.toContain("is thinking");
  });
});
