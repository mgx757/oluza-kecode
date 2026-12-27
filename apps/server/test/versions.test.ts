import { describe, expect, it } from "vitest";
import { compareVersions, isPrereleaseVersion } from "@seework/shared";
import { compareVersions as fromEngines } from "../src/engines/versions.js";

describe("compareVersions", () => {
  it("يقارن الأرقام كأرقام مو كنص", () => {
    expect(compareVersions("0.162.10", "0.162.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.99.99")).toBeGreaterThan(0);
    expect(compareVersions("0.2.0", "0.10.0")).toBeLessThan(0);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  });

  it("يقبل نصاً حول الرقم (مخرجات --version وعلامات v*)", () => {
    expect(compareVersions("codex-cli 0.162.1", "0.162.1")).toBe(0);
    expect(compareVersions("v0.3.0", "0.2.0")).toBeGreaterThan(0);
    expect(compareVersions("git version 2.45.1.windows.1", "2.20.0")).toBeGreaterThan(0);
  });

  it("التجريبي أقدم من نفس الرقم النهائي، وأحدث من الرقم اللي قبله", () => {
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0-rc.1")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.1")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0-beta.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.1", "0.9.9")).toBeGreaterThan(0);
  });

  it("نص بدون رقم إصدار يُعامل كـ 0.0.0", () => {
    expect(compareVersions("غير معروف", "0.0.1")).toBeLessThan(0);
  });

  it("engines/versions يعيد تصدير نفس الدالة", () => {
    expect(fromEngines).toBe(compareVersions);
  });
});

describe("isPrereleaseVersion", () => {
  it("يعرف -beta و-rc وما يخلط أرقام git الإضافية", () => {
    expect(isPrereleaseVersion("v1.0.0-beta.1")).toBe(true);
    expect(isPrereleaseVersion("1.0.0-rc.2")).toBe(true);
    expect(isPrereleaseVersion("v1.0.0")).toBe(false);
    expect(isPrereleaseVersion("2.45.1.windows.1")).toBe(false);
  });
});
