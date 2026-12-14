import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cards } from "./cards-fixture";

/**
 * classic وv2: بطاقات السؤال والخطة والتفويض بدون SeeWork. اللقطات انأخذت من كود master قبل S5،
 * فأي تغيير في markup الشكل القديم يفشل هنا. v2 نفس markup حق classic (الفرق CSS بس).
 */
const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());
const classic = (el: ReactElement) => renderToStaticMarkup(el);

describe("classic وv2: البطاقات مثل قبل حرفياً", () => {
  // v2 نفس markup حق classic (الفرق CSS بس)، فلقطة markup وحدة تغطي الاثنين
  it.each(["ar", "en"] as const)("%s: markup البطاقات بدون SeeWork يطابق لقطة master", (lang) => {
    stubLang(lang);
    for (const [name, make] of Object.entries(cards)) expect(classic(make()), name).toMatchSnapshot(`${name}-${lang}`);
  });

  it("بدون SeeWork ما فيه أي صنف من أصناف التصميم", () => {
    stubLang("ar");
    for (const [name, make] of Object.entries(cards)) {
      const html = classic(make());
      expect(html, name).not.toMatch(/surface-container|data-decision-row|data-delegate-|data-plan-/);
    }
  });
});
