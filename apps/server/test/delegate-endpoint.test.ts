import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type EngineStatus, type ServerEvent } from "@seework/shared";
import { DelegateEndpoint, MAX_DELEGATE_BODY } from "../src/delegateEndpoint.js";
import { AcpAdapter } from "../src/engines/acp.js";
import { acpAgent } from "../src/engines/acp-agents.js";
import { seeworkToolCall } from "../src/engines/acp-mcp.js";
import { DELEGATE_TOOL_SCHEMA } from "../src/delegation.js";
import type { EngineHost } from "../src/engines/types.js";
import { startServer } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-acp", "fake-acp.mjs");
let projectDir: string;
let fakeLog: string;

beforeEach(() => {
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-dep-proj-"));
  fakeLog = path.join(mkdtempSync(path.join(os.tmpdir(), "seework-dep-log-")), "fake.jsonl");
});
afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  expect(cond()).toBe(true);
}

/** المحرّك الفرعي (Codex وهمي): يرد بنص وينهي */
class SubAdapter extends FakeAdapter {
  override start(options: Parameters<FakeAdapter["start"]>[0], host: EngineHost) {
    super.start(options, host);
  }
  override send(text: string, attachments: Parameters<FakeAdapter["send"]>[1]) {
    super.send(text, attachments);
    void Promise.resolve().then(() => {
      this.host.onText("Codex wrote the tests.");
      this.host.onTurnDone({ isError: false });
    });
  }
}

