import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CodexAuthInfo } from "@seework/shared";
import { CodexSection } from "../src/CodexAccount";

const html = (info: CodexAuthInfo) => renderToStaticMarkup(createElement(CodexSection, { state: { info }, connected: true, send: () => true }));

describe("حساب Codex", () => {
  it("حساب ChatGPT: الخيارين بدون حقل مفتاح", () => {
    const out = html({ mode: "chatgpt", keySaved: false });
    expect(out).toContain("حساب ChatGPT");
    expect(out).toContain("مفتاح API");
    expect(out).not.toContain("set-codex-key");
  });
  it("مفتاح API: حقل مخفي، وآخر 4 أحرف بس من المحفوظ، وزر الحذف لما يكون محفوظ", () => {
    expect(html({ mode: "apiKey", keySaved: false })).not.toContain("حذف المفتاح");
    const out = html({ mode: "apiKey", keySaved: true, keyHint: "wxyz" });
    expect(out).toContain('type="password"');
    expect(out).toContain("••••wxyz");
    expect(out).toContain("حذف المفتاح");
  });
});
