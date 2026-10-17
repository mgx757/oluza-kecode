import { describe, expect, it } from "vitest";
import { COST_SUBSCRIPTION, COST_UNAVAILABLE, costLabel, usdFull } from "../src/cost";

describe("نص التكلفة", () => {
  it("محرّك يعمل بالاشتراك بدون تكلفة: «ضمن اشتراكك»", () => {
    expect(costLabel(undefined, "codex")).toBe(COST_SUBSCRIPTION);
  });

  it("محرّك يبلّغ عن التكلفة: المبلغ، وبدونه «غير متوفر»", () => {
    expect(costLabel(0.0635, "claude-code")).toBe("$0.06");
    expect(costLabel(undefined, "claude-code")).toBe(COST_UNAVAILABLE);
  });

  it("خانتان دائماً: صغيرة، صفر، وكبيرة", () => {
    expect(costLabel(0.31, "claude-code")).toBe("$0.31");
    expect(costLabel(0, "claude-code")).toBe("$0.00");
    expect(costLabel(1, "claude-code")).toBe("$1.00");
    expect(costLabel(12.345, "claude-code")).toBe("$12.35");
  });

  it("الدقة الكاملة تبقى للـ title", () => {
    expect(usdFull(0.0635)).toBe("$0.0635");
    expect(usdFull(undefined)).toBeUndefined();
  });
});
