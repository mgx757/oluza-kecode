import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { acceptCheckFiles } from "../src/checkGuard.js";
import { writeChecks } from "../src/checks.js";
import { affectedLimit, affectedPackages, parseTsc, tsProjects } from "../src/seeworkCodeTools.js";
import { callSeeWorkTool, seeworkToolsFor } from "../src/seeworkTools.js";
import { Logger, setLogger } from "../src/log.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let dir: string;
let logDir: string;
let open: Session[];
const tmp = (n: string) => realpathSync.native(mkdtempSync(path.join(os.tmpdir(), `seework-code-${n}-`)));

beforeEach(() => {
  dataDir = tmp("data");
  dir = tmp("proj");
  logDir = tmp("log");
  open = [];
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of open) await s.close();
  setLogger(null);
  for (const d of [dataDir, dir, logDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const write = (files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), text);
  }
};
/** الأداة الحقيقية من المستودع، في node_modules المشروع التجريبي */
const link = (tool: string, at = "") => {
  const to = path.join(dir, at, "node_modules", tool);
  mkdirSync(path.dirname(to), { recursive: true });
  symlinkSync(realpathSync(path.join(import.meta.dirname, "../node_modules", tool)), to, "junction");
};
const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: dir, stdio: "ignore" });

function setup(approvalMode: "partial" | "full" = "full") {
  const events: ServerEvent[] = [];
  const s = new Session(dir, (e) => events.push(e), "claude-code", new FakeAdapter(), {
    store: new SessionStore(path.join(dataDir, "sessions")),
    approvalMode,
    workspace: { mode: "direct", originalDir: dir, git: true },
  });
  open.push(s);
  const ac = new AbortController();
  const cards = () => events.filter((e): e is Extract<ServerEvent, { type: "tool-request" }> => e.type === "tool-request");
  return { s, ac, cards, call: (name: string, args: unknown = {}) => callSeeWorkTool(s, name, args, ac.signal) };
}
async function until(cond: () => boolean) {
  const end = Date.now() + 10_000;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}

const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, target: "es2022", module: "nodenext", types: [], skipLibCheck: true }, include: ["src"] });

describe("diagnostics", () => {
  it("تظهر الأداتان مع package.json بس", () => {
    const names = () => seeworkToolsFor(setup().s)!.tools.map((t) => t.name);
    expect(names()).not.toContain("diagnostics");
    write({ "web/package.json": "{}" });
    expect(names()).toEqual(expect.arrayContaining(["diagnostics", "affected_tests"]));
  });

  it("tsc حقيقي: أخطاء الملف المطلوب وأخطاء غيره مفصولة، والملف برا tsconfig يتوضح", async () => {
    write({
      "app/package.json": "{}",
      "app/tsconfig.json": TSCONFIG,
      "app/src/[id] page.ts": "export const a: number = 1;\nexport const f = (x: { a: number }) => x;\nf({\n  a: 'x' });\n",
      "app/src/b.ts": 'import { a } from "./[id] page.js";\nexport const b: string = a;\n',
      "app/src/ok.ts": "export const ok = 1;\n",
      "app/outside.ts": "export const x: string = 1;\n",
    });
    link("typescript", "app");
    const { call } = setup();
    const r = await call("diagnostics", { files: ["app/src/[id] page.ts", "app/outside.ts"] });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^Problems found\.\nTypes \(app\): 1 error\(s\) in these files, 1 in other files\.\napp\/src\/\[id\] page\.ts:4:3 error TS2322/);
    expect(r.text).toMatch(/In other files:\napp\/src\/b\.ts:2:14 error TS2322/);
    expect(r.text).toContain("their types were not checked: app/outside.ts");
    expect(r.text).not.toContain("lib.es");
    write({ "app/src/[id] page.ts": "export const a = 'x';\n" });
    expect((await call("diagnostics", { files: [path.join(dir, "app/src/ok.ts")] })).text).toBe("No errors.\nTypes (app): 0 error(s) in these files, 0 in other files.");
  }, 90_000);

  it("ESLint بمسارات من مجلد إعداده، وبدون files ياخذ التعديلات غير المحفوظة في git", async () => {
    write({ "package.json": "{}", "eslint.config.js": "", "src/a.js": "1\n", "src/b.js": "1\n", "node_modules/eslint/bin/eslint.js": 'console.log("linted " + process.argv.slice(2).join(" ")); process.exit(1);\n', ".gitignore": "node_modules\n" });
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "x");
    const { call } = setup();
    expect(await call("diagnostics")).toMatchObject({ isError: true, text: expect.stringContaining("no files with uncommitted changes") });
    write({ "src/b.js": "2\n", "src/new.js": "3\n", "notes.md": "x" });
    const r = await call("diagnostics");
    expect(r.text).toContain("ESLint (project root): found problems.\nlinted ./src/b.js ./src/new.js");
  });

  it("بدون فحص معتمد تطلع بطاقة أمر، والرفض ما يشغّل شي، ومع فحص من نفس النوع تشتغل مباشرة", async () => {
    write({ "package.json": "{}", "eslint.config.js": "", "a.js": "1\n", "node_modules/eslint/bin/eslint.js": "require('fs').writeFileSync('ran', '1');\n" });
    const { s, call, cards } = setup("partial");
    const first = call("diagnostics", { files: ["a.js"] });
    await until(() => cards().length === 1);
    expect(cards()[0]!.request).toMatchObject({ tool: "Bash", input: { command: "node node_modules/eslint/bin/eslint.js ./a.js" } });
    s.reject(cards()[0]!.request.id);
    expect(await first).toMatchObject({ isError: true, text: expect.stringContaining("did not approve") });
    // فحص اختبارات معتمد ما يغطي ESLint
    writeChecks(s.memory.scope, dir, ["npm run test"], false);
    const second = call("diagnostics", { files: ["a.js"] });
    await until(() => cards().length === 2);
    s.reject(cards()[1]!.request.id);
    expect((await second).isError).toBe(true);
    writeChecks(s.memory.scope, dir, ["npm run lint"], false);
    // نفس حفظ المستخدم من الواجهة (set-checks): الحالة الحالية معتمدة
    await acceptCheckFiles(s);
    expect((await call("diagnostics", { files: ["a.js"] })).text).toContain("ESLint (project root): no errors.");
    expect(cards()).toHaveLength(2);
  });

  it("المسارات: برا المجلد أو مو موجودة أو فيها رموز cmd تنرفض قبل أي تشغيل", async () => {
    write({ "package.json": "{}", "a&b.js": "1", "a.py": "1" });
    const { call } = setup();
    for (const [files, why] of [
      [["../x.ts"], "outside"], [[path.join(os.tmpdir(), "x.ts")], "outside"], [["nope.ts"], "does not exist"], [["a&b.js"], "character"], [["a.py"], "None of these"], [[], "non-empty"], [[1], "non-empty"],
    ] as const) expect(await call("diagnostics", { files }), String(files)).toMatchObject({ isError: true, text: expect.stringContaining(why) });
  });

  it("إيقاف الوكيل يوقف الأمر", async () => {
    write({ "package.json": "{}", "eslint.config.js": "", "a.js": "1\n", "node_modules/eslint/bin/eslint.js": "setInterval(() => {}, 1000);\n" });
    const { s, call } = setup();
    const r = call("diagnostics", { files: ["a.js"] });
    await until(() => s.toolProcs.size === 1);
    await s.interrupt();
    expect((await r).text).toContain("ESLint (project root): stopped.");
    expect(s.toolProcs.size).toBe(0);
  });

  it("قراءة مخرجات tsc، ومشاريع Vite اللي tsconfig فيها يشير لغيره", () => {
    const abs = process.platform === "win32" ? "C:/p/src/a.ts" : "/p/src/a.ts";
    const t = parseTsc(`src/a.ts(1,2): error TS1: x\n  more\nerror TS18003: none\n${abs}\n`);
    expect(t.errors).toEqual([{ file: "src/a.ts", text: "src/a.ts:1:2 error TS1: x\n  more" }]);
    expect(t.general).toEqual(["error TS18003: none"]);
    expect(t.listed.size).toBe(1);
    write({ "tsconfig.json": '{\n  "files": [],\n  "references": [{ "path": "./tsconfig.app.json" }, { "path": "./gone.json" }]\n}', "tsconfig.app.json": "{}" });
    expect(tsProjects(dir)).toEqual(["tsconfig.app.json"]);
  });
});

