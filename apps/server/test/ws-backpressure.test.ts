import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type HistoryEvent, type ServerEvent } from "@kecode/shared";
import { Logger, scope, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { WsClient, type WsLimits } from "../src/wsClient.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
const servers: ServerHandle[] = [];
const sockets: WebSocket[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-bp-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "kecode-bp-proj-"));
  process.env.KECODE_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: path.join(dataDir, "logs"), level: "debug", console: false }));
});
afterEach(async () => {
  vi.useRealTimers();
  for (const ws of sockets.splice(0)) ws.terminate();
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, projectDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  expect(cond()).toBe(true);
}

/** مقبس وهمي: bufferedAmount نتحكم فيه، وكل ما انرسل يتسجّل */
class FakeSocket {
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent: (ServerEvent & { seq?: number })[] = [];
  terminated = false;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  terminate() {
    this.terminated = true;
    this.readyState = 3;
  }
}

const limits: WsLimits = { highWater: 1000, lowWater: 100, drainCheckMs: 50, maxLagMs: 5000, maxPendingBytes: 10_000 };
const note = (seq: number): HistoryEvent => ({ type: "notice", sessionId: "s1", text: `n${seq}`, seq });

describe("الضغط لكل اتصال (WsClient)", () => {
  it("فوق الحد يتعلّم متأخر: أحداث الجلسة تنعاد من المخزن، اللقطات الأحدث بس، ومقاطع الطرفية تنضم", () => {
    vi.useFakeTimers();
    const store: HistoryEvent[] = [];
    const ws = new FakeSocket();
    const c = new WsClient(ws as never, 1, limits, (_id, seq) => ({ events: store.filter((e) => e.seq! > seq), lastSeq: store.at(-1)?.seq ?? 0 }), scope("ws"));
    c.markReady();
    const push = (e: HistoryEvent) => {
      store.push(e);
      c.deliver(e, JSON.stringify(e));
    };
    push(note(1));
    ws.bufferedAmount = 5000;
    push(note(2));
    expect(c.isLagging).toBe(true);
    for (let i = 3; i <= 10; i++) push(note(i));
    const session = (status: string) => ({ type: "session", session: { id: "s1", status } }) as unknown as ServerEvent;
    for (const st of ["running", "awaiting-approval", "idle"]) c.deliver(session(st), JSON.stringify(session(st)));
    for (const d of ["a", "b", "c"]) c.deliver({ type: "terminal-output", terminalId: "t1", data: d }, "{}");
    c.deliver({ type: "terminal-exit", terminalId: "t1", code: 0 }, "{}");
    expect(ws.sent.map((e) => e.seq)).toEqual([1, 2]);
    // لسا ما فضى
    vi.advanceTimersByTime(200);
    expect(ws.sent).toHaveLength(2);
    ws.bufferedAmount = 0;
    vi.advanceTimersByTime(60);
    expect(c.isLagging).toBe(false);
    const after = ws.sent.slice(2);
    expect(after.filter((e) => e.seq !== undefined).map((e) => e.seq)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    const sessions = after.filter((e) => e.type === "session");
    expect(sessions).toHaveLength(1);
    expect((sessions[0] as unknown as { session: { status: string } }).session.status).toBe("idle");
    const term = after.filter((e) => e.type === "terminal-output");
    expect(term).toEqual([{ type: "terminal-output", terminalId: "t1", data: "abc" }]);
    // الخروج بعد المخرجات
    expect(after.findIndex((e) => e.type === "terminal-exit")).toBeGreaterThan(after.findIndex((e) => e.type === "terminal-output"));
    // حي من جديد
    push(note(11));
    expect(ws.sent.at(-1)?.seq).toBe(11);
  });

  it("متأخر فوق المهلة، أو المؤجّل فوق حده: ينقطع (والواجهة ترجع بـ resume)", () => {
    vi.useFakeTimers();
    const ws = new FakeSocket();
    const c = new WsClient(ws as never, 1, limits, () => ({ events: [], lastSeq: 0 }), scope("ws"));
    c.markReady();
    ws.bufferedAmount = 5000;
    c.deliver(note(1), "{}");
    vi.advanceTimersByTime(limits.maxLagMs + 100);
    expect(ws.terminated).toBe(true);

    const ws2 = new FakeSocket();
    const c2 = new WsClient(ws2 as never, 2, limits, () => ({ events: [], lastSeq: 0 }), scope("ws"));
    c2.markReady();
    ws2.bufferedAmount = 5000;
    c2.deliver(note(1), "{}");
    for (let i = 0; i < 20; i++) c2.deliver({ type: "error", message: "x" } as ServerEvent, "x".repeat(1000));
    expect(ws2.terminated).toBe(true);
  });

  it("فجوة ما تنسد بعد التأخر: resync بدل الأحداث", () => {
    vi.useFakeTimers();
    const ws = new FakeSocket();
    const c = new WsClient(ws as never, 1, limits, () => ({ events: null, lastSeq: 9 }), scope("ws"));
    c.markReady();
    ws.bufferedAmount = 5000;
    c.deliver(note(1), "{}");
    c.deliver(note(2), "{}");
    ws.bufferedAmount = 0;
    vi.advanceTimersByTime(60);
    expect(ws.sent.at(-1)).toEqual({ type: "resync", sessionId: "s1" });
  });
});

describe("عميل بطيء على خادم حقيقي", () => {
  it("عميل وقّف القراءة: يتأخر، وبعد ما يكمّل يلحق بكل الأحداث مرة وحدة بالترتيب", async () => {
    const adapters: FakeAdapter[] = [];
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [],
      createAdapter: () => { const a = new FakeAdapter(); adapters.push(a); return a; },
      wsLimits: { highWater: 256 * 1024, lowWater: 32 * 1024, drainCheckMs: 20 },
      replayLimits: { perSessionEvents: 50, perSessionBytes: 1e9, totalBytes: 1e9 },
    });
    servers.push(h);
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    sockets.push(ws);
    const got: (ServerEvent & { seq?: number })[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
    send({ type: "start-session", cwd: projectDir, isolation: "direct", engine: "claude-code" });
    await waitFor(() => got.some((e) => e.type === "session" && e.session.cwd === projectDir));
    const id = (got.find((e) => e.type === "session" && e.session.cwd === projectDir) as Extract<ServerEvent, { type: "session" }>).session.id;

    // العميل يوقف القراءة، والمحرّك يبث ~40MB
    const sock = (ws as unknown as { _socket: { pause(): void; resume(): void } })._socket;
    sock.pause();
    const big = "x".repeat(100 * 1024);
    for (let i = 0; i < 400; i++) adapters[0]!.host.onText(`${i}:${big}`);
    const logs = () => readdirSync(path.join(dataDir, "logs")).map((f) => readFileSync(path.join(dataDir, "logs", f), "utf8")).join("\n");
    await waitFor(() => logs().includes("اتصال متأخر؛ وقّفنا البث الحي عنه"));
    sock.resume();
    const seqs = () => got.filter((e) => typeof e.seq === "number" && (e as { sessionId?: string }).sessionId === id).map((e) => e.seq!);
    await waitFor(() => seqs().length >= 400, 60_000);
    const s = seqs();
    expect(s).toEqual(Array.from({ length: s.length }, (_, i) => s[0]! + i));
    expect(new Set(s).size).toBe(s.length);
    await waitFor(() => logs().includes("لحق الاتصال المتأخر"));
  }, 90_000);
});
