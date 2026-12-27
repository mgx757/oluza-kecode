import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { CommandDedupe, validMsgId } from "../src/commandDedupe.js";
import { Logger, setLogger } from "../src/log.js";
import { STALE_DECISION, startServer, type ServerHandle } from "../src/server.js";
import { Heartbeat } from "../src/wsHeartbeat.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
const servers: ServerHandle[] = [];
const sockets: WebSocket[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-dedupe-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-dedupe-proj-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: path.join(dataDir, "logs"), level: "debug", console: false }));
});
afterEach(async () => {
  vi.useRealTimers();
  for (const ws of sockets.splice(0)) ws.terminate();
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, projectDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  expect(cond()).toBe(true);
}

async function boot(opts: Partial<Parameters<typeof startServer>[0]> = {}) {
  const adapters: FakeAdapter[] = [];
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => { const a = new FakeAdapter(); adapters.push(a); return a; }, ...opts });
  servers.push(h);
  return { h, adapters };
}

async function connect(h: ServerHandle, opts: { pong?: boolean } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  sockets.push(ws);
  const got: ServerEvent[] = [];
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  ws.on("message", (m) => {
    const e = JSON.parse(m.toString()) as ServerEvent;
    got.push(e);
    if (e.type === "ping" && opts.pong !== false) send({ type: "pong" });
  });
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"));
  return { ws, got, send };
}

async function sessionWithRequest() {
  const { h, adapters } = await boot();
  const a = await connect(h);
  a.send({ type: "start-session", cwd: projectDir, isolation: "direct", engine: "claude-code" });
  await waitFor(() => a.got.some((e) => e.type === "session" && e.session.cwd === projectDir));
  const id = (a.got.find((e) => e.type === "session" && e.session.cwd === projectDir) as Extract<ServerEvent, { type: "session" }>).session.id;
  return { h, a, id, adapter: adapters[0]! };
}

const acks = (got: ServerEvent[], clientMsgId: string) => got.filter((e): e is Extract<ServerEvent, { type: "ack" }> => e.type === "ack" && e.clientMsgId === clientMsgId);

