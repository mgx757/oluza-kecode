import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo, TaskVerdict } from "@seework/shared";
import { AttemptCompare, bestText, currentVerdict, type JudgeProps } from "../src/seework/AttemptCompare";
import { bestAttempt, type AttemptFile } from "../src/seework/bestAttempt";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const usage = (costUsd?: number) => ({ inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd });
const checks = (ok: boolean) => ({ ok, failed: ok ? 0 : 1, total: 2, at: 1 });
const attempt = (id: string, engine: string, extra: Partial<SessionInfo> = {}) =>
  ({ id, engine, status: "idle", usage: usage(), workspace: { mode: "worktree", state: "active", originalDir: "D:\\p" }, lastChecks: checks(true), ...extra }) as SessionInfo;
const file = (path: string, lines: number, extra: Partial<AttemptFile> = {}): AttemptFile => ({ path, status: "modified", added: lines, removed: 0, plain: true, ...extra });

describe("اقتراح أفضل محاولة", () => {
  const a = attempt("a", "claude-code");
  const b = attempt("b", "codex");

  it("ينتظر لين تخلص كل المحاولات وتوصل تغييراتها، وما يقترح بعد الدمج", () => {
    const files = { a: [file("x.ts", 5)], b: [file("x.ts", 50)] };
    expect(bestAttempt([a], files)).toBeNull();
    expect(bestAttempt([a, b], { a: files.a, b: undefined })).toBeNull();
    for (const extra of [{ status: "running" }, { status: "awaiting-approval" }, { checks: { current: "t", index: 0, total: 1 } }, { fix: { round: 1, max: 3 } }] as Partial<SessionInfo>[])
      expect(bestAttempt([a, { ...b, ...extra }], files)).toBeNull();
    expect(bestAttempt([a, { ...b, workspace: { ...b.workspace!, state: "merged" } as SessionInfo["workspace"] }], files)).toBeNull();
    expect(bestAttempt([a, b], files)).toMatchObject({ kind: "pick", id: "a", smallest: true, lines: 5 });
  });

  it("نجاح الفحوص شرط، حتى لو الفاشلة أصغر", () => {
    const files = { a: [file("x.ts", 1)], b: [file("x.ts", 90)] };
    expect(bestAttempt([{ ...a, lastChecks: checks(false) }, b], files)).toMatchObject({ kind: "pick", id: "b", onlyPassed: true });
    expect(bestAttempt([{ ...a, lastChecks: checks(false) }, { ...b, lastChecks: checks(false) }], files)).toEqual({ kind: "none", why: "all-failed" });
    expect(bestAttempt([{ ...a, lastChecks: undefined }, { ...b, lastChecks: undefined }], files)).toEqual({ kind: "none", why: "not-checked" });
    // بدون أي تغيير: نجاح فحوصها ما يعني إنها سوّت المهمة
    expect(bestAttempt([a, b], { a: [], b: files.b })).toMatchObject({ id: "b", onlyPassed: true });
  });

  it("اللي حذفت اختبارات ما تتقدم على اللي خلّتها", () => {
    const files = { a: [file("x.ts", 2), file("test/x.test.ts", 3, { status: "deleted" })], b: [file("x.ts", 40)] };
    expect(bestAttempt([a, b], files)).toMatchObject({ kind: "pick", id: "b", keptTests: true, onlyPassed: false });
  });

  it("فرق بسيط ما ينحسب: التكلفة لو معروفة للكل، وإلا متقاربة", () => {
    const files = { a: [file("x.ts", 20)], b: [file("x.ts", 22)] };
    expect(bestAttempt([a, b], files)).toEqual({ kind: "close", ids: ["a", "b"] });
    expect(bestAttempt([{ ...a, usage: usage(0.9) }, { ...b, usage: usage(0.2) }], files)).toMatchObject({ kind: "pick", id: "b", cheapest: true });
    expect(bestAttempt([{ ...a, usage: usage(0.9) }, { ...b, usage: usage(0) }], files)).toMatchObject({ kind: "close" });
    // ملف بدون عدد أسطر: ما نقارن الحجم
    expect(bestAttempt([a, b], { a: [file("i.png", 0, { plain: false })], b: files.b })).toMatchObject({ kind: "close" });
  });

  it("النص والشاشة: السبب ظاهر والعلامة على المقترحة بس", () => {
    stubLang("en");
    const best = bestAttempt([a, b], { a: [file("x.ts", 5)], b: [file("x.ts", 50)] })!;
    expect(bestText(best, [a, b])).toMatch(/^Suggested: Claude.*Its checks pass, it has the smallest change \(5 lines\)\.$/);
    const change = (n: number) => ({ at: 1, files: [{ path: "x.ts", status: "added" as const, before: "", after: "l\n".repeat(n) }] });
    const html = renderToStaticMarkup(createElement(AttemptCompare, { task: { id: "t", title: "T", createdAt: 1 }, attempts: [a, b], changes: { a: change(5), b: change(50) }, send: () => true, onOpen: () => {}, onMerge: () => {}, onClose: () => {} }));
    expect(html).toContain("smallest change");
    expect(html).toContain("not code quality");
    expect(html.match(/>Suggested</g)).toHaveLength(1);
  });
});

