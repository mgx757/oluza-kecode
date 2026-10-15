import { describe, expect, it } from "vitest";
import { COST_SUBSCRIPTION, COST_UNAVAILABLE, costLabel } from "../src/cost";

describe("نص التكلفة", () => {
  it("محرّك يعمل بالاشتراك بدون تكلفة: «ضمن اشتراكك»", () => {
    expect(costLabel(undefined, "codex")).toBe(COST_SUBSCRIPTION);
  });

  it("محرّك يبلّغ عن التكلفة: المبلغ، وبدونه «غير متوفر»", () => {
    expect(costLabel(0.0635, "claude-code")).toBe("$0.0635");
    expect(costLabel(undefined, "claude-code")).toBe(COST_UNAVAILABLE);
  });
});
