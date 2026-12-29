import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { sessionFiles } from "../src/fileList.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
function folder(files: string[]) {
  const d = mkdtempSync(path.join(tmpdir(), "seework-files-"));
  dirs.push(d);
  for (const f of files) {
    mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    writeFileSync(path.join(d, f), "x");
  }
  return d;
}
const FILES = ["src/a.ts", "README.md", ".env", "node_modules/x/i.js", "out/log.txt"];

it("مستودع: بدون المتجاهلة ولا ملفات الأسرار", async () => {
  const d = folder([...FILES, ".gitignore"]);
  writeFileSync(path.join(d, ".gitignore"), "node_modules\nout\n");
  execFileSync("git", ["init", "-q"], { cwd: d });
  expect(await sessionFiles(d)).toEqual({ files: [".gitignore", "README.md", "src/a.ts"], more: false });
}, 20_000);

it("مجلد عادي: نمر عليه بدون مجلدات الحزم", async () => {
  expect((await sessionFiles(folder(FILES))).files).toEqual(["README.md", "out/log.txt", "src/a.ts"]);
}, 20_000);
