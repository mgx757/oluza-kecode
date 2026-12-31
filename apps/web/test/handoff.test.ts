import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES, type HistoryEvent } from "@seework/shared";
import { HandoffLine } from "../src/Chat";
import { SettingsDialog } from "../src/Settings";
import { emptyState, reducer } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const handoff: Extract<HistoryEvent, { type: "handoff" }> = {
  type: "handoff", sessionId: "s", from: "codex", to: "grok", messages: 4, chars: 1234,
  text: '<seework_handoff from="codex" to="grok">\nالمهمة: صفحة الدخول\n</seework_handoff>',
};

describe("سطر نقل السياق", () => {
  it("يبيّن المحرّكين والعدد والحجم، والنص اللي انرسل بالضبط داخل تفاصيل تنفتح", () => {
    stubLang("ar");
    const html = renderToStaticMarkup(createElement(HandoffLine, { item: { kind: "handoff", key: "k", ...handoff } }));
    expect(html).toContain("<details");
    expect(html).toMatch(/<summary>انتقل السياق إلى Grok Build<\/summary>/);
    expect(html).toContain("من Codex. عدد الرسائل: 4، والحجم: ~1,234 حرف.");
    expect(html).toContain("المهمة: صفحة الدخول");
    expect(html).toContain("&lt;seework_handoff from=&quot;codex&quot; to=&quot;grok&quot;&gt;");
    stubLang("en");
    expect(renderToStaticMarkup(createElement(HandoffLine, { item: { kind: "handoff", key: "k", ...handoff, since: true } }))).toContain("What happened with Codex since it left.");
  });

  it("فشل الاستئناف: سطر الفرق السابق يتعلّم «ما وصل» والكامل يظهر بعده، وبعد إعادة التحميل نفس الشي", () => {
    const events: HistoryEvent[] = [{ ...handoff, since: true }, { ...handoff, replaces: true }];
    const feed = reducer(emptyState(), { type: "event", event: { type: "history", sessionId: "s", events } }).feeds.s!;
    expect(feed[0]).toMatchObject({ kind: "handoff", since: true, superseded: true });
    expect(feed[1]).toMatchObject({ kind: "handoff" });
    expect((feed[1] as { superseded?: true }).superseded).toBeUndefined();
    stubLang("en");
    const html = renderToStaticMarkup(createElement(HandoffLine, { item: feed[0] as Extract<typeof feed[number], { kind: "handoff" }> }));
    expect(html).toContain("Context didn’t reach Grok Build");
    expect(html).toContain("a full handoff replaced it");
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
    const on = renderToStaticMarkup(createElement(SettingsDialog, { ...base, preferences: { ...DEFAULT_PREFERENCES, handoff: true } }));
    expect(on).toContain("انقل سياق المحادثة إلى المحرّك الجديد");
    expect(on).toMatch(/<input type="checkbox" checked=""[^>]*>انقل سياق المحادثة/);
    const off = renderToStaticMarkup(createElement(SettingsDialog, { ...base, preferences: { ...DEFAULT_PREFERENCES, handoff: false } }));
    expect(off).not.toMatch(/<input type="checkbox" checked=""[^>]*>انقل سياق المحادثة/);
  });
});
