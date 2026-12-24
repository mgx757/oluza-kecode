import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type PackagesChoice, type ServerEvent } from "@kecode/shared";
import { changesPackages, readPackagesChoice } from "../src/packages.js";
import { memoryScope } from "../src/projectMemory.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

// حزم نسخة الجلسة: الربط من المشروع الأصلي ما يلمسه أبداً، لا بحذف النسخة ولا بأمر تثبيت من الوكيل
let dataDir: string;
let repo: string;
let bin: string;
const servers: ServerHandle[] = [];
const savedPath = process.env.PATH;
const savedData = process.env.KECODE_DATA_DIR;

function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

const manifest = { name: "t", version: "1.0.0", dependencies: { pkg: "1.0.0" } };
const original = () => path.join(repo, "node_modules", "pkg", "index.js");

/** npm وهمي: يمسح محتوى node_modules ثم يكتب حزمة جديدة، مثل npm ci */
function fakeNpm(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kecode-pk-bin-"));
  writeFileSync(
    path.join(dir, "npm-fake.mjs"),
    `import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
if (process.env.FAKE_NPM_WAIT) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_NPM_WAIT)));
mkdirSync("node_modules", { recursive: true });
for (const n of readdirSync("node_modules")) rmSync("node_modules/" + n, { recursive: true, force: true });
mkdirSync("node_modules/pkg", { recursive: true });
writeFileSync("node_modules/pkg/index.js", "installed");
`,
  );
  if (process.platform === "win32") writeFileSync(path.join(dir, "npm.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0npm-fake.mjs" %*\r\n`);
  else {
    writeFileSync(path.join(dir, "npm"), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/npm-fake.mjs" "$@"\n`);
    chmodSync(path.join(dir, "npm"), 0o755);
  }
  process.env.PATH = dir + path.delimiter + (savedPath ?? "");
  return dir;
}

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-pk-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "kecode-pk-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "Kecode Test"], ["user.email", "test@kecode.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, ".gitignore"), "node_modules\n");
  writeFileSync(path.join(repo, "package.json"), JSON.stringify(manifest));
  writeFileSync(path.join(repo, "package-lock.json"), '{"lockfileVersion":3}\n');
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
  mkdirSync(path.dirname(original()), { recursive: true });
  writeFileSync(original(), "original");
  bin = fakeNpm();
});

