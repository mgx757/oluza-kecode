import { existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { ENGINES, type ClientCommand, type ServerEvent } from "@kecode/shared";
import { listDir } from "./dirs.js";
import { Session } from "./session.js";

const PORT = Number(process.env.KECODE_PORT ?? 4317);
// نستمع على الجهاز المحلي فقط: الخادم يقدر ينفّذ أوامر على جهازك
const HOST = process.env.KECODE_HOST ?? "127.0.0.1";

const sessions = new Map<string, Session>();
const clients = new Set<WebSocket>();

const broadcast = (event: ServerEvent) => {
  const data = JSON.stringify(event);
  for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(data);
};

// نفتح المنفذ بأنفسنا حتى نقدر نعيد المحاولة إذا كان محجوز مؤقتاً (مثلاً أثناء إعادة التشغيل التلقائي)
const http = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
  res.end("kecode server ok");
});

const wss = new WebSocketServer({
  server: http,
  // المرفقات تمر عبر هذا الاتصال كـ base64، فنرفع الحد فوق حجم أكبر ملف مسموح
  maxPayload: 64 * 1024 * 1024,
  // نرفض الاتصالات من مواقع غريبة؛ أي صفحة في متصفحك تقدر تحاول تتصل بـ localhost
  verifyClient: ({ origin }: { origin?: string }) =>!origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || origin.startsWith("tauri://"),
});

const MAX_RETRIES = 20;
let attempt = 0;

http.on("error", (err: NodeJS.ErrnoException) => {
  // النسخة السابقة من الخادم ممكن لسا ماسكة المنفذ لثواني بعد إعادة التشغيل، فننتظر بدل ما نطيح
  if (err.code === "EADDRINUSE" && attempt < MAX_RETRIES) {
    attempt++;
    if (attempt === 1) console.warn(`Kecode: المنفذ ${PORT} مشغول، أعيد المحاولة…`);
    setTimeout(() => http.listen(PORT, HOST), 500);
    return;
  }
  if (err.code === "EADDRINUSE" || err.code === "EACCES") {
    console.error(`Kecode: المنفذ ${PORT} مستخدم أو محجوز من النظام.`);
    console.error(`  لمعرفة من يستخدمه: netstat -ano | findstr ${PORT}`);
    console.error(`  أو جرّب منفذ ثاني: KECODE_PORT=7431 وVITE_KECODE_WS=ws://127.0.0.1:7431`);
  } else console.error("Kecode: خطأ في الخادم:", err);
  process.exit(1);
});

// مكتبة ws تعيد بث أخطاء المنفذ هنا؛ نعالجها فوق في http فنتجاهلها هنا حتى ما تتحول لخطأ غير معالج
wss.on("error", () => {});

http.on("listening", () => console.log(`Kecode: الخادم يعمل على ws://${HOST}:${PORT}`));
http.listen(PORT, HOST);

// نسجّل الأخطاء غير المتوقعة بدل ما يطيح الخادم بصمت وتنقطع كل الجلسات
process.on("uncaughtException", (err) => console.error("Kecode: خطأ غير متوقع:", err));
process.on("unhandledRejection", (err) => console.error("Kecode: وعد مرفوض:", err));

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
    const reply = (e: ServerEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(e));
    handle(cmd, reply).catch((err) => {
      const sessionId = "sessionId" in cmd ? cmd.sessionId : undefined;
      reply({ type: "error", sessionId, message: (err as Error).message });
    });
  });
  ws.on("close", () => clients.delete(ws));
});

async function handle(cmd: ClientCommand, reply: (e: ServerEvent) => void) {
  if (cmd.type === "list-dir") {
    // نرد على اللي طلب فقط، ما نبث لكل النوافذ
    return reply(await listDir(cmd.path));
  }

  if (cmd.type === "start-session") {
    const cwd = path.resolve(cmd.cwd);
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`المجلد غير موجود: ${cwd}`);
    const engine = cmd.engine ?? "claude-code";
    const info = ENGINES.find((e) => e.id === engine);
    if (!info?.available) throw new Error(`المحرّك ${info?.label ?? engine} غير مدعوم بعد`);
    const s = new Session(cwd, broadcast, engine);
    sessions.set(s.id, s);
    broadcast({ type: "session", session: s.info() });
    return;
  }

  const s = sessions.get(cmd.sessionId);
  if (!s) throw new Error("الجلسة غير موجودة");
  switch (cmd.type) {
    case "prompt":
      return s.send(cmd.text, cmd.attachments);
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
  for (const ws of clients) ws.terminate();
  wss.close();
  // نقفل المنفذ فوراً حتى تقدر النسخة الجديدة تفتحه
  http.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

