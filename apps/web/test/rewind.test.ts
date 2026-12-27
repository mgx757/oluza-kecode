import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClientCommand, ServerEvent } from "@seework/shared";
import { FeedEntry } from "../src/Chat";
import { emptyState, reducer, type FeedItem } from "../src/useServer";
import { RewindDialog } from "../src/Workspace";

const ev = (event: ServerEvent) => ({ type: "event" as const, event });

describe("رجوع الملفات لما قبل الرسالة", () => {
  it("user-text بنقطة رجوع يحفظ معرّفها في عنصر المستخدم، وبدونها ما فيه", () => {
    let s = emptyState();
    s = reducer(s, ev({ type: "user-text", sessionId: "a", text: "عدّل", checkpoint: { id: "cp1", tree: "a".repeat(40) } }));
    s = reducer(s, ev({ type: "user-text", sessionId: "a", text: "بدون" }));
    expect(s.feeds.a[0]).toMatchObject({ kind: "user", checkpoint: "cp1" });
    expect(s.feeds.a[1]).not.toHaveProperty("checkpoint");
  });

  it("زر الرجوع يظهر لرسالة لها نقطة رجوع، يرسل rewind-files بدون ملفات (تأكيد أولاً)، ومعطّل والدور شغّال", () => {
    const sent: ClientCommand[] = [];
    const item: FeedItem = { kind: "user", key: "u", text: "عدّل", checkpoint: "cp1" };
    const html = renderToStaticMarkup(createElement(FeedEntry, { item, sessionId: "a", send: (c) => sent.push(c) }));
    expect(html).toContain('class="msg-rewind icon-btn small"');
    expect(html).toContain('aria-label="رجّع الملفات لحالتها قبل هذي الرسالة"');
    expect(html).not.toMatch(/msg-rewind[^>]*disabled/);
    const running = renderToStaticMarkup(createElement(FeedEntry, { item, sessionId: "a", running: true, send: () => {} }));
    expect(running).toMatch(/<button[^>]*disabled=""[^>]*title="أوقف الدور الحالي أول"/);
    const plain = renderToStaticMarkup(createElement(FeedEntry, { item: { kind: "user", key: "v", text: "x" }, sessionId: "a", send: () => {} }));
    expect(plain).not.toContain("msg-rewind");
  });

  it("نافذة التأكيد: الملفات وتنبيه إن المحادثة ما ترجع، وبدون ملفات ما فيه زر ترجيع", () => {
    const html = renderToStaticMarkup(createElement(RewindDialog, { confirm: { type: "rewind-confirm", sessionId: "a", checkpoint: "cp1", files: ["a.txt", "src/new.ts"] }, onConfirm: () => {}, onClose: () => {} }));
    expect(html).toContain("ترجيع 2 ملفات");
    expect(html).toContain("src/new.ts");
    expect(html).toContain("المحادثة ما ترجع");
    expect(html).toContain("رجّع الملفات</button>");
    const empty = renderToStaticMarkup(createElement(RewindDialog, { confirm: { type: "rewind-confirm", sessionId: "a", checkpoint: "cp1", files: [] }, onConfirm: () => {}, onClose: () => {} }));
    expect(empty).toContain("ما تغيّر أي ملف");
    expect(empty).not.toContain("رجّع الملفات</button>");
  });
});
