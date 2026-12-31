import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { startServer } from "../src/server.js";
import { firstPrompt } from "../src/serverSession.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-first-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-first-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-first-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}

type Start = Extract<ClientCommand, { type: "start-session" }>;

describe("الرسالة الأولى في start-session: شكلها", () => {
  const base: Start = { type: "start-session", cwd: "x" };
  it("بدون رسالة = undefined، والمرفقات الافتراضية فاضية", () => {
    expect(firstPrompt(base)).toBeUndefined();
    expect(firstPrompt({ ...base, prompt: { text: "ابدأ" } })).toEqual({ text: "ابدأ", attachments: [] });
  });
  it("شكل غلط أو مع مهمة يُرفض برسالة عربية", () => {
    expect(() => firstPrompt({ ...base, prompt: "نص" as never })).toThrow("الرسالة الأولى غير صالحة.");
    expect(() => firstPrompt({ ...base, prompt: { text: 5 } as never })).toThrow("الرسالة الأولى غير صالحة.");
    expect(() => firstPrompt({ ...base, prompt: { text: "x", attachments: "a" } as never })).toThrow("مرفقات الرسالة الأولى غير صالحة.");
    expect(() => firstPrompt({ ...base, prompt: { text: "x" }, task: { id: "t" } })).toThrow(/جلسة المهمة/);
    expect(() => firstPrompt({ ...base, prompt: { text: "  " } })).toThrow("الرسالة فارغة.");
  });
});

describe("start-session برسالة أولى عبر الخادم", () => {
  it("الجلسة تبدأ وتنرسل لها الرسالة ويوصل التأكيد بنفس clientId؛ والرفض يرجع error بنفس المعرّف", async () => {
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
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
      const got: ServerEvent[] = [];
      ws.on("message", (m) => got.push(JSON.parse(m.toString())));
      await new Promise((r) => ws.once("open", r));
      const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
      const sessions = () => got.filter((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session");

      send({ type: "start-session", cwd: projectDir, isolation: "direct", prompt: { text: "راجع الكود" }, clientId: "c1" });
      await waitFor(() => got.some((e) => e.type === "prompt-ack" && e.clientId === "c1"));
      const ack = got.find((e): e is Extract<ServerEvent, { type: "prompt-ack" }> => e.type === "prompt-ack" && e.clientId === "c1")!;
      expect(adapters).toHaveLength(1);
      expect(adapters[0]!.sent).toEqual(["راجع الكود"]);
      // التأكيد للجلسة الجديدة نفسها، وبثّها وصل قبله
      expect(sessions().some((e) => e.session.id === ack.sessionId)).toBe(true);

      // شكل غلط: يُرفض قبل ما تنشأ أي جلسة، والخطأ يحمل نفس المعرّف (الواجهة تبقي النص)
      const before = sessions().length;
      send({ type: "start-session", cwd: projectDir, isolation: "direct", prompt: { text: 5 } as never, clientId: "c2" });
      await waitFor(() => got.some((e) => e.type === "error" && e.clientId === "c2"));
      expect(got.find((e) => e.type === "error" && e.clientId === "c2")).toMatchObject({ message: "الرسالة الأولى غير صالحة." });
      expect(sessions().length).toBe(before);
      expect(adapters).toHaveLength(1);

      // رسالة فاضية: تُرفض قبل الجلسة بنفس المعرّف، فما تبقى محادثة فاضية
      send({ type: "start-session", cwd: projectDir, isolation: "direct", prompt: { text: "  " }, clientId: "c3" });
      await waitFor(() => got.some((e) => e.type === "error" && e.clientId === "c3"));
      expect(got.find((e) => e.type === "error" && e.clientId === "c3")).toMatchObject({ message: "الرسالة فارغة." });
      expect(sessions().length).toBe(before);
      ws.close();
    } finally {
      await h.stop();
    }
  });
});
