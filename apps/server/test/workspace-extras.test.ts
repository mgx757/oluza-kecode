import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@kecode/shared";
import { detectInstall } from "../src/install.js";
import { Logger, setLogger, type LogRecord } from "../src/log.js";
import { ProjectConfigError, copyConfiguredFiles, matchFiles, normalizePattern, projectsDir, readProjectConfig, sourceProblem, writeProjectConfig } from "../src/projects.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { Session } from "../src/session.js";
import { parseOverwriteList } from "../src/workspace.js";
import { FakeAdapter } from "./fake-adapter.js";

// مستودعات ومجلدات بيانات مؤقتة فقط: ما نلمس مجلد Kecode ولا أي pnpm/محرّك حقيقي، والخادم على منفذ عشوائي (0)
let dataDir: string;
let repo: string;
let logDir: string;
let outside: string;
const servers: ServerHandle[] = [];
const sessions: Session[] = [];
const savedPath = process.env.PATH;

const SECRET = "SUPER_SECRET_VALUE_9f3a";

function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** مستودع مؤقت: .env* متجاهلة، وpackage.json مع pnpm-lock.yaml متتبَّعين */
function makeRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kecode-ex-repo-"));
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "Kecode Test"], ["user.email", "test@kecode.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(dir, "config", k, v);
  writeFileSync(path.join(dir, "a.txt"), "hello\nworld\n");
  writeFileSync(path.join(dir, "keep.txt"), "keep\n");
  writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n.env*\nlinkdir\n.env.link\n");
  writeFileSync(path.join(dir, "package.json"), '{"name":"t","version":"1.0.0"}\n');
  writeFileSync(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-ex-data-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "kecode-ex-log-"));
  outside = mkdtempSync(path.join(os.tmpdir(), "kecode-ex-outside-"));
  process.env.KECODE_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  repo = makeRepo();
});
afterEach(async () => {
  process.env.PATH = savedPath;
  delete process.env.FAKE_PNPM_MODE;
  for (const s of sessions.splice(0)) s.close();
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, repo, logDir, outside]) {
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(d, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
});

async function waitFor(cond: () => boolean, what = "الشرط", ms = 8000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

const logText = () =>
  readdirSync(logDir)
    .map((n) => readFileSync(path.join(logDir, n), "utf8"))
    .join("\n");
const logRecords = () => logText().split("\n").filter(Boolean).map((l) => JSON.parse(l) as LogRecord);

async function boot() {
  const adapters: FakeAdapter[] = [];
  const h = await startServer({
    port: 0,
    host: "127.0.0.1",
    checkEngines: async () => [],
    createAdapter: () => {
      const a = new FakeAdapter();
      adapters.push(a);
      return a;
    },
  });
  servers.push(h);
  return { h, adapters };
}

async function connect(h: ServerHandle) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const ask = async <T extends ServerEvent["type"]>(cmd: ClientCommand, t: T) => {
    const n = of(t).length;
    send(cmd);
    await waitFor(() => of(t).length > n, t);
    return of(t).at(-1)!;
  };
  const session = (id: string) => of("session").filter((e) => e.session.id === id).at(-1)!.session;
  return { ws, got, send, of, ask, session };
}
type Conn = Awaited<ReturnType<typeof connect>>;

async function startIn(c: Conn, cwd: string, extra: Partial<Extract<ClientCommand, { type: "start-session" }>> = {}) {
  const n = new Set(c.of("session").map((e) => e.session.id)).size;
  const errors = c.of("error").length;
  c.send({ type: "start-session", cwd, ...extra });
  await waitFor(() => new Set(c.of("session").map((e) => e.session.id)).size > n || c.of("error").length > errors, "بدء الجلسة");
  if (c.of("error").length > errors) throw new Error(c.of("error").at(-1)!.message);
  return c.of("session").at(-1)!.session;
}

const head = (dir: string) => sh(dir, "rev-parse", "HEAD");
const status = (dir: string) => sh(dir, "status", "--porcelain");
const branches = (dir: string) => sh(dir, "branch", "--format=%(refname:short)").split(/\r?\n/).filter(Boolean);

// ================================================================ 1) ملفات تنسخ للنسخة

