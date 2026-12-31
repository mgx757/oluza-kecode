import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { judgePrompt } from "../src/judge.js";
import { reminderPrompt } from "../src/taskCheck.js";
import { addTasks, cleanCriteria, readTasks, setReport, taskPrompt, updateTask } from "../src/tasks.js";
import { removeLater } from "./removeLater.js";

const S = "scope1";
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-criteria-"));
  process.env.SEEWORK_DATA_DIR = dir;
});
afterEach(() => removeLater(dir));

describe("شروط «متى تعتبر خلصت؟»", () => {
  it("تتنظف: علامات القائمة والفاضي والمكرر، والعدد له حد", () => {
    expect(cleanCriteria(["- الاختبارات تنجح", " 2. الصفحة  تفتح ", "", "[ ] الاختبارات تنجح", "3.5 seconds at most"])).toEqual(["الاختبارات تنجح", "الصفحة تفتح", "3.5 seconds at most"]);
    expect(cleanCriteria(undefined)).toEqual([]);
    expect(cleanCriteria(["x".repeat(400)])[0]).toHaveLength(300);
    expect(() => cleanCriteria("a")).toThrow(/غير صالحة/);
    expect(() => cleanCriteria(Array.from({ length: 13 }, (_, i) => `c${i}`))).toThrow(/12/);
  });

  it("تعديل الشروط يلغي البلاغ القديم، وتعديل العنوان لا، وبدء جلسة جديدة يبدأ من الصفر", () => {
    const [t] = addTasks(S, "C:/p", [{ title: "A", criteria: ["one", "two"] }]);
    updateTask(S, "C:/p", t!.id, { sessionId: "s1" });
    const report = { at: 1, results: [{ met: true, how: "x" }, { met: true, how: "y" }] };
    setReport(S, "C:/p", t!.id, "s1", report);
    updateTask(S, "C:/p", t!.id, { title: "B", criteria: ["one", "two"] });
    expect(readTasks(S)[0]).toMatchObject({ title: "B", reports: { s1: report } });
    updateTask(S, "C:/p", t!.id, { criteria: ["one"] });
    expect(readTasks(S)[0]!.reports).toBeUndefined();
    setReport(S, "C:/p", t!.id, "s1", report);
    updateTask(S, "C:/p", t!.id, { sessionId: "s2" });
    expect(readTasks(S)[0]!.reports).toBeUndefined();
    updateTask(S, "C:/p", t!.id, { criteria: [] });
    expect(readTasks(S)[0]!.criteria).toBeUndefined();
  });

  it("تطلع في رسالة المهمة والتذكير بلغتها، ويقارن بها الحَكَم", () => {
    const [t, plain] = addTasks(S, "C:/p", [{ title: "A", criteria: ["الاختبارات تنجح"] }, { title: "B" }]);
    expect(taskPrompt(t!, "ar")).toMatch(/تُعتبر المهمة منتهية[\s\S]*1\. الاختبارات تنجح[\s\S]*task_check/);
    expect(taskPrompt(plain!, "ar")).not.toContain("task_check");
    expect(reminderPrompt(["الاختبارات تنجح"])).toContain("تأكد من شروطها");
    expect(reminderPrompt(["tests pass"])).toContain("Before this task is closed");
    expect(judgePrompt(t!, [], "ar")).toContain("- الاختبارات تنجح");
  });
});
