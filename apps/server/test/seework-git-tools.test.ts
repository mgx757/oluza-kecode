import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { definitionPattern, insidePath } from "../src/seeworkGitTools.js";
import { callSeeWorkTool, seeworkToolsFor } from "../src/seeworkTools.js";
import { Logger, setLogger } from "../src/log.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const sessions: Session[] = [];

const sh = (args: string[]) => execFileSync("git", args, { cwd: projectDir, stdio: "pipe", timeout: 30_000 });
const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(projectDir, rel)), { recursive: true });
  writeFileSync(path.join(projectDir, rel), text);
};

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-gt-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-gt-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-gt-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  sh(["init", "-q", "-b", "main"]);
  sh(["config", "user.email", "t@example.com"]);
  sh(["config", "user.name", "t"]);
  sh(["config", "core.autocrlf", "false"]);
  write("src/server.ts", "export async function startServer(port: number) {\n  return listen(port);\n}\n");
  write("src/util.ts", "export const clip = (s: string) => s.slice(0, 10);\nclass Store {\n  load(id: string) {\n    return id;\n  }\n}\n");
  write("src/app.ts", "import { startServer } from './server';\nawait startServer(3000);\n// startServer is the entry\n");
  write("README.md", "# demo\n");
  write(".gitignore", "dist/\n");
  write("dist/bundle.js", "function startServer() {}\n");
  sh(["add", "-A"]);
  sh(["commit", "-q", "-m", "init"]);
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

function setup(approvalMode: "partial" | "full" = "full", git = true) {
  const store = new SessionStore(path.join(dataDir, "sessions"));
  const events: ServerEvent[] = [];
  const s = new Session(projectDir, (e) => events.push(e), "claude-code", new FakeAdapter(), { store, approvalMode, workspace: { mode: "direct", originalDir: projectDir, git } });
  sessions.push(s);
  const call = (name: string, args: unknown = {}) => callSeeWorkTool(s, name, args, new AbortController().signal);
  const ofType = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  return { s, call, ofType };
}

const waitFor = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};