describe("ملفات تنسخ للنسخة", () => {
  beforeEach(() => {
    writeFileSync(path.join(repo, ".env"), `KEY=${SECRET}\n`);
    writeFileSync(path.join(repo, ".env.local"), "LOCAL=1\n");
    mkdirSync(path.join(repo, "apps", "web"), { recursive: true });
    writeFileSync(path.join(repo, "apps", "web", ".env"), "WEB=1\n");
  });

  it("المشروع بدون إعداد: فحص المجلد يقترح ملفات .env* بدون ما ينسخ شي", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const info = (await c.ask({ type: "inspect-folder", path: repo }, "folder-info")).info;
    expect(info.copy).toMatchObject({ configured: false, patterns: [], files: [] });
    expect(info.copy!.suggested.sort()).toEqual([".env", ".env.local", "apps/web/.env"]);

    // الافتراضي: ما ننسخ شي بدون موافقة
    const s = await startIn(c, repo);
    expect(existsSync(path.join(s.cwd, ".env"))).toBe(false);
    expect(readProjectConfig(repo)).toBeNull();
  });

  it("وافق المستخدم: .env ينتقل للنسخة ويتحفظ الإعداد، والنسخ الثانية تتبع الإعداد، والسجل فيه الأسماء بس", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo, { copyFiles: [".env"] });
    expect(readFileSync(path.join(s.cwd, ".env"), "utf8")).toBe(`KEY=${SECRET}\n`);
    // غير المطلوب ما ينتقل
    expect(existsSync(path.join(s.cwd, ".env.local"))).toBe(false);
    expect(existsSync(path.join(s.cwd, "apps", "web", ".env"))).toBe(false);
    // الملف في النسخة متجاهل: ما يظهر كتغيير ولا يدخل الدمج
    expect(sh(s.cwd, "status", "--porcelain")).toBe("");
    // المجلد الأصلي ما تغيّر
    expect(status(repo)).toBe("");

    // إعداد المشروع ينفع للجلسة الجاية بدون ما نرسل copyFiles
    const s2 = await startIn(c, repo);
    expect(readFileSync(path.join(s2.cwd, ".env"), "utf8")).toBe(`KEY=${SECRET}\n`);

    // السجل: اسم الملف المنسوخ نعم، المحتوى لا
    const copiedLog = logRecords().filter((r) => r.msg === "نُسخت ملفات المشروع للنسخة");
    expect(copiedLog.length).toBe(2);
    expect(JSON.stringify(copiedLog[0].data)).toContain(".env");
    expect(logText()).not.toContain(SECRET);

    // وسطر توضيحي في سجل الجلسة بالأسماء
    c.send({ type: "load-history", sessionId: s.id });
    await waitFor(() => c.of("history").length > 0, "السجل");
    const notice = c.of("history").at(-1)!.events.find((e) => e.type === "notice");
    expect(notice).toMatchObject({ text: expect.stringContaining(".env") });
    expect(JSON.stringify(c.of("history").at(-1)!.events)).not.toContain(SECRET);
    // نسختان (worktree) وخادم: ≈ 3 ثواني لحاله على ويندوز، و5 ثواني الافتراضية ما تكفي مع باقي الاختبارات
  }, 20_000);

  it("أنماط glob: **/.env* لكل المجلدات، والملفات المتتبَّعة ما تُنسخ (موجودة أصلاً)", async () => {
    writeProjectConfig(repo, ["**/.env"]);
    expect(await matchFiles(repo, ["**/.env"])).toEqual([".env", "apps/web/.env"]);
    expect(await matchFiles(repo, [".env*"])).toEqual([".env", ".env.local"]);
    expect(await matchFiles(repo, ["a.txt"])).toEqual([]);
    // .git ما يطلع أبداً حتى بنمط يطابق كل شي
    expect((await matchFiles(repo, ["**"])).some((f) => f.split("/").includes(".git"))).toBe(false);
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    expect(readFileSync(path.join(s.cwd, "apps", "web", ".env"), "utf8")).toBe("WEB=1\n");
    expect(readFileSync(path.join(s.cwd, ".env"), "utf8")).toBe(`KEY=${SECRET}\n`);
  });

  it("نمط فيه .. أو مسار مطلق أو .git يُرفض (حفظ ونسخ)", async () => {
    const bad = ["../secret", "a/../../b", "/etc/passwd", "C:\\Windows\\win.ini", "C:/x", "\\\\server\\share\\x", ".git/config", "sub/.GIT/hooks/x", "!x", "dir/", ""];
    for (const p of bad) expect(() => normalizePattern(p), p).toThrow(ProjectConfigError);
    expect(normalizePattern(".\\.env")).toBe(".env");
    expect(normalizePattern("./apps/*/.env")).toBe("apps/*/.env");

    const { h } = await boot();
    const c = await connect(h);
    // set-project-config: ما ينحفظ شي، والسبب يرجع في folder-info
    const r = await c.ask({ type: "set-project-config", path: repo, copyFiles: [".env", "../secret"] }, "folder-info");
    expect(r.info.copy?.error).toContain("..");
    expect(r.info.copy?.configured).toBe(false);
    expect(readProjectConfig(repo)).toBeNull();
    expect(existsSync(projectsDir()) ? readdirSync(projectsDir()) : []).toEqual([]);
    // start-session بنمط سيء: خطأ وما تنشأ نسخة
    await expect(startIn(c, repo, { copyFiles: ["/etc/passwd"] })).rejects.toThrow(/مطلق/);
    expect(branches(repo)).toEqual(["main"]);

    // ملف إعداد معدّل يدوياً بنمط سيء: يُتجاهل النمط السيء ويبقى الصالح
    writeProjectConfig(repo, [".env"]);
    const file = path.join(projectsDir(), readdirSync(projectsDir())[0]);
    const raw = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...raw, copyFiles: ["../evil", ".env", "/abs"] }));
    expect(readProjectConfig(repo)?.copyFiles).toEqual([".env"]);
  });

  it("رابط رمزي يطلع برا المستودع يُرفض ولا يُنسخ محتواه", async () => {
    writeFileSync(path.join(outside, ".env"), `OUT=${SECRET}\n`);
    // مجلد رمزي (junction في ويندوز بدون صلاحيات خاصة)
    symlinkSync(outside, path.join(repo, "linkdir"), "junction");
    expect(sourceProblem(repo, "linkdir/.env")).toContain("رابط رمزي");
    expect(sourceProblem(repo, ".env")).toBeNull();
    expect(sourceProblem(repo, "../x")).not.toBeNull();
    expect(sourceProblem(repo, ".git/config")).not.toBeNull();
    expect(sourceProblem(repo, "nope.txt")).not.toBeNull();

    // ملف رمزي (قد يحتاج صلاحيات في ويندوز: نكمل بدونه)
    let fileLink = false;
    try {
      symlinkSync(path.join(outside, ".env"), path.join(repo, ".env.link"), "file");
      fileLink = true;
    } catch {
      /* لا صلاحية للروابط الرمزية */
    }
    if (fileLink) expect(sourceProblem(repo, ".env.link")).toContain("رابط رمزي");

    writeProjectConfig(repo, ["linkdir/.env", ".env.link", ".env"]);
    const wt = mkdtempSync(path.join(os.tmpdir(), "kecode-ex-wt-"));
    try {
      const r = await copyConfiguredFiles(repo, wt);
      expect(r.copied).toEqual([".env"]);
      expect(existsSync(path.join(wt, "linkdir"))).toBe(false);
      expect(existsSync(path.join(wt, ".env.link"))).toBe(false);
      for (const f of readdirSync(wt, { recursive: true, withFileTypes: true })) {
        if (f.isFile()) expect(readFileSync(path.join(f.parentPath, f.name), "utf8")).not.toContain(`OUT=${SECRET}`);
      }
    } finally {
      rmSync(wt, { recursive: true, force: true });
    }
  });

  it("ما نكتب فوق ملف موجود في النسخة", async () => {
    writeFileSync(path.join(repo, "tracked-ignored.txt"), "x\n");
    writeProjectConfig(repo, [".env"]);
    const wt = mkdtempSync(path.join(os.tmpdir(), "kecode-ex-wt-"));
    try {
      writeFileSync(path.join(wt, ".env"), "ALREADY\n");
      const r = await copyConfiguredFiles(repo, wt);
      expect(r.copied).toEqual([]);
      expect(r.skipped).toEqual([{ path: ".env", reason: "موجود في النسخة" }]);
      expect(readFileSync(path.join(wt, ".env"), "utf8")).toBe("ALREADY\n");
    } finally {
      rmSync(wt, { recursive: true, force: true });
    }
  });

  it("الإعداد ينحفظ برا المستودع (مجلد البيانات)، وما يتغير شي داخله", async () => {
    const before = readdirSync(repo).sort();
    const { h } = await boot();
    const c = await connect(h);
    const r = await c.ask({ type: "set-project-config", path: repo, copyFiles: [".env", ".env.local"] }, "folder-info");
    expect(r.info.copy).toMatchObject({ configured: true, patterns: [".env", ".env.local"], files: [".env", ".env.local"], suggested: [] });
    expect(r.info.copy?.error).toBeUndefined();

    const files = readdirSync(projectsDir());
    expect(files).toHaveLength(1);
    const saved = JSON.parse(readFileSync(path.join(projectsDir(), files[0]), "utf8"));
    expect(saved).toMatchObject({ v: 1, copyFiles: [".env", ".env.local"] });
    expect(path.resolve(saved.repo).toLowerCase()).toBe(path.resolve(repo).toLowerCase());
    // برا المستودع
    expect(path.relative(repo, projectsDir()).startsWith("..")).toBe(true);
    expect(readdirSync(repo).sort()).toEqual(before);
    expect(status(repo)).toBe("");
    // مستودع ثاني: إعداد مستقل
    const other = makeRepo();
    try {
      expect(readProjectConfig(other)).toBeNull();
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("مجلد البيانات داخل المشروع: نرفض حفظ الإعداد هناك", () => {
    process.env.KECODE_DATA_DIR = path.join(repo, ".kdata");
    expect(() => writeProjectConfig(repo, [".env"])).toThrow(/داخل المشروع/);
    expect(existsSync(path.join(repo, ".kdata"))).toBe(false);
  });
});

// ================================================================ 2) تثبيت الحزم

/** pnpm وهمي على PATH: يسجّل مجلد التشغيل ووسائطه، ويتصرف حسب FAKE_PNPM_MODE (ok | fail | hang) */
function installFakePnpm(): string {
  const bin = mkdtempSync(path.join(os.tmpdir(), "kecode-ex-bin-"));
  writeFileSync(
    path.join(bin, "pnpm-fake.mjs"),
    `import { readFileSync, writeFileSync } from "node:fs";
let stdin = "n/a";
try { stdin = String(readFileSync(0).length); } catch (e) { stdin = "err:" + e.code; }
writeFileSync("installed.json", JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), ci: process.env.CI, stdin, npmVars: Object.keys(process.env).filter((k) => /^npm_|^pnpm_/i.test(k)) }));
const mode = process.env.FAKE_PNPM_MODE ?? "ok";
if (mode === "hang") { writeFileSync("pid.txt", String(process.pid)); setInterval(() => {}, 1000); }
else if (mode === "fail") { console.log("x".repeat(20000)); console.log("ERR_PNPM_FAKE_FAILURE"); process.exit(3); }
else { console.log("\\u001b[32mProgress: resolved 1\\u001b[0m\\rProgress: done"); }
`,
  );
  if (process.platform === "win32") {
    writeFileSync(path.join(bin, "pnpm.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0pnpm-fake.mjs" %*\r\n`);
  } else {
    writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/pnpm-fake.mjs" "$@"\n`);
    chmodSync(path.join(bin, "pnpm"), 0o755);
  }
  process.env.PATH = bin + path.delimiter + (savedPath ?? "");
  return bin;
}

describe("تثبيت الحزم بزر", () => {
  let bin: string;
  beforeEach(() => {
    bin = installFakePnpm();
  });
  afterEach(() => rmSync(bin, { recursive: true, force: true }));

  it("اكتشاف ملف lock والأمر المناسب", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kecode-ex-lock-"));
    try {
      expect(detectInstall(dir, dir)).toBeNull();
      const cases: [string, string][] = [
        ["pnpm-lock.yaml", "pnpm install --frozen-lockfile --ignore-workspace"],
        ["package-lock.json", "npm ci"],
        ["yarn.lock", "yarn install --frozen-lockfile"],
        ["bun.lockb", "bun install --frozen-lockfile"],
      ];
      for (const [file, command] of cases) {
        const d = mkdtempSync(path.join(dir, "p-"));
        writeFileSync(path.join(d, file), "");
        expect(detectInstall(d, d)).toMatchObject({ command, dir: "." });
      }
      // yarn الحديث
      const y = mkdtempSync(path.join(dir, "y-"));
      writeFileSync(path.join(y, "yarn.lock"), "");
      writeFileSync(path.join(y, ".yarnrc.yml"), "");
      expect(detectInstall(y, y)?.command).toBe("yarn install --immutable");
      // الجلسة في مجلد فرعي والـ lock في جذر النسخة
      const sub = path.join(dir, "p-root-sub");
      mkdirSync(sub);
      writeFileSync(path.join(dir, "pnpm-lock.yaml"), "");
      expect(detectInstall(dir, sub)).toMatchObject({ command: "pnpm install --frozen-lockfile --ignore-workspace", dir: "." });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("الزر يظهر بالأمر، وما ينشغّل شي تلقائياً؛ وبالضغط يشتغل داخل النسخة وبالنتيجة في السجل", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    expect(c.session(s.id).install).toMatchObject({ manager: "pnpm", command: "pnpm install --frozen-lockfile --ignore-workspace", dir: "." });

    // دور كامل وانتظار: لا شي ينشغّل من نفسه
    adapters[0].host.onTurnDone({ usage: {}, isError: false });
    await new Promise((r) => setTimeout(r, 500));
    expect(existsSync(path.join(s.cwd, "installed.json"))).toBe(false);
    expect(c.of("install-result")).toEqual([]);

    const r = await c.ask({ type: "install-packages", sessionId: s.id }, "install-result");
    expect(r).toMatchObject({ ok: true, code: 0, command: "pnpm install --frozen-lockfile --ignore-workspace" });
    expect(r.output).toContain("Progress: done");
    // رموز الألوان انشالت
    expect(r.output).not.toContain("\u001b");
    // اشتغل داخل النسخة (مو المجلد الأصلي)، بالوسائط الثابتة، وstdin مغلق، وبدون npm_*/pnpm_* الموروثة
    const ran = JSON.parse(readFileSync(path.join(s.cwd, "installed.json"), "utf8"));
    expect(path.resolve(ran.cwd).toLowerCase()).toBe(path.resolve(s.cwd).toLowerCase());
    expect(ran.args).toEqual(["install", "--frozen-lockfile", "--ignore-workspace"]);
    expect(ran.stdin).toBe("0");
    expect(ran.ci).toBe("true");
    expect(ran.npmVars).toEqual([]);
    expect(existsSync(path.join(repo, "installed.json"))).toBe(false);
    expect(c.session(s.id).install?.running).toBeUndefined();

    // ينحفظ في سجل الجلسة
    c.send({ type: "load-history", sessionId: s.id });
    await waitFor(() => c.of("history").length > 0, "السجل");
    expect(c.of("history").at(-1)!.events.find((e) => e.type === "install-result")).toMatchObject({ ok: true });
    // السجل (log) فيه النتيجة بدون المخرجات
    expect(logRecords().some((x) => x.msg === "انتهى تثبيت الحزم")).toBe(true);
    expect(logText()).not.toContain("Progress: done");
  });

  it("مشروع بدون workspace داخل مجلد أبوه فيه workspace: --ignore-workspace فما يطلع له", async () => {
    // النسخ تحت <مجلد البيانات>/worktrees، فهذا workspace غريب فوقها (مثل pnpm-workspace.yaml في مجلد المستخدم)
    writeFileSync(path.join(dataDir, "pnpm-workspace.yaml"), "packages: ['**']\n");
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    expect(existsSync(path.join(s.cwd, "pnpm-workspace.yaml"))).toBe(false);
    expect(c.session(s.id).install?.command).toBe("pnpm install --frozen-lockfile --ignore-workspace");
    const r = await c.ask({ type: "install-packages", sessionId: s.id }, "install-result");
    expect(r.ok).toBe(true);
    const ran = JSON.parse(readFileSync(path.join(s.cwd, "installed.json"), "utf8"));
    expect(ran.args).toContain("--ignore-workspace");
  });

  it("monorepo (pnpm-workspace.yaml في جذره): يثبّت عادي بدون --ignore-workspace", async () => {
    writeFileSync(path.join(dataDir, "pnpm-workspace.yaml"), "packages: ['**']\n");
    writeFileSync(path.join(repo, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "monorepo");
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    expect(c.session(s.id).install?.command).toBe("pnpm install --frozen-lockfile");
    const r = await c.ask({ type: "install-packages", sessionId: s.id }, "install-result");
    expect(r.ok).toBe(true);
    const ran = JSON.parse(readFileSync(path.join(s.cwd, "installed.json"), "utf8"));
    expect(ran.args).toEqual(["install", "--frozen-lockfile"]);
  });

  it("فشل التثبيت: النتيجة فشل مع كود الخروج، والمخرجات مقطوعة على آخر جزء", async () => {
    process.env.FAKE_PNPM_MODE = "fail";
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    const r = await c.ask({ type: "install-packages", sessionId: s.id }, "install-result");
    expect(r).toMatchObject({ ok: false, code: 3 });
    expect(r.message).toContain("3");
    expect(r.output).toContain("ERR_PNPM_FAKE_FAILURE");
    expect(r.output).toContain("مقطوع");
    expect(r.output.length).toBeLessThan(8300);
  });

  it("الإيقاف يقتل العملية وأبناءها بمعرّفها، والجلسة ما تقبل دمج أثناء التثبيت", async () => {
    process.env.FAKE_PNPM_MODE = "hang";
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    c.send({ type: "install-packages", sessionId: s.id });
    await waitFor(() => existsSync(path.join(s.cwd, "pid.txt")) && readFileSync(path.join(s.cwd, "pid.txt"), "utf8").length > 0, "بدء التثبيت");
    const pid = Number(readFileSync(path.join(s.cwd, "pid.txt"), "utf8"));
    await waitFor(() => c.session(s.id).install?.running === true, "حالة التثبيت");

    // تثبيت ثاني ودمج أثناء الشغل: مرفوضين
    const n = c.of("error").length;
    c.send({ type: "install-packages", sessionId: s.id });
    await waitFor(() => c.of("error").length > n, "رفض التثبيت الثاني");
    expect(c.of("error").at(-1)!.message).toContain("شغّال");
    const merge = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "م" }, "workspace-result");
    expect(merge.ok).toBe(false);

    c.send({ type: "stop-install", sessionId: s.id });
    await waitFor(() => c.of("install-result").length > 0, "نتيجة الإيقاف");
    expect(c.of("install-result")[0]).toMatchObject({ ok: false, message: expect.stringContaining("أُوقف") });
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, "موت العملية");
    expect(c.session(s.id).install?.running).toBeUndefined();
  });

  it("نسخة بدون ملف lock أو جلسة مباشرة: ما في زر", async () => {
    rmSync(path.join(repo, "pnpm-lock.yaml"));
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "no lock");
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    expect(c.session(s.id).install).toBeUndefined();
    const n = c.of("error").length;
    c.send({ type: "install-packages", sessionId: s.id });
    await waitFor(() => c.of("error").length > n, "رفض");
    expect(c.of("error").at(-1)!.message).toContain("lock");

    writeFileSync(path.join(repo, "pnpm-lock.yaml"), "x\n");
    const d = await startIn(c, repo, { isolation: "direct" });
    expect(c.session(d.id).install).toBeUndefined();
  });
});

