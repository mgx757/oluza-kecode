import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { cardKeyAction } from "../src/risk";
import { ReplyBlock } from "../src/ReplyBlock";
import { TABS_ON_SCREEN, tabWidth } from "../src/seework/ScrollStrip";

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal("document", { documentElement: { lang: "ar", dir: "rtl", dataset: {} } });

it("كتلة الكود والنص تتعدّل مباشرة بدون زر تعديل", () => {
  for (const lang of ["ts", "draft"]) {
    const html = renderToStaticMarkup(createElement(ReplyBlock, { lang, text: "نص" }));
    expect(html).toMatch(/contenteditable="plaintext-only"/i);
    expect(html).not.toContain('title="تعديل"');
  }
});

it("حرف الموافقة وأنت تكتب داخل الكتلة ما يوافق على شي", () => {
  const press = (inside: boolean) => cardKeyAction({ code: "KeyY", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, target: { closest: (s: string) => (inside && s.includes("[contenteditable]:not") ? {} : null) } } as never);
  expect(press(false)).toBe("approve");
  expect(press(true)).toBeNull();
});

it("ثمان تبويبات تعبّي العرض، ومن التاسع ينحجز مكان للأسهم", () => {
  expect(TABS_ON_SCREEN).toBe(8);
  expect(tabWidth(3, 6, 44)).toBe(tabWidth(8, 6, 44));
  expect(tabWidth(9, 6, 44)).not.toBe(tabWidth(8, 6, 44));
});
