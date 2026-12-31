import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, toEnglish, type ClientCommand, type ServerEvent } from "@seework/shared";
import { outputText } from "../src/engines/outputText.js";
import { detectInstall, detectRebuild } from "../src/install.js";
import { nodeFiles, requiredNode, satisfiesNode } from "../src/nodeInfo.js";
import { findProblem } from "../src/problems.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let dir: string;
const servers: ServerHandle[] = [];
const children: ChildProcess[] = [];
const savedData = process.env.SEEWORK_DATA_DIR;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-pr-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-pr-dir-"));
});
afterEach(async () => {
  for (const c of children.splice(0)) c.kill();
  for (const s of servers.splice(0)) await s.stop();
  if (savedData === undefined) delete process.env.SEEWORK_DATA_DIR;
  else process.env.SEEWORK_DATA_DIR = savedData;
  for (const d of [dataDir, dir]) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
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
  send({ type: "start-session", cwd: dir, isolation: "direct" });
  await waitFor(() => of("session").length > 0 && adapters.length > 0 && !!adapters[0].host, "بدء الجلسة");
  return { adapter: adapters[0], send, of, session, id: session().id };
}

const NATIVE = `Error: The module 'D:\\p\\node_modules\\better-sqlite3\\build\\Release\\better_sqlite3.node'
was compiled against a different Node.js version using
NODE_MODULE_VERSION 127. This version of Node.js requires
NODE_MODULE_VERSION 137. Please try re-compiling or re-installing
  code: 'ERR_DLOPEN_FAILED'`;

describe("كشف الأخطاء المعروفة من المخرجات", () => {
  it("مكتبة لإصدار Node ثاني، مع الإصدارين لو معروفة", () => {
    expect(findProblem(NATIVE, "D:\\p")).toEqual({ kind: "native", built: "22", running: "24" });
    expect(findProblem("NODE_MODULE_VERSION 999 ... NODE_MODULE_VERSION 137", "D:\\p")).toEqual({ kind: "native", built: undefined, running: "24" });
    expect(findProblem("code: 'ERR_DLOPEN_FAILED'", "D:\\p")).toEqual({ kind: "native" });
  });

  it("ملف مقفول: المسار من رسائل Node وnpm و‎.NET، والنسبي ينحسب من مجلد الجلسة", () => {
    const at = (t: string) => findProblem(t, "D:\\p", "win32");
    expect(at("Error: EBUSY: resource busy or locked, unlink 'D:\\p\\a.node'")).toEqual({ kind: "locked", path: "D:\\p\\a.node" });
    expect(at("npm error EPERM: operation not permitted, rename 'D:\\p\\x' -> 'D:\\p\\y'")).toEqual({ kind: "locked", path: "D:\\p\\x" });
    expect(at("The process cannot access the file 'dist\\app.exe' because it is being used by another process.")).toEqual({ kind: "locked", path: "D:\\p\\dist\\app.exe" });
  });

  it("صلاحيات فتح، ومسار شبكة، ونظام غير ويندوز، ومخرجات عادية: ما فيه بطاقة", () => {
    expect(findProblem("EPERM: operation not permitted, open 'C:\\Windows\\x'", "D:\\p", "win32")).toBeNull();
    expect(findProblem("EBUSY: resource busy or locked, unlink '\\\\evil\\share\\x'", "D:\\p", "win32")).toBeNull();
    expect(findProblem("EBUSY: resource busy or locked, unlink '//evil/share/x'", "D:\\p", "win32")).toBeNull();
    expect(findProblem("EBUSY: resource busy or locked, unlink '/a'", "/p", "linux")).toBeNull();
    expect(findProblem("1 test failed", "D:\\p", "win32")).toBeNull();
  });

  it("نص المخرجات من أشكال ردود المحرّكات", () => {
    expect(outputText("abc")).toBe("abc");
    expect(outputText([{ type: "text", text: "a" }, { type: "content", content: { type: "text", text: "b" } }])).toBe("a\nb");
    expect(outputText({ error: { message: "boom" } })).toBe("boom");
    expect(outputText(undefined)).toBe("");
    expect(outputText("x".repeat(50_000))).toHaveLength(8_000);
  });
});

describe("بطاقة المكتبة", () => {
  it("أمر الوكيل الفاشل يطلعها بأمر إعادة البناء، والتجاهل يخفيها وما ترجع لنفس الخطأ", async () => {
    writeFileSync(path.join(dir, "package-lock.json"), "{}");
    const c = await boot();
    c.adapter.host.onToolDone("1", { exitCode: 0, output: NATIVE });
    c.adapter.host.onToolDone("2", { exitCode: 1, output: NATIVE });
    await waitFor(() => !!c.session().problem, "البطاقة");
    const p = c.session().problem!;
    expect(p).toMatchObject({ kind: "native", built: "22", running: "24", command: "npm rebuild" });
    c.send({ type: "dismiss-problem", sessionId: c.id, id: p.id });
    await waitFor(() => !c.session().problem, "التجاهل");
    c.adapter.host.onToolDone("3", { failed: true, output: NATIVE });
    await new Promise((r) => setTimeout(r, 200));
    expect(c.session().problem).toBeUndefined();
  });

  it("أمر إعادة البناء ثابت حسب مدير الحزم", () => {
    const cmd = (files: string[]) => {
      const d = mkdtempSync(path.join(dir, "p-"));
      for (const f of files) writeFileSync(path.join(d, f), "");
      return detectRebuild(d, detectInstall(d, d)!).command;
    };
    expect(cmd(["package-lock.json"])).toBe("npm rebuild");
    expect(cmd(["pnpm-lock.yaml"])).toBe("pnpm rebuild --ignore-workspace");
    expect(cmd(["pnpm-lock.yaml", "pnpm-workspace.yaml"])).toBe("pnpm -r rebuild");
    expect(cmd(["yarn.lock"])).toBe("yarn install --force");
    expect(cmd(["yarn.lock", ".yarnrc.yml"])).toBe("yarn rebuild");
    expect(cmd(["bun.lock"])).toBe("bun install --force");
  });
});

describe.runIf(process.platform === "win32")("ملف مقفول على ويندوز", () => {
  /** برنامج حقيقي يفتح الملف بدون ما يسمح بحذفه */
  async function hold(file: string) {
    writeFileSync(file, "x");
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$f=[IO.File]::Open($env:F,'Open','Read','Read'); 'ready'; Start-Sleep 60"], { env: { ...process.env, F: file }, windowsHide: true });
    children.push(child);
    await new Promise((r) => child.stdout!.once("data", r));
    return child;
  }

  it("يعرف البرنامج اللي ماسكه، ويوقفه بضغطة لأن SeeWork شغّله، وبعدها ينحذف الملف", async () => {
    const file = path.join(dir, "held.txt");
    const child = await hold(file);
    let message = "";
    try {
      unlinkSync(file);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/EBUSY/);
    const c = await boot();
    c.adapter.host.onToolDone("1", { failed: true, output: message });
    const locked = () => {
      const p = c.session().problem;
      return p?.kind === "locked" ? p : undefined;
    };
    await waitFor(() => !!locked()?.holders, "البرنامج", 25_000);
    expect(locked()).toMatchObject({ path: file, holders: [{ pid: child.pid, ours: true }] });
    // رقم ثاني ما ينوقف
    c.send({ type: "fix-problem", sessionId: c.id, id: locked()!.id, pid: process.pid });
    await waitFor(() => c.of("error").length > 0, "الرفض");
    const exited = new Promise((r) => child.once("exit", r));
    c.send({ type: "fix-problem", sessionId: c.id, id: locked()!.id, pid: child.pid });
    await exited;
    await waitFor(() => !c.session().problem, "اختفاء البطاقة");
    unlinkSync(file);
    expect(existsSync(file)).toBe(false);
  }, 60_000);
});

describe("إصدار Node", () => {
  it.each([
    ["24.15.0", ">=22", true], ["24.15.0", "22", false], ["22.4.1", "v22", true], ["22.4.1", "22.4", true], ["22.4.1", "22.5", false], ["20.9.0", "^20.10.0", false], ["20.11.0", "^20.10.0", true],
    ["21.0.0", "^20.10.0", false], ["20.10.9", "~20.10.1", true], ["20.11.0", "~20.10.1", false], ["18.0.0", "18 || >=20", true], ["19.0.0", "18 || >=20", false], ["22.0.0", ">=18 <23", true],
    ["23.0.0", ">= 18 < 23", false], ["19.5.0", "18 - 20", true], ["20.5.0", "20.x", true], ["20.5.0", "*", true], ["20.5.0", "lts/*", null], ["20.5.0", "lts/* || 20", true], ["20.0.0", ">20", false],
  ] as const)("%s مع %s", (version, range, want) => expect(satisfiesNode(version, range)).toBe(want));

  it("المطلوب من ملفات المشروع بالترتيب، ومن الجذر لو مجلد الجلسة ما فيه", () => {
    const sub = path.join(dir, "app");
    mkdirSync(sub);
    expect(requiredNode(sub, dir)).toBeNull();
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ engines: { node: ">=20" } }));
    expect(requiredNode(sub, dir)).toEqual({ range: ">=20", source: "package.json (engines)" });
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ engines: { node: ">=20" }, volta: { node: "22.1.0" } }));
    expect(requiredNode(sub, dir)).toEqual({ range: "22.1.0", source: "package.json (volta)" });
    writeFileSync(path.join(sub, ".nvmrc"), "# comment\nv18\n");
    expect(requiredNode(sub, dir)).toEqual({ range: "v18", source: ".nvmrc" });
  });

  it("نسخ node في PATH بالترتيب وبدون تكرار، والمسار النسبي ما ينقرأ", () => {
    const name = process.platform === "win32" ? "node.exe" : "node";
    const [a, b] = ["a", "b"].map((n) => path.join(dir, n));
    for (const d of [a, b]) {
      mkdirSync(d);
      writeFileSync(path.join(d, name), "");
    }
    expect(nodeFiles({ PATH: [b, ".", a, b, path.join(dir, "none")].join(path.delimiter) })).toEqual([path.join(b, name), path.join(a, name)]);
  });

  it("إصدار ما يناسب المشروع: سطر واحد في المحادثة وسطر للوكيل", async () => {
    writeFileSync(path.join(dir, ".nvmrc"), "1\n");
    const c = await boot();
    await waitFor(() => c.of("notice").some((e) => /يطلب المشروع Node 1 \(من \.nvmrc\)/.test(e.text)), "التنبيه");
    expect(toEnglish(c.of("notice").at(-1)!.text)).toMatch(/^This project asks for Node 1 \(from \.nvmrc\)/);
    expect(c.adapter.options.memory!()).toMatch(/# Node version/);
  });
});
