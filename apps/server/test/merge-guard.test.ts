import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MERGE_GUARD, type MergeGuardSettings, type MergeReview, type WorkspaceInfo } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { evaluate, type PendingEntry } from "../src/mergeGuard.js";
import { normalizeMergeGuard, readMergeGuard, readProjectConfig, writeMergeGuard, writeProjectConfig } from "../src/projects.js";
import { createWorktree, mergeWorktree, MergeNeedsReview, REVIEW_AFTER_EXCLUDE_MESSAGE, REVIEW_MESSAGE, REVIEW_STALE_MESSAGE } from "../src/workspace.js";

// كل اختبار: مستودع مؤقت ومجلد بيانات مؤقت؛ نستدعي mergeWorktree مباشرة على نسخة حقيقية
let dataDir: string;
let repo: string;
let logDir: string;
const extra: string[] = [];

function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function makeRepo(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "seework-mg-repo-"));
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(dir, "config", k, v);
  writeFileSync(path.join(dir, "a.txt"), "hello\n");
  writeFileSync(path.join(dir, ".gitignore"), "ignored/\n");
  for (const [rel, body] of Object.entries(files)) put(dir, rel, body);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}

function put(root: string, rel: string, body: string | Buffer) {
  const abs = path.join(root, ...rel.split("/"));
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, body);
}

let seq = 0;
async function copy(): Promise<{ ws: WorkspaceInfo; wt: string }> {
  const id = (0x10000000 + seq++).toString(16).slice(-8);
  const { workspace } = await createWorktree(repo, id);
  return { ws: workspace, wt: workspace.worktreePath! };
}

/** ينتظر MergeNeedsReview ويرجع البطاقة */
async function reviewOf(p: Promise<unknown>): Promise<{ message: string; review: MergeReview }> {
  try {
    await p;
  } catch (err) {
    if (err instanceof MergeNeedsReview) return { message: err.message, review: err.review };
    throw err;
  }
  throw new Error("الدمج ما توقف للمراجعة");
}

const committed = (rev = "main") => sh(repo, "show", "--name-only", "--format=", rev).split("\n").filter(Boolean).sort();
const guard = (patch: Partial<MergeGuardSettings>) => writeMergeGuard(repo, { ...DEFAULT_MERGE_GUARD, ...patch });

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-mg-data-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-mg-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  repo = makeRepo();
});
afterEach(() => {
  setLogger(null);
  for (const d of [dataDir, repo, logDir, ...extra.splice(0)]) rmSync(d, { recursive: true, force: true, maxRetries: 10 });
});

