import { mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type CommandAction, type ServerEvent } from "@seework/shared";
import { readActivity } from "../src/activity.js";
import { ClaudeAuth, type SecretStore } from "../src/claudeAuth.js";
import { BUILTIN_TOOLS, CommandRun, buildTools, guardTools, sdkOptions, type ModelInput, type ModelRunner } from "../src/commandBar.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeDirs } from "./tmp-helper.js";

let dataDir: string;
let root: string;
const servers: ServerHandle[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-cmdbar-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  root = mkdtempSync(path.join(os.tmpdir(), "seework-cmdbar-root-"));
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  await removeDirs([dataDir, root]);
});

async function waitFor(cond: () => boolean, what: string, ms = 8000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

const memStore = (): SecretStore => {
  let v: string | null = null;
  return { get: () => v, set: (x) => void (v = x), delete: () => void (v = null) };
};

/** مشغّل وهمي: يستدعي أدوات بالترتيب ويرجّع نصاً، ويسجّل ما وصله */
function scripted(calls: [string, Record<string, unknown>][], reply = "تمام"): ModelRunner & { seen: ModelInput[]; results: string[] } {
  const seen: ModelInput[] = [];
  const results: string[] = [];
  const fn = (async (input: ModelInput) => {
    seen.push(input);
    for (const [name, args] of calls) {
      const t = input.tools.find((x) => x.name === name);
      if (!t) throw new Error(`no tool ${name}`);
      results.push(await t.handler(args));
    }
    return reply;
  }) as ModelRunner & { seen: ModelInput[]; results: string[] };
  fn.seen = seen;
  fn.results = results;
  return fn;
}

async function boot(opts: { runModel: ModelRunner; timeoutMs?: number; claudeAuth?: ClaudeAuth }) {
  const h = await startServer({
    port: 0,
    host: "127.0.0.1",
    checkEngines: async () => [],
    createAdapter: () => new FakeAdapter(),
    claudeAuth: opts.claudeAuth ?? new ClaudeAuth({ store: memStore(), file: path.join(dataDir, "auth.json") }),
    commandBar: { runModel: opts.runModel, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) },
  });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const send = (c: ClientCommand) => ws.send(JSON.stringify(c));
  const ask = async <T extends ServerEvent["type"]>(cmd: ClientCommand, t: T, ok: (e: Extract<ServerEvent, { type: T }>) => boolean = () => true) => {
    const n = of(t).length;
    send(cmd);
    await waitFor(() => of(t).slice(n).some(ok), t);
    return of(t).slice(n).filter(ok).at(-1)!;
  };
  const command = (text: string, reqId = "r1") => ask({ type: "command-bar-ask", reqId, text, page: "tasks" }, "command-bar", (e) => e.reqId === reqId && e.state !== "running");
  const addProject = async (name: string) => {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    await ask({ type: "project-add", path: dir }, "projects", (e) => e.projects.some((p) => p.dir === dir));
    return dir;
  };
  return { of, send, ask, command, addProject };
}

describe("شريط الأوامر: الأدوات المسموحة", () => {
  it("بدون أي أداة مدمجة: tools فاضية، والمسموح أدوات seework فقط، وcanUseTool يرفض غيرها، وبدون إعدادات ولا حفظ محادثة", async () => {
    const run = new CommandRun();
    const deps = { projects: () => [], board: () => ({ lists: [], tasks: [] }), sessions: () => [], signedIn: () => null, launch: () => ({ mode: "claudeLogin" }) as const, endpointProblem: async () => null };
    const tools = guardTools(buildTools(deps, run), run);
    const o = sdkOptions({ prompt: "x", system: "s", tools, model: "haiku", signal: new AbortController().signal, launch: { mode: "claudeLogin" }, cwd: dataDir }, new AbortController());
    expect(o.tools).toEqual([]);
    expect(o.model).toBe("haiku");
    expect(o.allowedTools?.length).toBe(tools.length);
    expect(o.allowedTools?.every((t) => t.startsWith("mcp__seework__"))).toBe(true);
    expect(o.allowedTools).toEqual(expect.arrayContaining(["mcp__seework__list_projects", "mcp__seework__create_task", "mcp__seework__open_page"]));
    for (const b of ["Bash", "Read", "Write", "Edit", "WebFetch", "WebSearch", "Glob", "Grep"]) expect(o.disallowedTools).toContain(b);
    expect(BUILTIN_TOOLS).toContain("PowerShell");
    expect(o.settingSources).toEqual([]);
    expect(o.strictMcpConfig).toBe(true);
    expect(o.persistSession).toBe(false);
    expect(Object.keys(o.mcpServers ?? {})).toEqual(["seework"]);
    const opts = { signal: new AbortController().signal, toolUseID: "t" } as Parameters<NonNullable<typeof o.canUseTool>>[2];
    // القرار يجب أن يوجد (ليس null) ثم نقارن سلوكه
    const decide = async (name: string) => {
      const r = await o.canUseTool!(name, {}, opts);
      expect(r).not.toBeNull();
      return r?.behavior;
    };
    for (const b of ["Bash", "Read", "Write", "WebFetch", "mcp__other__x"]) expect(await decide(b)).toBe("deny");
    expect(await decide("mcp__seework__list_tasks")).toBe("allow");
  });

  it("حد 6 استدعاءات للطلب", async () => {
    const run = new CommandRun();
    const deps = { projects: () => [], board: () => ({ lists: [], tasks: [] }), sessions: () => [], signedIn: () => null, launch: () => ({ mode: "claudeLogin" }) as const, endpointProblem: async () => null };
    const t = guardTools(buildTools(deps, run), run).find((x) => x.name === "get_status")!;
    const out = [];
    for (let i = 0; i < 8; i++) out.push(await t.handler({}));
    expect(out.slice(0, 6).every((x) => !x.startsWith("ERROR"))).toBe(true);
    expect(out[6]).toMatch(/tool limit \(6\)/);
    expect(run.limited).toBe(true);
  });
});

