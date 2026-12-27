import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyUnifiedDiff, buildEdit, buildEditFromProposals, resolveInProject } from "../src/edit.js";

let root: string;
let outside: string;

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-edit-"));
  outside = mkdtempSync(path.join(os.tmpdir(), "seework-outside-"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "a.txt"), "hello world\n");
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("edit.ts", () => {
  it("تعديل ملف موجود", async () => {
    const e = await buildEdit(root, "1", "Edit", { file_path: "src/a.txt", old_string: "world", new_string: "seework" });
    expect(e).toMatchObject({ tool: "Edit", before: "hello world\n", after: "hello seework\n" });
    expect(e.filePath).toBe(path.join("src", "a.txt"));
    // البناء لا يكتب شيئاً على القرص
    expect(readFileSync(path.join(root, "src", "a.txt"), "utf8")).toBe("hello world\n");
  });

  it("إنشاء ملف جديد", async () => {
    const e = await buildEdit(root, "2", "Write", { file_path: "new.txt", content: "جديد" });
    expect(e).toMatchObject({ tool: "Write", before: "", after: "جديد", filePath: "new.txt" });
    const f = await buildEditFromProposals(root, "3", [{ filePath: "other.txt", change: "content", after: "x" }]);
    expect(f).toMatchObject({ tool: "Write", before: "" });
    const g = await buildEditFromProposals(root, "4", [{ filePath: path.join(root, "src", "a.txt"), change: "content", after: "y" }]);
    expect(g).toMatchObject({ tool: "Edit", before: "hello world\n" });
  });

  it("يرفض مساراً بـ ..", async () => {
    await expect(buildEdit(root, "5", "Write", { file_path: "../escape.txt", content: "x" })).rejects.toThrow("خارج مجلد المشروع");
    expect(() => resolveInProject(root, "src/../../escape.txt")).toThrow("خارج مجلد المشروع");
  });

  it("يرفض مساراً مطلقاً خارج المشروع", async () => {
    await expect(buildEdit(root, "6", "Write", { file_path: path.join(outside, "x.txt"), content: "x" })).rejects.toThrow("خارج مجلد المشروع");
    await expect(buildEditFromProposals(root, "7", [{ filePath: path.join(outside, "x.txt"), change: "content", after: "x" }])).rejects.toThrow("خارج مجلد المشروع");
  });

  it.runIf(process.platform === "win32")("ويندوز: يرفض قرصاً ثانياً", () => {
    const drive = path.parse(root).root[0].toUpperCase();
    const other = drive === "Z" ? "Y" : "Z";
    expect(() => resolveInProject(root, `${other}:\\x.txt`)).toThrow("خارج مجلد المشروع");
  });

  it("يرفض المشروع نفسه بدون ملف", () => {
    expect(() => resolveInProject(root, ".")).toThrow();
  });
});

describe("تغييرات بصيغة diff (Codex)", () => {
  it("يطبّق unified diff على المحتوى الحالي، والبناء ما يكتب شي", async () => {
    const e = await buildEditFromProposals(root, "p1", [{ filePath: "src/a.txt", change: "patch", diff: "@@ -1 +1 @@\n-hello world\n+hello codex\n" }]);
    expect(e).toMatchObject({ tool: "Edit", before: "hello world\n", after: "hello codex\n" });
    expect(e.raw).toBeUndefined();
    expect(e.more).toBeUndefined();
    expect(readFileSync(path.join(root, "src", "a.txt"), "utf8")).toBe("hello world\n");
  });

  it("diff ما ينطبق: يرجع خاماً بدون before/after", async () => {
    const diff = "@@ -1 +1 @@\n-not in file\n+x\n";
    const e = await buildEditFromProposals(root, "p2", [{ filePath: "src/a.txt", change: "patch", diff }]);
    expect(e).toMatchObject({ filePath: path.join("src", "a.txt"), before: "", after: "", raw: diff });
    expect(applyUnifiedDiff("a\n", "كلام مو diff")).toBeNull();
  });

  it("ملف بنهايات CRLF مع diff بنهايات LF: ينطبق ويحافظ على CRLF", () => {
    expect(applyUnifiedDiff("one\r\ntwo\r\n", "@@ -1,2 +1,2 @@\n one\n-two\n+2\n")).toBe("one\r\n2\r\n");
  });

  it("عدة ملفات في طلب واحد: الأول أساس والباقي في more، مع الحذف والنقل", async () => {
    writeFileSync(path.join(root, "gone.txt"), "bye\n");
    const e = await buildEditFromProposals(root, "p3", [
      { filePath: "src/a.txt", change: "patch", diff: "@@ -1 +1 @@\n-hello world\n+hi\n" },
      { filePath: "fresh.txt", change: "content", after: "new\n" },
      { filePath: "gone.txt", change: "delete" },
      { filePath: "src/a.txt", movePath: "src/b.txt", change: "patch", diff: "@@ -1 +1 @@\n-hello world\n+moved\n" },
    ]);
    expect(e).toMatchObject({ id: "p3", tool: "Edit", after: "hi\n" });
    expect(e.more).toEqual([
      { tool: "Write", filePath: "fresh.txt", before: "", after: "new\n" },
      { tool: "Delete", filePath: "gone.txt", before: "bye\n", after: "" },
      { tool: "Edit", filePath: path.join("src", "a.txt"), movePath: path.join("src", "b.txt"), before: "hello world\n", after: "moved\n" },
    ]);
  });

  it("أي ملف (أو مسار نقل) خارج المشروع يرفض الطلب كاملاً", async () => {
    const ok = { filePath: "src/a.txt", change: "content" as const, after: "x" };
    await expect(buildEditFromProposals(root, "p4", [ok, { filePath: "../x.txt", change: "delete" }])).rejects.toThrow("خارج مجلد المشروع");
    await expect(buildEditFromProposals(root, "p5", [{ ...ok, movePath: path.join(outside, "y.txt") }])).rejects.toThrow("خارج مجلد المشروع");
  });
});
