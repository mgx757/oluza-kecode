import { describe, expect, it } from "vitest";
import { taskKind, type TaskKind } from "@seework/shared";

describe("نوع المهمة من نص الرسالة", () => {
  const cases: Array<[TaskKind | null, string[]]> = [
    ["fix", ["Fix the login page", "The checkout button is broken", "أصلح زر الدفع", "صلّح الخطأ في صفحة الدخول", "فيه مشكلة في السلة", "الزر ما يشتغل", "Fix the failing tests", "أصلح الزر وأضف اختبار", "fix: null user", "وأصلح الترجمة"]],
    ["tests", ["Add tests for the cart", "Write unit tests for login", "أضف اختبارات للسلة", "اكتب اختبار لتسجيل الدخول", "Increase test coverage"]],
    ["docs", ["Update the README", "Write docs for the API", "حدّث التوثيق", "اكتب دليل للتثبيت", "أضف تعليقات للكود"]],
    ["refactor", ["Refactor the auth module", "Rename getUser to fetchUser", "نظّف ملف الإعدادات", "أعد هيكلة الخادم", "Simplify this function"]],
    ["feature", ["Add a dark mode toggle", "Build a settings page", "أضف صفحة الإعدادات", "ابغى زر مشاركة", "سوّ صفحة هبوط", "Implement search", "خلّ الزر أكبر"]],
    ["question", ["Why is the build slow?", "How does auth work", "كيف يشتغل الدخول؟", "اشرح لي هذا الملف", "وش يسوي هذا الكود", "ليش البناء بطيء"]],
    [null, ["كمّل", "ok", "طيب", "", "continue", "نعم تمام"]],
  ];
  for (const [kind, texts] of cases) {
    it(kind ?? "غير معروف", () => {
      for (const t of texts) expect(taskKind(t), t).toBe(kind);
    });
  }

  it("ينظر لأول الرسالة بس، مو للسجل الملصوق بعدها", () => {
    expect(taskKind(`كمّل\n${"x ".repeat(300)}\nerror: failed to fix`)).toBeNull();
  });

  it("رسالة مهمة اللوحة تتصنف بعنوانها", () => {
    expect(taskKind("نفّذ هذي المهمة من خطة المشروع: Add cart tests")).toBe("tests");
    expect(taskKind("Do this task from the project plan: أصلح السلة")).toBe("fix");
  });
});
