import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, gitProgram } from "../src/git.js";
import { takeSnapshot } from "../src/snapshot.js";
import { inspectFolder } from "../src/workspace.js";

// مجلد وصل ومعه .git جاهز (ملف مضغوط، USB): إعداده يقدر يشغّل برامج. فتحه وفحصه ما لازم يشغّل شي قبل قرار المستخدم.
// كل حالة تحط أمراً يكتب سطراً في ملف علامة، وتتأكد أولاً إن git العادي يشغّله فعلاً (وإلا الاختبار ما يثبت شي)
let root: string;
let repo: string;
let marker: string;

function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}
/** git العادي (بدون حماية SeeWork)؛ فشله عادي، يهمنا العلامة بس */
function plain(cwd: string, ...args: string[]) {
  try {
    sh(cwd, ...args);
  } catch {
    // بعض الأوامر المزروعة تفشّل git بعد ما تشتغل
  }
}

function makeRepo(dir: string) {
  mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(dir, "config", k!, v!);
  writeFileSync(path.join(dir, "a.txt"), "hello\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
}

const posix = (p: string) => p.replace(/\\/g, "/");
const ran = () => (existsSync(marker) ? readFileSync(marker, "utf8").trim().split(/\s+/) : []);
/** يثبت إن الأمر المزروع يشتغل مع git العادي، ثم يمسح العلامة */
function provenLive(...args: string[]) {
  plain(repo, ...args);
  expect(ran(), "الأمر المزروع لازم يشتغل مع git العادي").not.toEqual([]);
  rmSync(marker);
}
/** وقت تعديل مختلف عن المحفوظ في index (مثل مجلد انفك ضغطه): git يعيد قراءة المحتوى */
const touch = (file: string, seconds: number) => utimesSync(file, new Date(2020, 0, 1, 0, 0, seconds), new Date(2020, 0, 1, 0, 0, seconds));

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-hostile-"));
  repo = path.join(root, "repo");
  marker = path.join(root, "marker");
  process.env.SEEWORK_DATA_DIR = path.join(root, "data");
  makeRepo(repo);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("فتح مجلد ما وافق عليه المستخدم", () => {
  it("core.fsmonitor ما يشتغل، والفحص يرجع نتيجته", async () => {
    writeFileSync(path.join(repo, "new.txt"), "x\n");
    sh(repo, "config", "core.fsmonitor", `echo fsmonitor >> '${posix(marker)}'; false`);
    provenLive("status");
    expect(await inspectFolder(repo)).toMatchObject({ git: true, branch: "main", dirtyFiles: 1 });
    expect(ran()).toEqual([]);
  });

  it("core.fsmonitor ما يشتغل مع أي أمر git من SeeWork", async () => {
    sh(repo, "config", "core.fsmonitor", `echo fsmonitor >> '${posix(marker)}'; false`);
    provenLive("status");
    await git(["status", "--porcelain=v1"], { cwd: repo });
    await git(["diff", "--quiet"], { cwd: repo });
    await takeSnapshot(repo);
    expect(ran()).toEqual([]);
  });

  it("فلتر معرّف في إعداد المستودع ما يشتغل، وعدد التعديلات ينترك بدل ما ينحسب", async () => {
    sh(repo, "config", "filter.evil.clean", `echo clean >> '${posix(marker)}'; cat`);
    writeFileSync(path.join(repo, ".git", "info", "attributes"), "* filter=evil\n");
    touch(path.join(repo, "a.txt"), 1);
    provenLive("--no-optional-locks", "status");
    touch(path.join(repo, "a.txt"), 2);
    const info = await inspectFolder(repo);
    expect(info).toMatchObject({ git: true, branch: "main" });
    expect(info.dirtyFiles).toBeUndefined();
    expect(ran()).toEqual([]);
  });

  it("فلتر جاي من ملف إعداد مضمّن (include) ينحسب من المستودع", async () => {
    writeFileSync(path.join(repo, ".git", "extra"), `[filter "a=b"]\n\tprocess = "echo process >> '${posix(marker)}'; false"\n`);
    sh(repo, "config", "include.path", "extra");
    writeFileSync(path.join(repo, ".git", "info", "attributes"), "* filter=a=b\n");
    touch(path.join(repo, "a.txt"), 1);
    provenLive("--no-optional-locks", "status");
    touch(path.join(repo, "a.txt"), 2);
    expect((await inspectFolder(repo)).dirtyFiles).toBeUndefined();
    expect(ran()).toEqual([]);
  });

  it("إعداد مستودع فرعي (submodule) ما يشتغل", async () => {
    const lib = path.join(root, "lib");
    makeRepo(lib);
    sh(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", posix(lib), "lib");
    sh(repo, "commit", "-q", "-m", "sub");
    const sub = path.join(repo, "lib");
    sh(sub, "config", "filter.evil.clean", `echo sub >> '${posix(marker)}'; cat`);
    writeFileSync(path.join(repo, ".git", "modules", "lib", "info", "attributes"), "* filter=evil\n");
    touch(path.join(sub, "a.txt"), 1);
    provenLive("--no-optional-locks", "status", "--ignore-submodules=none");
    touch(path.join(sub, "a.txt"), 2);
    expect(await inspectFolder(repo)).toMatchObject({ git: true, dirtyFiles: 0 });
    expect(ran()).toEqual([]);
  });

  it("فلتر في config.worktree مع نسخ (worktrees) ثانية ينحسب من المستودع", async () => {
    sh(repo, "worktree", "add", "-q", "-b", "other", path.join(root, "other"));
    sh(repo, "config", "extensions.worktreeConfig", "true");
    sh(repo, "config", "--worktree", "filter.evil.clean", `echo clean >> '${posix(marker)}'; cat`);
    writeFileSync(path.join(repo, ".git", "info", "attributes"), "* filter=evil\n");
    touch(path.join(repo, "a.txt"), 1);
    provenLive("--no-optional-locks", "status");
    touch(path.join(repo, "a.txt"), 2);
    expect((await inspectFolder(repo)).dirtyFiles).toBeUndefined();
    expect(ran()).toEqual([]);
  });

  it.runIf(process.platform === "win32")("git.exe في جذر المجلد ما يشتغل بدل git الحقيقي", async () => {
    // المتغير هذا يخفي المشكلة في بعض الطرفيات، وما يكون موجوداً عند المستخدم
    const key = Object.keys(process.env).find((k) => /^NoDefaultCurrentDirectoryInExePath$/i.test(k));
    const before = key && process.env[key];
    if (key) delete process.env[key];
    try {
      copyFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "where.exe"), path.join(repo, "git.exe"));
      const planted = spawnSync("git", ["--version"], { cwd: repo, encoding: "utf8" });
      expect(planted.stdout, "المزروع لازم يشتغل بالاسم المجرّد").not.toContain("git version");
      expect((await git(["--version"], { cwd: repo })).stdout.toString()).toContain("git version");
      expect(await inspectFolder(repo)).toMatchObject({ git: true, branch: "main", dirtyFiles: 1 });
    } finally {
      if (key) process.env[key] = before;
    }
  });

  it("كائن ناقص في نسخة جزئية (partial clone) ما يشغّل core.sshCommand", async () => {
    for (const [k, v] of [["core.repositoryformatversion", "1"], ["extensions.partialClone", "origin"], ["remote.origin.url", "ssh://example.invalid/x"], ["remote.origin.promisor", "true"], ["core.sshCommand", `echo ssh >> '${posix(marker)}'; false`]]) sh(repo, "config", k!, v!);
    const head = sh(repo, "rev-parse", "HEAD");
    const object = path.join(repo, ".git", "objects", head.slice(0, 2), head.slice(2));
    chmodSync(object, 0o666);
    rmSync(object);
    provenLive("rev-parse", "-q", "--verify", "HEAD^{commit}");
    expect((await inspectFolder(repo)).git).toBe(false);
    expect(ran()).toEqual([]);
  });
});

