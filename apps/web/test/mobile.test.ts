import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MOBILE_MAX_WIDTH, MOBILE_QUERY, isMobileWidth, keyboardInset } from "../src/mobile";
import { FEED_WINDOW, FEED_WINDOW_MOBILE } from "../src/chatModel";

const css = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

describe("حد الجوال", () => {
  it("390 جوال، و768 و1440 سطح مكتب (آيباد عمودي يبقى بتخطيط سطح المكتب)", () => {
    expect(MOBILE_MAX_WIDTH).toBe(760);
    expect(MOBILE_QUERY).toBe("(max-width: 760px)");
    expect(isMobileWidth(390)).toBe(true);
    expect(isMobileWidth(760)).toBe(true);
    expect(isMobileWidth(761)).toBe(false);
    expect(isMobileWidth(768)).toBe(false);
    expect(isMobileWidth(1440)).toBe(false);
    expect(isMobileWidth(0)).toBe(false);
  });

  it("mobile.css: كل قاعدة تخطيط تحت نفس الحد (سطح المكتب ما يتأثر)", () => {
    const text = css("mobile.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const queries = [...text.matchAll(/@media\s*([^{]+)\{/g)].map((m) => m[1]!.trim());
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) expect(q).toContain(MOBILE_QUERY);
    // خارج الـ media: بس الكلمة المخفية، وحالة التسليح، وشريط التحديث
    const outside = text.replace(/@media[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    const selectors = [...outside.matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1]!.trim());
    for (const s of selectors) expect(s).toMatch(/^(\.approval-action-text|\[data-arming\]|\.pwa-update)/);
  });

  it("keyboardInset: الفرق بين النافذة والجزء الظاهر، وأقل من 80px صفر (شريط العنوان مو كيبورد)", () => {
    expect(keyboardInset(844, null)).toBe(0);
    expect(keyboardInset(844, { height: 844, offsetTop: 0 })).toBe(0);
    expect(keyboardInset(844, { height: 790, offsetTop: 0 })).toBe(0);
    expect(keyboardInset(844, { height: 508, offsetTop: 0 })).toBe(336);
    expect(keyboardInset(844, { height: 508, offsetTop: 100 })).toBe(236);
  });

  it("نافذة المحادثة أصغر على الجوال", () => {
    expect(FEED_WINDOW_MOBILE).toBeLessThan(FEED_WINDOW);
    expect(FEED_WINDOW_MOBILE).toBeGreaterThanOrEqual(40);
  });
});
