import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@kecode/shared";
import { Logger, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
const servers: ServerHandle[] = [];
const sockets: WebSocket[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-resume-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "kecode-resume-proj-"));
  process.env.KECODE_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: path.join(dataDir, "logs"), level: "debug", console: false }));
});
afterEach(async () => {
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

type Ev = ServerEvent & { seq?: number };
async function connect(h: ServerHandle) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  sockets.push(ws);
  const got: Ev[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString()) as Ev));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"));
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const epoch = (got.find((e) => e.type === "sync") as Extract<ServerEvent, { type: "sync" }>).epoch;
  return { ws, got, send, epoch };
}

/** أرقام seq لأحداث جلسة بترتيب وصولها */
const seqsOf = (got: Ev[], sessionId: string) => got.filter((e) => typeof e.seq === "number" && (e as { sessionId?: string }).sessionId === sessionId).map((e) => e.seq!);
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

async function startSession(c: Awaited<ReturnType<typeof connect>>) {
  c.send({ type: "start-session", cwd: projectDir, isolation: "direct", engine: "claude-code" });
  await waitFor(() => c.got.some((e) => e.type === "session" && e.session.cwd === projectDir));
  return (c.got.find((e) => e.type === "session" && e.session.cwd === projectDir) as Extract<ServerEvent, { type: "session" }>).session.id;
}

describe("resume بعد الانقطاع", () => {
  it("انقطاع في نص دور شغّال ثم رجوع: كل حدث يوصل مرة وحدة بالترتيب، حتى مع أحداث حية وقت الإعادة", async () => {
    const { h, adapters } = await boot();
    const a = await connect(h);
    const id = await startSession(a);
    const host = adapters[0]!.host;
    a.send({ type: "load-history", sessionId: id });
    await waitFor(() => a.got.some((e) => e.type === "history"));
    // الدور شغّال: المحرّك يبث نص كل 2ms طول الاختبار
    let n = 0;
    const timer = setInterval(() => host.onText(`chunk ${++n}`), 2);
    try {
      await waitFor(() => seqsOf(a.got, id).length >= 20);
      a.ws.terminate();
      const seen = seqsOf(a.got, id);
      const lastSeq = seen.at(-1)!;
      // أحداث تفوت وهو مقطوع
      await new Promise((r) => setTimeout(r, 60));
      const b = await connect(h);
      expect(b.epoch).toBe(a.epoch);
      b.send({ type: "resume", sessions: [{ sessionId: id, lastSeq }] });
      await waitFor(() => b.got.some((e) => e.type === "resumed"));
      // أحداث حية بعد الإعادة
      await new Promise((r) => setTimeout(r, 60));
      clearInterval(timer);
      await new Promise((r) => setTimeout(r, 30));
      const after = seqsOf(b.got, id);
      const all = [...seen, ...after];
      expect(all).toEqual(range(1, all.length));
      expect(after.length).toBeGreaterThan(20);
      const resumed = b.got.find((e) => e.type === "resumed") as Extract<ServerEvent, { type: "resumed" }>;
      expect(resumed.lastSeq).toBeGreaterThan(lastSeq);
      // كل اللي قبل «resumed» إعادة، واللي بعده حي، وبدون فجوة بينهم
      const at = b.got.indexOf(resumed);
      const replayed = b.got.slice(0, at).filter((e) => e.seq !== undefined).map((e) => e.seq!);
      expect(replayed.at(-1)).toBe(resumed.lastSeq);
    } finally {
      clearInterval(timer);
    }
  });

  it("الإعادة من القرص لما ما تكفي الذاكرة، وفجوة ما تنسد → resync، وlastSeq أكبر من الموجود → resync", async () => {
    const { h, adapters } = await boot({ replayLimits: { perSessionEvents: 5, perSessionBytes: 1e9, totalBytes: 1e9 } });
    const a = await connect(h);
    const id = await startSession(a);
    for (let i = 0; i < 30; i++) adapters[0]!.host.onText(`t${i}`);
    const b = await connect(h);
    b.send({ type: "resume", sessions: [{ sessionId: id, lastSeq: 3 }] });
    await waitFor(() => b.got.some((e) => e.type === "resumed"));
    const last = (b.got.find((e) => e.type === "resumed") as Extract<ServerEvent, { type: "resumed" }>).lastSeq;
    expect(seqsOf(b.got, id)).toEqual(range(4, last));

    b.send({ type: "resume", sessions: [{ sessionId: id, lastSeq: last + 50 }] });
    await waitFor(() => b.got.some((e) => e.type === "resync"));

    // سطر في النص تلف على القرص (والذاكرة ما تغطيه)
    const file = readdirSync(path.join(dataDir, "sessions")).find((f) => f.endsWith(".jsonl"))!;
    const full = path.join(dataDir, "sessions", file);
    const lines = readFileSync(full, "utf8").split("\n");
    lines[5] = "{broken";
    writeFileSync(full, lines.join("\n"));
    const c = await connect(h);
    c.send({ type: "resume", sessions: [{ sessionId: id, lastSeq: 2 }] });
    await waitFor(() => c.got.some((e) => e.type === "resync"));
    expect(c.got.some((e) => e.type === "resumed")).toBe(false);
  });

  it("الخادم أعاد التشغيل: epoch جديد", async () => {
    const first = await boot();
    const a = await connect(first.h);
    await first.h.stop();
    const second = await boot();
    const b = await connect(second.h);
    expect(a.epoch).toBeTruthy();
    expect(b.epoch).not.toBe(a.epoch);
  });

  it("أكثر من تبويب على نفس الجلسة: كل واحد ياخذ كل حدث مرة وحدة، والسجل يغطي لين lastSeq", async () => {
    const { h, adapters } = await boot();
    const a = await connect(h);
    const id = await startSession(a);
    const b = await connect(h);
    const host = adapters[0]!.host;
    for (let i = 0; i < 10; i++) host.onText(`x${i}`);
    b.send({ type: "load-history", sessionId: id });
    await waitFor(() => b.got.some((e) => e.type === "history"));
    const hist = b.got.find((e) => e.type === "history") as Extract<ServerEvent, { type: "history" }>;
    for (let i = 0; i < 10; i++) host.onText(`y${i}`);
    await waitFor(() => seqsOf(a.got, id).length >= 20);
    await waitFor(() => seqsOf(b.got, id).length >= 10);
    const total = seqsOf(a.got, id).at(-1)!;
    expect(seqsOf(a.got, id)).toEqual(range(1, total));
    // B: الأحداث الحية بعد اتصاله (قبل السجل) ثم بعد السجل، وكل رقم مرة وحدة
    const bLive = seqsOf(b.got, id);
    expect(new Set(bLive).size).toBe(bLive.length);
    const covered = new Set([...hist.events.map((e) => e.seq!), ...bLive]);
    expect([...covered].sort((x, y) => x - y)).toEqual(range(1, total));
    expect(hist.lastSeq).toBe(hist.events.filter((e) => e.seq !== undefined).at(-1)?.seq);
  });
});