describe("شريط الأوامر عبر WebSocket", () => {
  it("create_task يرجع بطاقة فقط وما ينفَّذ؛ التنفيذ بأمر task-save الموجود بالقيم بعد التعديل، والسجل فيه الطلب والتنفيذ", async () => {
    const model = scripted([["create_task", { project: "zarx", title: "اكتب الاختبارات", acceptanceCriteria: ["تمر"], list: "الأسبوع" }]], "جهّزت المهمة");
    const c = await boot({ runModel: model });
    const dir = await c.addProject("zarx");
    const ev = await c.command("سجّل مهمة في zarx");
    expect(ev.state).toBe("done");
    expect(ev.reply).toBe("جهّزت المهمة");
    expect(ev.actions).toHaveLength(1);
    const a = ev.actions![0] as Extract<CommandAction, { kind: "create_task" }>;
    expect(a).toMatchObject({ kind: "create_task", title: "اكتب الاختبارات", list: "الأسبوع", engine: "claude-code", acceptanceCriteria: ["تمر"] });
    expect(ev.projects?.find((p) => p.key === a.project)?.dir).toBe(dir);
    expect(model.results[0]).toMatch(/^PROPOSED \(not executed\)/);
    // السياق: أسماء المشاريع والقوائم والصفحة فقط
    expect(model.seen[0].prompt).toContain("Current page: tasks");
    expect(model.seen[0].prompt).toContain("zarx (key:");
    expect(model.seen[0].model).toBe("haiku");

    // ما انضافت أي مهمة
    const before = await c.ask({ type: "tasks-get", path: dir }, "tasks");
    expect(before.tasks).toHaveLength(0);
    expect(readActivity().filter((e) => e.type === "task-status")).toHaveLength(0);
    const asked = readActivity().find((e) => e.type === "command-asked");
    expect(asked).toMatchObject({ text: "سجّل مهمة في zarx", page: "tasks", result: "done" });

    // المستخدم عدّل العنوان ثم ضغط «تنفيذ»: الواجهة ترسل task-save الموجود
    const edited = { ...a, title: "اكتب اختبارات الدمج" };
    const after = await c.ask({ type: "task-save", path: dir, task: { listId: "", newList: edited.list, title: edited.title, description: edited.description, acceptance: "- تمر", engine: edited.engine, approvalMode: "protected" } }, "tasks");
    expect(after.tasks.map((t) => t.title)).toEqual(["اكتب اختبارات الدمج"]);
    expect(after.lists.some((l) => l.name === "الأسبوع")).toBe(true);
    c.send({ type: "command-bar-outcome", reqId: "r1", outcome: "executed", action: edited });
    await waitFor(() => readActivity().some((e) => e.type === "command-executed"), "سجل التنفيذ");
    const ex = readActivity().find((e) => e.type === "command-executed")!;
    expect(ex).toMatchObject({ kind: "create_task", project: a.project });
    expect((ex as { values: string }).values).toContain("اكتب اختبارات الدمج");
  });

  it("أدوات التشغيل والجلسة والعقل كلها اقتراحات: ما تبدأ جلسة ولا تتغيّر حالة مهمة", async () => {
    const c = await boot({ runModel: scripted([]) });
    const dir = await c.addProject("zarx");
    const saved = await c.ask({ type: "task-save", path: dir, task: { listId: "default", title: "T1", description: "", engine: "claude-code", approvalMode: "protected" } }, "tasks");
    const id = saved.tasks[0].id;
    const model = scripted([
      ["run_task", { taskId: "T1" }],
      ["run_list", { project: "zarx", list: "المهام" }],
      ["start_session", { project: "zarx", prompt: "hi", engine: "codex" }],
      ["add_brain_doc", { scope: "project", project: "zarx", title: "قواعد", content: "x" }],
    ]);
    const c2 = await boot({ runModel: model });
    const ev = await c2.command("شغّل كل شي", "r2");
    expect(ev.actions?.map((a) => a.kind)).toEqual(["run_task", "run_list", "start_session", "add_brain_doc"]);
    expect(ev.actions?.[0]).toMatchObject({ taskId: id });
    expect(ev.actions?.[1]).toMatchObject({ taskIds: [id] });
    await new Promise((r) => setTimeout(r, 100));
    expect(c2.of("session")).toHaveLength(0);
    const t = await c2.ask({ type: "tasks-get", path: dir }, "tasks");
    expect(t.tasks[0].status).toBe("new");
    expect(readActivity().filter((e) => e.type === "brain-changed")).toHaveLength(0);
  });

  it("مشروع غامض → اختيارات قابلة للنقر بدل التخمين، وبدون بطاقة", async () => {
    const model = scripted([["create_task", { project: "zarx", title: "x" }], ["create_task", { project: "zarx-web", title: "x" }]]);
    const c = await boot({ runModel: model });
    await c.addProject("zarx-web");
    await c.addProject("zarx-api");
    const ev = await c.command("سجّل مهمة في zarx");
    expect(ev.actions).toBeUndefined();
    expect(ev.choices?.options.map((o) => o.label).sort()).toEqual(["zarx-api", "zarx-web"]);
    expect(ev.choices?.options[0].value).toMatch(/^المشروع: zarx-/);
    expect(model.results[0]).toMatch(/^AMBIGUOUS/);
    // بعد عرض الاختيارات ما يكمل النموذج بأدوات ثانية
    expect(model.results[1]).toMatch(/^AMBIGUOUS/);
    expect(readActivity().find((e) => e.type === "command-asked")).toMatchObject({ result: "choices" });
  });

  it("قائمة غامضة → اختيارات", async () => {
    const c0 = await boot({ runModel: scripted([]) });
    const dir = await c0.addProject("zarx");
    await c0.ask({ type: "task-list-save", path: dir, list: { name: "Sprint A" } }, "tasks");
    await c0.ask({ type: "task-list-save", path: dir, list: { name: "Sprint B" } }, "tasks");
    const c = await boot({ runModel: scripted([["run_list", { project: "zarx", list: "sprint" }]]) });
    const ev = await c.command("شغّل قائمة sprint");
    expect(ev.choices?.options.map((o) => o.label).sort()).toEqual(["Sprint A", "Sprint B"]);
  });

  it("المهلة: 30 ثانية افتراضياً، وهنا مهلة قصيرة → timeout", async () => {
    const c = await boot({ runModel: () => new Promise(() => {}), timeoutMs: 80 });
    const ev = await c.command("أي شي");
    expect(ev.state).toBe("timeout");
    expect(ev.error).toMatch(/ما رد Claude/);
  });

  it("Claude غير مسجّل (طريقة المفتاح بدون مفتاح) → not-signed-in بدون نداء النموذج", async () => {
    const auth = new ClaudeAuth({ store: memStore(), file: path.join(dataDir, "auth2.json") });
    auth.setMode("apiKey");
    const model = scripted([]);
    const c = await boot({ runModel: model, claudeAuth: auth });
    const ev = await c.command("أي شي");
    expect(ev.state).toBe("not-signed-in");
    expect(model.seen).toHaveLength(0);
  });

  it("الإلغاء يوقف الطلب", async () => {
    const c = await boot({ runModel: () => new Promise(() => {}) });
    c.send({ type: "command-bar-ask", reqId: "rc", text: "x", page: "overview" });
    await waitFor(() => c.of("command-bar").some((e) => e.reqId === "rc" && e.state === "running"), "running");
    c.send({ type: "command-bar-cancel", reqId: "rc" });
    await waitFor(() => c.of("command-bar").some((e) => e.reqId === "rc" && e.state === "cancelled"), "cancelled");
  });

  it("تنفيذ start_session: start-session الموجود مع prompt يرسل الرسالة الأولى للجلسة", async () => {
    const adapters: FakeAdapter[] = [];
    const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], claudeAuth: new ClaudeAuth({ store: memStore(), file: path.join(dataDir, "a3.json") }), createAdapter: () => (adapters.push(new FakeAdapter()), adapters.at(-1)!) });
    servers.push(h);
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    await new Promise((r) => ws.once("open", r));
    const dir = path.join(root, "p");
    mkdirSync(dir);
    ws.send(JSON.stringify({ type: "start-session", cwd: dir, engine: "claude-code", isolation: "direct", prompt: "ابدأ بالاختبارات" } satisfies ClientCommand));
    await waitFor(() => adapters.length > 0 && adapters[0].sent.length > 0, "الرسالة الأولى");
    expect(adapters[0].sent[0]).toContain("ابدأ بالاختبارات");
  });

  it("النموذج: haiku افتراضياً، ويتغيّر من الإعداد", async () => {
    const model = scripted([]);
    const c = await boot({ runModel: model });
    expect(c.of("command-bar-settings")[0].model).toBe("haiku");
    const s = await c.ask({ type: "command-bar-settings-set", model: "sonnet" }, "command-bar-settings");
    expect(s.model).toBe("sonnet");
    await c.command("x");
    expect(model.seen[0].model).toBe("sonnet");
  });
});