describe("affected_tests", () => {
  it("الحزم المتأثرة: الحزمة واللي يعتمد عليها ولو بشكل غير مباشر", () => {
    const pkg = (d: string, ...deps: string[]) => ({ dir: d, name: d, deps: new Set(deps), runner: null });
    const [a, b, c, x] = [pkg("a"), pkg("b", "a"), pkg("c", "b", "a"), pkg("x")];
    expect(affectedPackages([a!, b!, c!, x!], [a!]).map((p) => p.dir)).toEqual(["a", "b", "c"]);
  });

  it("vitest حقيقي: الاختبارات اللي تستورد الملف بس، والفشل بمخرجاته", async () => {
    const test = (imp: string, want: string) => `import { expect, it } from "vitest";\nimport { v } from "${imp}";\nit("t ${imp}", () => expect(v).toBe(${want}));\n`;
    write({
      "package.json": JSON.stringify({ devDependencies: { vitest: "*" } }),
      "src/a.ts": "export const v = 1;\n",
      "src/b.ts": "export const v = 2;\n",
      "src/lonely.ts": "export const v = 3;\n",
      "src/a.test.ts": test("./a", "1"),
      "src/b.test.ts": test("./b", "99"),
    });
    link("vitest");
    const { call } = setup();
    const pass = await call("affected_tests", { files: ["src/a.ts"] });
    expect(pass.text).toMatch(/^Affected tests passed\.\nTests \(project root\): pass\. Tests 1 passed \(1\)$/);
    const both = await call("affected_tests", { files: ["src/a.ts", "src/b.ts", "package.json"] });
    expect(both.text).toMatch(/^Affected tests failed\.\nTests \(project root\): FAIL \(exit 1\)\. Tests 1 failed \| 1 passed \(2\)/);
    expect(both.text).toContain("t ./b");
    expect(both.text).toContain("use run_checks for them: package.json");
    expect((await call("affected_tests", { files: ["src/lonely.ts"] })).text).toContain("no tests import these files");
  }, 90_000);

  it("ملف يعتمد عليه الكل: توقف عند الحد وتوجّه للفحوص الكاملة", async () => {
    write({ "package.json": JSON.stringify({ scripts: { test: "jest" } }), "a.ts": "1", "node_modules/jest/bin/jest.js": "setInterval(() => {}, 1000);\n" });
    const ms = affectedLimit.ms;
    affectedLimit.ms = 1500;
    try {
      const { s, call } = setup();
      const r = await call("affected_tests", { files: ["a.ts"] });
      expect(r.text).toMatch(/^Affected tests did not finish\.\n[^]*Use run_checks instead/);
      expect(s.toolProcs.size).toBe(0);
    } finally {
      affectedLimit.ms = ms;
    }
  });

  it("بدون أداة اختبار يوجّه للفحوص الكاملة", async () => {
    write({ "package.json": "{}", "a.ts": "1" });
    expect(await setup().call("affected_tests", { files: ["a.ts"] })).toMatchObject({ isError: true, text: expect.stringContaining("Use run_checks instead") });
  });
});
