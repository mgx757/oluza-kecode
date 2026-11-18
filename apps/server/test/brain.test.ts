import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { BRAIN_MAX_BYTES, BRAIN_MAX_DOCS } from "@kecode/shared";
import { BrainError, buildBrainPrompt, onBrainChange, previewApplied, projectKey, readDocs, saveDocs, type BrainChange } from "../src/brain.js";

const doc = (title: string, content = "x") => ({ id: title, title, content, updatedAt: 0 });
let proj: string;
beforeEach(() => {
  process.env.KECODE_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "kecode-brain-"));
  proj = path.join(os.tmpdir(), "some-project-" + Math.random());
});

describe("تخزين عقل المشروع", () => {
  it("يحفظ ويقرأ كل مخزن على حدة داخل مجلد البيانات", () => {
    saveDocs("project", [doc("A", "aa")], proj);
    saveDocs("global", [doc("G", "gg")]);
    expect(readDocs("project", proj).map((d) => d.title)).toEqual(["A"]);
    expect(readDocs("global").map((d) => d.title)).toEqual(["G"]);
    expect(readDocs("project", path.join(proj, "other"))).toEqual([]);
    expect(projectKey(proj)).toMatch(/^[0-9a-f]{32}$/);
  });
  it("بدون ملف = قائمة فاضية", () => {
    expect(readDocs("global")).toEqual([]);
  });
});

describe("الحدود", () => {
  it("أكثر من 50 وثيقة مرفوض", () => {
    const many = Array.from({ length: BRAIN_MAX_DOCS + 1 }, (_, i) => doc(`d${i}`));
    expect(() => saveDocs("global", many)).toThrow(BrainError);
    expect(() => saveDocs("global", many.slice(0, BRAIN_MAX_DOCS))).not.toThrow();
  });
  it("أكثر من 100 كيلوبايت مرفوض", () => {
    expect(() => saveDocs("global", [doc("big", "a".repeat(BRAIN_MAX_BYTES))])).toThrow(/كيلوبايت/);
    expect(() => saveDocs("global", [doc("ok", "a".repeat(BRAIN_MAX_BYTES - 10))])).not.toThrow();
  });
  it("عنوان فاضي أو شكل غلط مرفوض والمحفوظ ما يتغير", () => {
    saveDocs("global", [doc("keep")]);
    expect(() => saveDocs("global", [doc("  ")])).toThrow(BrainError);
    expect(() => saveDocs("global", [{ title: 1 }])).toThrow(BrainError);
    expect(() => saveDocs("global", "no")).toThrow(BrainError);
    expect(readDocs("global").map((d) => d.title)).toEqual(["keep"]);
  });
});

describe("الحقن والمعاينة", () => {
  it("العامة أولاً ثم المشروع، وكل وثيقة موسومة بمصدرها", () => {
    saveDocs("project", [doc("P1", "project body")], proj);
    saveDocs("global", [doc("G1", "global body")]);
    const text = buildBrainPrompt(proj)!;
    expect(text.indexOf("[Global rule] G1")).toBeGreaterThan(-1);
    expect(text.indexOf("[Global rule] G1")).toBeLessThan(text.indexOf("[Project doc] P1"));
    expect(text).toContain("global body");
    expect(text).toContain("project body");
  });
  it("بدون وثائق = null", () => {
    expect(buildBrainPrompt(proj)).toBeNull();
  });
  it("المعاينة بنفس ترتيب الحقن مع المصدر، وتتجاهل الوثائق الفاضية", () => {
    saveDocs("project", [doc("P1")], proj);
    saveDocs("global", [doc("G1"), doc("G2"), doc("empty", "  ")]);
    expect(previewApplied(proj).map((a) => `${a.source}:${a.title}`)).toEqual(["global:G1", "global:G2", "project:P1"]);
  });
});

describe("حدث النشاط", () => {
  it("يُبث عند الإضافة والتعديل والحذف فقط", () => {
    const events: BrainChange[] = [];
    const off = onBrainChange((c) => events.push(c));
    saveDocs("global", [doc("A", "1")]);
    saveDocs("global", [doc("A", "1")]);
    saveDocs("global", [doc("A", "2")]);
    saveDocs("global", []);
    off();
    expect(events.map((e) => [e.added, e.changed, e.removed])).toEqual([[["A"], [], []], [[], ["A"], []], [[], [], ["A"]]]);
  });
});
