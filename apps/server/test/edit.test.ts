import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildEdit, buildEditFromContent, resolveInProject } from "../src/edit.js";

let root: string;
let outside: string;

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "kecode-edit-"));
  outside = mkdtempSync(path.join(os.tmpdir(), "kecode-outside-"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "a.txt"), "hello world\n");
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("edit.ts", () => {
  it("تعديل ملف موجود", async () => {
    const e = await buildEdit(root, "1", "Edit", { file_path: "src/a.txt", old_string: "world", new_string: "kecode" });
    expect(e).toMatchObject({ tool: "Edit", before: "hello world\n", after: "hello kecode\n" });
    expect(e.filePath).toBe(path.join("src", "a.txt"));
    // البناء لا يكتب شيئاً على القرص
    expect(readFileSync(path.join(root, "src", "a.txt"), "utf8")).toBe("hello world\n");
  });

  it("إنشاء ملف جديد", async () => {
    const e = await buildEdit(root, "2", "Write", { file_path: "new.txt", content: "جديد" });
    expect(e).toMatchObject({ tool: "Write", before: "", after: "جديد", filePath: "new.txt" });
    const f = await buildEditFromContent(root, "3", "other.txt", "x");
    expect(f).toMatchObject({ tool: "Write", before: "" });
    const g = await buildEditFromContent(root, "4", path.join(root, "src", "a.txt"), "y");
    expect(g).toMatchObject({ tool: "Edit", before: "hello world\n" });
  });

  it("يرفض مساراً بـ ..", async () => {
    await expect(buildEdit(root, "5", "Write", { file_path: "../escape.txt", content: "x" })).rejects.toThrow("خارج مجلد المشروع");
    expect(() => resolveInProject(root, "src/../../escape.txt")).toThrow("خارج مجلد المشروع");
  });

  it("يرفض مساراً مطلقاً خارج المشروع", async () => {
    await expect(buildEdit(root, "6", "Write", { file_path: path.join(outside, "x.txt"), content: "x" })).rejects.toThrow("خارج مجلد المشروع");
    await expect(buildEditFromContent(root, "7", path.join(outside, "x.txt"), "x")).rejects.toThrow("خارج مجلد المشروع");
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
