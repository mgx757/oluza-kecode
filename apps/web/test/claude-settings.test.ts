import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClaudeAuthInfo } from "@kecode/shared";
import { DEFAULT_PREFERENCES } from "@kecode/shared";
import { hintFor } from "../src/EngineUi";
import { ClaudeExtrasSection, ClaudeSection, SCRUB_NOTE } from "../src/Settings";

const render = (info: ClaudeAuthInfo, extra: Partial<Parameters<typeof ClaudeSection>[0]> = {}) =>
  renderToStaticMarkup(createElement(ClaudeSection, { auth: { info, at: 0 }, keyTest: null, onClearKeyTest: () => {}, connected: true, send: () => true, ...extra }));

/** خصائص عنصر بمعرّفه أو أول زر بنصه (من HTML الثابت) */
const tagWith = (html: string, needle: string) => {
  const i = html.indexOf(needle);
  if (i < 0) return null;
  return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i) + 1);
};
const button = (html: string, label: string) => {
  const end = html.indexOf(`>${label}</button>`);
  return end < 0 ? null : html.slice(html.lastIndexOf("<button", end), end + 1);
};

describe("دخول Claude المستقل", () => {
  it("يحتاج دخول: ما نعرض أمر الطرفية (يسجّل في الأداة نفسها مو في Kecode)، وباقي المحرّكات يبقى أمرها", () => {
    const hint = hintFor({ engine: "claude-code", state: "needs-login", loginCommand: "claude auth login" });
    expect(hint?.command).toBeUndefined();
    expect(hint?.title).toContain("مستقل");
    expect(hintFor({ engine: "codex", state: "needs-login", loginCommand: "codex login" })?.command).toBe("codex login");
  });

  it("خيار نسخ السكلز يتبع الإعداد، ومعطّل بدون اتصال", () => {
    const html = (shareClaudeExtras: boolean, connected = true) =>
      tagWith(renderToStaticMarkup(createElement(ClaudeExtrasSection, { preferences: { ...DEFAULT_PREFERENCES, shareClaudeExtras }, connected, send: () => true })), 'type="checkbox"');
    expect(html(true)).toContain("checked");
    expect(html(false)).not.toContain("checked");
    expect(html(true, false)).toContain("disabled");
  });
});

describe("قسم Claude في الإعدادات", () => {
  it("اختيار الطريقة يظهر دائماً بالخيارين، وتسجيل الدخول الأول والمختار حسب الحالة", () => {
    const login = render({ mode: "claudeLogin", keySaved: false });
    expect(login.indexOf("تسجيل دخول Claude")).toBeLessThan(login.indexOf("مفتاح API"));
    expect(tagWith(login, 'name="claude-auth"')).toContain("checked");
    expect(login).toContain("هذا الدخول خاص بـ Kecode: تغييره هنا ما يأثر على Claude في الطرفية أو Claude Desktop.");
    // طريقة الدخول ما فيها حقل مفتاح
    expect(login).not.toContain('id="set-claude-key"');
  });

  it("حقل المفتاح: password وautocomplete=off وبدون تصحيح إملائي، واتجاهه ltr، وفاضي دائماً", () => {
    const field = tagWith(render({ mode: "apiKey", keySaved: true, keyHint: "Q9z7" }), 'id="set-claude-key"')!;
    expect(field).toContain('type="password"');
    // React يكتبها autoComplete، وأسماء خصائص HTML ما تفرّق بين الحروف
    expect(field.toLowerCase()).toContain('autocomplete="off"');
    expect(field).toContain('spellcheck="false"');
    expect(field).toContain('dir="ltr"');
    expect(field).toContain('value=""');
  });

  it("مفتاح محفوظ: «محفوظ ••••» وآخر 4 أحرف بس؛ بدون مفتاح: إرشاد، والاختبار والحذف معطّلين", () => {
    const saved = render({ mode: "apiKey", keySaved: true, keyHint: "Q9z7" });
    expect(saved).toContain("محفوظ ••••Q9z7");
    expect(button(saved, "اختبار المفتاح")).not.toContain("disabled");
    expect(button(saved, "حذف المفتاح")).not.toContain("disabled");
    const none = render({ mode: "apiKey", keySaved: false });
    expect(none).toContain("ما فيه مفتاح محفوظ");
    expect(none).not.toContain("محفوظ ••••");
    expect(button(none, "اختبار المفتاح")).toContain("disabled");
    expect(button(none, "حذف المفتاح")).toContain("disabled");
    // زر الحفظ معطّل والحقل فاضي
    expect(button(none, "حفظ المفتاح")).toContain("disabled");
  });

  it("بدون اتصال: كل الأزرار واختيار الطريقة معطّلة", () => {
    const html = render({ mode: "apiKey", keySaved: true, keyHint: "Q9z7" }, { connected: false });
    for (const label of ["اختبار المفتاح", "حذف المفتاح", "حفظ المفتاح"]) expect(button(html, label)).toContain("disabled");
    expect(tagWith(html, 'name="claude-auth"')).toContain("disabled");
  });

  it("نتيجة الاختبار بالعربي، وخطأ المخزن والسطر عن مكان المفتاح", () => {
    for (const [result, label] of [
      ["valid", "صالح"],
      ["invalid", "غير صالح"],
      ["unreachable", "تعذّر الاتصال"],
    ] as const) {
      const html = render({ mode: "apiKey", keySaved: true, keyHint: "Q9z7" }, { keyTest: { result, message: "تفاصيل" } });
      expect(html).toContain(`${label}: تفاصيل`);
      expect(html).toContain(`key-test ${result}`);
    }
    const store = render({ mode: "apiKey", keySaved: false, storeError: "تعذّر الوصول لمخزن كلمات المرور في النظام: x" });
    expect(store).toContain("تعذّر الوصول لمخزن كلمات المرور في النظام: x");
    expect(store).toContain("المفتاح يُحفظ في مخزن كلمات المرور في نظامك، ولا يغادر جهازك إلا إلى Anthropic.");
  });

  it("رفض آخر أمر (مثل صيغة غلط) يظهر كتنبيه", () => {
    const html = renderToStaticMarkup(
      createElement(ClaudeSection, { auth: { info: { mode: "apiKey", keySaved: false }, error: "صيغة المفتاح غير صحيحة", at: Date.now() + 1000 }, keyTest: null, onClearKeyTest: () => {}, connected: true, send: () => true }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("صيغة المفتاح غير صحيحة");
  });

  it("بدون إعداد من الخادم بعد: القسم ما يظهر", () => {
    expect(renderToStaticMarkup(createElement(ClaudeSection, { auth: null, keyTest: null, onClearKeyTest: () => {}, connected: true, send: () => true }))).toBe("");
  });

  it("طريقة المفتاح: سطر إخفاء المتغيّرات السرية تحت حقل المفتاح؛ وما يظهر في طريقة الدخول", () => {
    const html = render({ mode: "apiKey", keySaved: false });
    expect(html).toContain(SCRUB_NOTE);
    expect(html.indexOf(SCRUB_NOTE)).toBeGreaterThan(html.indexOf('id="set-claude-key"'));
    expect(render({ mode: "claudeLogin", keySaved: false })).not.toContain(SCRUB_NOTE);
  });
});
