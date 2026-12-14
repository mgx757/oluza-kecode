import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cards } from "./cards-fixture";

/**
 * تخطيط الجوال (الهيكل القديم v2 بألوان SeeWork، لأن SeeWork ما له تخطيط جوال بعد): بطاقات السؤال والخطة
 * والتفويض بدون SeeWork. اللقطات انأخذت من كود master قبل S5، فأي تغيير في markup الجوال يفشل هنا.
 * ينحذف مع v2 لما يجهز تخطيط SeeWork للجوال.
 */
const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());
const plain = (el: ReactElement) => renderToStaticMarkup(el);

describe("تخطيط الجوال (v2): البطاقات مثل قبل حرفياً", () => {
  it.each(["ar", "en"] as const)("%s: markup البطاقات بدون SeeWork يطابق لقطة master", (lang) => {
    stubLang(lang);
    for (const [name, make] of Object.entries(cards)) expect(plain(make()), name).toMatchSnapshot(`${name}-${lang}`);
  });

  it("بدون SeeWork ما فيه أي صنف من أصناف التصميم", () => {
    stubLang("ar");
    for (const [name, make] of Object.entries(cards)) {
      const html = plain(make());
      expect(html, name).not.toMatch(/surface-container|data-decision-row|data-delegate-|data-plan-/);
    }
  });
});
