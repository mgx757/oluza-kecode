import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { orderTeam, remoteAllowed, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent, type SessionInfo } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { deleteLink, linkedBoard, linkedTool, linkedToolSpec, linksBrief, linksOf, saveLink } from "../src/projectLinks.js";
import { memoryScope } from "../src/projectMemory.js";
import { startServer, type ServerHandle } from "../src/server.js";
import type { Session } from "../src/session.js";
import { deleteTask, readTasks } from "../src/tasks.js";
import { cleanSteps, supervisorPrompt } from "../src/team.js";
import { FakeAdapter } from "./fake-adapter.js";

let base: string;
let web: string;
let api: string;
const put = (dir: string, rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
function repo(name: string, files: Record<string, string>) {
  const dir = path.join(base, name);
  for (const [f, t] of Object.entries(files)) put(dir, f, t);
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["core.autocrlf", "false"]] as const) git(dir, "config", k, v);
  git(dir, "add", "-f", ".");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), "seework-links-"));
  process.env.SEEWORK_DATA_DIR = path.join(base, "data");
  web = repo("web", { "src/app.ts": "fetch('/api/users');\n" });
  api = repo("api", { "src/users.ts": "export const route = '/api/users';\n// two\n", ".env": "TOKEN=secret-value\n", "package.json": '{"name":"api","scripts":{"test":"vitest"}}' });
});
afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

