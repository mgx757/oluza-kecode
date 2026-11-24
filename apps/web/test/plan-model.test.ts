import { describe, expect, it } from "vitest";
import type { PlanDraftTask } from "@seework/shared";
import { criteriaFromText, draftDepOptions, draftProblem, moveDraftTask, removeDraftTask, toggleDraftDep, updateDraftTask } from "../src/planModel";
import { emptyState, reducer } from "../src/useServer";

const t = (key: string, dependsOn: string[] = []): PlanDraftTask => ({ key, title: `مهمة ${key}`, description: "", acceptanceCriteria: [], engine: "claude-code", dependsOn });

describe("مسودة الخطة", () => {
  const draft = [t("a"), t("b", ["a"]), t("c", ["b"])];

  it("التعديل وتغيير المحرّك لمهمة وحدة بدون ما تتغير الباقية", () => {
    const d = updateDraftTask(draft, "b", { title: "جديد", engine: "codex" });
    expect(d[1]).toMatchObject({ title: "جديد", engine: "codex", dependsOn: ["a"] });
    expect(d[0]).toBe(draft[0]);
  });

  it("الحذف يشيل المهمة من اعتماديات غيرها", () => {
    expect(removeDraftTask(draft, "b").map((x) => [x.key, x.dependsOn])).toEqual([
      ["a", []],
      ["c", []],
    ]);
  });

  it("الترتيب: خطوة لفوق أو لتحت، والحدود ما تتغير", () => {
    expect(moveDraftTask(draft, "c", -1).map((x) => x.key)).toEqual(["a", "c", "b"]);
    expect(moveDraftTask(draft, "a", -1)).toBe(draft);
    expect(moveDraftTask(draft, "c", 1)).toBe(draft);
  });

  it("الاعتماديات: إضافة وإزالة، والحلقة ما تنضاف ولا تنعرض كخيار", () => {
    expect(toggleDraftDep(draft, "c", "a")[2].dependsOn).toEqual(["b", "a"]);
    expect(toggleDraftDep(draft, "b", "a")[1].dependsOn).toEqual([]);
    // a ← b ← c: لو a اعتمدت على c تصير حلقة
    expect(toggleDraftDep(draft, "a", "c")).toBe(draft);
    expect(draftDepOptions(draft, "a")).toEqual([]);
    expect(draftDepOptions(draft, "c").map((x) => x.key)).toEqual(["a", "b"]);
  });

  it("سبب المنع قبل الاعتماد: عنوان فاضي، أو مسودة فاضية", () => {
    expect(draftProblem(draft)).toBeNull();
    expect(draftProblem(updateDraftTask(draft, "a", { title: "  " }))).toBe("المهمة 1: العنوان مطلوب.");
    expect(draftProblem([])).toContain("فاضية");
  });

  it("معايير القبول من نص: سطر لكل معيار بدون «- »", () => {
    expect(criteriaFromText("- الاختبارات تمر\n\n* الصفحة تفتح\n  نص عادي ")).toEqual(["الاختبارات تمر", "الصفحة تفتح", "نص عادي"]);
  });

  it("حدث plan ما يغيّر حالة الجلسات في reducer", () => {
    const s = emptyState();
    expect(reducer(s, { type: "event", event: { type: "plan", path: "/p", planId: "x", state: "running" } })).toBe(s);
  });
});