// ================================================================ 2ب) بطاقة الحزم: اربط / ثبّت / تجاهل

/** يحوّل مستودع الاختبار لمشروع npm، والمجلد الأصلي فيه node_modules بحزمة */
function useNpm(dir: string) {
  sh(dir, "rm", "-q", "pnpm-lock.yaml");
  writeFileSync(path.join(dir, "package-lock.json"), '{"lockfileVersion":3}\n');
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "npm");
  mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true });
  writeFileSync(path.join(dir, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
}

describe("بطاقة الحزم", () => {
  it("npm: البطاقة تعرض الربط، والربط ينشئ رابطاً وحذف الجلسة ما يمس الحزم الأصلية", async () => {
    useNpm(repo);
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    expect(c.session(s.id).install?.deps).toEqual({ state: "missing", canLink: true, prompt: true });

    c.send({ type: "link-deps", sessionId: s.id });
    await waitFor(() => c.session(s.id).install?.deps?.state === "linked", "الربط");
    expect(c.session(s.id).install?.deps?.prompt).toBe(false);
    expect(readFileSync(path.join(s.cwd, "node_modules", "pkg", "index.js"), "utf8")).toContain("module.exports");
    // الرابط ما يظهر كتغيير في النسخة
    expect(status(s.cwd)).toBe("");
    expect(c.of("notice").some((e) => e.text.includes("نفس إصدار Node"))).toBe(true);

    c.send({ type: "delete-session", sessionId: s.id });
    await waitFor(() => !existsSync(s.cwd), "حذف النسخة");
    expect(readFileSync(path.join(repo, "node_modules", "pkg", "index.js"), "utf8")).toContain("module.exports");
  });

  it("pnpm: التثبيت فقط؛ «تجاهل» مع التذكّر يخفي البطاقة في الجلسات الجاية", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    expect(c.session(s.id).install?.deps).toMatchObject({ state: "missing", canLink: false, prompt: true });
    expect(c.session(s.id).install?.deps?.linkReason).toMatch(/pnpm/);
    c.send({ type: "link-deps", sessionId: s.id });
    await waitFor(() => c.of("error").length > 0, "رفض الربط");
    expect(c.of("error").at(-1)!.message).toMatch(/pnpm/);

    c.send({ type: "dismiss-deps", sessionId: s.id, remember: true });
    await waitFor(() => c.session(s.id).install?.deps?.prompt === false, "التجاهل");
    const s2 = await startIn(c, repo);
    expect(c.session(s2.id).install?.deps).toMatchObject({ state: "missing", prompt: false });
  });

  it("«تذكّر» الربط: الجلسة الجاية تنربط لحالها", async () => {
    useNpm(repo);
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    c.send({ type: "link-deps", sessionId: s.id, remember: true });
    await waitFor(() => c.session(s.id).install?.deps?.state === "linked", "الربط");
    const s2 = await startIn(c, repo);
    await waitFor(() => c.session(s2.id).install?.deps?.state === "linked", "الربط التلقائي");
  });
});

