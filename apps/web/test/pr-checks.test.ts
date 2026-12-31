import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PrStatus, SessionInfo } from "@seework/shared";
import { FailureLog, PrChecks, prSummary } from "../src/PrChecks";
import { needsWhy } from "../src/seework/ChatsPage";
import { prAlerts, prLabel } from "../src/useAlerts";

const st = (extra: Partial<PrStatus> = {}): PrStatus => ({ state: "open", passed: 0, failed: 0, pending: 0, failures: [], ...extra });
const html = (status?: PrStatus) => renderToStaticMarkup(createElement(PrChecks, { sessionId: "a", disabled: null, send: () => {}, ...(status ? { status } : {}) }));

describe("حالة فحوص طلب الدمج", () => {
  it("الفشل يغلب الشغّال، والتعارض يغلب النجاح", () => {
    expect(prSummary(st({ passed: 1, failed: 1, pending: 2 }))).toEqual({ tone: "bad", text: "فحوص GitHub: فشل 1 من 4" });
    expect(prSummary(st({ passed: 1, pending: 1 })).text).toContain("انتهى 1 من 2");
    expect(prSummary(st({ passed: 3, conflicts: true })).tone).toBe("bad");
    expect(prSummary(st({ passed: 3 })).tone).toBe("ok");
    expect(prSummary(st()).text).toContain("لا توجد فحوص");
    expect(prSummary(st({ state: "merged", failed: 1 })).tone).toBe("ok");
  });

  it("قبل أول رد، أو فشل أول جلب: ما نقول ما فيه فحوص", () => {
    expect(html()).toContain("جارٍ جلب حالة الفحوص");
    expect(html(st({ stale: true }))).toContain("تعذّر جلب");
    expect(html(st({ passed: 2, stale: true }))).toContain("آخر تحديث فشل");
  });

  it("الفحص الفاشل باسمه ورابطه، والرابط الخطر نص بس", () => {
    const h = html(st({ failed: 2, failures: [{ name: "build", url: "https://github.com/a/b/actions/runs/1" }, { name: "x", url: "javascript:alert(1)" }] }));
    expect(h).toContain('href="https://github.com/a/b/actions/runs/1"');
    expect(h).not.toContain("javascript:");
  });

  it("«أصلحه»: للفاشل بس، ومقفول والوكيل يشتغل", () => {
    const one = (busy: boolean, failed = 1) => renderToStaticMarkup(createElement(PrChecks, { sessionId: "s", status: st({ failed, failures: failed ? [{ name: "a" }] : [] }), disabled: null, busy, send: () => {} }));
    expect(one(false)).toContain("أصلحه");
    expect(one(false)).not.toContain('disabled=""');
    expect(one(true)).toContain('disabled=""');
    expect(one(false, 0)).not.toContain("أصلحه");
  });

  it("الإصلاح التلقائي: مطفّي أول شي، ويقول إنه يرفع بدون مراجعة، ويعرض المحاولة", () => {
    const one = (auto?: object) => renderToStaticMarkup(createElement(PrChecks, { sessionId: "s", status: st({ passed: 1 }), disabled: null, send: () => {}, ...(auto ? { auto: { round: 0, ...auto } } : {}) }));
    expect(one()).not.toContain("checked");
    expect(one()).toContain("دون أن تراجعه");
    expect(one({ round: 2 })).toContain("المحاولة 2 من 3");
    expect(one({ round: 2 })).toContain("checked");
  });

  it("سبب الفشل: الزر للفاشل بس، والسجل نص مو HTML، وبدونه يقول ليش", () => {
    expect(html(st({ failed: 1, failures: [{ name: "a" }] }))).toContain("ما السبب؟");
    expect(html(st({ passed: 1 }))).not.toContain("ما السبب؟");
    const log = (failure: object) => renderToStaticMarkup(createElement(FailureLog, { failure: { name: "a", ...failure } }));
    expect(log({ step: "pnpm test", log: "<img src=x>" })).toContain("&lt;img src=x&gt;");
    expect(log({ error: "empty" })).toContain("السجل فارغ.");
    expect(log({ error: "fetch", detail: "HTTP 410" })).toContain("HTTP 410");
  });

  it("التنبيه: مرة لكل نتيجة، وأول ظهور والمقطوعة ما ينبّهون", () => {
    const prev = new Map();
    const s = (id: string, status?: PrStatus) => ({ id, workspace: { pr: { url: "u", ...(status ? { status } : {}) } } }) as unknown as SessionInfo;
    const ids = (list: SessionInfo[], lost: Record<string, true> = {}) => prAlerts(prev, list, lost).map((x) => x.id);
    expect(ids([s("old", st({ failed: 1 })), s("a"), s("gone")])).toEqual([]);
    expect(ids([s("a", st({ pending: 1, passed: 1 }))])).toEqual([]);
    expect(ids([s("old", st({ failed: 1 })), s("a", st({ passed: 2 })), s("gone", st({ passed: 1 }))], { gone: true })).toEqual(["a"]);
    expect(ids([s("a", st({ passed: 2, stale: true }))])).toEqual([]);
    expect(prLabel(s("a", st({ failed: 1 })))).toContain("فشلت");
    expect(prLabel(s("a", st({ passed: 1 })))).toContain("نجحت");
  });

  it("صفحة اليوم: الفاشل ينتظرك، والناجح لا", () => {
    const s = (status: PrStatus) => ({ id: "a", status: "idle", workspace: { mode: "worktree", state: "active", pr: { url: "https://github.com/a/b/pull/1", status } } }) as unknown as SessionInfo;
    expect(needsWhy(s(st({ failed: 1 })))).toBeTruthy();
    expect(needsWhy(s(st({ conflicts: true })))).toBeTruthy();
    expect(needsWhy(s(st({ passed: 1 })))).toBeNull();
  });
});
