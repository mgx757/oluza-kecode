import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CodingTools, globMatcher, middleOut, replaceText } from "../src/engines/huomCoding.js";
import type { ApprovalDecision, ApprovalRequest } from "../src/engines/types.js";

let root: string, cwd: string, outside: string, uploads: string;
let asked: ApprovalRequest[], done: { id: string; failed?: boolean; exitCode?: number }[];
let answer: (r: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>;
let full: boolean;
const quiet = () => {};

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "sw-coding-"));
  [cwd, outside, uploads] = ["project", "outside", "uploads"].map((n) => path.join(root, n)) as [string, string, string];
  for (const d of [cwd, outside, uploads]) mkdirSync(d);
  asked = [];
  done = [];
  full = false;
  answer = (r) => ({ approved: true, input: r.kind === "tool" ? r.input : {} });
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const put = (file: string, text: string | Buffer, base = cwd) => {
  const abs = path.join(base, file);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  return abs;
};
const text = (file: string) => readFileSync(path.join(cwd, file), "utf8");
const make = () => new CodingTools({
  options: { cwd, uploadsDir: uploads, askSensitiveReads: () => !full, projectEnv: () => ({ PROJECT_VALUE: "from-project" }), log: { debug: quiet, info: quiet, warn: quiet, error: quiet } as never },
  host: { requestApproval: async (r) => (asked.push(r), answer(r)), onToolUse: quiet, onFileRead: quiet, onToolDone: (id, r) => void done.push({ id, ...(r?.failed ? { failed: true } : {}), ...(r?.exitCode === undefined ? {} : { exitCode: r.exitCode }) }) },
});
const call = (t: CodingTools, name: string, args: Record<string, unknown>, signal = new AbortController().signal) => t.call(name, args, "id", signal, 20_000);