// ================================================================ 3) تخفيف شرط الدمج

describe("الدمج: الملفات غير المتتبَّعة", () => {
  async function sessionWith(files: Record<string, string>) {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    for (const [f, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(s.cwd, f)), { recursive: true });
      writeFileSync(path.join(s.cwd, f), content);
    }
    return { c, s };
  }

  it("ملف غير متتبَّع في الأصلي ما يتعارض: الدمج ينجح والملف يبقى", async () => {
    const { c, s } = await sessionWith({ "a.txt": "hello\nfrom session\n", "added.txt": "new\n" });
    writeFileSync(path.join(repo, "my-notes.txt"), "personal\n");
    mkdirSync(path.join(repo, "scratch"));
    writeFileSync(path.join(repo, "scratch", "x.txt"), "x\n");
    const r = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "من الجلسة" }, "workspace-result");
    expect(r).toMatchObject({ ok: true });
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nfrom session\n");
    expect(readFileSync(path.join(repo, "added.txt"), "utf8")).toBe("new\n");
    expect(readFileSync(path.join(repo, "my-notes.txt"), "utf8")).toBe("personal\n");
    expect(readFileSync(path.join(repo, "scratch", "x.txt"), "utf8")).toBe("x\n");
    expect(status(repo).split(/\r?\n/).sort()).toEqual(["?? my-notes.txt", "?? scratch/"]);
  });

  it("ملف غير متتبَّع بيندهس: الدمج يُرفض بأسمائه والأصلي ما يتغير، وبعد ما ينشال ينجح", async () => {
    const { c, s } = await sessionWith({ "new.txt": "from session\n", "deep/inner.txt": "inner\n", "a.txt": "hello\nchanged\n" });
    writeFileSync(path.join(repo, "new.txt"), "MY OWN WORK\n");
    mkdirSync(path.join(repo, "deep"));
    writeFileSync(path.join(repo, "deep", "inner.txt"), "MY INNER\n");
    const before = head(repo);
    const statusBefore = status(repo);

    const r = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "من الجلسة" }, "workspace-result");
    expect(r.ok).toBe(false);
    expect(r.files!.sort()).toEqual(["deep/inner.txt", "new.txt"]);
    expect(r.message).toContain("new.txt");
    expect(r.message).toContain("deep/inner.txt");
    expect(r.message).toContain("ما تغيّر");
    // الأصلي زي ما كان بالضبط
    expect(head(repo)).toBe(before);
    expect(status(repo)).toBe(statusBefore);
    expect(readFileSync(path.join(repo, "new.txt"), "utf8")).toBe("MY OWN WORK\n");
    expect(readFileSync(path.join(repo, "deep", "inner.txt"), "utf8")).toBe("MY INNER\n");
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nworld\n");
    expect(existsSync(path.join(repo, ".git", "MERGE_HEAD"))).toBe(false);
    // النسخة والفرع باقيين، والجلسة شغّالة
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);
    expect(branches(repo)).toContain(s.workspace.branch);
    expect(c.session(s.id).workspace.state).toBe("active");

    // المستخدم ينقل ملفاته ويعيد المحاولة
    rmSync(path.join(repo, "new.txt"));
    rmSync(path.join(repo, "deep"), { recursive: true });
    const again = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "من الجلسة" }, "workspace-result");
    expect(again).toMatchObject({ ok: true });
    expect(readFileSync(path.join(repo, "new.txt"), "utf8")).toBe("from session\n");
  });

  it("ملف متتبَّع معدّل (أو staged) يرفض الدمج بأسمائه", async () => {
    const { c, s } = await sessionWith({ "keep.txt": "from session\n" });
    writeFileSync(path.join(repo, "a.txt"), "uncommitted\n");
    const before = head(repo);
    const r = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "م" }, "workspace-result");
    expect(r.ok).toBe(false);
    expect(r.files).toEqual(["a.txt"]);
    expect(r.message).toContain("a.txt");
    expect(head(repo)).toBe(before);
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("uncommitted\n");

    // staged بدون تعديل بعده
    sh(repo, "add", "a.txt");
    const r2 = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "م" }, "workspace-result");
    expect(r2.ok).toBe(false);
    expect(r2.files).toEqual(["a.txt"]);
    expect(sh(repo, "diff", "--cached", "--name-only")).toBe("a.txt");
    expect(sh(repo, "rev-parse", s.workspace.branch!)).toBe(before);

    // staged لملف جديد (متتبَّع الحين) برضو يمنع
    sh(repo, "reset", "-q", "a.txt");
    writeFileSync(path.join(repo, "a.txt"), "hello\nworld\n");
    writeFileSync(path.join(repo, "brand-new.txt"), "x\n");
    sh(repo, "add", "brand-new.txt");
    const r3 = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "م" }, "workspace-result");
    expect(r3.ok).toBe(false);
    expect(r3.files).toEqual(["brand-new.txt"]);
  });

  it("مسار ملف مقابل مجلد: git يرفض بصيغة ثانية، والأصلي يبقى زي ما كان", async () => {
    const { c, s } = await sessionWith({ "dir/x.txt": "x\n" });
    writeFileSync(path.join(repo, "dir"), "i am a file\n");
    const before = head(repo);
    const r = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "م" }, "workspace-result");
    // الدمج إما ينجح (ما نتوقعه) أو يُرفض؛ المهم ما نضيّع ملف المستخدم
    expect(r.ok).toBe(false);
    expect(head(repo)).toBe(before);
    expect(readFileSync(path.join(repo, "dir"), "utf8")).toBe("i am a file\n");
    expect(status(repo)).toBe("?? dir");
  });

  it("قراءة أسماء الملفات من رفض git", () => {
    const stderr = "error: The following untracked working tree files would be overwritten by merge:\n\ta.txt\n\tdir/b c.txt\nPlease move or remove them before you merge.\nAborting\n";
    expect(parseOverwriteList(stderr)).toEqual(["a.txt", "dir/b c.txt"]);
    expect(parseOverwriteList("CONFLICT (content): Merge conflict in a.txt")).toEqual([]);
  });
});

