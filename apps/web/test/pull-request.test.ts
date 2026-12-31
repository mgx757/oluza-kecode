import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@seework/shared";
import { PrDialog } from "../src/PullRequest";
import { workspaceOpLabel } from "../src/sessionUi";
import { reducer, type PrDraft } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const draft: PrDraft = { sessionId: "s", draftId: "d1", repo: "acme/app", head: "seework/abcd1234", base: "main", branch: "seework/abcd1234", title: "Fix login", body: "## Changes\n\n- `a.ts` (modified)", files: 1, at: 10 };
const base = { sessionId: "s", openedAt: 5, blocked: null, send: () => true, onClose: () => {} };

describe("نافذة طلب الدمج", () => {
  it("قبل التجهيز: جاري التجهيز بدون زر فتح؛ وفشل التجهيز يعرض السبب", () => {
    stubLang("en");
    const loading = renderToStaticMarkup(createElement(PrDialog, base));
    expect(loading).toContain("Preparing (gh and the repository)…");
    expect(loading).not.toContain("Open pull request");
    // تجهيز قديم (قبل فتح النافذة) ما ينحسب
    expect(renderToStaticMarkup(createElement(PrDialog, { ...base, draft: { ...draft, at: 1 } }))).toContain("Preparing");
    const failed = renderToStaticMarkup(createElement(PrDialog, { ...base, result: { sessionId: "s", ok: false, error: "gh is not signed in", at: 6 } }));
    expect(failed).toContain("gh is not signed in");
  });

  it("التأكيد يعرض المستودع والفرعين والملفات، والعنوان والوصف قابلين للتعديل، وشرح اللي بيصير", () => {
    stubLang("en");
    const html = renderToStaticMarkup(createElement(PrDialog, { ...base, draft }));
    for (const t of ["acme/app", "seework/abcd1234", "main", "Repository", "From branch", "Into", 'value="Fix login"', "## Changes", "pushed to origin", "your own gh", "Open pull request"]) expect(html).toContain(t);
    expect(html).toMatch(/<textarea[^>]*>[\s\S]*a\.ts/);
    const blocked = renderToStaticMarkup(createElement(PrDialog, { ...base, draft, blocked: "Stop the session first" }));
    expect(blocked).toContain("Stop the session first");
    expect(blocked).toMatch(/<button type="submit" class="btn primary" disabled=""/);
    stubLang("ar");
    const ar = renderToStaticMarkup(createElement(PrDialog, { ...base, draft }));
    for (const t of ["افتح طلب دمج (PR)", "المستودع", "افتح الطلب", "أداة gh الخاصة بك"]) expect(ar).toContain(t);
  });

  it("حدثا الطلب ما يدخلون المحادثة، والعملية الشغّالة لها وصف", () => {
    const state = { sessions: {}, feeds: {}, lost: {}, loaded: {} };
    const { at: _at, ...event } = draft;
    expect(reducer(state, { type: "event", event: { type: "pr-draft", ...event } })).toBe(state);
    expect(reducer(state, { type: "event", event: { type: "pr-result", sessionId: "s", ok: true, url: "https://github.com/a/b/pull/1" } })).toBe(state);
    stubLang("en");
    expect(workspaceOpLabel({ workspaceOp: "opening-pr" } as SessionInfo)).toBe("Opening the pull request…");
  });
});