describe("القراءة", () => {
  it("ملف عادي بدون سؤال وبأرقام أسطره، والباقي يُطلب من حيث وقف", async () => {
    put("a.txt", "one\r\ntwo\r\nthree\r\n");
    const t = make();
    expect((await call(t, "read_file", { path: "a.txt" })).text).toBe("1\tone\n2\ttwo\n3\tthree\n");
    expect((await call(t, "read_file", { path: "a.txt", from_line: 2, lines: 1 })).text).toContain("from_line 3");
    expect(asked).toEqual([]);
  });

  it("ملف أسرار، وبرا المجلد، ورابط يطلع منه: كلها تسأل، والرفض ما يعطي شي من المحتوى", async () => {
    put(".env", "KEY=abc-secret");
    put("note.txt", "outside-secret", outside);
    try { symlinkSync(outside, path.join(cwd, "link"), "junction"); } catch { /* بدون صلاحية روابط */ }
    answer = () => ({ approved: false, reason: "لا" });
    const t = make();
    const files = [".env", "../outside/note.txt", ...(existsSync(path.join(cwd, "link")) ? ["link/note.txt"] : [])];
    for (const f of files) {
      const r = await call(t, "read_file", { path: f });
      expect(r.isError, f).toBe(true);
      expect(r.text).not.toContain("secret");
    }
    expect(asked).toHaveLength(files.length);
    expect(asked.every((r) => r.kind === "tool" && r.tool === "Read")).toBe(true);
  });

  it("المرفقات تنقرأ بدون سؤال، والملف الثنائي ما ينعرض", async () => {
    const file = put("notes.txt", "hello", uploads);
    put("x.bin", Buffer.from([1, 0, 2]));
    const t = make();
    expect((await call(t, "read_file", { path: file })).text).toContain("hello");
    expect((await call(t, "read_file", { path: "x.bin" })).isError).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe("الصور", () => {
  it("برا المجلد تسأل، والرفض ما يقرأ شي", async () => {
    put("a.png", Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), outside);
    answer = () => ({ approved: false });
    const r = await call(make(), "view_image", { path: "../outside/a.png" });
    expect([r.isError, r.images, asked.length]).toEqual([true, undefined, 1]);
    answer = () => ({ approved: true, input: {} });
    expect((await call(make(), "view_image", { path: "../outside/a.png" })).images).toHaveLength(1);
  });
});

describe("البحث", () => {
  it.each([true, false])("يحترم المتجاهل، ويخفي محتوى ملفات الأسرار (مستودع: %s)", async (repo) => {
    if (repo) execFileSync("git", ["init", "-q"], { cwd });
    put(".gitignore", "dist/\n");
    put("src/متجر/a.ts", "const total = 1;\n");
    put("src/b.js", "total();\n");
    put("dist/c.ts", "total\n");
    put(".env", "total=sk-123\n");
    const t = make();
    const hits = (await call(t, "search", { query: "total" })).text;
    expect(hits).toContain("src/متجر/a.ts:1:const total = 1;");
    expect(hits).not.toContain("sk-123");
    expect(hits).toContain("not shown");
    expect((await call(t, "search", { query: "TOTAL", ignore_case: true, files: "*.js" })).text).toBe("src/b.js:1:total();\n(1 match(es) in files that may hold secrets are not shown.)".replace(/\n.*$/, ""));
    expect((await call(t, "find_files", { pattern: "src/**/*.ts" })).text).toBe("src/متجر/a.ts");
    if (repo) expect(hits).not.toContain("dist/");
  });
  it("مجلد برا المشروع، واسم يشبه أوامر git، ونمط غلط", async () => {
    put("a.txt", "x");
    const t = make();
    expect((await call(t, "search", { query: "x", path: "../outside" })).isError).toBe(true);
    expect((await call(t, "search", { query: "--open-files-in-pager=calc" })).text).toContain("No matches");
    expect((await call(t, "search", { query: "x", path: ":(top)" })).text).not.toContain("a.txt");
    expect((await call(t, "search", { query: "(", regex: true })).isError).toBe(true);
  });
  it("أنماط الأسماء", () => {
    const hit = (p: string, f: string) => globMatcher(p)(f);
    expect([hit("*.ts", "a/b/c.ts"), hit("src/*.ts", "src/a/b.ts"), hit("src/**/*.ts", "src/b.ts"), hit("*.{ts,tsx}", "a.tsx"), hit("a.b", "axb"), hit("**/x/*.ts", "a/b/x/c.ts"), hit("src/**", "src/a/b.ts"), hit("a?c.ts", "q/abc.ts")]).toEqual([true, false, true, true, false, true, true, true]);
    expect(() => globMatcher("{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}{m,n}.ts")).toThrow("Too many");
    // نجوم كثيرة ما تعلّق الخادم
    const t0 = Date.now();
    expect(hit(`${"*a".repeat(40)}*b`, "a".repeat(200))).toBe(false);
    expect(Date.now() - t0).toBeLessThan(200);
  });
});

describe("التعديل", () => {
  it("ما ينكتب شي بدون موافقة، والموافق عليه ينكتب كما انعرض بنهايات الملف", async () => {
    put("a.ts", "one\r\ntwo\r\n");
    const t = make();
    answer = () => ({ approved: false });
    expect((await call(t, "edit_file", { path: "a.ts", old_text: "two", new_text: "2" })).isError).toBe(true);
    expect((await call(t, "write_file", { path: "new/b.ts", content: "b" })).isError).toBe(true);
    expect([text("a.ts"), existsSync(path.join(cwd, "new"))]).toEqual(["one\r\ntwo\r\n", false]);
    answer = () => ({ approved: true, input: {} });
    expect((await call(t, "edit_file", { path: "a.ts", old_text: "one\ntwo", new_text: "one\n2" })).isError).toBe(false);
    expect((await call(t, "write_file", { path: "new/b.ts", content: "b" })).isError).toBe(false);
    expect([text("a.ts"), text("new/b.ts")]).toEqual(["one\r\n2\r\n", "b"]);
    expect(asked.at(-2)).toMatchObject({ kind: "edit", files: [{ change: "content", after: "one\r\n2\r\n" }] });
  });

  it("الملف تغيّر والبطاقة مفتوحة: ما ينكتب فوقه", async () => {
    const file = put("a.ts", "one");
    answer = () => (writeFileSync(file, "user edit one"), { approved: true, input: {} });
    expect((await call(make(), "edit_file", { path: "a.ts", old_text: "one", new_text: "2" })).text).toContain("changed while");
    expect(text("a.ts")).toBe("user edit one");
  });

  it("برا المجلد أو عبر رابط: يرفض قبل ما يسأل، والوصول الكامل يمر على الجلسة", async () => {
    put("n.txt", "x", outside);
    const t = make();
    expect((await call(t, "write_file", { path: "../outside/new.txt", content: "x" })).isError).toBe(true);
    expect((await call(t, "edit_file", { path: path.join(outside, "n.txt"), old_text: "x", new_text: "y" })).isError).toBe(true);
    try {
      symlinkSync(outside, path.join(cwd, "link"), "junction");
      expect((await call(t, "write_file", { path: "link/new.txt", content: "x" })).isError).toBe(true);
    } catch { /* بدون صلاحية روابط */ }
    expect(asked).toEqual([]);
    expect(existsSync(path.join(outside, "new.txt"))).toBe(false);
    full = true;
    expect((await call(t, "write_file", { path: "../outside/new.txt", content: "x" })).isError).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it("كتابة ملف موجود ما قرأه ترفض", async () => {
    put("a.ts", "important");
    const t = make();
    expect((await call(t, "write_file", { path: "a.ts", content: "x" })).text).toContain("Read it first");
    await call(t, "read_file", { path: "a.ts" });
    expect((await call(t, "write_file", { path: "a.ts", content: "x" })).isError).toBe(false);
  });

  it("استبدال النص: المكرر يسأل عن مكانه، وأرقام الأسطر ومسافات آخر السطر تتسامح", () => {
    expect(replaceText("a\nb\na", "a", "c", false)).toMatchObject({ error: expect.stringContaining("lines 1, 3") });
    expect(replaceText("a\nb\na", "a", "$&", true)).toEqual({ text: "$&\nb\n$&" });
    expect(replaceText("x = 1\ny = 2\n", "1\tx = 1\n2\ty = 2", "1\tx = 3\n2\ty = 4", false)).toEqual({ text: "x = 3\ny = 4\n" });
    expect(replaceText("if x:  \n  go()\n", "if x:\n  go()", "if y:\n  go()", false)).toEqual({ text: "if y:\n  go()\n" });
    // نهايات مخلوطة: السطر اللي ما طلبه أحد يبقى كما هو
    expect(replaceText("a\r\nb\nc", "b", "B", false)).toEqual({ text: "a\r\nB\nc" });
    expect(replaceText("    go()", "go( )", "x", false)).toHaveProperty("error");
  });
});

describe("الأوامر", () => {
  const win = process.platform === "win32";
  it("ما يشتغل شي بدون موافقة، والجلسة تعرف إن الأداة خلصت", async () => {
    answer = () => ({ approved: false, reason: "خطر" });
    const r = await call(make(), "run_command", { command: win ? "Set-Content x.txt hi" : "echo hi > x.txt" });
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("خطر") });
    expect(existsSync(path.join(cwd, "x.txt"))).toBe(false);
    expect(done).toEqual([{ id: "id", failed: true }]);
    expect(asked[0]).toMatchObject({ kind: "tool", tool: win ? "PowerShell" : "Bash", callId: "id" });
  });

  it("المخرجات والكود ومتغيرات المشروع، ومتغيرات SeeWork ما توصل", async () => {
    process.env.SEEWORK_TEST_SECRET = "hidden-value";
    try {
      const t = make();
      const r = await call(t, "run_command", { command: win ? 'Write-Output "v=$env:PROJECT_VALUE s=$env:SEEWORK_TEST_SECRET"' : 'echo "v=$PROJECT_VALUE s=$SEEWORK_TEST_SECRET"' });
      expect(r).toEqual({ isError: false, text: "v=from-project s=" });
      expect((await call(t, "run_command", { command: "node -e \"process.exit(3)\"" })).text).toContain("Exit code 3");
      expect(done).toEqual([{ id: "id", exitCode: 0 }, { id: "id", exitCode: 3, failed: true }]);
    } finally {
      delete process.env.SEEWORK_TEST_SECRET;
    }
  });

  it("المهلة والإيقاف يقتلون الأمر", async () => {
    const t = make();
    const slow = { command: "node -e \"setTimeout(()=>require('fs').writeFileSync('late.txt','x'),6000)\"" };
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 1500);
    const [timeout, stopped] = await Promise.all([call(t, "run_command", { ...slow, timeout_sec: 1 }), call(t, "run_command", slow, ac.signal)]);
    expect(timeout.text).toContain("Stopped after 1 seconds");
    expect(stopped.text).toContain("Stopped by the user");
    await new Promise((r) => setTimeout(r, 6000));
    expect(existsSync(path.join(cwd, "late.txt"))).toBe(false);
  });

  it("المخرجات الطويلة: أولها وآخرها", () => {
    const s = middleOut(`START${"x".repeat(5000)}END`, 1000);
    expect([s.startsWith("START"), s.endsWith("END"), s.length < 1100]).toEqual([true, true, true]);
  });
});
