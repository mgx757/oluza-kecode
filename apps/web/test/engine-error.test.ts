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

  it("Claude وCodex: خطأ الدخول يفتح تسجيل الدخول داخل SeeWork (زر «تسجيل الدخول»)، بدون أمر الطرفية ولا زر «إعداد»", () => {
    for (const [engine, command] of [["claude-code", "claude auth login"], ["codex", "codex login"]] as const) {
      const out = html({ message: `يحتاج المحرّك إلى تسجيل دخول. شغّل في الطرفية: ${command} ثم اضغط «إعادة الفحص».`, code: "authentication_required", engine });
      expect(out).toContain("engine-setup");
      expect(out).toMatch(/>(تسجيل الدخول|Sign in)<\/button>/);
      expect(out).not.toMatch(/>(إعداد|Set up)<\/button>/);
      expect(out).not.toContain(command);
    }
    expect(html({ kind: "invalid_credentials", engine: "claude-code" })).toMatch(/>(تسجيل الدخول|Sign in)<\/button>/);
    // داخل الإعدادات نفسها: بدون زر
    expect(html({ kind: "authentication_required", engine: "claude-code", inSettings: true })).not.toContain("engine-setup");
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
