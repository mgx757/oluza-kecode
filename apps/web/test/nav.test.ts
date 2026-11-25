import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE, NAV, PAGES, breadcrumbs, hashFor, parseHash } from "../src/nav";

describe("التنقل: الأقسام", () => {
  it("ثلاث مجموعات بالترتيب المطلوب وإحدى عشرة صفحة", () => {
    expect(NAV.map((g) => g.group)).toEqual(["العمل", "الكود", "النظام"]);
    expect(NAV.map((g) => g.items.map((i) => i.id))).toEqual([
      ["overview", "projects", "workspace", "team", "tasks"],
      ["review", "brain", "skills"],
      ["agents", "activity", "settings"],
    ]);
    expect(PAGES).toHaveLength(11);
  });
});

describe("التنقل: الـ hash", () => {
  it("كل صفحة تروح وترجع بنفس الرابط", () => {
    for (const page of PAGES) {
      const r = parseHash(hashFor({ page }));
      expect(r.page).toBe(page);
      expect(hashFor(r)).toBe(hashFor({ page, tab: page === "workspace" ? "sessions" : undefined }));
    }
  });
  it("الرابط يتغيّر مع الصفحة", () => {
    expect(hashFor({ page: "review" })).toBe("#/review");
    expect(hashFor({ page: "workspace" })).toBe("#/workspace/sessions");
    expect(hashFor({ page: "workspace", tab: "editor" })).toBe("#/workspace/editor");
  });
  it("hash فاضي أو مجهول يرجع للصفحة الافتراضية، وتبويب مجهول يرجع للمتوازية", () => {
    expect(parseHash("")).toEqual({ page: DEFAULT_PAGE });
    expect(parseHash("#")).toEqual({ page: DEFAULT_PAGE });
    expect(parseHash("#/nope/x")).toEqual({ page: DEFAULT_PAGE });
    expect(parseHash("#/workspace/zzz")).toEqual({ page: "workspace", tab: "sessions" });
    expect(parseHash("#/workspace/editor")).toEqual({ page: "workspace", tab: "editor" });
    expect(parseHash("#settings")).toEqual({ page: "settings" });
  });
  it("المسار: مشروع / قسم / تبويب أو جلسة", () => {
    expect(breadcrumbs({ page: "tasks" }, { project: "seework" })).toEqual(["seework", "المهام"]);
    expect(breadcrumbs({ page: "workspace", tab: "editor" }, { project: "p" })).toEqual(["p", "مساحة العمل", "المحرر"]);
    expect(breadcrumbs({ page: "review" }, { project: "p", session: "إصلاح الدخول" })).toEqual(["p", "المراجعة وGit", "إصلاح الدخول"]);
    expect(breadcrumbs({ page: "overview" }, {})).toEqual(["بدون مشروع", "نظرة عامة"]);
  });
});
