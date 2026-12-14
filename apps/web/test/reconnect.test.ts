import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectionStatus } from "../src/OutboxView";
import { AuthFailures, DEAD_AFTER_MS, Liveness, RECONNECT, REMOTE_AUTH_MAX_FAILURES, backoffDelay, isAuthFailure } from "../src/reconnect";
import { SeqTracker } from "../src/seq";
import { emptyState, reducer } from "../src/useServer";

afterEach(() => vi.useRealTimers());

describe("إعادة الاتصال", () => {
  it("التأخير يتضاعف من 500ms لين 30 ثانية، مع jitter بين نص السقف والسقف", () => {
    const lo = (a: number) => backoffDelay(a, () => 0);
    const hi = (a: number) => backoffDelay(a, () => 1);
    expect([0, 1, 2, 3, 4].map(hi)).toEqual([500, 1000, 2000, 4000, 8000]);
    expect([0, 1, 2].map(lo)).toEqual([250, 500, 1000]);
    expect(hi(6)).toBe(RECONNECT.maxMs);
    expect(hi(100)).toBe(RECONNECT.maxMs);
    expect(lo(100)).toBe(RECONNECT.maxMs / 2);
    for (let i = 0; i < 50; i++) {
      const d = backoffDelay(3);
      expect(d).toBeGreaterThanOrEqual(2000);
      expect(d).toBeLessThanOrEqual(4000);
    }
  });

  it("مؤقّت الموت: ما وصل شي 45 ثانية = ميت، وكل رسالة تمدد، وstale بعد رجوع التبويب", () => {
    vi.useFakeTimers();
    let dead = 0;
    const l = new Liveness(() => dead++);
    l.touch();
    vi.advanceTimersByTime(DEAD_AFTER_MS - 1);
    expect(dead).toBe(0);
    l.touch();
    vi.advanceTimersByTime(DEAD_AFTER_MS - 1);
    expect(dead).toBe(0);
    expect(l.stale()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(dead).toBe(1);
    expect(l.stale()).toBe(true);
    l.touch();
    l.stop();
    vi.advanceTimersByTime(DEAD_AFTER_MS * 2);
    expect(dead).toBe(1);
  });
});

describe("تتبّع seq في الواجهة", () => {
  it("جلسة غير محمّلة: كل شي ينطبق؛ المحمّلة: بالترتيب بالضبط، المكرر ينرمى، وبعد فجوة resume مرة وحدة", () => {
    const t = new SeqTracker();
    expect(t.accept("s", 9)).toBe("apply");
    t.set("s", 10);
    expect(t.accept("s", 10)).toBe("drop");
    expect(t.accept("s", 11)).toBe("apply");
    expect(t.accept("s", 11)).toBe("drop");
    expect(t.accept("s", 14)).toBe("gap");
    expect(t.requestResume("s")).toBe(true);
    expect(t.requestResume("s")).toBe(false);
    // الإعادة توصل بالترتيب
    for (const n of [12, 13, 14]) expect(t.accept("s", n)).toBe("apply");
    t.set("s", 14);
    expect(t.requestResume("s")).toBe(true);
  });

  it("قائمة resume: الجلسات المحمّلة الحيّة بس، وتنعلّم تنتظر", () => {
    const t = new SeqTracker();
    t.set("a", 5);
    t.set("b", 7);
    t.set("gone", 3);
    expect(t.resumeList((id) => id !== "gone")).toEqual([{ sessionId: "a", lastSeq: 5 }, { sessionId: "b", lastSeq: 7 }]);
    expect(t.requestResume("a")).toBe(false);
    t.forget("a");
    expect(t.accept("a", 99)).toBe("apply");
    t.clear();
    expect(t.resumeList(() => true)).toEqual([]);
  });

  it("الـ reducer: keep-loaded يبقي الجلسات بعد sync بنفس الخادم، وunload (resync) يطلب السجل من جديد", () => {
    let st = reducer(emptyState(), { type: "event", event: { type: "history", sessionId: "s", events: [], lastSeq: 0 } });
    expect(st.loaded.s).toBe(true);
    st = reducer(st, { type: "event", event: { type: "sync", sessionIds: ["s"], epoch: "e1" } });
    expect(st.loaded.s).toBeUndefined();
    st = reducer(st, { type: "keep-loaded", ids: ["s"] });
    expect(st.loaded.s).toBe(true);
    st = reducer(st, { type: "unload", sessionId: "s" });
    expect(st.loaded.s).toBeUndefined();
  });
});

describe("الجهاز البعيد: فشل المصادقة", () => {
  const revokedCode = 4403;
  const base = { opened: false, challengeOk: true, online: true, revokedCode };

  it("انقفال قبل الفتح بعد challenge = فشل مصادقة؛ وكود السحب كمان؛ والشبكة لا", () => {
    // 401 من الخادم (مسحوب أو توقيع غلط): المتصفح يشوف 1006 بدون فتح
    expect(isAuthFailure({ ...base, code: 1006 })).toBe(true);
    // انسحب وهو متصل: نفس الحالة، ما نفرّق
    expect(isAuthFailure({ ...base, opened: true, code: revokedCode })).toBe(true);
    // انقطاع بعد اتصال ناجح، أو ما وصلنا للخادم أصلاً، أو الجهاز بدون شبكة
    expect(isAuthFailure({ ...base, opened: true, code: 1006 })).toBe(false);
    expect(isAuthFailure({ ...base, challengeOk: false, code: 1006 })).toBe(false);
    expect(isAuthFailure({ ...base, online: false, code: 1006 })).toBe(false);
  });

  it("3 محاولات فاشلة ورا بعض توقف، والنجاح بينها يصفّر العدّ", () => {
    expect(REMOTE_AUTH_MAX_FAILURES).toBe(3);
    const f = new AuthFailures();
    expect(f.fail()).toBe(false);
    expect(f.fail()).toBe(false);
    f.reset();
    expect(f.fail()).toBe(false);
    expect(f.fail()).toBe(false);
    expect(f.fail()).toBe(true);
  });

  it("حالة unverified: رسالة وحدة للحالتين مع زر «ربط من جديد»", () => {
    const html = renderToStaticMarkup(createElement(ConnectionStatus, { connection: { state: "unverified" }, onRetryNow: () => {}, onRelink: () => {} }));
    expect(html).toContain("ما قدرت أتحقق من هذا الجهاز، يمكن انسحبت صلاحيته");
    expect(html).toContain("ربط من جديد");
    expect(html).toContain('role="alert"');
  });
});