describe("رأي الحَكَم في المقارنة", () => {
  const a = attempt("a", "claude-code", { lastActivity: 5 });
  const b = attempt("b", "codex", { lastActivity: 5 });
  const verdict: TaskVerdict = { at: 10, engine: "opencode", attempts: ["a", "b"], pick: "b", reason: "Handles empty carts", notes: { a: "Misses empty carts", b: "" } };
  const change = { at: 1, files: [{ path: "x.ts", status: "added" as const, before: "", after: "l\n" }] };
  const view = (over: { judge?: JudgeProps; verdict?: TaskVerdict; attempts?: SessionInfo[] }) =>
    renderToStaticMarkup(createElement(AttemptCompare, { task: { id: "t", title: "T", createdAt: 1, ...(over.verdict ? { verdict: over.verdict } : {}) }, attempts: over.attempts ?? [a, b], changes: { a: change, b: change }, send: () => true, onOpen: () => {}, onMerge: () => {}, onClose: () => {}, judge: over.judge }));
  const judge: JudgeProps = { engine: "opencode", running: false, onAsk: () => {} };

  it("مطفّي ما يطلع، ومفعّل يطلع زره، ويتعطل والمحاولات شغّالة", () => {
    stubLang("en");
    expect(view({})).not.toMatch(/judge/i);
    expect(view({ judge })).toMatch(/<button type="button" class="[^"]*">Ask the judge \(OpenCode\)/);
    expect(view({ judge, attempts: [a, { ...b, status: "running" }] })).toMatch(/disabled=""[^>]*>Ask the judge/);
    expect(view({ judge: { ...judge, running: true } })).toContain("is comparing the attempts");
    expect(view({ judge: { ...judge, error: "رد الحَكَم مو مفهوم. حاول مرة ثانية." } })).toContain("couldn&#x27;t be understood");
  });

  it("الرأي بمحاولته وسببه وملاحظاته، ويتعلّم قديم لو تغيّرت محاولة بعده", () => {
    stubLang("en");
    const html = view({ judge, verdict });
    expect(html).toContain("The judge (OpenCode) recommends attempt 2, Codex");
    expect(html).toContain("Handles empty carts");
    expect(html).toContain("Misses empty carts");
    expect(html.match(/>Judge&#x27;s pick</g)).toHaveLength(1);
    expect(html).not.toContain("Ask the judge");
    expect(currentVerdict({ verdict }, [a, { ...b, lastActivity: 11 }])!.stale).toBe(true);
    expect(currentVerdict({ verdict }, [a, b, attempt("c", "codex", { lastActivity: 1 })])!.stale).toBe(true);
    expect(view({ judge, verdict: { ...verdict, at: 1 } })).toContain("Ask the judge");
    // محاولة من اللي قارنها انحذفت: الرأي ما عاد يفيد
    expect(currentVerdict({ verdict }, [b])).toBeNull();
    const { pick: _p, ...none } = verdict;
    expect(view({ verdict: none })).toContain("recommends none of them");
  });
});
