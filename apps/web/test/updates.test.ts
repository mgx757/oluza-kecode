import { describe, expect, it } from "vitest";
import { compareVersions, interpret, parseVersion } from "../src/updates";

describe("فحص التحديث", () => {
  it("يقرأ أرقام الإصدار بـ v وبدونها", () => {
    expect(parseVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("0.1.0-beta.2")).toEqual([0, 1, 0]);
    expect(parseVersion("latest")).toBeNull();
  });

  it("يقارن بالأرقام مو بالنص (0.10.0 أحدث من 0.9.0)", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("0.1.0", "0.2.0")).toBeLessThan(0);
    expect(compareVersions("x", "1.0.0")).toBeNull();
  });

  it("النتيجة: أحدث / فيه جديد / ما فيه إصدارات / رقم غير مفهوم", () => {
    expect(interpret("0.1.0", { tag_name: "v0.1.0", html_url: "https://github.com/a/b/releases/tag/v0.1.0" })).toEqual({ kind: "latest", current: "0.1.0" });
    expect(interpret("0.1.0", { tag_name: "v0.2.0", html_url: "https://github.com/a/b/releases/tag/v0.2.0" })).toEqual({ kind: "available", current: "0.1.0", latest: "0.2.0", url: "https://github.com/a/b/releases/tag/v0.2.0" });
    expect(interpret("0.1.0", null)).toEqual({ kind: "none", current: "0.1.0" });
    expect(interpret("0.1.0", { tag_name: "nightly" }).kind).toBe("error");
  });

  it("رابط غير GitHub ما نفتحه: نرجع لصفحة الإصدارات", () => {
    const r = interpret("0.1.0", { tag_name: "v0.2.0", html_url: "https://evil.example/x" });
    expect(r.kind === "available" && r.url.startsWith("https://github.com/")).toBe(true);
  });
});
