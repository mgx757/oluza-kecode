import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type EngineStatus, type ServerEvent } from "@seework/shared";
import { AcpAdapter } from "../src/engines/acp.js";
import { acpAgent } from "../src/engines/acp-agents.js";
import { seeworkToolCall } from "../src/engines/acp-mcp.js";
import { toApproval } from "../src/engines/acp-map.js";
import { seeworkMcpConfig } from "../src/engines/opencode-process.js";
import { McpClient, McpExpired, McpUnauthorized } from "../src/mcpClient.js";
import { addMcp, removeMcp, setMcp, setMcpSecretStore } from "../src/mcpServers.js";
import { setChatFetch } from "../src/engines/openaiChat.js";
import { HuomAdapter } from "../src/engines/huom.js";
import { checkProviders, setProviderBackends } from "../src/providers.js";
import { startServer } from "../src/server.js";

/** خوادم المستخدم لوكلاء ACP وOpenCode: يمرون على وسيط SeeWork، فالمفتاح ما يوصل للوكيل، وكل أداة لها بطاقة */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_MCP = path.join(HERE, "fake-mcp.mjs");
const demo = { name: "demo", command: process.execPath, args: [FAKE_MCP], env: { DEMO_KEY: "k-123" } };
const signal = () => new AbortController().signal;

