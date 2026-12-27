import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { codexCommand, codexLaunchSpec } from "../src/engines/codex-rpc.js";

const TRIPLE = "x86_64-pc-windows-msvc";
let dir: string;
let oldPath: string | undefined;
let oldPathExt: string | undefined;
const put = (...parts: string[]) => {
  const file = path.join(dir, ...parts);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, parts.at(-1) === "package.json" ? "{}" : "");
  return file;
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "seework-codex-launch-")));
  oldPath = process.env.PATH;
  oldPathExt = process.env.PATHEXT;
  process.env.PATH = dir;
  process.env.PATHEXT = ".cmd";
  put("codex.cmd");
});
afterEach(() => {
  process.env.PATH = oldPath;
  if (oldPathExt === undefined) delete process.env.PATHEXT;
  else process.env.PATHEXT = oldPathExt;
  rmSync(dir, { recursive: true, force: true });
});

describe("أمر تشغيل Codex على ويندوز", () => {
  const pkg = ["node_modules", "@openai", "codex"];

  it("npm: يشغّل codex.exe مباشرة، مو codex.js (يفتح نافذة طرفية من تطبيق سطح المكتب)", () => {
    put(...pkg, "bin", "codex.js");
    const platformPkg = [...pkg, "node_modules", "@openai", "codex-win32-x64"];
    put(...platformPkg, "package.json");
    const exe = put(...platformPkg, "vendor", TRIPLE, "bin", "codex.exe");
    expect(codexCommand(["login"], "win32", "x64")).toEqual({ file: exe, args: ["login"] });
  });

  it("حزمة النظام جنب codex، أو vendor داخل الحزمة نفسها", () => {
    put(...pkg, "bin", "codex.js");
    const own = put(...pkg, "vendor", TRIPLE, "bin", "codex.exe");
    expect(codexCommand(["app-server"], "win32", "x64")?.file).toBe(own);
    put("node_modules", "@openai", "codex-win32-x64", "package.json");
    const hoisted = put("node_modules", "@openai", "codex-win32-x64", "vendor", TRIPLE, "bin", "codex.exe");
    expect(codexCommand(["app-server"], "win32", "x64")?.file).toBe(hoisted);
  });

  it("بدون exe يرجع لـ codex.js، وبدون الحزمة لـ cmd.exe", () => {
    expect(codexLaunchSpec("win32")).toMatchObject({ verbatim: true });
    const js = put(...pkg, "bin", "codex.js");
    expect(codexLaunchSpec("win32")).toEqual({ file: process.execPath, args: [js, "app-server"] });
  });
});