describe("الأوامر بدون تكرار (clientMsgId)", () => {
  it("موافقة انرسلت مرتين بنفس clientMsgId (بعد انقطاع، من اتصال جديد) تنفّذ مرة وحدة", async () => {
    const { h, a, id, adapter } = await sessionWithRequest();
    const decisions: unknown[] = [];
    void adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "echo hi" }, signal: new AbortController().signal }).then((d) => decisions.push(d));
    await waitFor(() => a.got.some((e) => e.type === "tool-request"));
    const reqId = (a.got.find((e) => e.type === "tool-request") as Extract<ServerEvent, { type: "tool-request" }>).request.id;
    const cmd: ClientCommand = { type: "approve", sessionId: id, id: reqId, clientMsgId: "tab-1:7" };
    a.send(cmd);
    a.send(cmd);
    await waitFor(() => acks(a.got, "tab-1:7").length === 2);
    // انقطع ورجع وأرسله مرة ثالثة
    const b = await connect(h);
    b.send(cmd);
    await waitFor(() => acks(b.got, "tab-1:7").length === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(decisions).toHaveLength(1);
    expect(a.got.filter((e) => e.type === "approval-resolved")).toHaveLength(1);
    expect(acks(a.got, "tab-1:7").every((x) => x.ok)).toBe(true);
    expect(acks(b.got, "tab-1:7")[0]).toMatchObject({ ok: true });
  });

  it("رسالة مكررة: رسالة وحدة في الجلسة، وprompt-ack وack للنسختين", async () => {
    const { a, id, adapter } = await sessionWithRequest();
    const cmd: ClientCommand = { type: "prompt", sessionId: id, text: "hello", clientId: "tab-1:9", clientMsgId: "tab-1:9" };
    a.send(cmd);
    a.send(cmd);
    await waitFor(() => acks(a.got, "tab-1:9").length === 2);
    expect(adapter.sent).toEqual(["hello"]);
    expect(a.got.filter((e) => e.type === "user-text")).toHaveLength(1);
    expect(a.got.filter((e) => e.type === "prompt-ack" && e.clientId === "tab-1:9")).toHaveLength(2);
  });

  it("قرار وصل بعد ما انحل الطلب (تبويب ثاني وافق): خطأ واضح للطالب بس، بدون انهيار", async () => {
    const { h, a, id, adapter } = await sessionWithRequest();
    void adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "echo hi" }, signal: new AbortController().signal });
    await waitFor(() => a.got.some((e) => e.type === "tool-request"));
    const reqId = (a.got.find((e) => e.type === "tool-request") as Extract<ServerEvent, { type: "tool-request" }>).request.id;
    const b = await connect(h);
    b.send({ type: "approve", sessionId: id, id: reqId, clientMsgId: "tab-b:1" });
    await waitFor(() => acks(b.got, "tab-b:1").length === 1);
    a.send({ type: "reject", sessionId: id, id: reqId, clientMsgId: "tab-a:1" });
    await waitFor(() => acks(a.got, "tab-a:1").length === 1);
    expect(acks(a.got, "tab-a:1")[0]).toEqual({ type: "ack", clientMsgId: "tab-a:1", ok: false, error: STALE_DECISION, code: "stale" });
    // ما فيه خطأ منشور للجلسة، والقرار الأول هو اللي انحسب
    expect([...a.got, ...b.got].some((e) => e.type === "error")).toBe(false);
    expect(a.got.filter((e) => e.type === "approval-resolved")).toEqual([expect.objectContaining({ approved: true })]);
    // بعد انتهاء الدور (إيقاف): نفس الشي للجواب
    a.send({ type: "answer", sessionId: id, id: "gone", answers: {}, clientMsgId: "tab-a:2" });
    await waitFor(() => acks(a.got, "tab-a:2").length === 1);
    expect(acks(a.got, "tab-a:2")[0]).toMatchObject({ ok: false, code: "stale" });
  });

  it("CommandDedupe: نافذة زمنية، والمكرر وهو شغّال ينتظر ردود الأصل", () => {
    let now = 0;
    const d = new CommandDedupe(1000, 100, () => now);
    const late: unknown[] = [];
    expect(d.begin("x", () => {})).toBe("new");
    expect(d.begin("x", (r) => late.push(...r))).toBe("duplicate");
    d.record("x", { type: "ack", clientMsgId: "x", ok: true });
    d.record("x", { type: "session-deleted", sessionId: "s" });
    d.finish("x");
    expect(late).toEqual([{ type: "ack", clientMsgId: "x", ok: true }]);
    now = 2000;
    expect(d.begin("y", () => {})).toBe("new");
    expect(d.size).toBe(1);
    expect(d.begin("x", () => {})).toBe("new");
    expect(validMsgId("a".repeat(101))).toBeNull();
    expect(validMsgId("ok\u0000")).toBeNull();
    expect(validMsgId(5)).toBeNull();
  });
});

describe("النبض", () => {
  it("بمؤقّتات وهمية: ping كل 20 ثانية، وقطع بعد 40 بدون pong، وpong يمدد", () => {
    vi.useFakeTimers();
    let now = 0;
    const pings: number[] = [];
    let dead = -1;
    const hb = new Heartbeat(() => pings.push(now), (silent) => (dead = silent), { intervalMs: 20_000, timeoutMs: 40_000 }, () => now);
    hb.start();
    const step = (ms: number) => {
      now += ms;
      vi.advanceTimersByTime(ms);
    };
    step(20_000);
    expect(pings).toEqual([20_000]);
    step(10_000);
    hb.alive();
    step(10_000);
    step(20_000);
    expect(pings).toEqual([20_000, 40_000, 60_000]);
    expect(dead).toBe(-1);
    step(20_000);
    expect(dead).toBe(50_000);
    step(60_000);
    expect(pings).toHaveLength(3);
  });

  it("خادم حقيقي: عميل ما يرد pong ينقطع، والعميل اللي يرد يبقى", async () => {
    const { h } = await boot({ heartbeat: { intervalMs: 40, timeoutMs: 120 } });
    const silent = await connect(h, { pong: false });
    const alive = await connect(h);
    let closed = false;
    silent.ws.on("close", () => (closed = true));
    await waitFor(() => closed, 3000);
    await new Promise((r) => setTimeout(r, 300));
    expect(alive.ws.readyState).toBe(WebSocket.OPEN);
    expect(alive.got.filter((e) => e.type === "ping").length).toBeGreaterThan(3);
  });
});