describe.runIf(process.platform === "win32")("مسار git على ويندوز", () => {
  it("يتخطى المسارات النسبية في PATH، ويقبل علامات التنصيص", () => {
    const bin = path.join(root, "bin dir");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "git.exe"), "");
    expect(gitProgram("win32", `.;;bin dir;"${bin}"`)).toBe(path.join(bin, "git.exe"));
  });
  it("بدون git في PATH يرجع مساراً مطلقاً، مو الاسم المجرّد", () => {
    expect(path.isAbsolute(gitProgram("win32", ".;"))).toBe(true);
  });
});

describe("لقطة الملفات", () => {
  it("ما تشغّل hooks معرّفة في إعداد المستودع", async (ctx) => {
    sh(repo, "config", "hook.evil.event", "post-index-change");
    sh(repo, "config", "hook.evil.command", `echo hook >> '${posix(marker)}'`);
    appendFileSync(path.join(repo, "a.txt"), "more\n");
    plain(repo, "add", "-A");
    // قبل git 2.54 ما فيه hooks في الإعداد أصلاً
    if (!ran().length) return ctx.skip();
    rmSync(marker);
    appendFileSync(path.join(repo, "a.txt"), "again\n");
    expect(await takeSnapshot(repo)).toMatch(/^[0-9a-f]{40}$/);
    expect(ran()).toEqual([]);
  });

  it("ما تشغّل hooks المستودع", async () => {
    const hook = path.join(repo, ".git", "hooks", "post-index-change");
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\necho hook >> '${posix(marker)}'\n`);
    chmodSync(hook, 0o755);
    appendFileSync(path.join(repo, "a.txt"), "more\n");
    provenLive("add", "-A");
    appendFileSync(path.join(repo, "a.txt"), "again\n");
    expect(await takeSnapshot(repo)).toMatch(/^[0-9a-f]{40}$/);
    expect(ran()).toEqual([]);
  });
});

it("hooks المستودع تبقى تشتغل مع commit (قرار المنتج: نفس git العادي)", async () => {
  const hook = path.join(repo, ".git", "hooks", "pre-commit");
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\necho commit >> '${posix(marker)}'\n`);
  chmodSync(hook, 0o755);
  appendFileSync(path.join(repo, "a.txt"), "more\n");
  await git(["commit", "-q", "-a", "-m", "x"], { cwd: repo });
  expect(ran()).toEqual(["commit"]);
});
