import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { MAX_SESSION_FILES } from "@seework/shared";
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
  // بدون متغيرات git الموروثة (hook مثلاً)، وإلا ينشأ المستودع في مكان ثاني
  execFileSync("git", ["init", "-q"], { cwd: d, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) });
  expect(await sessionFiles(d)).toEqual({ files: [".gitignore", "README.md", "src/a.ts"], more: false });
}, 20_000);

it("ملفات الأسرار ما تنحسب من الحد، ومجلد ما ينقرا خطأ مو فاضي", async () => {
  const d = folder(["src/a.ts"]);
  for (let i = 0; i <= MAX_SESSION_FILES; i++) writeFileSync(path.join(d, `.env.${i}`), "");
  expect(await sessionFiles(d)).toEqual({ files: ["src/a.ts"], more: false });
  await expect(sessionFiles(path.join(d, "gone"))).rejects.toThrow();
}, 60_000);

it("مجلد عادي: نمر عليه بدون مجلدات الحزم", async () => {
  expect((await sessionFiles(folder(FILES))).files).toEqual(["README.md", "out/log.txt", "src/a.ts"]);
}, 20_000);
