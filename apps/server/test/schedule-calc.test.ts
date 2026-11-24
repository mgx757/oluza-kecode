import { describe, expect, it } from "vitest";
import { checkScheduleInput, isValidTime, isValidTimeZone, lastSlot, missedSlot, nextRun, zonedTimeToUtc } from "@seework/shared";

const utc = (s: string) => Date.parse(s);
const iso = (ms: number) => new Date(ms).toISOString();

describe("حساب الموعد الجاي", () => {
  it("الرياض (UTC+3 بدون توقيت صيفي): 09:00 محلي = 06:00 UTC", () => {
    expect(iso(nextRun("09:00", "Asia/Riyadh", utc("2026-11-19T00:00:00Z")))).toBe("2026-11-19T06:00:00.000Z");
    // بعد الموعد: اليوم التالي
    expect(iso(nextRun("09:00", "Asia/Riyadh", utc("2026-11-19T06:00:00Z")))).toBe("2026-11-20T06:00:00.000Z");
    // 23:45 بالرياض: 00:30 الجاي هو بعد منتصف الليل محلياً رغم أن UTC لسا نفس اليوم
    expect(iso(nextRun("00:30", "Asia/Riyadh", utc("2026-11-19T20:45:00Z")))).toBe("2026-11-19T21:30:00.000Z");
  });

  it("يتجاوز تاريخ UTC: 01:00 بالرياض = 22:00 UTC اليوم السابق", () => {
    expect(iso(nextRun("01:00", "Asia/Riyadh", utc("2026-11-19T12:00:00Z")))).toBe("2026-11-19T22:00:00.000Z");
  });

  it("نفس اللحظة بمناطق مختلفة", () => {
    const after = utc("2026-01-15T00:00:00Z");
    expect(iso(nextRun("09:00", "UTC", after))).toBe("2026-01-15T09:00:00.000Z");
    expect(iso(nextRun("09:00", "America/New_York", after))).toBe("2026-01-15T14:00:00.000Z"); // شتاء UTC-5
    expect(iso(nextRun("09:00", "Asia/Kolkata", after))).toBe("2026-01-15T03:30:00.000Z"); // UTC+5:30
    expect(iso(nextRun("09:00", "Pacific/Auckland", after))).toBe("2026-01-15T20:00:00.000Z"); // صيف نيوزيلندا UTC+13 (09:00 اليوم مضى فالجاي بكرة)
  });

  it("التوقيت الصيفي: نفس الساعة المحلية قبل التغيير وبعده", () => {
    // نيويورك: التغيير 2026-03-08 (02:00 → 03:00)
    expect(iso(nextRun("09:00", "America/New_York", utc("2026-03-07T00:00:00Z")))).toBe("2026-03-07T14:00:00.000Z");
    expect(iso(nextRun("09:00", "America/New_York", utc("2026-03-08T00:00:00Z")))).toBe("2026-03-08T13:00:00.000Z");
    // وقت داخل الفجوة (02:30 ما وجد): ينزاح بعد الفجوة
    expect(iso(zonedTimeToUtc(2026, 3, 8, 2, 30, "America/New_York"))).toBe("2026-03-08T07:30:00.000Z");
    // وقت متكرر (01:30 في 2026-11-01): أول مرة
    expect(iso(zonedTimeToUtc(2026, 11, 1, 1, 30, "America/New_York"))).toBe("2026-11-01T05:30:00.000Z");
  });

  it("آخر موعد مضى", () => {
    expect(iso(lastSlot("09:00", "Asia/Riyadh", utc("2026-11-19T07:00:00Z")))).toBe("2026-11-19T06:00:00.000Z");
    expect(iso(lastSlot("09:00", "Asia/Riyadh", utc("2026-11-19T05:59:00Z")))).toBe("2026-11-18T06:00:00.000Z");
    // عند الموعد بالضبط يُحسب مضى
    expect(iso(lastSlot("09:00", "Asia/Riyadh", utc("2026-11-19T06:00:00Z")))).toBe("2026-11-19T06:00:00.000Z");
  });
});

describe("الموعد الفائت", () => {
  const base = { time: "09:00", timeZone: "Asia/Riyadh", enabled: true };
  it("موعد مضى بعد آخر محسوب = فات", () => {
    expect(iso(missedSlot({ ...base, handledUntil: utc("2026-11-18T06:00:00Z") }, utc("2026-11-19T08:00:00Z"))!)).toBe("2026-11-19T06:00:00.000Z");
  });
  it("مواعيد كثيرة فاتت: يرجع آخرها فقط (واحد)", () => {
    expect(iso(missedSlot({ ...base, handledUntil: utc("2026-11-10T06:00:00Z") }, utc("2026-11-19T08:00:00Z"))!)).toBe("2026-11-19T06:00:00.000Z");
  });
  it("ما فات شي لو المحسوب هو آخر موعد، أو الجدول معطّل", () => {
    expect(missedSlot({ ...base, handledUntil: utc("2026-11-19T06:00:00Z") }, utc("2026-11-19T08:00:00Z"))).toBeNull();
    expect(missedSlot({ ...base, enabled: false, handledUntil: 0 }, utc("2026-11-19T08:00:00Z"))).toBeNull();
  });
});

describe("التحقق", () => {
  it("الوقت والمنطقة", () => {
    expect(isValidTime("09:30")).toBe(true);
    for (const bad of ["9:30", "24:00", "09:60", "", 930, null]) expect(isValidTime(bad)).toBe(false);
    expect(isValidTimeZone("Asia/Riyadh")).toBe(true);
    expect(isValidTimeZone("Mars/Base")).toBe(false);
  });
  it("المنطقة الافتراضية الرياض، والقائمة لازم تكون موجودة", () => {
    const ok = checkScheduleInput({ listId: "a", time: "08:00", enabled: true }, ["a"]);
    expect(ok).toEqual({ ok: true, listId: "a", time: "08:00", timeZone: "Asia/Riyadh", enabled: true });
    expect(checkScheduleInput({ listId: "x", time: "08:00", enabled: true }, ["a"]).ok).toBe(false);
    expect(checkScheduleInput({ listId: "a", time: "08:00", timeZone: "Nope/Zone", enabled: true }, ["a"]).ok).toBe(false);
  });
});
