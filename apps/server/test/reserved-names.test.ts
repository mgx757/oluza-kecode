import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reservedNameExcludes, takeSnapshot } from "../src/snapshot.js";

const win = process.platform === "win32";
let dir: string;
let dataDir: string;
const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
/** اسم جهاز محجوز ما ينكتب إلا بمسار \\?\ (مثل اللي يصير لما وكيل يشغّل `2>nul` في bash) */
const writeReserved = (rel: string, text: string) => writeFileSync(`\\\\?\\${path.join(dir, rel)}`, text);

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "seework-reserved-")));
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-reserved-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  git("init", "-q");
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
});
afterEach(() => {
  for (const d of [dir, dataDir]) rmSync(`\\\\?\\${d}`, { recursive: true, force: true, maxRetries: 5 });
});

describe("أسماء ويندوز المحجوزة في النسخة", () => {
  it("الاستثناءات على ويندوز بس، وتغطي الاسم مع امتداد وبأي حالة أحرف", () => {
    expect(reservedNameExcludes("linux")).toEqual([]);
    const specs = reservedNameExcludes("win32");
    expect(specs).toContain(":(top,exclude,glob,icase)**/nul");
    expect(specs).toContain(":(top,exclude,glob,icase)**/lpt[1-9].*");
    // git يقارن كل ملف بكل استثناء: زيادتها تبطّئ اللقطة قبل كل أمر
    expect(specs).toHaveLength(12);
  });

  it.skipIf(!win)("ملف nul (في الجذر وفي مجلد فرعي) ما يكسر اللقطة ولا add -A للدمج، ويبقى غير متتبَّع", async () => {
    writeFileSync(path.join(dir, "b.txt"), "b\n");
    mkdirSync(path.join(dir, "sub"));
    writeReserved("nul", "x");
    writeReserved(path.join("sub", "NUL.txt"), "x");
    // بدون الاستثناء: هذا اللي كان يصير
    expect(() => git("add", "-A", "--", ".")).toThrow();
    const tree = await takeSnapshot(dir);
    const files = git("ls-tree", "-r", "--name-only", tree).split(/\r?\n/).filter(Boolean);
    expect(files.sort()).toEqual(["a.txt", "b.txt"]);
    // نفس أمر الدمج وفتح الطلب
    git("add", "-A", "--", ":/", ...reservedNameExcludes());
    expect(git("diff", "--cached", "--name-only").trim()).toBe("b.txt");
    expect(git("status", "--porcelain", "--untracked-files=all")).toMatch(/\?\? sub\/NUL\.txt/);
  });
});
