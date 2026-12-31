import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProjectTrustInfo, ServerEvent } from "@seework/shared";
import { FeedEntry } from "../src/Chat";
import { TrustDialog } from "../src/TrustDialog";
import { emptyState, reducer } from "../src/useServer";

const info = (extra: Partial<ProjectTrustInfo> = {}): ProjectTrustInfo => ({
  root: "D:/work/repo",
  decision: null,
  skills: 3,
  agents: 1,
  commands: 2,
  mcp: [
    { name: "db", kind: "stdio", command: "node db.js", envKeys: ["TOKEN"], state: "new" },
    { name: "web", kind: "http", url: "https://example.com/mcp", state: "changed" },
  ],
  strippedKeys: 4,
  oversize: [],
  ...extra,
});

const render = (i: ProjectTrustInfo) => renderToStaticMarkup(createElement(TrustDialog, { info: i, onDecide: () => {}, onClose: () => {} }));

describe("نافذة الثقة بالمجلد", () => {
  it("تعرض العدد والخوادم بأوامرها، وسطر الأوامر المضمّنة وعدد المفاتيح المحذوفة، والزرين", () => {
    const html = render(info());
    expect(html).toContain("3 Skills، وكيل واحد، 2 أوامر");
    expect(html).toContain("node db.js");
    expect(html).toContain("https://example.com/mcp");
    expect(html).toContain("TOKEN");
    expect(html).toContain("تغيّر أمره بعد موافقتك");
    expect(html).toContain("الأوامر المضمّنة (!) في المهارات معطّلة في المجلدات الموثوقة.");
    expect(html).toContain("4 مفاتيح ستُحذف");
    expect(html).toContain("أثق بهذا المجلد");
    expect(html).toContain("افتح بدون إعدادات المشروع");
  });

  it("hooks المشروع: الأمر كامل ومتى يشتغل وملفاته، وما عليها موافقة إلا الموافَق عليه", () => {
    const html = render(info({ mcp: [], hooks: [
      { key: "1", event: "PostToolUse", matcher: "Write|Edit", command: "node .claude/hooks/f.cjs --all", files: [".claude/hooks/f.cjs"], state: "changed" },
      { key: "2", event: "Stop", command: "npm test", files: ["package.json"], state: "approved" },
    ], unsupportedHooks: 2 }));
    for (const t of ["بعد كل أداة", "Write|Edit", "node .claude/hooks/f.cjs --all", "تغيّر بعد موافقتك", "عندما ينهي الوكيل دوره", "2 من الـ hooks نوعها لا يشغّله SeeWork.", "الـ hooks التي توافق عليها أدناه"]) expect(html).toContain(t);
    const boxes = html.match(/<input type="checkbox"[^>]*>/g)!;
    expect(boxes.map((b) => b.includes("checked"))).toEqual([false, true]);
  });

  it("خوادم MCP افتراضياً ما عليها موافقة (إلا الموافَق عليه بنفس الأمر)", () => {
    const html = render(info({ mcp: [{ name: "a", kind: "stdio", command: "a", state: "approved" }, { name: "b", kind: "stdio", command: "b", state: "new" }] }));
    const boxes = html.match(/<input type="checkbox"[^>]*>/g)!;
    expect(boxes[0]).toContain("checked");
    expect(boxes[1]).not.toContain("checked");
  });

  it("سكل أكبر من الحد يظهر اسمه، وبدون مفاتيح محذوفة ما يطلع سطرها", () => {
    const html = render(info({ oversize: ["huge"], strippedKeys: 0 }));
    expect(html).toContain("أكبر من الحد: huge");
    expect(html).not.toContain("ستُحذف");
  });
});

describe("سطر «تغيّرت إعدادات الثقة»", () => {
  it("action ينحفظ في المحادثة، والزر يطلع بس معه", () => {
    const withAction: ServerEvent = { type: "notice", sessionId: "s", text: "تغيّرت", action: "restart-engine" };
    const plain: ServerEvent = { type: "notice", sessionId: "s", text: "عادي" };
    let st = reducer(emptyState(), { type: "event", event: withAction });
    st = reducer(st, { type: "event", event: plain });
    const [a, b] = st.feeds.s;
    expect(a).toMatchObject({ kind: "notice", action: "restart-engine" });
    expect(b).not.toHaveProperty("action");
    const html = (item: (typeof st.feeds.s)[number]) => renderToStaticMarkup(createElement(FeedEntry, { item, sessionId: "s", send: () => true }));
    expect(html(a)).toContain("إعادة التشغيل الآن");
    expect(html(b)).not.toContain("إعادة التشغيل الآن");
  });
});
