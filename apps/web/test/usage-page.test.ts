import { afterEach, describe, expect, it, vi } from "vitest";
import { limitLevel, limitPercents, remainingLabel, resetCountdown, worstLimit } from "../src/usageModel";
import { activeClocks, subscribeNow } from "../src/ticker";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const at = (mins: number) => new Date(NOW + mins * 60_000).toISOString();

describe("نسب الحد", () => {
  it("المستخدم والمتبقي أعداد صحيحة بين 0 و100", () => {
    expect(limitPercents(42)).toEqual({ used: 42, remaining: 58 });
    expect(limitPercents(12.6)).toEqual({ used: 13, remaining: 87 });
    expect(limitPercents(130)).toEqual({ used: 100, remaining: 0 });
    expect(limitPercents(-5)).toEqual({ used: 0, remaining: 100 });
    expect(limitPercents(null)).toBeNull();
    expect(limitPercents(Number.NaN)).toBeNull();
  });

  it("نص المتبقي", () => {
    expect(remainingLabel(42)).toBe("متبقي 58٪");
    expect(remainingLabel(100)).toBe("متبقي 0٪");
    expect(remainingLabel(null)).toBe("—");
  });
});

describe("ألوان الحد", () => {
  it("عادي تحت 70، signal من 70، danger من 90", () => {
    expect(limitLevel(0)).toBe("normal");
    expect(limitLevel(69.9)).toBe("normal");
    expect(limitLevel(70)).toBe("signal");
    expect(limitLevel(89.9)).toBe("signal");
    expect(limitLevel(90)).toBe("danger");
    expect(limitLevel(100)).toBe("danger");
    expect(limitLevel(null)).toBe("normal");
  });

  it("الحد الأعلى استخداماً", () => {
    expect(worstLimit([{ label: "a", utilization: 20, resetsAt: null }, { label: "b", utilization: 80, resetsAt: null }, { label: "c", utilization: null, resetsAt: null }])?.label).toBe("b");
    expect(worstLimit([])).toBeNull();
  });
});

describe("عدّاد التجدد", () => {
  it("ساعات ودقائق", () => {
    expect(resetCountdown(at(3 * 60 + 12), NOW)).toBe("يتجدد بعد 3 س 12 د");
    expect(resetCountdown(at(2 * 60), NOW)).toBe("يتجدد بعد 2 س");
    expect(resetCountdown(at(45), NOW)).toBe("يتجدد بعد 45 د");
  });

  it("أيام فوق 24 ساعة", () => {
    expect(resetCountdown(at(2 * 1440 + 4 * 60 + 30), NOW)).toBe("يتجدد بعد 2 ي 4 س");
    expect(resetCountdown(at(1440), NOW)).toBe("يتجدد بعد 1 ي");
  });

  it("أقل من دقيقة، ووقت مضى، وقيمة غير صالحة", () => {
    expect(resetCountdown(new Date(NOW + 30_000).toISOString(), NOW)).toBe("يتجدد خلال أقل من دقيقة");
    expect(resetCountdown(at(-1), NOW)).toBe("تجدد (حدّث الصفحة)");
    expect(resetCountdown(null, NOW)).toBe("");
    expect(resetCountdown("bad", NOW)).toBe("");
  });

  it("يتحدث مع الوقت", () => {
    const reset = at(61);
    expect(resetCountdown(reset, NOW)).toBe("يتجدد بعد 1 س 1 د");
    expect(resetCountdown(reset, NOW + 2 * 60_000)).toBe("يتجدد بعد 59 د");
  });
});

describe("الساعة المشتركة", () => {
  afterEach(() => vi.useRealTimers());

  it("interval واحد لكل المستمعين، ويقف لما يطلعون", () => {
    vi.useFakeTimers();
    const a = vi.fn();
    const b = vi.fn();
    const offA = subscribeNow(1000, a);
    const offB = subscribeNow(1000, b);
    expect(activeClocks()).toBe(1);
    vi.advanceTimersByTime(3000);
    expect(a).toHaveBeenCalledTimes(3);
    expect(b).toHaveBeenCalledTimes(3);
    offA();
    expect(activeClocks()).toBe(1);
    offB();
    expect(activeClocks()).toBe(0);
  });
});