// ================================================================ 4) التراجع بعد تغيّر الملف

describe("التراجع عن أمر shell بعد تغيّر الملفات", () => {
  /** جلسة مباشرة على المستودع المؤقت، وأمر shell يعدّل a.txt وينشئ created.txt */
  async function ranCommand() {
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(repo, (e) => events.push(e), "claude-code", adapter, { workspace: { mode: "direct", originalDir: repo, git: true } });
    sessions.push(s);
    const of = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
    void adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "سكربت" }, callId: "c1", signal: new AbortController().signal });
    await waitFor(() => of("tool-request").length === 1, "طلب الأمر");
    await s.approve(of("tool-request")[0].request.id);
    writeFileSync(path.join(repo, "a.txt"), "hello\nby shell\n");
    writeFileSync(path.join(repo, "created.txt"), "created\n");
    adapter.host.onToolDone("c1");
    await waitFor(() => of("shell-changes").length === 1, "البطاقة");
    return { s, of, card: of("shell-changes")[0] };
  }

  it("ملف تغيّر بعد الأمر: التحذير يطلع، وما نتراجع بدون موافقة صريحة على هذا الملف", async () => {
    const { s, of, card } = await ranCommand();
    // المستخدم (أو الوكيل) عدّل a.txt بعد الأمر
    writeFileSync(path.join(repo, "a.txt"), "hello\nNEW WORK AFTER COMMAND\n");

    const preview = await s.undoPreview(card.id);
    expect(preview.changed).toEqual(["a.txt"]);
    expect(preview.files.sort()).toEqual(["a.txt", "created.txt"]);

    // بدون موافقة: يرجع التأكيد والملفات ما تتغير
    expect(await s.undoShell(card.id)).toEqual(preview);
    expect(await s.undoShell(card.id, ["created.txt"])).toEqual(preview);
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nNEW WORK AFTER COMMAND\n");
    expect(existsSync(path.join(repo, "created.txt"))).toBe(true);
    expect(of("shell-undone")).toEqual([]);

    // بالموافقة على الملف: يتراجع (ويمسح التغيير الجديد، وهذا اللي وافق عليه)
    expect(await s.undoShell(card.id, ["a.txt"])).toBeNull();
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nworld\n");
    expect(existsSync(path.join(repo, "created.txt"))).toBe(false);
    expect(of("shell-undone")[0]).toMatchObject({ ok: true });
  });

  it("تغيّر ملف جديد بعد ما شاف المستخدم التأكيد: تأكيد جديد بدل التراجع", async () => {
    const { s, card } = await ranCommand();
    writeFileSync(path.join(repo, "a.txt"), "hello\nfirst edit\n");
    const seen = (await s.undoPreview(card.id)).changed;
    expect(seen).toEqual(["a.txt"]);
    // بعد التأكيد، الملف الثاني تغيّر
    writeFileSync(path.join(repo, "created.txt"), "edited after dialog\n");
    const again = await s.undoShell(card.id, seen);
    expect(again?.changed.sort()).toEqual(["a.txt", "created.txt"]);
    expect(readFileSync(path.join(repo, "created.txt"), "utf8")).toBe("edited after dialog\n");
  });

  it("ما تغيّر شي بعد الأمر: بدون تحذير، والتراجع يمشي مباشرة", async () => {
    const { s, card } = await ranCommand();
    expect((await s.undoPreview(card.id)).changed).toEqual([]);
    expect(await s.undoShell(card.id)).toBeNull();
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nworld\n");
  });

  it("عبر الخادم: undo-shell بدون acknowledged يرد بالتأكيد، ومعه يتراجع", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    void adapters[0].host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "x" }, callId: "c1", signal: new AbortController().signal });
    await waitFor(() => c.of("tool-request").length === 1, "طلب الأمر");
    c.send({ type: "approve", sessionId: s.id, id: c.of("tool-request")[0].request.id });
    await waitFor(() => c.of("approval-resolved").length === 1, "الموافقة");
    writeFileSync(path.join(s.cwd, "a.txt"), "hello\nby shell\n");
    adapters[0].host.onToolDone("c1");
    await waitFor(() => c.of("shell-changes").length === 1, "البطاقة");
    const card = c.of("shell-changes")[0];
    writeFileSync(path.join(s.cwd, "a.txt"), "hello\nuser edit\n");

    const confirm = await c.ask({ type: "undo-shell", sessionId: s.id, id: card.id }, "shell-undo-confirm");
    expect(confirm).toMatchObject({ id: card.id, files: ["a.txt"], changed: ["a.txt"] });
    expect(readFileSync(path.join(s.cwd, "a.txt"), "utf8")).toBe("hello\nuser edit\n");

    const undone = await c.ask({ type: "undo-shell", sessionId: s.id, id: card.id, acknowledged: confirm.changed }, "shell-undone");
    expect(undone.ok).toBe(true);
    expect(readFileSync(path.join(s.cwd, "a.txt"), "utf8")).toBe("hello\nworld\n");
  });
});
