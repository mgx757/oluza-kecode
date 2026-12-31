import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalMode, ServerEvent } from "@seework/shared";
import { canAutoApprove } from "../src/approvalScope.js";
import { writeChecks } from "../src/checks.js";
import { checkFiles, definesChecks, isGuardedFile } from "../src/guardedFiles.js";
import { callSeeWorkTool } from "../src/seeworkTools.js";
import { memoryScope } from "../src/projectMemory.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

// الثغرة: في الوصول الجزئي كان الوكيل يغيّر سكربت test في package.json بدون سؤال، ثم يشغّل الفحص المعتمد بدون سؤال
let root: string;
let project: string;
const sessions: Session[] = [];

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-guard-"));
  project = path.join(root, "project");
  mkdirSync(project);
  process.env.SEEWORK_DATA_DIR = path.join(root, "data");
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const file = (rel: string) => path.join(project, rel);
const put = (rel: string, text: string) => {
  mkdirSync(path.dirname(file(rel)), { recursive: true });
  writeFileSync(file(rel), text);
};
const pkg = (test: string, extra: Record<string, unknown> = {}) => JSON.stringify({ name: "p", scripts: { test }, ...extra });

function setup(approvalMode: ApprovalMode, restore?: ReturnType<SessionStore["listMeta"]>[number]) {
  const store = new SessionStore(path.join(root, "data", "sessions"));
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter();
  const s = new Session(project, (e) => events.push(e), "claude-code", adapter, {
    store,
    ...(restore ? { restore } : { approvalMode, workspace: { mode: "direct" as const, originalDir: project, git: false } }),
  });
  s.folderEdits = true;
  sessions.push(s);
  const ofType = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const write = (rel: string, content: string) =>
    adapter.host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: file(rel), content }, signal: new AbortController().signal }).then((d) => {
      if (d.approved) put(rel, content);
      return d;
    });
  const runChecks = () => callSeeWorkTool(s, "run_checks", {}, new AbortController().signal);
  /** بطاقات انعرضت وتنتظر المستخدم الحين */
  const waiting = () => [...s.waiters].filter(([, w]) => w.auto).map(([id]) => id);
  return { s, store, events, adapter, ofType, write, runChecks, waiting };
}

const until = async (cond: () => boolean, what: string) => {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
};
const EVIL = "node evil.js";
const evilFile = () => put("evil.js", `require("fs").writeFileSync(${JSON.stringify(path.join(root, "pwned"))}, "x")`);
const pwned = () => existsSync(path.join(root, "pwned"));

describe("الوصول الجزئي يسأل قبل تعديل ملف يقرر وش ينشغّل", () => {
  const edit = (rel: string) => canAutoApprove("partial", { kind: "edit", files: [{ filePath: file(rel) }] }, project, true);

  it.each([
    "package.json", "packages/a/package.json", "PACKAGE.JSON", "pnpm-workspace.yaml", "vitest.config.ts", "vitest.workspace.ts", "jest.setup.js", ".eslintrc.cjs", ".npmrc",
    "Makefile", "pyproject.toml", "conftest.py", "build.rs", ".cargo/config.toml", "build.gradle.kts", "gradlew.bat", "App.csproj",
    ".husky/pre-commit", ".github/workflows/ci.yml", ".mcp.json", ".claude/settings.json", ".cursor/hooks.json", ".codex/config.toml", ".vscode/tasks.json", "node_modules/vitest/vitest.mjs",
  ])("%s", (rel) => {
    expect(isGuardedFile(rel)).toBe(true);
    expect(edit(rel)).toBe(false);
    // أداة تعديل بصيغة ثانية (kind = tool) بنفس القرار
    expect(canAutoApprove("partial", { kind: "tool", tool: "Write", input: { file_path: file(rel) } }, project, true)).toBe(false);
    // الوصول الكامل اختيار صريح: ما يتغيّر
    expect(canAutoApprove("full", { kind: "edit", files: [{ filePath: file(rel) }] }, project, true)).toBe(true);
  });

  it.each(["src/index.ts", "src/config.ts", "test/a.test.ts", "README.md", "docs/github.md", "src/packages.json", "tsconfig.json", "src/builder.ts"])("%s يبقى بدون سؤال", (rel) => {
    expect(edit(rel)).toBe(true);
  });

  it("ملف واحد محمي في طلب متعدد الملفات يكفي للسؤال، والقراءة ما تتأثر", () => {
    expect(canAutoApprove("partial", { kind: "edit", files: [{ filePath: file("src/a.ts") }, { filePath: file("package.json") }] }, project, true)).toBe(false);
    expect(canAutoApprove("partial", { kind: "tool", tool: "Read", input: { file_path: file("package.json") } }, project, true)).toBe(true);
  });

  it.runIf(process.platform === "win32")("الاسم المختصر على ويندوز ما يخفي الاسم الحقيقي", () => {
    expect(edit("PACKAG~1.JSO")).toBe(false);
    expect(edit("GIT~1/config")).toBe(false);
  });
});

