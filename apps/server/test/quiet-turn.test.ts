import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { MAX_QUEUE, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent, type SessionInfo } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";
import { quietLimits } from "../src/sessionQuiet.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const servers: ServerHandle[] = [];

const realLimits = { ...quietLimits };
beforeEach(() => {
  Object.assign(quietLimits, { modelMs: 80, toolMs: 600 });
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-quiet-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-quiet-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-quiet-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  Object.assign(quietLimits, realLimits);
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, what = "الشرط") {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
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
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  send({ type: "start-session", cwd: projectDir, isolation: "direct" });
  await waitFor(() => got.some((e) => e.type === "session"), "الجلسة");
  const id = got.find((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session")!.session.id;
  const info = (): SessionInfo => got.filter((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session" && e.session.id === id).at(-1)!.session;
  const errors = () => got.filter((e): e is Extract<ServerEvent, { type: "error" }> => e.type === "error").map((e) => e.message);
  return { ws, send, id, info, errors, got, a: adapters[0]! };
}

describe("دور شغّال وما يوصل منه شي", () => {
  const start = async () => {
    const c = await boot();
    c.send({ type: "prompt", sessionId: c.id, text: "سو المهمة" });
    await waitFor(() => c.a.sent.length === 1 && c.info().status === "running", "الدور شغّال");
    return c;
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("ينبّه بعد المهلة والدور يبقى شغّال، وأي نشاط يلغي التنبيه", async () => {
    const c = await start();
    await waitFor(() => c.info().quietSince !== undefined, "التنبيه");
    expect(c.info().status).toBe("running");
    expect(c.info().quietSince).toBeLessThan(Date.now());
    c.a.host.onText("رجعت");
    await waitFor(() => c.info().quietSince === undefined, "انلغى");
    c.a.host.onTurnDone({ isError: false });
    await waitFor(() => c.info().status === "idle", "انتهى");
    await sleep(200);
    expect(c.info().quietSince).toBeUndefined();
  });

  it("الأداة الشغّالة لها مهلة أطول", async () => {
    Object.assign(quietLimits, { modelMs: 80, toolMs: 5000 });
    const c = await start();
    c.a.host.onToolUse("Bash", "pnpm build");
    await waitFor(() => c.got.some((e) => e.type === "tool-use"), "الأداة");
    await waitFor(() => c.info().quietSince === undefined, "بدون تنبيه");
    await sleep(400);
    expect(c.info().quietSince).toBeUndefined();
  });

  it("انتظار الشبكة ما ينحسب سكوت", async () => {
    const c = await start();
    c.a.host.onNetwork!(true);
    await waitFor(() => c.info().networkWait === true, "ينتظر الشبكة");
    await sleep(300);
    expect(c.info().quietSince).toBeUndefined();
  });
});
