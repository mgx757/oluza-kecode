import { describe, expect, it } from "vitest";
import type { ProjectSchedule } from "@seework/shared";
import { SCHEDULE_TIME_ZONES, attentionNotice, initialScheduleForm, lastRunText, lastRunTone, nextRunText, scheduleProblem, whenText } from "../src/scheduleModel";

const sched: ProjectSchedule = { listId: "default", time: "09:00", timeZone: "Asia/Riyadh", enabled: true, nextRun: Date.parse("2026-11-19T06:00:00Z") };

describe("نصوص الجدولة", () => {
  it("الوقت يُعرض بتوقيت المنطقة: 06:00 UTC = 09:00 بالرياض", () => {
    expect(whenText(Date.parse("2026-11-19T06:00:00Z"), "Asia/Riyadh")).toMatch(/0?9[:٫.]00|٠?٩[:٫.]٠٠/);
    expect(whenText(Date.parse("2026-11-19T06:00:00Z"), "UTC")).not.toBe(whenText(Date.parse("2026-11-19T06:00:00Z"), "Asia/Riyadh"));
  });

  it("الموعد الجاي: بدون جدول أو معطّل أو فيه وقت", () => {
    expect(nextRunText(null)).toBe("ما فيه جدول.");
    expect(nextRunText({ ...sched, enabled: false, nextRun: null })).toBe("معطّل");
    expect(nextRunText(sched)).toBe(whenText(sched.nextRun!, "Asia/Riyadh"));
  });

  it("آخر تشغيل: النتيجة والسبب، ولون كل نتيجة", () => {
    expect(lastRunText(undefined, "UTC")).toBe("ما اشتغل بعد.");
    const at = Date.parse("2026-11-18T06:00:00Z");
    expect(lastRunText({ at, result: "skipped", reason: "ما فيه مهام جديدة في القائمة." }, "Asia/Riyadh")).toBe(`تخطّت — ${whenText(at, "Asia/Riyadh")} — ما فيه مهام جديدة في القائمة.`);
    expect(lastRunText({ at, result: "missed" }, "Asia/Riyadh")).toMatch(/^فات — /);
    expect(lastRunText({ at, result: "started", tasks: 2 }, "Asia/Riyadh")).toMatch(/^بدأت — /);
    expect(lastRunText({ at, result: "failed", reason: "x" }, "Asia/Riyadh")).toMatch(/^فشلت — .* — x$/);
    expect([lastRunTone("started"), lastRunTone("failed"), lastRunTone("missed"), lastRunTone("skipped")]).toEqual(["success", "danger", "warning", "neutral"]);
  });

  it("النموذج: الافتراضي الرياض 09:00، والتحقق", () => {
    expect(SCHEDULE_TIME_ZONES[0]).toBe("Asia/Riyadh");
    const f = initialScheduleForm(null, "default");
    expect(f).toEqual({ listId: "default", time: "09:00", timeZone: "Asia/Riyadh", enabled: true });
    expect(initialScheduleForm({ ...sched, time: "21:30", timeZone: "UTC", enabled: false }, "x")).toEqual({ listId: "default", time: "21:30", timeZone: "UTC", enabled: false });
    expect(scheduleProblem(f, ["default"])).toBeNull();
    expect(scheduleProblem({ ...f, listId: "gone" }, ["default"])).toMatch(/قائمة/);
    expect(scheduleProblem({ ...f, time: "9:00" }, ["default"])).toMatch(/HH:MM/);
    expect(scheduleProblem({ ...f, timeZone: "Mars/Base" }, ["default"])).toMatch(/المنطقة/);
  });

  it("إشعار الموافقة: عنوان ثابت واسم المهمة", () => {
    expect(attentionNotice({ title: "إصلاح الدخول" })).toEqual({ title: "مهمة مجدولة تنتظر موافقتك", body: "إصلاح الدخول" });
  });
});
