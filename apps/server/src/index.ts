import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientCommand, ServerEvent } from "@sanad/shared";
import { Session } from "./session.js";

const PORT = Number(process.env.SANAD_PORT ?? 4317);
// نستمع على الجهاز المحلي فقط: الخادم يقدر ينفّذ أوامر على جهازك
const HOST = process.env.SANAD_HOST ?? "127.0.0.1";

const sessions = new Map<string, Session>();
const clients = new Set<WebSocket>();

const broadcast = (event: ServerEvent) => {
  const data = JSON.stringify(event);
  for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(data);
};

const wss = new WebSocketServer({
  host: HOST,
  port: PORT,
  // نرفض الاتصالات من مواقع غريبة؛ أي صفحة في متصفحك تقدر تحاول تتصل بـ localhost
  verifyClient: ({ origin }: { origin?: string }) =>!origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || origin.startsWith("tauri://"),
});

wss.on("connection", (ws) => {
  clients.add(ws);
  for (const s of sessions.values()) ws.send(JSON.stringify({ type: "session", session: s.info() } satisfies ServerEvent));

  ws.on("message", (raw) => {
    let cmd: ClientCommand;
    try {
      cmd = JSON.parse(raw.toString());
    } catch {
      return;
    }
    try {
      handle(cmd);
    } catch (err) {
      ws.send(JSON.stringify({ type: "error", message: (err as Error).message } satisfies ServerEvent));
    }
  });
  ws.on("close", () => clients.delete(ws));
});

function handle(cmd: ClientCommand) {
  if (cmd.type === "start-session") {
    const cwd = path.resolve(cmd.cwd);
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`المجلد غير موجود: ${cwd}`);
    const s = new Session(cwd, broadcast);
    sessions.set(s.id, s);
    broadcast({ type: "session", session: s.info() });
    return;
  }

  const s = sessions.get(cmd.sessionId);
  if (!s) throw new Error("الجلسة غير موجودة");
  switch (cmd.type) {
    case "prompt":
      return s.send(cmd.text);
    case "approve":
      return s.approve(cmd.id);
    case "reject":
      return s.reject(cmd.id, cmd.reason);
    case "interrupt":
      return void s.interrupt();
  }
}

const shutdown = () => {
  for (const s of sessions.values()) s.close();
  wss.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(`سند: الخادم يعمل على ws://${HOST}:${PORT}`);
