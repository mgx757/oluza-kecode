import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckRun, ClientCommand } from "@seework/shared";
import { FAILURE_OUTPUT_CHARS } from "@seework/shared";
import { ChecksBar, ChecksCard, ChecksDialog, checksBlock, failurePrompt } from "../src/Checks";
import { reducer, type FeedItem } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const results: CheckRun[] = [
  { command: "pnpm typecheck", ok: true, code: 0, output: "Done" },
  { command: "pnpm test", ok: false, code: 1, output: "FAIL src/a.test.ts\nexpected 2 got 3" },
  { command: "pnpm lint", ok: false, output: "", message: "لم يُشغَّل: أُوقفت الفحوص." },
];
const item: Extract<FeedItem, { kind: "checks" }> = { kind: "checks", key: "checks-1", ok: false, results, durationMs: 1200 };

describe("فحوص المشروع في الواجهة", () => {
  it("checks-result يضيف بطاقة للمحادثة بنتائج كل أمر", () => {
    const state = reducer({ sessions: {}, feeds: {}, lost: {}, loaded: {} }, { type: "event", event: { type: "checks-result", sessionId: "s", id: "x", ok: false, results, auto: true, durationMs: 5 } });
    expect(state.feeds.s).toEqual([{ kind: "checks", key: "checks-x", ok: false, results, auto: true, durationMs: 5 }]);
  });

  it("نص «أرسل الفشل للوكيل»: الأوامر الفاشلة فقط (مو اللي ما انشغّلت) وآخر جزء من مخرجاتها", () => {
    stubLang("en");
    const text = failurePrompt(results);
    expect(text).toMatch(/^The project checks failed/);
    expect(text).toContain("$ pnpm test (exit code 1)\n```\nFAIL src/a.test.ts\nexpected 2 got 3\n```");
    expect(text).not.toContain("pnpm typecheck");
    expect(text).not.toContain("pnpm lint");
    const long = failurePrompt([{ command: "x", ok: false, code: 1, output: "a".repeat(FAILURE_OUTPUT_CHARS) + "THE END" }]);
    expect(long).toContain("THE END");
    expect(long.length).toBeLessThan(FAILURE_OUTPUT_CHARS + 300);
    stubLang("ar");
    expect(failurePrompt(results)).toContain("$ pnpm test (الرمز 1)");
  });

  it("البطاقة: نتيجة كل أمر، وزر إرسال الفشل (معطّل أثناء الدور)، والنجاح بدون زر", () => {
    stubLang("en");
    const send = (_: ClientCommand) => true;
    const bad = renderToStaticMarkup(createElement(ChecksCard, { item, sessionId: "s", send }));
    for (const t of ["2 of 3 checks failed", "pnpm typecheck", "pnpm test", "exit 1", "expected 2 got 3", "Send failure to the agent"]) expect(bad).toContain(t);
    expect(renderToStaticMarkup(createElement(ChecksCard, { item, sessionId: "s", running: true, send }))).toMatch(/<button type="button" class="btn small" disabled=""/);
    const good = renderToStaticMarkup(createElement(ChecksCard, { item: { ...item, ok: true, results: [results[0]!], auto: true }, sessionId: "s", send }));
    expect(good).toContain("Checks passed");
    expect(good).toContain("automatic after the turn");
    expect(good).not.toContain("Send failure");
  });

  it("الزر: «شغّل الفحوص» وإعدادها، ووقت التشغيل الأمر الحالي وزر الإيقاف", () => {
    stubLang("ar");
    const idle = renderToStaticMarkup(createElement(ChecksBar, { busy: false, onRun: () => {}, onStop: () => {}, onSettings: () => {} }));
    expect(idle).toContain("شغّل الفحوص");
    expect(idle).toContain("إعداد الفحوص");
    const running = renderToStaticMarkup(createElement(ChecksBar, { running: { current: "pnpm test", index: 1, total: 2 }, busy: false, onRun: () => {}, onStop: () => {}, onSettings: () => {} }));
    expect(running).toContain("جارٍ الفحص 2/2");
    expect(running).toContain("pnpm test");
    expect(running).toContain("أوقف الفحوص");
  });

  it("نافذة الإعداد: المقترح لو ما فيه إعداد، والمحفوظ لو فيه، والتلقائي مطفأ افتراضياً", () => {
    stubLang("en");
    const props = { sessionId: "s", connected: true, send: () => true, onClose: () => {} };
    const suggested = renderToStaticMarkup(createElement(ChecksDialog, { ...props, config: { commands: [], auto: false, configured: false, suggested: ["pnpm run test"], at: 1 } }));
    expect(suggested).toContain(">pnpm run test</textarea>");
    expect(suggested).toContain("suggested from the project");
    expect(suggested).not.toMatch(/type="checkbox" checked/);
    const saved = renderToStaticMarkup(createElement(ChecksDialog, { ...props, config: { commands: ["pnpm test", "pnpm lint"], auto: true, configured: true, suggested: ["x"], at: 1, error: "bad command" } }));
    expect(saved).toContain(">pnpm test\npnpm lint</textarea>");
    expect(saved).toMatch(/type="checkbox" checked=""/);
    expect(saved).toContain("bad command");
    expect(renderToStaticMarkup(createElement(ChecksDialog, { ...props, config: undefined }))).toContain("Loading…");
  });
});

describe("checksBlock", () => {
  it("يمنع التشغيل في المحادثة السريعة وأثناء الدور أو التخطيط أو فحوص شغّالة", () => {
    stubLang("en");
    expect(checksBlock({ status: "idle" })).toBeNull();
    expect(checksBlock({ status: "awaiting-approval" })).toBe("Wait for the turn to end.");
    expect(checksBlock({ status: "idle", planMode: true })).toBe("Plan mode is read-only.");
    expect(checksBlock({ status: "idle", checks: { current: "x", index: 0, total: 1 } })).toBe("Checks are running now.");
    expect(checksBlock({ status: "idle", workspace: { scratch: true } })).toMatch(/quick chats/);
  });
});
