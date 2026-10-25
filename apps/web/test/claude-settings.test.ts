import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClaudeAuthInfo } from "@kecode/shared";
import { ClaudeSection, SCRUB_NOTE } from "../src/Settings";

const render = (info: ClaudeAuthInfo, extra: Partial<Parameters<typeof ClaudeSection>[0]> = {}) =>
  renderToStaticMarkup(createElement(ClaudeSection, { auth: { info, at: 0 }, keyTest: null, onClearKeyTest: () => {}, connected: true, send: () => true, ...extra }));

describe("قسم Claude في الإعدادات", () => {
  it("طريقة المفتاح: سطر إخفاء المتغيّرات السرية تحت حقل المفتاح؛ وما يظهر في طريقة الدخول", () => {
    const html = render({ mode: "apiKey", keySaved: false });
    expect(html).toContain(SCRUB_NOTE);
    expect(html.indexOf(SCRUB_NOTE)).toBeGreaterThan(html.indexOf('id="set-claude-key"'));
    expect(render({ mode: "claudeLogin", keySaved: false })).not.toContain(SCRUB_NOTE);
  });
});
