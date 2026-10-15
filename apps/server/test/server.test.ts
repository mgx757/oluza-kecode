import net from "node:net";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ServerEvent } from "@kecode/shared";
import { startServer } from "../src/server.js";

const canListen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });

async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}

describe("startServer", () => {
  it("بعد stop() المنفذ يتحرر", async () => {
    const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [] });
    expect(h.port).toBeGreaterThan(0);
    expect(await canListen(h.port)).toBe(false);

    // اتصال مفتوح لا يمنع الإغلاق
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
    await new Promise((r) => ws.once("open", r));

    await h.stop();
    await h.stop(); // آمن الاستدعاء مرتين
    expect(await canListen(h.port)).toBe(true);
  });

  it("يرسل engines-status عند الاتصال، ويعيد الفحص عند check-engines", async () => {
    let calls = 0;
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [{ engine: "claude-code", state: "ready", version: `1.0.${++calls}` }],
    });
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    await waitFor(() => got.some((e) => e.type === "engines-status"));

    ws.send(JSON.stringify({ type: "check-engines" }));
    await waitFor(() => got.filter((e) => e.type === "engines-status").length === 2);
    expect(calls).toBe(2);
    await h.stop();
  });

  it("start-session يُرفض برسالة عربية لما Claude غير مثبّت", async () => {
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [{ engine: "claude-code", state: "not-installed", installCommand: "install-claude" }],
    });
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "start-session", cwd: process.cwd() }));
    await waitFor(() => got.some((e) => e.type === "error"));
    const err = got.find((e): e is Extract<ServerEvent, { type: "error" }> => e.type === "error")!;
    expect(err.message).toContain("غير مثبّت");
    expect(err.message).toContain("install-claude");
    expect(got.some((e) => e.type === "session")).toBe(false);
    await h.stop();
  });
});
