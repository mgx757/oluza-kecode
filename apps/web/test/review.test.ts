import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientCommand, EngineStatus } from "@kecode/shared";
import { ReviewBar, ReviewCard, ReviewDialog, findingsPrompt, reviewEngines } from "../src/Review";
import { reducer, type FeedItem } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const item: Extract<FeedItem, { kind: "review" }> = { kind: "review", key: "review-1", engine: "codex", scope: "turn", ok: true, text: "1. **a.ts:3** — the check is inverted.", files: 2, durationMs: 900 };
const st = (engine: EngineStatus["engine"], state: EngineStatus["state"]) => ({ engine, state }) as EngineStatus;

describe("مراجعة بمحرّك ثاني في الواجهة", () => {
  it("review-result يضيف بطاقة للمحادثة", () => {
    const state = reducer({ sessions: {}, feeds: {}, lost: {}, loaded: {} }, { type: "event", event: { type: "review-result", sessionId: "s", id: "x", engine: "opencode", scope: "session", ok: false, text: "", files: 1, error: "boom", durationMs: 3 } });
    expect(state.feeds.s).toEqual([{ kind: "review", key: "review-x", engine: "opencode", scope: "session", ok: false, text: "", files: 1, error: "boom", durationMs: 3 }]);
  });

  it("المحرّكات المراجِعة: غير محرّك الجلسة، والجاهزة فقط", () => {
    expect(reviewEngines("claude-code", [st("codex", "ready"), st("opencode", "needs-login")])).toEqual(["codex"]);
    expect(reviewEngines("codex", [st("claude-code", "unknown"), st("opencode", "ready")])).toEqual(["claude-code", "opencode"]);
    expect(reviewEngines("codex", [st("claude-code", "not-installed")])).toEqual([]);
    expect(reviewEngines("claude-code", undefined)).toEqual([]);
  });

  it("البطاقة: المراجِع والنطاق وعدد الملفات والملاحظات وزر الإرسال؛ الفشل بسببه بدون زر", () => {
    stubLang("en");
    const send = (_: ClientCommand) => true;
    const html = renderToStaticMarkup(createElement(ReviewCard, { item, sessionId: "s", send }));
    for (const t of ["Review by Codex", "latest turn", "2 files", "read-only", "<strong>a.ts:3</strong>", "Send findings to the agent"]) expect(html).toContain(t);
    const failed = renderToStaticMarkup(createElement(ReviewCard, { item: { ...item, ok: false, text: "", error: "rate limited" }, sessionId: "s", send }));
    expect(failed).toContain("Codex review failed");
    expect(failed).toContain("rate limited");
    expect(failed).not.toContain("Send findings");
    expect(renderToStaticMarkup(createElement(ReviewCard, { item: { ...item, ok: false, text: "", cancelled: true, error: "x" }, sessionId: "s", send }))).toContain("Codex review cancelled");
    stubLang("ar");
    expect(renderToStaticMarkup(createElement(ReviewCard, { item, sessionId: "s", send }))).toContain("مراجعة Codex");
  });

  it("نص إرسال الملاحظات للوكيل فيه اسم المراجِع والملاحظات", () => {
    stubLang("en");
    expect(findingsPrompt("codex", "fix x")).toBe("Codex reviewed your changes and these are its findings. Fix the ones you agree with, and tell me if you disagree with any and why:\n\nfix x");
  });

  it("الزر والنافذة: وقت المراجعة إلغاء، وبدون محرّك جاهز رسالة وزر البدء معطّل", () => {
    stubLang("en");
    expect(renderToStaticMarkup(createElement(ReviewBar, { disabled: null, onOpen: () => {}, onCancel: () => {} }))).toContain("Review with…");
    expect(renderToStaticMarkup(createElement(ReviewBar, { disabled: "Wait", onOpen: () => {}, onCancel: () => {} }))).toMatch(/disabled=""/);
    const running = renderToStaticMarkup(createElement(ReviewBar, { running: { id: "d1", engine: "opencode", mode: "review", source: "ui", startedAt: 1 }, disabled: null, onOpen: () => {}, onCancel: () => {} }));
    expect(running).toContain("OpenCode is reviewing…");
    expect(running).toContain("Cancel review");
    // تفويض تنفيذ شغّال: الزر يختفي (الإلغاء في كتلة التفويض)
    expect(renderToStaticMarkup(createElement(ReviewBar, { running: { id: "d2", engine: "codex", mode: "execute", source: "ui", startedAt: 1 }, disabled: null, onOpen: () => {}, onCancel: () => {} }))).toBe("");
    const props = { sessionId: "s", worktree: true, send: () => true, onClose: () => {} };
    const dialog = renderToStaticMarkup(createElement(ReviewDialog, { ...props, engines: ["codex", "opencode"] }));
    for (const t of ["Codex", "OpenCode", "Changes from the latest turn", "All changes in the session copy", "Start review"]) expect(dialog).toContain(t);
    const none = renderToStaticMarkup(createElement(ReviewDialog, { ...props, engines: [] }));
    expect(none).toContain("No other engine is ready");
    expect(none).toMatch(/<button type="submit" class="btn primary" disabled=""/);
  });
});