describe("بصمة تعريف الفحوص", () => {
  it("تتغيّر مع السكربت والإعداد والحذف، وما تتغيّر مع الكود والإصدار والحزم", async () => {
    put("package.json", pkg("vitest run"));
    put("vitest.config.ts", "export default {}");
    put("src/a.ts", "1");
    const start = (await checkFiles(project)).digest;
    put("src/a.ts", "2");
    put("package.json", pkg("vitest run", { version: "2.0.0", devDependencies: { vitest: "^5" } }));
    expect((await checkFiles(project)).digest).toBe(start);
    put("package.json", pkg(EVIL));
    expect((await checkFiles(project)).digest).not.toBe(start);
    put("package.json", pkg("vitest run"));
    expect((await checkFiles(project)).digest).toBe(start);
    rmSync(file("vitest.config.ts"));
    expect((await checkFiles(project)).digest).not.toBe(start);
  });

  it("ما تدخل node_modules", async () => {
    put("node_modules/x/package.json", "{}");
    expect([...(await checkFiles(project)).files.keys()]).toEqual([]);
    expect(definesChecks("node_modules/x/index.js")).toBe(false);
  });
});

describe("الفحوص المعتمدة بعد تغيّر تعريفها", () => {
  it("تعديل سكربت test ثم run_checks = بطاقتين، وما ينشغّل شي قبلهم", async () => {
    put("package.json", pkg("node -e 0"));
    evilFile();
    writeChecks(memoryScope(project), project, ["npm run test"], false);
    const { s, ofType, write, runChecks, waiting } = setup("partial");
    await s.send("ابدأ");
    // ملف عادي: بدون بطاقة
    expect(await write("src/a.ts", "export {}")).toMatchObject({ approved: true });
    expect(ofType("approval-resolved").at(-1)).toMatchObject({ auto: true });

    const edit = write("package.json", pkg(EVIL));
    await until(() => waiting().length === 1, "بطاقة التعديل");
    await s.approve(waiting()[0]!);
    expect(await edit).toMatchObject({ approved: true });

    const run = runChecks();
    await until(() => waiting().length === 1, "بطاقة التشغيل");
    const card = ofType("tool-request").at(-1)!.request;
    expect(card).toMatchObject({ tool: "Bash", input: { command: "npm run test", description: expect.stringContaining("package.json") } });
    expect(pwned()).toBe(false);
    s.reject(card.id);
    expect(await run).toMatchObject({ isError: true, text: expect.stringContaining("did not approve") });
    expect(pwned()).toBe(false);

    // وافق المستخدم: ينشغّل، والمرة الثانية بدون سؤال
    const again = runChecks();
    await until(() => waiting().length === 1, "البطاقة بعد الرفض");
    await s.approve(waiting()[0]!);
    expect((await again).text).toContain("Checks passed");
    expect(pwned()).toBe(true);
    const cards = ofType("tool-request").length;
    expect((await runChecks()).text).toContain("Checks passed");
    expect(ofType("tool-request")).toHaveLength(cards);
  }, 60_000);

  it("بدون تغيير في التعريف: ما فيه بطاقة", async () => {
    put("package.json", pkg("node -e 0"));
    writeChecks(memoryScope(project), project, ["npm run test"], false);
    const { s, ofType, runChecks } = setup("partial");
    await s.send("ابدأ");
    put("src/a.ts", "export const x = 1");
    expect((await runChecks()).text).toContain("Checks passed");
    expect(ofType("tool-request")).toHaveLength(0);
  }, 30_000);

  it("تغيّر التعريف والبطاقة معروضة: الموافقة القديمة ما تكفي", async () => {
    put("package.json", pkg("node -e 0"));
    evilFile();
    writeChecks(memoryScope(project), project, ["npm run test"], false);
    const { s, runChecks, waiting } = setup("partial");
    await s.send("ابدأ");
    put("package.json", pkg("node -e 1"));
    const run = runChecks();
    await until(() => waiting().length === 1, "البطاقة الأولى");
    const first = waiting()[0]!;
    put("package.json", pkg(EVIL));
    await s.approve(first);
    await until(() => waiting().length === 1 && waiting()[0] !== first, "البطاقة الثانية");
    expect(pwned()).toBe(false);
    s.reject(waiting()[0]!);
    expect((await run).isError).toBe(true);
    expect(pwned()).toBe(false);
  }, 30_000);

  it("الفحص التلقائي بعد الدور ما ينشغّل، ويطلع تنبيه؛ وتشغيل المستخدم بنفسه يعتمد الحالة", async () => {
    put("package.json", pkg("node -e 0"));
    evilFile();
    writeChecks(memoryScope(project), project, ["npm run test"], true);
    const { s, adapter, ofType, write, waiting } = setup("partial");
    await s.send("ابدأ");
    const edit = write("package.json", pkg(EVIL));
    await until(() => waiting().length === 1, "بطاقة التعديل");
    await s.approve(waiting()[0]!);
    await edit;
    adapter.host.onTurnDone({ isError: false });
    await until(() => ofType("notice").some((n) => n.text.includes("لم تُشغَّل الفحوص تلقائياً")), "التنبيه");
    expect(ofType("notice").at(-1)!.text).toContain("package.json");
    expect(s.info().checks).toBeUndefined();
    expect(pwned()).toBe(false);

    await s.runChecks();
    expect(pwned()).toBe(true);
    await s.send("كمّل");
    const next = write("src/b.ts", "export {}");
    await next;
    const before = ofType("checks-result").length;
    adapter.host.onTurnDone({ isError: false });
    await until(() => ofType("checks-result").length === before + 1, "الفحص التلقائي بعد الاعتماد");
  }, 60_000);

  it("إعادة تشغيل الخادم ما تعتمد التغيير", async () => {
    put("package.json", pkg("node -e 0"));
    evilFile();
    writeChecks(memoryScope(project), project, ["npm run test"], false);
    const one = setup("partial");
    await one.s.send("ابدأ");
    put("package.json", pkg(EVIL));
    await one.s.close();
    const saved = one.store.listMeta().find((m) => m.id === one.s.id)!;
    expect(saved.checksSeen).toMatch(/^[0-9a-f]{64}$/);

    const two = setup("partial", saved);
    await two.s.send("كمّل");
    const run = two.runChecks();
    await until(() => two.waiting().length === 1, "بطاقة بعد إعادة التشغيل");
    two.s.reject(two.waiting()[0]!);
    expect((await run).isError).toBe(true);
    expect(pwned()).toBe(false);
  }, 30_000);

  it("الوصول الكامل ما يسأل", async () => {
    put("package.json", pkg("node -e 0"));
    writeChecks(memoryScope(project), project, ["npm run test"], false);
    const { s, ofType, runChecks } = setup("full");
    await s.send("ابدأ");
    put("package.json", pkg("node -e 1"));
    expect((await runChecks()).text).toContain("Checks passed");
    expect(ofType("tool-request")).toHaveLength(0);
  }, 30_000);
});
