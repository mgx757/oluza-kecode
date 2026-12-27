import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES, type Preferences, type SessionInfo } from "@seework/shared";
import { ContextCard, contextPercent } from "../src/ContextCard";
import { AutoCompactSection } from "../src/Settings";
import { QuestionPanel } from "../src/QuestionPanel";
import { FeedEntry } from "../src/Chat";
import { statusAlerts } from "../src/useAlerts";

vi.stubGlobal("document", { documentElement: { lang: "ar", dir: "rtl", dataset: {} } });

const panel = (page: number, answered: boolean[], showSend = true) =>
  renderToStaticMarkup(createElement(QuestionPanel, { page, answered, arming: false, showSend, canSend: answered.every(Boolean), onPage: () => {}, onSend: () => {}, children: "محتوى" }));

describe("نافذة السؤال", () => {
  it("كل سؤال في صفحة: رجوع والتالي، والإرسال في الأخيرة بس", () => {
    const first = panel(0, [false, false, false]);
    expect(first).toContain("1 من 3");
    expect(first).not.toContain("سؤال 1 من 3");
    expect(first).toContain('aria-label="التالي"');
    expect(first).not.toContain(">إرسال<");
    expect(first).toMatch(/<button(?=[^>]*disabled="")(?=[^>]*aria-label="رجوع")/);
    const last = panel(2, [true, false, true]);
    expect(last).not.toContain('aria-label="التالي"');
    expect(last).toContain("باقي السؤال 2");
    expect(last).toMatch(/<button[^>]*disabled=""[^>]*>إرسال</);
    expect(panel(2, [true, true, true])).not.toMatch(/<button[^>]*disabled=""[^>]*>إرسال</);
  });

  it("سؤال واحد باختيار واحد: بدون شريط تحت", () => {
    const one = panel(0, [false], false);
    expect(one).not.toContain("<footer");
  });
});

describe("السياق في الواجهة", () => {
  const session = (extra: Partial<SessionInfo>) => ({ id: "a", engine: "codex", status: "idle", ...extra }) as SessionInfo;
  const card = (s: SessionInfo, prefs: Partial<Preferences> = {}) => renderToStaticMarkup(createElement(ContextCard, { session: s, preferences: { ...DEFAULT_PREFERENCES, ...prefs }, onCompact: () => {}, disabled: false }));

  it("النسبة والحد، ومتى ينضغط", () => {
    expect(contextPercent({ used: 50, window: 200 })).toBe(25);
    expect(contextPercent({ used: 50 })).toBeNull();
    const near = card(session({ context: { used: 172_000, window: 200_000 } }));
    expect(near).toContain('aria-valuenow="86"');
    expect(near).toContain("data-near");
    // نسبة أعلى يختارها المستخدم، والمطفّي ما له علامة
    expect(card(session({ context: { used: 172_000, window: 200_000 } }), { autoCompactAt: 90 })).not.toContain("data-near");
    expect(card(session({ context: { used: 172_000, window: 200_000 } }), { autoCompact: false })).not.toContain("data-near");
    expect(near).not.toContain("<select");
    // ما يطلع قبل ما يكبر عن 1%
    expect(card(session({}))).toBe("");
    expect(card(session({ context: { used: 2_000, window: 200_000 } }))).toBe("");
    expect(card(session({ context: { used: 3_000, window: 200_000 } }))).toContain("env-context");
    expect(card(session({ compacting: true, status: "running", context: { used: 1, window: 2 } }))).toContain("جاري ضغط السياق");
  });

  it("نسبة الضغط التلقائي في الإعدادات", () => {
    const html = (prefs: Partial<Preferences>) => renderToStaticMarkup(createElement(AutoCompactSection, { preferences: { ...DEFAULT_PREFERENCES, ...prefs }, connected: true, send: () => {} }));
    expect(html({})).toContain('<option value="85" selected="">85%</option>');
    expect(html({ autoCompactAt: 88 })).toContain('<option value="88" selected="">88%</option>');
    expect(html({ autoCompact: false })).toMatch(/<select[^>]*disabled=""/);
  });

  it("سطر الضغط فاصل واضح في المحادثة", () => {
    const html = renderToStaticMarkup(createElement(FeedEntry, { item: { kind: "notice", key: "n", text: "انضغط سياق المحادثة.", compact: true }, sessionId: "a", send: () => {} }));
    expect(html).toContain("msg-compact");
  });

  it("الصوت مرة وحدة مع رد الوكيل، والضغط بعده ساكت", () => {
    const prev = new Map<string, SessionInfo["status"]>();
    const finished = (extra: Partial<SessionInfo>) => statusAlerts(prev, [session(extra)], {}, {}).finished.length;
    expect(finished({ status: "running" })).toBe(0);
    expect(finished({ status: "idle" })).toBe(1);
    expect(finished({ status: "running", compacting: true })).toBe(0);
    expect(finished({ status: "idle" })).toBe(0);
  });
});