describe("أدوات git للوكيل", () => {
  it("تنعرض بس لو المجلد مستودع git", () => {
    const names = (git: boolean) => seeworkToolsFor(setup("full", git).s)!.tools.map((t) => t.name);
    expect(names(true)).toEqual(expect.arrayContaining(["checkpoint", "diff_since", "restore_checkpoint", "repo_map", "find_symbol"]));
    expect(names(false)).not.toContain("checkpoint");
  });

  it("checkpoint ثم diff_since: الملفات المتغيّرة والـ diff، والفلترة بالمسار، وبدون لمس index المستخدم", async () => {
    const { call, ofType } = setup();
    const indexBefore = readFileSync(path.join(projectDir, ".git", "index"));
    expect((await call("checkpoint", { label: "before the rewrite" })).text).toBe('Saved checkpoint c1 ("before the rewrite").');
    expect(ofType("agent-checkpoint")).toEqual([expect.objectContaining({ id: "c1", action: "saved", label: "before the rewrite" })]);
    expect((await call("diff_since", { id: "c1" })).text).toBe('Nothing changed since c1 ("before the rewrite").');
    write("src/server.ts", "export async function startServer(port: number) {\n  return listen(port + 1);\n}\n");
    write("src/new.ts", "export const fresh = 1;\n");
    rmSync(path.join(projectDir, "README.md"));
    const d = (await call("diff_since", { id: "c1" })).text;
    expect(d).toContain('3 file(s) changed since c1 ("before the rewrite"):');
    expect(d).toMatch(/D README\.md\nM src\/server\.ts|M src\/server\.ts/);
    expect(d).toContain("A src/new.ts");
    expect(d).toContain("+  return listen(port + 1);");
    const one = (await call("diff_since", { id: "c1", path: "src/new.ts", stat_only: true })).text;
    expect(one).toBe('1 file(s) changed since c1 ("before the rewrite"):\nA src/new.ts');
    expect((await call("diff_since", { id: "c9" })).isError).toBe(true);
    expect((await call("diff_since", { id: "c1", path: "../x" })).isError).toBe(true);
    expect(readFileSync(path.join(projectDir, ".git", "index")).equals(indexBefore)).toBe(true);
  });

  it("restore_checkpoint: بطاقة موافقة، والرفض ما يغيّر شي، والموافقة ترجّع الملفات", async () => {
    const { s, call, ofType } = setup("partial");
    await call("checkpoint");
    write("src/util.ts", "broken\n");
    write("src/extra.ts", "x\n");
    const pending = call("restore_checkpoint", { id: "c1" });
    await waitFor(() => ofType("tool-request").length === 1);
    const card = ofType("tool-request")[0]!;
    expect(card.request).toMatchObject({ tool: "RestoreCheckpoint", input: { checkpoint: "c1", files: ["remove src/extra.ts", "restore src/util.ts"] } });
    s.reject(card.request.id);
    expect((await pending).isError).toBe(true);
    expect(readFileSync(path.join(projectDir, "src/util.ts"), "utf8")).toBe("broken\n");
    const again = call("restore_checkpoint", { id: "c1" });
    await waitFor(() => ofType("tool-request").length === 2);
    await s.approve(ofType("tool-request")[1]!.request.id);
    expect(await again).toEqual({ isError: false, text: "Restored 2 file(s) to c1." });
    expect(readFileSync(path.join(projectDir, "src/util.ts"), "utf8")).toContain("class Store");
    expect(existsSync(path.join(projectDir, "src/extra.ts"))).toBe(false);
    expect(ofType("agent-checkpoint").at(-1)).toMatchObject({ id: "c1", action: "restored", files: 2 });
  }, 30_000);

  it("repo_map: المجلدات بعدد ملفاتها، بدون الملفات المتجاهلة", async () => {
    const { call } = setup();
    const map = (await call("repo_map")).text;
    expect(map).toBe("Likely entry points:\n- src/app.ts\n- src/server.ts\n\n. (5 files)\nsrc/ (3)\n  app.ts\n  server.ts\n  util.ts\n.gitignore\nREADME.md");
    expect((await call("repo_map", { path: "src", depth: 1 })).text).toBe("src (3 files)\napp.ts\nserver.ts\nutil.ts");
    expect((await call("repo_map", { path: "C:/Windows" })).isError).toBe(true);
  });

  it("find_symbol: التعريف بمكانه، والاستخدامات بدون التعريف والتعليقات تنحسب، وبدون dist المتجاهل", async () => {
    const { call } = setup();
    const r = (await call("find_symbol", { name: "startServer", references: true })).text;
    expect(r).toContain("Definitions of startServer (1):\nsrc/server.ts:1: export async function startServer(port: number) {");
    expect(r).toContain("Uses of startServer (3 in 1 file(s)):");
    expect(r).toContain("src/app.ts:2: await startServer(3000);");
    expect(r).not.toContain("dist/");
    expect((await call("find_symbol", { name: "clip" })).text).toContain("src/util.ts:1: export const clip = (s: string) =>");
    expect((await call("find_symbol", { name: "Store" })).text).toContain("src/util.ts:2: class Store {");
    expect((await call("find_symbol", { name: "load" })).text).toContain("src/util.ts:3: load(id: string) {");
    expect((await call("find_symbol", { name: "nothingHere" })).text).toBe("No definition of nothingHere found.");
    expect((await call("find_symbol", { name: "a b" })).isError).toBe(true);
  });

  it("insidePath وdefinitionPattern", () => {
    expect(insidePath(undefined)).toBe("");
    expect(insidePath("./src/")).toBe("src");
    expect(insidePath("src\\a.ts")).toBe("src/a.ts");
    for (const bad of ["../x", "/etc", "C:/x", "a/../../b", ".git/config", "src/*.ts", ":(top)x"]) expect(insidePath(bad)).toBeNull();
    const re = new RegExp(definitionPattern("go").replace(/\[\[:space:\]\]/g, "\\s"));
    expect(re.test("func (s *Server) go(x int) {")).toBe(true);
    expect(re.test("def go(self):")).toBe(true);
    expect(re.test("let going = 1")).toBe(false);
  });
});