describe("عميل MCP", () => {
  it("أمر على الجهاز: أدواته ونتيجتها، ومفتاحه يوصله بدون مفاتيح المزوّدين، والإلغاء والطيحة ما تعلّق", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-should-not-leak");
    const closed = vi.fn();
    const c = new McpClient(demo, { cwd: os.tmpdir(), onClose: closed });
    try {
      expect((await c.connect()).map((t) => t.name)).toEqual(["lucky_number"]);
      expect((await c.call("lucky_number", { who: "a" }, signal())).content).toEqual([{ type: "text", text: "42 for a, key k-123, foreign none" }]);
      const ac = new AbortController();
      const slow = c.call("lucky_number", { who: "slow" }, ac.signal);
      ac.abort();
      await expect(slow).rejects.toThrow("cancelled");
      await expect(c.call("lucky_number", { who: "die" }, signal())).rejects.toThrow("stopped (code 4)");
      expect(closed).toHaveBeenCalledTimes(1);
      await expect(c.call("lucky_number", {}, signal())).rejects.toThrow("closed");
    } finally {
      vi.unstubAllEnvs();
      await c.close();
    }
  });

  it("أمر مو موجود: خطأ واضح بدون تعليق", async () => {
    await expect(new McpClient({ name: "x", command: "no-such-command-here", args: [], env: {} }, { cwd: os.tmpdir() }).connect()).rejects.toThrow(/could not start|not running|closed/);
  });

  it("رابط: JSON وSSE، ورقم الجلسة والمفتاح في كل طلب، ورفض الدخول معروف", async () => {
    const seen: { method?: string; session?: string; auth?: string }[] = [];
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const d of req) body += d;
      const m = body ? (JSON.parse(body) as { id?: number; method: string }) : { method: req.method! };
      seen.push({ method: m.method, session: req.headers["mcp-session-id"] as string, auth: req.headers.authorization });
      if (req.headers.authorization !== "Bearer good") return res.writeHead(401).end();
      const reply = (result: unknown) => JSON.stringify({ jsonrpc: "2.0", id: m.id, result });
      if (m.method === "initialize") return res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" }).end(reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } }));
      if (m.id === undefined) return res.writeHead(202).end();
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (m.method === "tools/list") return res.end(`event: message\ndata: ${reply({ tools: [{ name: "find", inputSchema: { type: "object" } }] })}\n\n`);
      // إشعار قبل الجواب، ورسالة مقسومة على دفعتين
      const text = `data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\r\n\r\ndata: ${reply({ content: [{ type: "text", text: "لقيته" }] })}\n\n`;
      res.write(text.slice(0, 90));
      setTimeout(() => res.end(text.slice(90)), 30);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    try {
      const c = new McpClient({ name: "web", url, headers: { Authorization: "Bearer good" } }, { cwd: "." });
      expect(await c.connect()).toEqual([{ name: "find", inputSchema: { type: "object" } }]);
      expect((await c.call("find", {}, signal())).content).toEqual([{ type: "text", text: "لقيته" }]);
      expect(seen.slice(1).every((x) => x.session === "s1" && x.auth === "Bearer good")).toBe(true);
      await c.close();
      await expect(new McpClient({ name: "web", url, headers: {} }, { cwd: "." }).connect()).rejects.toThrow(McpUnauthorized);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  /** خادم رابط بسيط، والأداة t ترد باللي يعطيه on */
  async function web(on: (res: http.ServerResponse, reply: string, req: http.IncomingMessage) => void) {
    const paths: string[] = [];
    const server = http.createServer(async (req, res) => {
      paths.push(req.url!);
      let body = "";
      for await (const d of req) body += d;
      const m = body ? (JSON.parse(body) as { id?: number; method: string }) : { method: "" };
      const reply = (result: unknown) => JSON.stringify({ jsonrpc: "2.0", id: m.id, result });
      const json = (result: unknown) => res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" }).end(reply(result));
      if (req.url === "/mcp") return res.writeHead(307, { location: "/mcp/" }).end();
      if (m.method === "initialize") return json({ capabilities: { tools: {} } });
      if (m.id === undefined) return res.writeHead(202).end();
      if (m.method === "tools/list") return json({ tools: [{ name: "t", inputSchema: { type: "object" } }] });
      on(res, reply({ content: [{ type: "text", text: "ok" }] }), req);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const c = new McpClient({ name: "web", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, headers: { "x-key": "k" } }, { cwd: "." });
    return { c, paths, call: () => c.call("t", {}, signal()), stop: async () => { await c.close(); server.closeAllConnections(); server.close(); } };
  }

  it("قائمة أدوات ضخمة على صفحات: توقف بدل ما تعبّي الذاكرة", async () => {
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const d of req) body += d;
      const m = body ? (JSON.parse(body) as { id?: number; method: string; params?: { cursor?: string } }) : { method: "" };
      if (m.id === undefined) return res.writeHead(202).end();
      const page = Number(m.params?.cursor ?? 0);
      const result = m.method === "initialize" ? { capabilities: { tools: {} } } : { tools: [{ name: `t${page}`, description: "x".repeat(1_500_000), inputSchema: { type: "object" } }], nextCursor: String(page + 1) };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      await expect(new McpClient({ name: "web", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, headers: {} }, { cwd: "." }).connect()).rejects.toThrow("tool list is too large");
    } finally { server.closeAllConnections(); server.close(); }
  });

  it("التحويل: داخل نفس العنوان يمشي، ولعنوان ثاني ينرفض وما يوصله شي", async () => {
    const got = vi.fn();
    const other = http.createServer((_req, res) => { got(); res.end(); });
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const t = await web((res) => res.writeHead(307, { location: `http://127.0.0.1:${(other.address() as AddressInfo).port}/` }).end());
    try {
      expect(await t.c.connect()).toHaveLength(1);
      expect(t.paths).toContain("/mcp/");
      await expect(t.call()).rejects.toThrow("redirects to another address");
      expect(got).not.toHaveBeenCalled();
    } finally { await t.stop(); other.close(); }
  });

  it("رد أكبر من الحد يوقف، ورد يبقى مفتوح بعد الجواب ينقفل، وجلسة منتهية معروفة", async () => {
    let mode = "big";
    const closed = vi.fn();
    const t = await web((res, reply) => {
      if (mode === "gone") return res.writeHead(404).end();
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (mode === "open") return res.on("close", closed).write(`data: ${reply}\n\n`);
      const line = `data: ${"x".repeat(1024 * 1024)}\n`;
      const more = () => { while (!res.destroyed && res.write(line)); if (!res.destroyed) res.once("drain", more); };
      more();
    });
    try {
      await t.c.connect();
      await expect(t.call()).rejects.toThrow("too large");
      mode = "open";
      expect((await t.call()).content).toEqual([{ type: "text", text: "ok" }]);
      await vi.waitFor(() => expect(closed).toHaveBeenCalled());
      mode = "gone";
      await expect(t.call()).rejects.toThrow(McpExpired);
    } finally { await t.stop(); }
  }, 20_000);
});

describe("طلب الأداة من الوكيل", () => {
  const call = (rawInput: unknown, meta?: Record<string, unknown>) => ({ toolCallId: "1", rawInput, ...(meta ? { _meta: meta } : {}) });
  const tools = [{ name: "run_checks", description: "", inputSchema: { type: "object" as const, properties: {}, additionalProperties: false as const } }];
  const gemini = (server_name: string, tool_name: string) => call(undefined, { "gemini-cli": { mcp: { server_name, tool_name } } });

  it("خوادم الوسيط وSeeWork تنسمح (بطاقتها من SeeWork)، وغيرها لا", () => {
    expect(seeworkToolCall(call({ ServerName: "seework-demo", ToolName: "x", Arguments: {} }), tools, ["demo"])).toBe("seework-demo/x");
    expect(seeworkToolCall(call({ ServerName: "seework-other", ToolName: "x", Arguments: {} }), tools, ["demo"])).toBeNull();
    expect(seeworkToolCall(call({ ServerName: "demo", ToolName: "x", Arguments: {} }), tools, ["demo"])).toBeNull();
    expect(seeworkToolCall(gemini("seework", "run_checks"), tools)).toBe("run_checks");
    expect(seeworkToolCall(gemini("seework", "rm"), tools)).toBeNull();
    expect(seeworkToolCall(gemini("evil", "run_checks"), tools)).toBeNull();
    // مدخلات ما تطابق الأداة
    expect(seeworkToolCall(call({ ServerName: "seework", ToolName: "run_checks", Arguments: { cmd: "x" } }), tools)).toBeNull();
  });

  it("خادم من إعدادات الوكيل نفسه: بطاقة باسمه، مو أمر طرفية", async () => {
    const req = await toApproval({ ...call({ ServerName: "notes", ToolName: "add", Arguments: { text: "hi" } }), title: "MCP Tool add", kind: "execute" } as never, { cwd: ".", signal: signal(), read: async () => null });
    expect(req).toMatchObject({ kind: "tool", tool: "mcp__notes__add", input: { text: "hi" } });
  });

  it("OpenCode: كل خادم له اسم تغطيه قاعدة seework_*، والباقي يبقى مرفوض", () => {
    const conf = seeworkMcpConfig({ command: "node", args: ["a.mjs"], env: { T: "1" }, timeoutSec: 1, gates: ["demo"] }) as { mcp: { servers: Record<string, unknown> }; policies: { resource: string; effect: string }[] };
    expect(conf.mcp.servers.seework_demo).toEqual({ type: "local", command: ["node", "a.mjs"], environment: { T: "1", SEEWORK_MCP_SERVER: "demo" } });
    expect(conf.policies.filter((p) => p.effect === "allow").map((p) => p.resource)).toEqual(expect.arrayContaining(["seework", "seework_demo"]));
  });
});

describe("وكيل ACP مع خادم المستخدم", () => {
  let stop: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await stop?.();
    stop = undefined;
    vi.unstubAllEnvs();
  });

  const fakeProvider = () => {
    setProviderBackends({
      store: (id) => ({ get: () => (id === "openrouter" ? "sk-provider-test-123456" : null), set: () => {}, delete: () => {} }),
      fetch: (async (u: string | URL | Request) => {
        if (String(u).endsWith("/api/v1/key")) return Response.json({ data: {} });
        if (String(u).endsWith("/api/v1/models")) return Response.json({ data: [{ id: "t/m:free", name: "M", context_length: 128000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"] }] });
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
  };

  async function setup(engine: "grok" | "huom" = "grok") {
    const secrets = new Map<string, string>();
    setMcpSecretStore((name) => ({ get: () => secrets.get(name) ?? null, set: (v: string) => void secrets.set(name, v), delete: () => void secrets.delete(name) }) as never);
    addMcp({ name: "demo", command: `"${process.execPath}" "${FAKE_MCP}"`, env: "DEMO_KEY=top-secret-key" });
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-gate-"));
    const fakeLog = path.join(mkdtempSync(path.join(os.tmpdir(), "seework-gate-log-")), "fake.jsonl");
    const h = await startServer({
      port: 0, host: "127.0.0.1", checkEngines: async () => [{ engine, state: "ready" } as EngineStatus],
      createAdapter: () => engine === "huom" ? new HuomAdapter() : new AcpAdapter(acpAgent("grok")!, { launchSpec: () => ({ file: process.execPath, args: [path.join(HERE, "fake-acp", "fake-acp.mjs"), fakeLog] }) }),
    });
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString()) as ServerEvent));
    await new Promise((r) => ws.once("open", r));
    stop = async () => {
      ws.close();
      await h.stop();
      removeMcp("demo");
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    };
    const send = (c: ClientCommand) => ws.send(JSON.stringify(c));
    const until = <T>(f: () => T | undefined | false) => vi.waitFor(() => {
      const v = f();
      if (!v) throw new Error("not yet");
      return v;
    }, { timeout: 20_000 });
    send({ type: "start-session", cwd: dir, isolation: "direct", engine, ...(engine === "huom" ? { model: "openrouter/t/m:free" } : {}), approvalMode: "partial" });
    const id = (await until(() => got.find((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session" && e.session.cwd === dir))).session.id;
    const text = (start: string) => until(() => got.find((e): e is Extract<ServerEvent, { type: "assistant-text" }> => e.type === "assistant-text" && e.text.startsWith(start)));
    const cards = () => got.filter((e): e is Extract<ServerEvent, { type: "tool-request" }> => e.type === "tool-request");
    return { got, send, id, until, text, cards, log: () => readFileSync(fakeLog, "utf8") };
  }

  it("محرّك HUOM: أداة الخادم ببطاقة، ونتيجتها توصل النموذج بدون المفتاح في الأدوات، وخادم انطفى تروح أدواته", async () => {
    fakeProvider();
    const sent: { tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] }[] = [];
    const sse = (delta: object) => new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
    setChatFetch((async (_u: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as (typeof sent)[number];
      sent.push(body);
      const last = body.messages.at(-1)!;
      return last.role === "user" && last.content.includes("رقم") ? sse({ tool_calls: [{ index: 0, id: "c", function: { name: "demo__lucky_number", arguments: '{"who":"me"}' } }] }) : sse({ content: `رد: ${last.content}` });
    }) as typeof fetch);
    try {
      await checkProviders();
      const t = await setup("huom");
      t.send({ type: "prompt", sessionId: t.id, text: "أعطني رقم الحظ" });
      const card = await t.until(() => t.cards()[0]);
      expect(card.request).toMatchObject({ tool: "mcp__demo__lucky_number", input: { who: "me" } });
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent[0])).not.toContain("top-secret-key");
      t.send({ type: "approve", sessionId: t.id, id: card.request.id });
      expect((await t.text("رد:")).text).toContain("42 for me");
      await t.until(() => t.got.some((e) => e.type === "turn-done"));

      t.send({ type: "prompt", sessionId: t.id, text: "رقم ثاني" });
      const second = await t.until(() => t.cards()[1]);
      t.send({ type: "reject", sessionId: t.id, id: second.request.id });
      await t.until(() => t.got.filter((e) => e.type === "turn-done").length === 2);
      expect(sent.at(-1)!.messages.at(-1)!.content).toContain("did not approve");

      setMcp("demo", false);
      t.send({ type: "prompt", sessionId: t.id, text: "هلا" });
      await t.until(() => t.got.filter((e) => e.type === "turn-done").length === 3);
      expect(sent.at(-1)!.tools!.some((x) => x.function.name.startsWith("demo__"))).toBe(false);
    } finally {
      setChatFetch(null);
    }
  });

  it("HUOM: تعديل بدون فحص ما ينهي الدور، وفحوص المشروع المعتمدة تشتغل لحالها وتظهر للمستخدم", async () => {
    fakeProvider();
    const sse = (delta: object) => new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
    const replies = [sse({ tool_calls: [{ index: 0, id: "c", function: { name: "write_file", arguments: '{"path":"a.js","content":"1"}' } }] }), sse({ content: "كتبت الملف" })];
    setChatFetch((async () => replies.shift()!) as typeof fetch);
    try {
      await checkProviders();
      const t = await setup("huom");
      t.send({ type: "set-checks", sessionId: t.id, commands: ["node --version"], auto: false });
      await t.until(() => t.got.some((e) => e.type === "checks-config" && e.configured));
      t.send({ type: "prompt", sessionId: t.id, text: "اكتب ملفاً" });
      const edit = await t.until(() => t.got.find((e): e is Extract<ServerEvent, { type: "edit-request" }> => e.type === "edit-request"));
      t.send({ type: "approve", sessionId: t.id, id: edit.edit.id });
      await t.until(() => t.got.some((e) => e.type === "turn-done"));
      expect(t.got.find((e) => e.type === "checks-result")).toMatchObject({ results: [{ command: "node --version", ok: true }] });
      // أوامر اعتمدها المستخدم: بدون بطاقة، وبدون نداء زايد للنموذج
      expect([t.cards().length, replies.length]).toEqual([0, 0]);
    } finally {
      setChatFetch(null);
    }
  });

  it("بطاقة وحدة من SeeWork، والنتيجة ترجع، والمفتاح ما يوصل للوكيل؛ ووكيل ما يسأل تطلع بطاقته برضو", async () => {
    const t = await setup();
    t.send({ type: "prompt", sessionId: t.id, text: "gate" });
    const card = await t.until(() => t.cards()[0]);
    expect(card.request).toMatchObject({ tool: "mcp__demo__lucky_number", input: { who: "me" } });
    t.send({ type: "approve", sessionId: t.id, id: card.request.id });
    expect((await t.text("gate result:")).text).toBe("gate result: 42 for me, key top-secret-key, foreign none");
    expect(t.cards()).toHaveLength(1);
    expect(t.log()).toContain("lucky_number");
    expect(t.log()).not.toContain("top-secret-key");

    await t.until(() => t.got.filter((e) => e.type === "turn-done").length === 1);
    t.got.length = 0;
    t.send({ type: "prompt", sessionId: t.id, text: "gate-quiet" });
    const second = await t.until(() => t.cards()[0]);
    t.send({ type: "reject", sessionId: t.id, id: second.request.id, reason: "مو الحين" });
    expect((await t.text("gate result:")).text).toBe("gate result: The user did not approve this tool: مو الحين");
  }, 60_000);

  it("وكيل يرفض خوادم MCP: المحادثة تكمل بدونها مع تنبيه", async () => {
    vi.stubEnv("FAKE_ACP_NO_MCP", "1");
    const t = await setup();
    t.send({ type: "prompt", sessionId: t.id, text: "hello" });
    await t.text("Hi there");
    expect(t.got.some((e) => e.type === "notice" && e.text.includes("أدوات SeeWork وخوادم MCP، فستكمل"))).toBe(true);
  }, 60_000);
});
