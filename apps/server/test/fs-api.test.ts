import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_EDITOR_FILE_BYTES, MAX_EDITOR_WRITE_BYTES } from "@seework/shared";
import { FsError, gitStatusIn, hashBytes, listDirIn, parsePorcelain, readFileIn, realRoot, resolveInRoot, splitRel, writeFileIn } from "../src/fsApi.js";
import { removeDir } from "./tmp-helper.js";

let base: string;
let root: string;
let outside: string;
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).trim();

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), "seework-fs-"));
  root = path.join(base, "root");
  outside = path.join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(path.join(outside, "secret.txt"), "secret");
  writeFileSync(path.join(root, "a.txt"), "hello\n");
  root = realRoot(root);
});
afterEach(() => removeDir(base));

/** رابط رمزي لمجلد: junction في ويندوز (ما يحتاج صلاحيات) */
function linkDir(target: string, at: string) {
  symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir");
}

const rejects = (fn: () => unknown) => expect(fn).toThrow(FsError);

describe("حراسة المسارات", () => {
  it("يرفض .. والمسارات المطلقة وحروف الأقراص وNUL و.git", () => {
    for (const bad of ["../x", "a/../../x", "..", "sub/..\\..\\x", "/etc/passwd", "\\\\server\\share", "C:/Windows/win.ini", "c:x", "a\0b", ".git/config", "sub/.GIT/hooks/pre-commit", "a\nb"]) {
      rejects(() => splitRel(bad));
    }
    rejects(() => splitRel(42));
    rejects(() => splitRel("x".repeat(5000)));
    expect(splitRel("./sub//b.txt")).toEqual(["sub", "b.txt"]);
    expect(splitRel("")).toEqual([]);
  });

  it.runIf(process.platform === "win32")("ويندوز: يرفض التدفقات البديلة وأسماء الأجهزة والنقطة بالنهاية", () => {
    for (const bad of ["a.txt:stream", "CON", "sub/nul.txt", "a.txt.", "a.txt "]) rejects(() => splitRel(bad));
  });

  it("رابط رمزي لبرا الجذر: يُرفض للقراءة والكتابة والسرد، وما ينعرض في المستكشف", async () => {
    linkDir(outside, path.join(root, "escape"));
    rejects(() => resolveInRoot(root, "escape/secret.txt"));
    rejects(() => resolveInRoot(root, "escape/new.txt"));
    await expect(readFileIn(root, "escape/secret.txt")).rejects.toThrow(FsError);
    expect(() => writeFileIn(root, "escape/secret.txt", "pwned", null, true)).toThrow(FsError);
    expect(() => writeFileIn(root, "escape/new.txt", "pwned", null, true)).toThrow(FsError);
    await expect(listDirIn(root, "escape")).rejects.toThrow(FsError);
    expect(readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("secret");
    expect((await listDirIn(root, "")).map((e) => e.name)).not.toContain("escape");
  });

  it("رابط رمزي داخل الجذر مسموح", async () => {
    mkdirSync(path.join(root, "real"));
    writeFileSync(path.join(root, "real", "f.txt"), "in");
    linkDir(path.join(root, "real"), path.join(root, "alias"));
    expect((await readFileIn(root, "alias/f.txt")).content).toBe("in");
  });

  it("رابط ملف معلّق يشير لبرا: ما نكتب عبره", () => {
    try {
      symlinkSync(path.join(outside, "created.txt"), path.join(root, "dangling.txt"), "file");
    } catch {
      return; // ويندوز بدون وضع المطوّر: ما نقدر ننشئ رابط ملف
    }
    expect(() => writeFileIn(root, "dangling.txt", "x", null, true)).toThrow(FsError);
    expect(() => readFileSync(path.join(outside, "created.txt"))).toThrow();
  });
});

describe("القراءة: الحجم والملفات الثنائية", () => {
  it("يقرأ النص مع hash وmtime، ويحافظ على BOM", async () => {
    writeFileSync(path.join(root, "bom.txt"), Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0x69]));
    const r = await readFileIn(root, "bom.txt");
    expect(r.content).toBe("\ufeffhi");
    expect(r.hash).toBe(hashBytes(readFileSync(path.join(root, "bom.txt"))));
    expect(r.size).toBe(5);
  });

  it("يرفض الأكبر من 256KB بسبب too-large، والحد نفسه مقبول", async () => {
    writeFileSync(path.join(root, "ok.txt"), "a".repeat(MAX_EDITOR_FILE_BYTES));
    expect((await readFileIn(root, "ok.txt")).size).toBe(MAX_EDITOR_FILE_BYTES);
    writeFileSync(path.join(root, "big.txt"), "a".repeat(MAX_EDITOR_FILE_BYTES + 1));
    await expect(readFileIn(root, "big.txt")).rejects.toMatchObject({ problem: "too-large" });
  });

  it("يرفض الثنائي (NUL أو UTF-8 غير صالح)", async () => {
    writeFileSync(path.join(root, "img.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    writeFileSync(path.join(root, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    await expect(readFileIn(root, "img.png")).rejects.toMatchObject({ problem: "binary" });
    await expect(readFileIn(root, "latin1.txt")).rejects.toMatchObject({ problem: "binary" });
  });

  it("ملف غير موجود = missing، ومجلد ما ينقرأ كملف", async () => {
    await expect(readFileIn(root, "nope.txt")).rejects.toMatchObject({ problem: "missing" });
    mkdirSync(path.join(root, "d"));
    await expect(readFileIn(root, "d")).rejects.toThrow(FsError);
  });

  it("الحفظ يرفض الأكبر من حد الكتابة", () => {
    expect(() => writeFileIn(root, "a.txt", "a".repeat(MAX_EDITOR_WRITE_BYTES + 1), null, true)).toThrow(/MB/);
  });
});

describe("الحفظ وكشف التعارض", () => {
  it("يحفظ لو hash الفتح مطابق، ويرجع hash الجديد", async () => {
    const opened = await readFileIn(root, "a.txt");
    const r = writeFileIn(root, "a.txt", "changed\n", opened.hash);
    expect(r).toMatchObject({ ok: true, hash: hashBytes(Buffer.from("changed\n")) });
    expect(readFileSync(path.join(root, "a.txt"), "utf8")).toBe("changed\n");
  });

  it("الملف تغيّر على القرص بعد الفتح: تعارض بدون كتابة، وforce يستبدل", async () => {
    const opened = await readFileIn(root, "a.txt");
    writeFileSync(path.join(root, "a.txt"), "agent wrote this\n");
    expect(writeFileIn(root, "a.txt", "mine\n", opened.hash)).toMatchObject({ ok: false, conflict: true });
    expect(readFileSync(path.join(root, "a.txt"), "utf8")).toBe("agent wrote this\n");
    expect(writeFileIn(root, "a.txt", "mine\n", opened.hash, true)).toMatchObject({ ok: true });
    expect(readFileSync(path.join(root, "a.txt"), "utf8")).toBe("mine\n");
  });

  it("الملف انحذف بعد الفتح أو انوجد ملف بنفس الاسم لملف جديد: تعارض", async () => {
    const opened = await readFileIn(root, "a.txt");
    rmSync(path.join(root, "a.txt"));
    expect(writeFileIn(root, "a.txt", "x", opened.hash)).toMatchObject({ ok: false, conflict: true });
    writeFileSync(path.join(root, "n.txt"), "exists");
    expect(writeFileIn(root, "n.txt", "x", null)).toMatchObject({ ok: false, conflict: true });
    expect(writeFileIn(root, "fresh.txt", "x", null)).toMatchObject({ ok: true });
  });

  it("ملف جديد في مجلد غير موجود يُرفض", () => {
    expect(() => writeFileIn(root, "no/such/dir.txt", "x", null)).toThrow(FsError);
  });
});

describe("المستكشف", () => {
  it("يخفي .git وnode_modules وdist ويحترم .gitignore، والمجلدات أولاً", async () => {
    sh(root, "init", "-q");
    writeFileSync(path.join(root, ".gitignore"), "*.log\nbuild/\n");
    for (const d of ["node_modules", "dist", "build", "src"]) mkdirSync(path.join(root, d));
    writeFileSync(path.join(root, "debug.log"), "x");
    writeFileSync(path.join(root, "src", "x.log"), "x");
    writeFileSync(path.join(root, "src", "m.ts"), "x");
    expect((await listDirIn(root, "")).map((e) => `${e.name}${e.dir ? "/" : ""}`)).toEqual(["src/", ".gitignore", "a.txt"]);
    expect((await listDirIn(root, "src")).map((e) => e.name)).toEqual(["m.ts"]);
  });

  it("بدون git: الإخفاء الثابت بس", async () => {
    mkdirSync(path.join(root, "node_modules"));
    writeFileSync(path.join(root, "x.log"), "x");
    expect((await listDirIn(root, "")).map((e) => e.name)).toEqual(["a.txt", "x.log"]);
  });
});

describe("قراءة git status --porcelain", () => {
  it("كل الحالات", () => {
    const out = [" M mod.ts", "M  staged.ts", "MM both.ts", "A  new.ts", "AM new2.ts", " D gone.ts", "D  rmd.ts", "?? fresh.ts", "R  to.ts", "from.ts", "C  copy.ts", "orig.ts", "UU conflict.ts", "AA both-added.ts", "DD both-del.ts", "!! ignored.ts", "?? sub/dir/x.ts", ""].join("\0");
    expect(parsePorcelain(out).files).toEqual({
      "mod.ts": "modified",
      "staged.ts": "modified",
      "both.ts": "modified",
      "new.ts": "added",
      "new2.ts": "added",
      "gone.ts": "deleted",
      "rmd.ts": "deleted",
      "fresh.ts": "untracked",
      "to.ts": "added",
      "from.ts": "deleted",
      "copy.ts": "added",
      "conflict.ts": "modified",
      "both-added.ts": "modified",
      "both-del.ts": "deleted",
      "sub/dir/x.ts": "untracked",
    });
  });

  it("أسماء فيها مسافات وأسهم ما تنلخبط (-z)", () => {
    expect(parsePorcelain(["R  new name.ts", "old -> name.ts", " M a b.ts", ""].join("\0")).files).toEqual({ "new name.ts": "added", "old -> name.ts": "deleted", "a b.ts": "modified" });
  });

  it("المحذوف من الـ index والباقي على القرص يطلع untracked (أي ترتيب)", () => {
    expect(parsePorcelain(["D  f.ts", "?? f.ts", ""].join("\0")).files).toEqual({ "f.ts": "untracked" });
    expect(parsePorcelain(["?? f.ts", "D  f.ts", ""].join("\0")).files).toEqual({ "f.ts": "untracked" });
  });

  it("prefix يقصر على المجلد الفرعي ويشيله", () => {
    expect(parsePorcelain([" M app/a.ts", " M other/b.ts", "?? app/sub/c.ts", ""].join("\0"), "app/").files).toEqual({ "a.ts": "modified", "sub/c.ts": "untracked" });
  });

  it("الحد الأقصى: truncated", () => {
    const r = parsePorcelain(["?? a", "?? b", "?? c", ""].join("\0"), "", 2);
    expect(Object.keys(r.files)).toHaveLength(2);
    expect(r.truncated).toBe(true);
  });

  it("على مستودع حقيقي من مجلد فرعي", async () => {
    sh(root, "init", "-q", "-b", "main");
    for (const [k, v] of [["user.name", "T"], ["user.email", "t@seework.local"], ["commit.gpgsign", "false"]]) sh(root, "config", k, v);
    mkdirSync(path.join(root, "app"));
    writeFileSync(path.join(root, "app", "keep.ts"), "1");
    writeFileSync(path.join(root, "app", "del.ts"), "1");
    sh(root, "add", "-A");
    sh(root, "commit", "-q", "-m", "init");
    writeFileSync(path.join(root, "app", "keep.ts"), "2");
    rmSync(path.join(root, "app", "del.ts"));
    writeFileSync(path.join(root, "app", "new.ts"), "1");
    writeFileSync(path.join(root, "a.txt"), "changed");
    expect(await gitStatusIn(realRoot(path.join(root, "app")))).toEqual({ git: true, truncated: false, files: { "keep.ts": "modified", "del.ts": "deleted", "new.ts": "untracked" } });
    expect((await gitStatusIn(outside)).git).toBe(false);
  });
});