describe("ربط المشاريع", () => {
  it("من الجهتين، ومن مشاريع المستخدم بس، وبدون تكرار", () => {
    expect(() => saveLink(web, { dir: api }, [web])).toThrow(/من مشاريعك/);
    expect(() => saveLink(web, { dir: web }, [web, api])).toThrow(/بنفسه/);
    saveLink(web, { dir: api, note: " the  server " }, [web, api]);
    expect(linksOf(web)).toMatchObject([{ name: "api", note: "the server" }]);
    expect(linksOf(api)).toMatchObject([{ name: "web", note: "the server" }]);
    expect(() => saveLink(api, { dir: web }, [web, api])).toThrow(/من قبل/);
    const { id } = linksOf(api)[0]!;
    saveLink(api, { id, note: "" }, []);
    expect(linksOf(web)[0]).not.toHaveProperty("note");
    expect(linkedBoard(web, "api")).toMatchObject({ scope: memoryScope(api) });
    expect(linkedBoard(web, "nope")).toBeNull();
    deleteLink(web, id);
    expect(linksOf(api)).toEqual([]);
    for (const type of ["save-link", "delete-link"]) expect(remoteAllowed({ type, sessionId: "s", id: "x" })).toBe(false);
  });

  it("اسمان متشابهان يتميّزان، ومجلد انحذف يبان", () => {
    const other = repo("group/api", { "a.txt": "1" });
    saveLink(web, { dir: api }, [api]);
    saveLink(web, { dir: other }, [other]);
    expect(linksOf(web).map((l) => l.name)).toEqual(["api", "api (2)"]);
    rmSync(other, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    expect(linksOf(web)[1]).toMatchObject({ missing: true });
    expect(linkedBoard(web, "api (2)")).toBeNull();
  });
});

describe("أداة قراءة المشروع المربوط", () => {
  const chat = () => ({ memory: { scope: memoryScope(web), dir: web } }) as unknown as Session;
  const call = (args: Record<string, unknown>) => linkedTool(chat(), { project: "api", ...args });

  it("ما تنعرض بدون ربط، ومعه اسم المشروع ووصفه", async () => {
    expect(linkedToolSpec(chat())).toBeNull();
    expect((await call({ action: "map" })).isError).toBe(true);
    saveLink(web, { dir: api, note: "our backend" }, [api]);
    expect(linkedToolSpec(chat())!.description).toContain("api: our backend");
  });

  it("خريطة وبحث وقراءة، داخل المشروع بس وبدون الملفات الحساسة", async () => {
    saveLink(web, { dir: api }, [api]);
    const map = await call({ action: "map" });
    expect(map.text).toContain("users.ts");
    expect(map.text).not.toContain(".env");
    expect((await call({ action: "search", query: "/api/users" })).text).toContain("src/users.ts:1:");
    expect((await call({ action: "search", query: "secret-value" })).text).toContain("isn't in api");
    expect((await call({ action: "search", query: "--help" })).isError).toBe(false);
    // اسم المجلد العربي ما يخفي ملفاً حساساً عن الفلتر
    mkdirSync(path.join(api, "إعدادات"), { recursive: true });
    writeFileSync(path.join(api, "إعدادات", ".env"), "DB=hidden-value\n");
    writeFileSync(path.join(api, "إعدادات", "note.ts"), "// shown-value\n");
    expect((await call({ action: "search", query: "hidden-value" })).text).toContain("isn't in api");
    expect((await call({ action: "search", query: "shown-value" })).text).toContain("إعدادات/note.ts:1:// shown-value");
    expect((await call({ action: "read", path: "src/users.ts", from_line: 2 })).text).toContain("2\t// two");
    for (const bad of [".env", "../web/src/app.ts", path.join(web, "src/app.ts"), ".git/config", "src/none.ts", ""]) expect((await call({ action: "read", path: bad })).isError, bad).toBe(true);
    expect((await call({ project: "web", action: "map" })).isError).toBe(true);
  });
});

describe("فريق على مشروعين", () => {
  it("المشرف يشوف المربوط، والخطوة في مشروع غير مربوط تنرفض، ونفس الاسم في مستودعين ما يتعارض", async () => {
    saveLink(web, { dir: api, note: "backend" }, [api]);
    const linked = await linksBrief(web);
    const p = supervisorPrompt("Add users page", "en", linked);
    expect(p).toContain('<linked_project name="api">');
    expect(p).toContain("exact contract");
    expect(p).not.toContain("secret-value");
    expect(supervisorPrompt("x", "en")).not.toContain("linked_project");
    const raw = [{ title: "A", project: "api", files: ["src/a.ts"] }, { title: "B", files: ["src/a.ts"] }];
    expect(cleanSteps(raw, 1, undefined, ["api"]).map((s) => [s.project, s.after])).toEqual([["api", []], [undefined, []]]);
    expect(() => cleanSteps(raw, 1)).toThrow(/ليس مشروعاً مربوطاً/);
    expect(orderTeam([{ title: "A", role: "build", project: "api", files: [], after: [] }, { title: "B", role: "build", project: "api", files: [], after: [] }])[1]!.after).toEqual([0]);
  });

  it("كل خطوة في مستودعها، والتابعة في المشروع الثاني تبدأ بعد دمج الأولى", async () => {
    const log = path.join(base, "log");
    setLogger(new Logger({ dir: log, level: "debug", console: false }));
    const adapters: FakeAdapter[] = [];
    const got: ServerEvent[] = [];
    const h: ServerHandle = await startServer({
      port: 0, host: "127.0.0.1", checkEngines: async () => [{ engine: "codex", state: "ready" }],
      createAdapter: () => {
        const a = new FakeAdapter();
        adapters.push(a);
        return a;
      },
    });
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
    const sessions = () => [...new Map(got.flatMap((e) => (e.type === "session" ? [[e.session.id, e.session] as [string, SessionInfo]] : []))).values()];
    const waitFor = async (cond: () => boolean) => {
      const end = Date.now() + 20_000;
      while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
      expect(cond()).toBe(true);
    };
    try {
      ws.on("message", (m) => got.push(JSON.parse(m.toString())));
      await new Promise((r) => ws.once("open", r));
      for (const cwd of [web, api]) send({ type: "start-session", cwd, engine: "codex", isolation: "direct" });
      await waitFor(() => sessions().length === 2);
      const root = sessions().find((s) => s.cwd === web)!.id;
      send({ type: "save-link", sessionId: root, dir: api, note: "backend" });
      // الجهتان تتحدّثان
      await waitFor(() => new Set(got.flatMap((e) => (e.type === "links" && e.links.length ? [e.scope] : []))).size === 2);
      send({ type: "team-plan", sessionId: root, goal: "Users", engine: "codex", lang: "en" });
      await waitFor(() => adapters[2]?.sent.length === 1);
      adapters[2]!.host.onText('{"steps":[{"title":"Endpoint","project":"api","files":["src/users.ts"]},{"title":"Page","files":["src/app.ts"],"after":[1]}]}');
      adapters[2]!.host.onTurnDone({ isError: false });
      await waitFor(() => got.some((e) => e.type === "team-plan" && !!e.plan));
      send({ type: "team-start", sessionId: root, goal: "Users", lang: "en", steps: [
        { title: "Endpoint", role: "build", project: "api", files: ["src/users.ts"], after: [], engine: "codex" },
        { title: "Page", role: "ui", files: ["src/app.ts"], after: [0], engine: "codex" },
      ] });
      await waitFor(() => adapters.length === 4 && adapters[3]!.sent.length === 1);
      const [endpoint] = readTasks(memoryScope(api));
      const [page] = readTasks(memoryScope(web));
      expect([endpoint!.title, page!.title, page!.after!.task]).toEqual(["Endpoint", "Page", endpoint!.id]);
      expect(sessions().at(-1)!.workspace.originalDir!.toLowerCase()).toBe(api.toLowerCase());
      expect(adapters[3]!.sent[0]).toContain("2. [ui] Page");
      const other = sessions().find((s) => s.cwd === api)!.id;
      send({ type: "update-task", sessionId: other, id: endpoint!.id, done: true });
      await waitFor(() => adapters.length === 5 && adapters[4]!.sent.length === 1);
      expect(sessions().at(-1)!.workspace.originalDir!.toLowerCase()).toBe(web.toLowerCase());
      expect(got.filter((e) => e.type === "error")).toEqual([]);
      expect(readFileSync(path.join(base, "data", "links.json"), "utf8")).toContain("backend");
    } finally {
      ws.terminate();
      await h.stop();
      await new Promise((r) => setTimeout(r, 100));
      setLogger(null);
    }
  }, 60_000);

  it("حذف خطوة ينتظرها مشروع ثانٍ يفك انتظاره", async () => {
    const { addTeam } = await import("../src/tasks.js");
    const boards = [{ scope: memoryScope(api), dir: api }, { scope: memoryScope(web), dir: web }];
    const { added } = addTeam(boards, "G", [{ title: "A", role: "build", files: ["a"], after: [], engine: "codex" }, { title: "B", role: "build", files: ["b"], after: [0], engine: "codex" }], "en");
    expect(readTasks(boards[1]!.scope)[0]!.after!.task).toBe(added[0]!.id);
    deleteTask(boards[0]!.scope, api, added[0]!.id);
    expect(readTasks(boards[1]!.scope)[0]!.after).toBeUndefined();
  });
});
