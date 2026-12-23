import { describe, expect, it } from "vitest";
// @ts-expect-error سكربت بدون أنواع
import { nodeWarning } from "../../../scripts/node-check.cjs";

describe("تنبيه إصدار Node اللي ينهار على ويندوز", () => {
  it("ينبّه على 24.15.0 في ويندوز بس", () => {
    expect(nodeWarning("24.15.0", "win32")).toContain("24.16.0");
    expect(nodeWarning("24.15.0", "linux")).toBeNull();
    expect(nodeWarning("24.15.0", "darwin")).toBeNull();
  });

  it("ما ينبّه على الإصدارات الثانية", () => {
    for (const v of ["22.22.1", "24.14.1", "24.16.0", "24.150.0", "26.0.0"]) expect(nodeWarning(v, "win32"), v).toBeNull();
  });
});