afterEach(async () => {
  process.env.PATH = savedPath;
  delete process.env.FAKE_NPM_WAIT;
  for (const s of servers.splice(0)) await s.stop();
  if (savedData === undefined) delete process.env.KECODE_DATA_DIR;
  else process.env.KECODE_DATA_DIR = savedData;
  for (const d of [dataDir, repo, bin]) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

async function waitFor(cond: () => boolean, what: string, ms = 8000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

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
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const session = () => of("session").at(-1)!.session;
  const start = async (extra: Partial<Extract<ClientCommand, { type: "start-session" }>> = {}) => {
    const n = of("session").length;
    send({ type: "start-session", cwd: repo, ...extra });
    await waitFor(() => of("session").length > n || of("error").length > 0, "بدء الجلسة");
    if (of("error").length) throw new Error(of("error").at(-1)!.message);
    return session();
  };
  const remember = async (packages: PackagesChoice) => {
    send({ type: "set-project-config", path: repo, packages });
    await waitFor(() => of("folder-info").at(-1)?.info.packages === packages, "حفظ الاختيار");
  };
  return { adapters, send, of, session, start, remember };
}

const link = (cwd: string) => path.join(cwd, "node_modules");
const isLink = (cwd: string) => {
  try {
    return lstatSync(link(cwd)).isSymbolicLink();
  } catch {
    return false;
  }
};

async function linked() {
  const c = await boot();
  const s = await c.start();
  expect(s.install).toMatchObject({ manager: "npm", missing: true, linkable: true });
  c.send({ type: "link-packages", sessionId: s.id });
  await waitFor(() => c.session().install?.linked === true, "الربط");
  expect(isLink(s.cwd)).toBe(true);
  expect(readFileSync(path.join(link(s.cwd), "pkg", "index.js"), "utf8")).toBe("original");
  return { ...c, s };
}

describe("ربط حزم النسخة من المشروع الأصلي", () => {
  it("الربط ما يظهر في git، وحذف الجلسة يشيل الرابط بس وحزم المشروع الأصلي تبقى", async () => {
    const { send, of, s } = await linked();
    expect(sh(s.cwd, "status", "--porcelain")).toBe("");
    send({ type: "delete-session", sessionId: s.id });
    await waitFor(() => of("session-deleted").length > 0, "حذف الجلسة");
    expect(existsSync(s.workspace.worktreePath!)).toBe(false);
    expect(readFileSync(original(), "utf8")).toBe("original");
  });

  it("«حفظ ودمج» يحذف النسخة والحزم الأصلية تبقى، والرابط ما يدخل في الـ commit", async () => {
    const { send, of, s } = await linked();
    writeFileSync(path.join(s.cwd, "new.txt"), "x");
    send({ type: "merge-workspace", sessionId: s.id, message: "add file" });
    await waitFor(() => of("workspace-result").length > 0, "الدمج", 20_000);
    expect(of("workspace-result").at(-1)).toMatchObject({ ok: true });
    await waitFor(() => !existsSync(s.workspace.worktreePath!), "حذف النسخة", 15_000);
    expect(readFileSync(original(), "utf8")).toBe("original");
    expect(sh(repo, "show", "--stat", "--format=", "HEAD~0", "--name-only", "-m", "--first-parent")).toBe("new.txt");
  }, 40_000);

  it("أمر تثبيت من الوكيل: الربط ينفك قبله، وأمر عادي يخليه", async () => {
    const { adapters, send, session, of, s } = await linked();
    send({ type: "set-approval-mode", sessionId: s.id, mode: "full" });
    await waitFor(() => session().approvalMode === "full", "الوصول الكامل");
    const run = (command: string) => adapters[0].host.requestApproval({ kind: "tool", tool: "Bash", input: { command }, signal: new AbortController().signal });
    expect((await run("npm test")).approved).toBe(true);
    expect(isLink(s.cwd)).toBe(true);
    expect((await run("npm ci")).approved).toBe(true);
    expect(existsSync(link(s.cwd))).toBe(false);
    expect(readFileSync(original(), "utf8")).toBe("original");
    await waitFor(() => of("notice").some((e) => /فكّيت ربط الحزم/.test(e.text)), "التنبيه");
    expect(session().install).toMatchObject({ missing: true, linkable: true });
  });

  it("«ثبّت في النسخة» وهي مربوطة: يفك الربط أولاً ويثبّت في النسخة بس", async () => {
    const { send, of, s } = await linked();
    send({ type: "install-packages", sessionId: s.id });
    await waitFor(() => of("install-result").length > 0, "التثبيت");
    expect(of("install-result")[0]).toMatchObject({ ok: true });
    expect(isLink(s.cwd)).toBe(false);
    expect(readFileSync(path.join(link(s.cwd), "pkg", "index.js"), "utf8")).toBe("installed");
    expect(readFileSync(original(), "utf8")).toBe("original");
  });

  it("الوكيل يعرف من تعليماته إن الحزم ناقصة أو مربوطة", async () => {
    const { adapters, s, send, session } = await linked();
    expect(adapters[0].options.memory!()).toMatch(/link to the user's original project/);
    unlinkSync(link(s.cwd));
    expect(adapters[0].options.memory!()).toMatch(/not installed \(no node_modules\)/);
    send({ type: "dismiss-packages", sessionId: s.id });
    await waitFor(() => session().workspace.packagesDismissed === true, "التجاهل");
  });
});

describe("متى ينعرض الربط", () => {
  const commit = () => {
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "change");
  };

  it("ملف lock تغيّر في المشروع الأصلي بعد آخر commit: تثبيت بس، وطلب الربط ينرفض", async () => {
    writeFileSync(path.join(repo, "package-lock.json"), '{"lockfileVersion":3,"changed":true}\n');
    const c = await boot();
    const s = await c.start();
    expect(s.install).toMatchObject({ missing: true });
    expect(s.install!.linkable).toBeUndefined();
    c.send({ type: "link-packages", sessionId: s.id });
    await waitFor(() => c.of("error").length > 0, "الرفض");
    expect(existsSync(link(s.cwd))).toBe(false);
  });

  it("workspaces أو حزمة محلية أو pnpm: ما ينعرض الربط", async () => {
    const c = await boot();
    for (const change of [{ workspaces: ["packages/*"] }, { dependencies: { a: "file:../a" } }]) {
      writeFileSync(path.join(repo, "package.json"), JSON.stringify({ ...manifest, ...change }));
      commit();
      const s = await c.start();
      expect(s.install).toMatchObject({ missing: true });
      expect(s.install!.linkable).toBeUndefined();
    }
    writeFileSync(path.join(repo, "package.json"), JSON.stringify(manifest));
    writeFileSync(path.join(repo, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
    commit();
    const s = await c.start();
    expect(s.install).toMatchObject({ manager: "pnpm", missing: true });
    expect(s.install!.linkable).toBeUndefined();
  });

  it("node_modules مو متجاهل في git: ينفك الربط ويرجع السبب، والأصل ما ينمس", async () => {
    writeFileSync(path.join(repo, ".gitignore"), "dist\n");
    sh(repo, "add", ".gitignore");
    sh(repo, "commit", "-q", "-m", "ignore");
    const c = await boot();
    const s = await c.start();
    c.send({ type: "link-packages", sessionId: s.id });
    await waitFor(() => c.of("error").length > 0, "الرفض");
    expect(c.of("error").at(-1)!.message).toMatch(/gitignore/);
    expect(existsSync(link(s.cwd))).toBe(false);
    expect(readFileSync(original(), "utf8")).toBe("original");
  });

  it("مشروع بدون حزم: ما تطلع البطاقة، وكاش أداة لحاله ما ينحسب حزم", async () => {
    writeFileSync(path.join(repo, "package.json"), '{"name":"t"}');
    commit();
    const c = await boot();
    const s = await c.start();
    expect(s.install?.missing).toBeUndefined();
    writeFileSync(path.join(repo, "package.json"), JSON.stringify(manifest));
    commit();
    const s2 = await c.start();
    mkdirSync(path.join(link(s2.cwd), ".vite"), { recursive: true });
    c.send({ type: "dismiss-packages", sessionId: s2.id });
    await waitFor(() => c.session().workspace.packagesDismissed === true, "التجاهل");
    // المجلد موجود فما نربط فوقه، بس الحزم لسه ناقصة
    expect(c.session().install).toMatchObject({ missing: true });
    expect(c.session().install!.linkable).toBeUndefined();
  });
});

describe("الاختيار المحفوظ للمشروع", () => {
  it("«اربط»: الجلسة الجديدة تبدأ مربوطة قبل أول رسالة", async () => {
    const c = await boot();
    await c.remember("link");
    expect(readPackagesChoice(memoryScope(repo))).toBe("link");
    const s = await c.start({ prompt: { text: "run the tests" } });
    await waitFor(() => c.adapters[0].sent.length > 0, "أول رسالة");
    expect(isLink(s.cwd)).toBe(true);
  });

  it("«ثبّت»: أول رسالة تنتظر التثبيت وتنرسل بعده لحالها", async () => {
    process.env.FAKE_NPM_WAIT = "700";
    const c = await boot();
    await c.remember("install");
    const s = await c.start({ prompt: { text: "run the tests" } });
    await waitFor(() => c.session().queue?.length === 1, "الرسالة في الانتظار");
    expect(c.adapters[0].sent).toEqual([]);
    expect(c.session().install?.running).toBe(true);
    await waitFor(() => c.adapters[0].sent.length === 1, "الإرسال بعد التثبيت");
    expect(c.of("install-result")[0]).toMatchObject({ ok: true });
    expect(existsSync(path.join(link(s.cwd), "pkg", "index.js"))).toBe(true);
    expect(c.session().queue ?? []).toEqual([]);
  });

  it("«لا تسألني»: البطاقة ما تطلع ولا ينشغّل شي", async () => {
    const c = await boot();
    await c.remember("never");
    await c.start();
    await waitFor(() => c.session().workspace.packagesDismissed === true, "التجاهل");
    expect(c.session().install?.running).toBeUndefined();
    expect(c.of("install-result")).toEqual([]);
  });
});

describe("أوامر تغيّر الحزم", () => {
  it.each([
    "npm ci", "npm install", "npm i react", "npm --prefix app install", "cd x && npm uninstall a", "pnpm add -D b", "yarn", "yarn && yarn test", "yarn add a", "bun install", "npm audit fix",
    "rm -rf node_modules", "rm -rf ./node_modules/pkg", "Remove-Item -Recurse -Force node_modules", "Get-ChildItem node_modules | Remove-Item -Recurse", "npx rimraf node_modules", 'cmd /c "npm.cmd ci"',
  ])("يغيّرها: %s", (command) => expect(changesPackages(command)).toBe(true));

  it.each([
    "npm test", "npm run build", "npm run install-hooks", "npm ls react", "yarn test", "yarn --version", "npx vitest run", "ls node_modules", "find . -path ./node_modules -prune -o -name '*.ts'",
    "rm a.txt && ls node_modules", "rm -rf node_modules/.vite", "node install.js", "git add .",
  ])("ما يغيّرها: %s", (command) => expect(changesPackages(command)).toBe(false));

  it("نص طويل ما يعلّق الفحص", () => {
    const t = Date.now();
    changesPackages(`npm ${"--a b ".repeat(20_000)}`);
    changesPackages(`yarn ${"-a ".repeat(20_000)}x`);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
