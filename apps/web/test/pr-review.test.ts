import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isPrUrl, PrReviewFoot } from "../src/PrReview";

const URL = "https://github.com/acme/app/pull/7";

describe("مراجعة طلب دمج برابطه", () => {
  it("يعرف رابط الطلب", () => {
    expect([URL, `${URL}/files`, "github.com/acme/app/pull/7"].every(isPrUrl)).toBe(true);
    expect(["", "https://github.com/acme/app", "https://evil.com/acme/app/pull/7", `${URL} x`].some(isPrUrl)).toBe(false);
  });

  it("زر التعليق للمراجعة اللي نجحت بس، وما ينعرض نص قبل الضغط", () => {
    const html = (text?: string) => renderToStaticMarkup(createElement(PrReviewFoot, { sessionId: "s", id: "r", url: URL, disabled: null, send: () => {}, ...(text ? { text } : {}) }));
    expect(html("ملاحظة")).toContain("علّق على GitHub");
    expect(html("ملاحظة")).not.toContain("textarea");
    expect(html()).not.toContain("علّق على GitHub");
    expect(html()).toContain("acme/app#7");
  });
});
