import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HistoryEvent } from "@kecode/shared";
import { HandoffLine } from "../src/Chat";
import { SettingsDialog } from "../src/Settings";
import { emptyState, reducer } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const handoff: Extract<HistoryEvent, { type: "handoff" }> = {
  type: "handoff", sessionId: "s", from: "codex", to: "grok", messages: 4, chars: 1234,
  text: '<kecode_handoff from="codex" to="grok">\nالمهمة: صفحة الدخول\n</kecode_handoff>',
};

describe("سطر نقل السياق", () => {
  it("يبيّن المحرّكين والعدد والحجم، والنص اللي انرسل بالضبط داخل تفاصيل تنفتح", () => {
    stubLang("ar");
    const html = renderToStaticMarkup(createElement(HandoffLine, { item: { kind: "handoff", key: "k", ...handoff } }));
    expect(html).toContain("<details");
    expect(html).toContain("انتقل السياق من Codex إلى Grok Build (4 رسالة، ~1,234 حرف)");
    expect(html).toContain("المهمة: صفحة الدخول");
    expect(html).toContain("&lt;kecode_handoff from=&quot;codex&quot; to=&quot;grok&quot;&gt;");
    stubLang("en");
    expect(renderToStaticMarkup(createElement(HandoffLine, { item: { kind: "handoff", key: "k", ...handoff, since: true } }))).toContain("Passed Grok Build what happened with Codex since it left");
  });

  it("إعادة تحميل المحادثة من السجل: سطر النقل يرجع بنصه، وحالة خروج الأمر ما لها سطر", () => {
    const state = reducer(emptyState(), { type: "event", event: { type: "history", sessionId: "s", events: [
      { type: "user-text", sessionId: "s", text: "كمّل" },
      handoff,
      { type: "command-exit", sessionId: "s", id: "c1", exitCode: 0 },
    ] } });
    const feed = state.feeds.s!;
    expect(feed.map((f) => f.kind)).toEqual(["user", "handoff"]);
    expect(feed[1]).toMatchObject({ from: "codex", to: "grok", text: handoff.text });
  });

  it("إعداد عام في الإعدادات يوقف النقل (مفعّل افتراضياً)", () => {
    stubLang("ar");
    const base = { sessions: [], engines: null, checking: false, theme: "dark" as const, onTheme: () => {}, alerts: { sound: true, volume: 0.5, notify: false }, onAlerts: () => {}, onRecheck: () => {},
      claudeAuth: null, keyTest: null, onClearKeyTest: () => {}, connected: true, send: () => true, trustList: { entries: [] }, onClose: () => {} };
    const on = renderToStaticMarkup(createElement(SettingsDialog, { ...base, preferences: { handoff: true } }));
    expect(on).toContain("انقل سياق المحادثة للمحرّك الجديد");
    expect(on).toMatch(/<input type="checkbox" checked=""[^>]*>انقل سياق المحادثة/);
    const off = renderToStaticMarkup(createElement(SettingsDialog, { ...base, preferences: { handoff: false } }));
    expect(off).not.toMatch(/<input type="checkbox" checked=""[^>]*>انقل سياق المحادثة/);
  });
});