describe("فحص ما قبل الدمج", () => {
  it("دمج عادي صغير ما يتأثر", async () => {
    const { ws, wt } = await copy();
    put(wt, "src/new.ts", "export const x = 1;\n");
    put(wt, "a.txt", "changed\n");
    const r = await mergeWorktree(ws, "عادي");
    expect(r.merged).toBe(true);
    expect(committed()).toEqual(["a.txt", "src/new.ts"]);
  });

  it("عدد الملفات الجديدة فوق الحد (الافتراضي 200)", async () => {
    const { ws, wt } = await copy();
    for (let i = 0; i < 201; i++) put(wt, `gen/f${i}.txt`, "x");
    const { message, review } = await reviewOf(mergeWorktree(ws, "كثير"));
    expect(message).toBe(REVIEW_MESSAGE);
    expect(review.reasons).toEqual(["count"]);
    expect(review.counts.untracked).toBe(201);
    // ما انعمل commit: الفرع الأصلي على نفس الـ commit والنسخة ما فيها شي staged
    expect(sh(repo, "rev-list", "--count", "main")).toBe("1");
    expect(sh(wt, "diff", "--cached", "--name-only")).toBe("");
  });

  it("مجلد مولّد جديد (node_modules_broken) يوقف الدمج بالاسم", async () => {
    const { ws, wt } = await copy();
    put(wt, "node_modules_broken/pkg/index.js", "module.exports = 1;\n");
    put(wt, "web/dist/app.js", "x\n");
    const { review } = await reviewOf(mergeWorktree(ws, "مولّد"));
    expect(review.reasons).toEqual(["generated"]);
    expect(review.suspicious).toEqual(expect.arrayContaining([{ path: "node_modules_broken", why: "generated" }, { path: "web/dist", why: "generated" }]));
    expect(review.counts.generated).toBe(2);
  });

  it("مجلد متتبَّع أصلاً باسم build أو out أو target (كود حقيقي) ما يطلق الفحص", async () => {
    rmSync(repo, { recursive: true, force: true });
    repo = makeRepo({ "build/gen.ts": "a\n", "out/x.ts": "b\n", "target/y.rs": "c\n" });
    const { ws, wt } = await copy();
    put(wt, "build/gen.ts", "changed\n");
    put(wt, "build/new.ts", "new\n");
    put(wt, "target/more/z.rs", "z\n");
    const r = await mergeWorktree(ws, "كود");
    expect(r.merged).toBe(true);
    expect(committed()).toEqual(["build/gen.ts", "build/new.ts", "target/more/z.rs"]);
  });

  it("ملفات حساسة: .env و.env.* و*.pem و*.key وid_rsa*، و.env.example مسموح", async () => {
    const { ws, wt } = await copy();
    put(wt, ".env.example", "KEY=\n");
    expect((await mergeWorktree(ws, "مثال")).merged).toBe(true);

    for (const name of [".env", ".env.local", "certs/server.pem", "tls.key", "id_rsa.pub"]) {
      const c = await copy();
      put(c.wt, name, "secret\n");
      const { review } = await reviewOf(mergeWorktree(c.ws, name));
      expect(review.reasons, name).toEqual(["sensitive"]);
      expect(review.suspicious).toEqual([{ path: name, why: "sensitive" }]);
    }
  });

  it("ملف أكبر من 5MB", async () => {
    const { ws, wt } = await copy();
    put(wt, "big.bin", Buffer.alloc(5 * 1024 * 1024 + 1));
    const { review } = await reviewOf(mergeWorktree(ws, "كبير"));
    expect(review.reasons).toEqual(["file-size"]);
    expect(review.suspicious).toEqual([{ path: "big.bin", why: "large" }]);
    expect(review.largest[0]).toEqual({ dir: "", files: [{ path: "big.bin", bytes: 5 * 1024 * 1024 + 1 }] });
  });

  it("المجموع فوق الحد (حد معدّل من إعدادات المشروع)", async () => {
    guard({ maxTotalMB: 1 });
    const { ws, wt } = await copy();
    for (let i = 0; i < 3; i++) put(wt, `assets/p${i}.png`, Buffer.alloc(400 * 1024));
    const { review } = await reviewOf(mergeWorktree(ws, "مجموع"));
    expect(review.reasons).toEqual(["total-size"]);
    expect(review.suspicious).toEqual([]);
    expect(review.largest).toEqual([{ dir: "assets", files: expect.any(Array) }]);
  });

  it("«استبعد المشبوهة وادمج»: المستبعد يبقى برا الـ commit، و.gitignore وinfo/exclude الأصلي ما يتلمسون", async () => {
    const gitignore = readFileSync(path.join(repo, ".gitignore"), "utf8");
    const infoExclude = path.join(repo, ".git", "info", "exclude");
    const infoBefore = readFileSync(infoExclude, "utf8");
    const { ws, wt } = await copy();
    put(wt, "node_modules_broken/a/b.js", "x\n");
    put(wt, ".env", "SECRET=1\n");
    put(wt, "src/ok.ts", "ok\n");
    const { review } = await reviewOf(mergeWorktree(ws, "استبعاد"));
    const r = await mergeWorktree(ws, "استبعاد", { action: "exclude", fingerprint: review.fingerprint });
    expect(r.merged).toBe(true);
    expect(committed()).toEqual(["src/ok.ts"]);
    expect(readFileSync(path.join(repo, ".gitignore"), "utf8")).toBe(gitignore);
    expect(readFileSync(path.join(wt, ".gitignore"), "utf8")).toBe(gitignore);
    expect(readFileSync(infoExclude, "utf8")).toBe(infoBefore);
    // المستبعد باقي في النسخة غير متتبَّع، والمجلد الأصلي ما يخفي شي باسمه
    expect(readFileSync(path.join(wt, ".env"), "utf8")).toBe("SECRET=1\n");
    put(repo, "node_modules_broken/x.js", "x\n");
    expect(sh(repo, "status", "--porcelain")).toContain("node_modules_broken/");
  });

  it("الاستبعاد بـ pathspec يحافظ على core.excludesFile العام: الملف المتجاهل عاماً ما يدخل الـ commit", async () => {
    // إعداد git عام مؤقت. gitEnv يشيل كل GIT_* الموروثة (فـ GIT_CONFIG_GLOBAL ما يوصل)، فنوجّه HOME وXDG_CONFIG_HOME
    // لمجلد مؤقت فيه .gitconfig: git يقرأ إعداده العام من هناك
    const home = mkdtempSync(path.join(os.tmpdir(), "seework-mg-home-"));
    extra.push(home);
    const ignoreFile = path.join(home, "global-ignore").replace(/\\/g, "/");
    writeFileSync(ignoreFile, "*.log\nscratch/\n");
    writeFileSync(path.join(home, ".gitconfig"), `[core]\n\texcludesFile = ${ignoreFile}\n`);
    const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = path.join(home, ".config");
    try {
      const { ws, wt } = await copy();
      put(wt, "debug.log", "noise\n");
      put(wt, "scratch/tmp.txt", "tmp\n");
      put(wt, "node_modules_broken/a.js", "x\n");
      put(wt, "src/ok.ts", "ok\n");
      const { review } = await reviewOf(mergeWorktree(ws, "عام"));
      // التجاهل العام فعّال أثناء الفحص: الملفات المتجاهلة ما انحسبت
      expect(review.counts.untracked).toBe(2);
      const r = await mergeWorktree(ws, "عام", { action: "exclude", fingerprint: review.fingerprint });
      expect(r.merged).toBe(true);
      expect(committed()).toEqual(["src/ok.ts"]);
      // ولا انلمس ملف التجاهل العام
      expect(readFileSync(ignoreFile, "utf8")).toBe("*.log\nscratch/\n");
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("ملف حساس متتبَّع أصلاً فيه تعديل: قسم مستقل، والاستبعاد ما يشمله", async () => {
    rmSync(repo, { recursive: true, force: true });
    repo = makeRepo({ ".env": "OLD=1\n" });
    const { ws, wt } = await copy();
    put(wt, ".env", "NEW=2\n");
    put(wt, "server.key", "k\n");
    const first = await reviewOf(mergeWorktree(ws, "حساس"));
    expect(first.review.trackedSensitive).toEqual([".env"]);
    expect(first.review.suspicious).toEqual([{ path: "server.key", why: "sensitive" }]);
    // الاستبعاد يشيل server.key بس؛ .env المتتبَّع باقي فالبطاقة ترجع
    const again = await reviewOf(mergeWorktree(ws, "حساس", { action: "exclude", fingerprint: first.review.fingerprint }));
    expect(again.message).toBe(REVIEW_AFTER_EXCLUDE_MESSAGE);
    expect(again.review.trackedSensitive).toEqual([".env"]);
    expect(again.review.suspicious).toEqual([]);
    const r = await mergeWorktree(ws, "حساس", { action: "asis", fingerprint: again.review.fingerprint });
    expect(r.merged).toBe(true);
    expect(committed()).toEqual([".env"]);
  });

  it("سباق: «ادمج كما هي» ببصمة قديمة ما تدمج وترجع بطاقة جديدة", async () => {
    const { ws, wt } = await copy();
    put(wt, ".env", "A=1\n");
    const first = await reviewOf(mergeWorktree(ws, "سباق"));
    put(wt, "id_rsa", "private\n");
    const second = await reviewOf(mergeWorktree(ws, "سباق", { action: "asis", fingerprint: first.review.fingerprint }));
    expect(second.message).toBe(REVIEW_STALE_MESSAGE);
    expect(second.review.fingerprint).not.toBe(first.review.fingerprint);
    expect(second.review.suspicious.map((s) => s.path).sort()).toEqual([".env", "id_rsa"]);
    expect(sh(repo, "rev-list", "--count", "main")).toBe("1");
    // تعديل محتوى ملف معروض (نفس الاسم) يغيّر البصمة كمان
    put(wt, ".env", "A=1234567\n");
    const third = await reviewOf(mergeWorktree(ws, "سباق", { action: "asis", fingerprint: second.review.fingerprint }));
    expect(third.message).toBe(REVIEW_STALE_MESSAGE);
    const r = await mergeWorktree(ws, "سباق", { action: "asis", fingerprint: third.review.fingerprint });
    expect(r.merged).toBe(true);
    expect(committed()).toEqual([".env", "id_rsa"]);
  });

  it("node_modules رابط (symlink أو junction) داخل النسخة: يُكتشف بالاسم وحجمه ما يدخل داخل الرابط", async () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), "seework-mg-out-"));
    extra.push(outside);
    put(outside, "huge/blob.bin", Buffer.alloc(6 * 1024 * 1024));
    for (let i = 0; i < 5; i++) put(outside, `pkg${i}/index.js`, "x\n");
    const { ws, wt } = await copy();
    symlinkSync(outside, path.join(wt, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    put(wt, "src/app.ts", "app\n");
    const { review } = await reviewOf(mergeWorktree(ws, "رابط"));
    expect(review.reasons).toEqual(["generated"]);
    expect(review.suspicious).toEqual([{ path: "node_modules", why: "generated" }]);
    // الحجم ما دخل داخل الرابط: لا ملف كبير ولا مجموع
    expect(review.counts.large).toBe(0);
    expect(review.counts.bytes).toBeLessThan(1024);
    const r = await mergeWorktree(ws, "رابط", { action: "exclude", fingerprint: review.fingerprint });
    expect(r.merged).toBe(true);
    expect(committed()).toEqual(["src/app.ts"]);
  });

  it("أنماط وحدود معدّلة من إعدادات المشروع تنطبق", async () => {
    guard({ generatedDirs: ["tmp-cache"], sensitive: ["*.secret"], maxUntracked: 2 });
    const { ws, wt } = await copy();
    put(wt, "node_modules_x/a.js", "a\n");
    put(wt, ".env", "a\n");
    // ما فيه نمط node_modules* ولا .env في الإعداد المعدّل، والعدد 2 = الحد
    expect((await mergeWorktree(ws, "معدّل")).merged).toBe(true);
    const c = await copy();
    put(c.wt, "tmp-cache/x", "x\n");
    put(c.wt, "db.secret", "s\n");
    put(c.wt, "z.txt", "z\n");
    const { review } = await reviewOf(mergeWorktree(c.ws, "معدّل"));
    expect(review.reasons).toEqual(["count", "generated", "sensitive"]);
  });
});

describe("إعداد الفحص في إعدادات المشروع", () => {
  it("الافتراضي بدون إعداد، والحفظ ما يمس أنماط النسخ ولا العكس، وnull يرجّع الافتراضي", () => {
    expect(readMergeGuard(repo)).toEqual({ settings: DEFAULT_MERGE_GUARD, custom: false });
    writeProjectConfig(repo, [".env"]);
    guard({ maxUntracked: 10 });
    expect(readProjectConfig(repo)?.copyFiles).toEqual([".env"]);
    expect(readMergeGuard(repo)).toMatchObject({ custom: true, settings: { maxUntracked: 10 } });
    writeProjectConfig(repo, [".env.local"]);
    expect(readMergeGuard(repo).settings.maxUntracked).toBe(10);
    writeMergeGuard(repo, null);
    expect(readMergeGuard(repo).custom).toBe(false);
    expect(readProjectConfig(repo)?.copyFiles).toEqual([".env.local"]);
  });

  it("إعداد الفحص لحاله ما يخلي «ملفات النسخ» تنحسب مضبوطة", () => {
    guard({ maxFileMB: 2 });
    expect(readProjectConfig(repo)).toBeNull();
  });

  it("القيم والأنماط الغلط ترفض", () => {
    const ok = { ...DEFAULT_MERGE_GUARD };
    expect(() => normalizeMergeGuard({ ...ok, maxUntracked: 0 })).toThrow(/حد الملفات الجديدة/);
    expect(() => normalizeMergeGuard({ ...ok, maxFileMB: 1.5 })).toThrow(/حد حجم الملف/);
    expect(() => normalizeMergeGuard({ ...ok, generatedDirs: ["a/b"] })).toThrow(/بدون \//);
    expect(() => normalizeMergeGuard({ ...ok, generatedDirs: ["!dist"] })).toThrow(/النفي/);
    expect(() => normalizeMergeGuard({ ...ok, sensitive: [".."] })).toThrow(/غير صالح/);
    expect(normalizeMergeGuard({ ...ok, sensitive: [" *.pem ", "*.pem", "!x"] }).sensitive).toEqual(["*.pem", "!x"]);
  });
});

describe("evaluate", () => {
  const e = (p: string, extra: Partial<PendingEntry> = {}): PendingEntry => ({ path: p, status: "??", untracked: true, deleted: false, bytes: 10, mtime: 1, link: false, dir: false, ...extra });

  it("أنماط المجلدات على غير المتتبَّع فقط، والملف اللي اسمه build (مو مجلد) ما ينحسب", () => {
    const tracked = { status: " M", untracked: false };
    expect(evaluate([e("dist/a.js", tracked), e("build"), e("src/out")], DEFAULT_MERGE_GUARD).review).toBeNull();
    expect(evaluate([e("dist/a.js")], DEFAULT_MERGE_GUARD).excludable).toEqual(["dist"]);
    // مجلد متتبَّع في HEAD ما ينحسب حتى للملف الجديد داخله
    expect(evaluate([e("dist/new.js")], DEFAULT_MERGE_GUARD, new Set(["dist"])).review).toBeNull();
  });

  it("الملفات المحذوفة ما تنحسب في الحجم", () => {
    const r = evaluate([e("big.bin", { status: " D", untracked: false, deleted: true, bytes: 0 })], { ...DEFAULT_MERGE_GUARD, maxTotalMB: 1 });
    expect(r.review).toBeNull();
  });
});