const fakeLines = (): Record<string, unknown>[] => {
  try {
    return readFileSync(fakeLog, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    return [];
  }
};

/** خادم حقيقي: جلسة Antigravity على وكيل ACP وهمي (يشغّل seework-mcp.mjs فعلاً)، والفرعي Codex وهمي */
async function setup() {
  const h = await startServer({
    port: 0,
    host: "127.0.0.1",
    checkEngines: async () => [{ engine: "antigravity", state: "ready" } as EngineStatus, { engine: "codex", state: "ready" } as EngineStatus],
    createAdapter: (engine) => engine === "antigravity"
      ? new AcpAdapter(acpAgent("antigravity")!, { launchSpec: () => ({ file: process.execPath, args: [FAKE, fakeLog] }) })
      : new SubAdapter(false),
  });
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  send({ type: "start-session", cwd: projectDir, isolation: "direct", engine: "antigravity", approvalMode: "partial" });
  // الجلسات المحفوظة من الاختبار السابق توصل كمان: جلستنا هي اللي في مجلد هذا الاختبار
  const mine = (e: ServerEvent): e is Extract<ServerEvent, { type: "session" }> => e.type === "session" && e.session.cwd === projectDir;
  await waitFor(() => got.some(mine));
  const id = got.find(mine)!.session.id;
  return { h, ws, got, send, id, stop: async () => { ws.close(); await h.stop(); } };
}

/** الرمز كما وصل للوكيل في mcpServers (سجل الوكيل الوهمي) */
function issued(): { url: string; token: string } {
  const req = fakeLines().filter((l) => l.req === "session/new").at(-1) as { params: { mcpServers: { name: string; env: { name: string; value: string }[] }[] } };
  const env = Object.fromEntries(req.params.mcpServers.find((m) => m.name === "seework")!.env.map((e) => [e.name, e.value]));
  return { url: env.SEEWORK_DELEGATE_URL!, token: env.SEEWORK_DELEGATE_TOKEN! };
}

function allLogs(): string {
  const dir = path.join(process.env.SEEWORK_DATA_DIR!, "logs");
  let out = "";
  try {
    for (const f of readdirSync(dir)) if (statSync(path.join(dir, f)).isFile()) out += readFileSync(path.join(dir, f), "utf8");
  } catch {
    // ما فيه سجلات
  }
  return out;
}

describe("أداة التفويض لوكلاء ACP: خادم MCP المحلي ونقطة /delegate", () => {
  it("الوكيل يشغّل seework-mcp.mjs ويستدعي delegate: سماح تلقائي صارم ومسجّل، بطاقة delegation-request، والنتيجة ترجع للوكيل", async () => {
    const t = await setup();
    try {
      t.send({ type: "prompt", sessionId: t.id, text: "delegate" });
      await waitFor(() => t.got.some((e) => e.type === "delegation-request"));
      const card = t.got.find((e): e is Extract<ServerEvent, { type: "delegation-request" }> => e.type === "delegation-request")!;
      expect(card).toMatchObject({ from: "antigravity", engine: "codex", mode: "execute", task: "write the tests" });
      // طلب إذن الوكيل للأداة ما طلع كبطاقة (السماح التلقائي)
      expect(t.got.some((e) => e.type === "tool-request")).toBe(false);
      t.send({ type: "approve", sessionId: t.id, id: card.id });
      await waitFor(() => t.got.some((e) => e.type === "assistant-text" && e.text.startsWith("delegate result:")));
      const reply = (t.got.find((e) => e.type === "assistant-text" && e.text.startsWith("delegate result:")) as { text: string }).text;
      expect(reply).toContain('<seework_delegation engine="codex" mode="execute" status="completed">');
      expect(reply).toContain("Codex wrote the tests.");
      expect(t.got.find((e) => e.type === "delegation-result")).toMatchObject({ engine: "codex", ok: true });
      const mcp = fakeLines().find((l) => l.mcp) as { mcp: { tools: { name: string; description: string }[] } };
      expect(mcp.mcp.tools.map((x) => x.name).filter((n) => !["preview_screenshot", "browser_page", "page_tests"].includes(n))).toEqual(["delegate", "run_checks", "update_plan", "proc_start", "proc_logs", "proc_stop", "proc_list", "memory_read", "memory_propose", "add_tasks", "schedule_task", "set_reminder", "seework_app", "list_projects", "project_chats", "message_chat"]);
      expect(mcp.mcp.tools[0]!.description).toContain('"codex" (Codex)');
      expect(mcp.mcp.tools[0]!.description).not.toContain('"antigravity"');
      expect(allLogs()).toContain("سماح تلقائي لأداة SeeWork");
      expect(allLogs()).toContain("seework/delegate");

      // نفس الطلب من خادم ثاني اسمه غير seework: ما ينسمح تلقائياً، يطلع بطاقة عادية
      t.send({ type: "prompt", sessionId: t.id, text: "delegate-foreign" });
      await waitFor(() => t.got.some((e) => e.type === "tool-request"));
      const foreign = t.got.find((e): e is Extract<ServerEvent, { type: "tool-request" }> => e.type === "tool-request")!;
      t.send({ type: "reject", sessionId: t.id, id: foreign.request.id });
      await waitFor(() => t.got.some((e) => e.type === "assistant-text" && e.text === "delegate not allowed"));
    } finally {
      await t.stop();
    }
  }, 60_000);

  it("نقطة /delegate: loopback وJSON بس، بدون CORS، Origin مرفوض، حد 64KB، والرمز ما يطلع في الردود ولا السجلات وينبطل مع تبديل المحرّك", async () => {
    const t = await setup();
    try {
      t.send({ type: "prompt", sessionId: t.id, text: "hello" });
      await waitFor(() => fakeLines().some((l) => l.req === "session/new"));
      const { url, token } = issued();
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/delegate$/);
      const post = (body: string, headers: Record<string, string> = {}) =>
        fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers }, body });
      const describeOk = await post('{"op":"describe"}');
      expect(describeOk.status).toBe(200);
      expect(describeOk.headers.get("access-control-allow-origin")).toBeNull();
      const listed = (await describeOk.json()) as { tools: { name: string; description: string }[] };
      expect(listed.tools[0]).toMatchObject({ name: "delegate", description: expect.stringContaining("Delegate a task") });

      const bad = await post('{"op":"describe"}', { authorization: "Bearer wrong-token" });
      expect(bad.status).toBe(401);
      const badText = await bad.text();
      expect(badText).not.toContain(token);
      expect((await post('{"op":"describe"}', { origin: "https://evil.example" })).status).toBe(403);
      expect((await post('{"op":"describe"}', { "content-type": "text/plain" })).status).toBe(415);
      expect((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status).toBe(405);
      expect((await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
      const big = await post(JSON.stringify({ op: "describe", pad: "x".repeat(MAX_DELEGATE_BODY) })).catch(() => null);
      expect(big === null || big.status === 413).toBe(true);
      // الصفحة الرئيسية ما تتأثر
      expect((await fetch(url.replace("/delegate", "/"))).status).toBe(200);

      // تبديل المحرّك يبطل الرمز
      t.send({ type: "switch-engine", sessionId: t.id, engine: "codex" });
      await waitFor(() => t.got.some((e) => e.type === "session" && e.session.id === t.id && e.session.engine === "codex"));
      expect((await post('{"op":"describe"}')).status).toBe(401);
      expect(allLogs()).not.toContain(token);
      expect(allLogs()).toContain("رُفض طلب تفويض محلي");
    } finally {
      await t.stop();
    }
  }, 60_000);

  it("طلب من عنوان غير loopback ينرفض قبل أي شي", () => {
    const ep = new DelegateEndpoint({ port: () => 1, timeoutMin: () => 30 });
    let status = 0;
    const res = { headersSent: false, destroyed: false, writeHead: (s: number) => { status = s; }, end: () => {} };
    const req = { url: "/delegate", method: "POST", headers: { "content-type": "application/json", authorization: "Bearer x", host: "127.0.0.1:1" }, socket: { remoteAddress: "10.0.0.5" }, destroy: () => {} };
    expect(ep.handle(req as never, res as never)).toBe(true);
    expect(status).toBe(403);
    // DNS rebinding: من loopback لكن Host اسم ثاني
    status = 0;
    expect(ep.handle({ ...req, headers: { ...req.headers, host: "evil.example:1" }, socket: { remoteAddress: "127.0.0.1" } } as never, res as never)).toBe(true);
    expect(status).toBe(403);
    expect(ep.handle({ ...req, url: "/" } as never, res as never)).toBe(false);
  });

  it("مطابقة السماح التلقائي صارمة: اسم الخادم seework وأداة معروضة ومدخلاتها بأنواعها بس", () => {
    const tools = [
      { name: "delegate", description: "d", inputSchema: DELEGATE_TOOL_SCHEMA },
      { name: "update_plan", description: "p", inputSchema: { type: "object" as const, additionalProperties: false as const, required: ["steps"], properties: {
        steps: { type: "array" as const, description: "s", items: { type: "object" as const, description: "x", additionalProperties: false as const, required: ["step", "status"],
          properties: { step: { type: "string" as const, description: "t" }, status: { type: "string" as const, enum: ["pending", "in_progress", "completed"], description: "u" } } } },
      } } },
    ];
    const match = (raw: unknown) => seeworkToolCall({ toolCallId: "c", rawInput: raw }, tools);
    const args = { engine: "codex", task: "x" };
    expect(match({ ServerName: "seework", ToolName: "delegate", Arguments: args })).toBe("delegate");
    expect(match({ ServerName: "seework", ToolName: "delegate", Arguments: { ...args, mode: "review" } })).toBe("delegate");
    expect(match({ ServerName: "seework", ToolName: "update_plan", Arguments: { steps: [{ step: "a", status: "pending" }] } })).toBe("update_plan");
    // صيغة Cursor
    expect(match({ providerIdentifier: "seework", toolName: "delegate", args })).toBe("delegate");
    expect(match({ providerIdentifier: "seework", toolName: "update_plan", args: { steps: [{ step: "a", status: "completed" }] } })).toBe("update_plan");
    for (const raw of [
      { providerIdentifier: "SeeWork", toolName: "delegate", args },
      { providerIdentifier: "other", toolName: "delegate", args },
      { providerIdentifier: "seework", toolName: "proc_start", args: { command: "x" } },
      { providerIdentifier: "seework", toolName: "delegate", args: { ...args, command: "x" } },
      { providerIdentifier: "seework", toolName: "delegate" },
      // خلط الصيغتين ما يمر
      { providerIdentifier: "seework", ToolName: "delegate", Arguments: args },
      { ServerName: "SeeWork", ToolName: "delegate", Arguments: args },
      { ServerName: "seework-evil", ToolName: "delegate", Arguments: args },
      { ServerName: "seework", ToolName: "delegate2", Arguments: args },
      // أداة ما انعرضت لهذي الجلسة
      { ServerName: "seework", ToolName: "proc_start", Arguments: { command: "x" } },
      { ServerName: "seework", ToolName: "delegate", Arguments: { ...args, command: "rm -rf /" } },
      { ServerName: "seework", ToolName: "delegate", Arguments: { ...args, mode: "other" } },
      { ServerName: "seework", ToolName: "delegate", Arguments: { engine: 5, task: "x" } },
      { ServerName: "seework", ToolName: "delegate", Arguments: { engine: "codex" } },
      { ServerName: "seework", ToolName: "update_plan", Arguments: { steps: [{ step: "a", status: "done" }] } },
      { ServerName: "seework", ToolName: "update_plan", Arguments: { steps: [{ step: "a", status: "pending", extra: 1 }] } },
      { ServerName: "seework", ToolName: "delegate" },
      args,
      null,
    ]) expect(match(raw)).toBeNull();
  });

});
