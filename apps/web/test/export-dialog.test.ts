import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ArmDelay } from "../src/armDelay";
import { Feed } from "../src/Chat";
import { seeworkCommand } from "../src/commands";
import { reportPage } from "../src/ExportDialog";
import type { FeedItem } from "../src/useServer";

const feed = (item: FeedItem) =>
  renderToStaticMarkup(createElement(ArmDelay.Provider, { value: 0 }, createElement(Feed, { feed: [item], sessionId: "s", cwd: "D:\\a", engine: "claude-code", worktree: false, running: false, send() {} })));

describe("تصدير المحادثة ورسائل الوكلاء", () => {
  it("/export أمر من أوامر SeeWork", () => expect(seeworkCommand("export")).toBe("export"));

  it("صفحة HTML: عنوان آمن، واتجاه حسب اللغة، وبدون سكربتات", () => {
    const page = reportPage({ title: `</title><script>x</script>`, lang: "ar" }, "<h1>a</h1>");
    expect(page).toContain('<html lang="ar" dir="rtl">');
    expect(page).toContain("default-src 'none'");
    expect(page).not.toContain("<script>");
  });

  it("بطاقة الرسالة: النص كامل، وتنبيه لو المحادثة الثانية بوصول كامل", () => {
    const card = (access: string): FeedItem => ({ kind: "request", key: "r", state: "pending", request: { id: "r", tool: "MessageChat", input: { chat: "Cart", engine: "Codex", access, message: "<b>hi</b>" } } });
    const html = feed(card("full"));
    expect(html).toContain("رسالة إلى محادثة أخرى");
    expect(html.replace(/<[^>]+>/g, "")).toContain("&lt;b&gt;hi&lt;/b&gt;");
    expect(html).toContain("بوصول كامل");
    expect(feed(card("partial"))).not.toContain("بوصول كامل");
  });

  it("رسالة من وكيل ما تنعرض كأنها من المستخدم", () => {
    expect(feed({ kind: "user", key: "u", text: "hello", from: "Build checkout" })).toContain("من وكيل محادثة «Build checkout»");
  });
});
