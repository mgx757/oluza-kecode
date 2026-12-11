import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EngineErrorMessage } from "../src/EngineErrorMessage";

const html = (props: Parameters<typeof EngineErrorMessage>[0]) => renderToStaticMarkup(createElement(EngineErrorMessage, props));

describe("رسالة خطأ المحرّك", () => {
  it("خطأ الدخول يسمّي المحرّك ومعه زر «إعداد»، بدون أي أمر طرفية", () => {
    const out = html({ message: "Grok Build يحتاج تسجيل دخول. شغّل في الطرفية: grok login وسجّل الدخول", engine: "grok" });
    expect(out).toContain("Grok Build");
    expect(out).toContain("engine-setup");
    expect(out).not.toContain("grok login");
  });

  it("غير مثبّت: اسم المحرّك وزر الإعداد", () => {
    const out = html({ kind: "missing_dependency", engine: "gemini" });
    expect(out).toContain("Gemini");
    expect(out).toContain("engine-setup");
  });

  it("داخل الإعدادات نفسها، أو بدون محرّك معروف، أو خطأ ما يصلحه الإعداد: بدون الزر", () => {
    expect(html({ kind: "authentication_required", engine: "grok", inSettings: true })).not.toContain("engine-setup");
    expect(html({ kind: "authentication_required" })).not.toContain("engine-setup");
    expect(html({ kind: "rate_limit", engine: "grok" })).not.toContain("engine-setup");
  });
});
