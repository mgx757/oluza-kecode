import { describe, expect, it } from "vitest";
import { BRAIN_MAX_BYTES, BRAIN_MAX_DOCS, type BrainDoc } from "@kecode/shared";
import { addDoc, brainDirty, brainProblem, brainUsage, deleteDoc, editDoc, pickSelected, renameDoc } from "../src/brainModel";

const d = (id: string, title = id, content = ""): BrainDoc => ({ id, title, content, updatedAt: 0 });

describe("محرر العقل: العمليات", () => {
  it("إضافة بعنوان فريد، وتسمية، وتعديل، وحذف", () => {
    let docs = addDoc([], "a", 1);
    docs = addDoc(docs, "b", 2);
    expect(docs.map((x) => x.title)).toEqual(["وثيقة جديدة", "وثيقة جديدة 2"]);
    docs = renameDoc(docs, "a", "قواعد");
    docs = editDoc(docs, "a", "نص");
    expect(docs[0]).toMatchObject({ title: "قواعد", content: "نص" });
    expect(deleteDoc(docs, "a").map((x) => x.id)).toEqual(["b"]);
  });
  it("المحدد بعد الحذف: نفسه لو باقي وإلا الأولى وإلا null", () => {
    expect(pickSelected([d("a"), d("b")], "b")).toBe("b");
    expect(pickSelected([d("a")], "zz")).toBe("a");
    expect(pickSelected([], "a")).toBeNull();
  });
  it("dirty: يكتشف العنوان والمحتوى والعدد", () => {
    const saved = [d("a", "A", "x")];
    expect(brainDirty(saved, [d("a", "A", "x")])).toBe(false);
    expect(brainDirty(saved, [d("a", "A", "y")])).toBe(true);
    expect(brainDirty(saved, [d("a", "B", "x")])).toBe(true);
    expect(brainDirty(saved, [])).toBe(true);
  });
});

describe("محرر العقل: الحدود", () => {
  it("50 وثيقة و100 كيلوبايت وعنوان مطلوب", () => {
    expect(brainProblem(Array.from({ length: BRAIN_MAX_DOCS }, (_, i) => d(`d${i}`)))).toBeNull();
    expect(brainProblem(Array.from({ length: BRAIN_MAX_DOCS + 1 }, (_, i) => d(`d${i}`)))).toMatch(/50/);
    expect(brainProblem([d("a", "A", "x".repeat(BRAIN_MAX_BYTES))])).toMatch(/كيلوبايت/);
    expect(brainProblem([d("a", "  ")])).toMatch(/عنوان/);
  });
  it("الحجم بالبايت (العربي بايتين للحرف)", () => {
    expect(brainUsage([d("a", "عب", "عب")])).toEqual({ count: 1, bytes: 8 });
  });
});

describe("القواعد المطبّقة", () => {
  it("مطوية افتراضياً وتعرض العدد، ونافذة البدء فيها القسم", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { AppliedRules } = await import("../src/Brain");
    const closed = renderToStaticMarkup(createElement(AppliedRules, { applied: [{ id: "a", title: "A", source: "global" }, { id: "b", title: "B", source: "project" }] }));
    expect(closed).toContain("القواعد المطبّقة (2)");
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain("<ul");
  });
});
