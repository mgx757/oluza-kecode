import { CLIENT_LOG_LIMIT_PER_MIN, createRateLimiter, type ClientCommand } from "@seework/shared";

type LogCommand = Extract<ClientCommand, { type: "client-log" }>;

const limiter = createRateLimiter(CLIENT_LOG_LIMIT_PER_MIN, 60_000);
/** أخطاء حصلت قبل الاتصال (أو أثناء انقطاعه): نحتفظ بآخر عدد قليل ونرسلها عند الاتصال */
const MAX_QUEUE = 10;
const queue: LogCommand[] = [];
let sink: ((cmd: ClientCommand) => void) | null = null;

/** يربط/يفك قناة الإرسال (WebSocket). عند الربط نفرّغ ما تجمّع */
export function setClientLogSink(fn: ((cmd: ClientCommand) => void) | null) {
  sink = fn;
  while (sink && queue.length) sink(queue.shift()!);
}

/** يرسل خطأ للخادم ليُسجَّل بالمصدر ui. الحد: CLIENT_LOG_LIMIT_PER_MIN في الدقيقة، والزائد يُهمل */
export function reportClientError(origin: string, error: unknown, extra?: { level?: "warn" | "error"; stack?: string }) {
  if (!limiter.allow()) return;
  const e = error as { name?: string; message?: string; stack?: string } | null;
  const message = e && typeof e === "object" && "message" in e ? `${e.name ?? "Error"}: ${e.message}` : String(error);
  const cmd: LogCommand = { type: "client-log", level: extra?.level ?? "error", origin, message: message.slice(0, 1000), stack: (extra?.stack ?? e?.stack)?.slice(0, 4000) };
  if (sink) sink(cmd);
  else {
    queue.push(cmd);
    if (queue.length > MAX_QUEUE) queue.shift();
  }
}

/** يسجّل مستمعي window.onerror وunhandledrejection؛ يُستدعى مرة واحدة عند تشغيل التطبيق */
export function installGlobalErrorHandlers() {
  window.addEventListener("error", (ev) => {
    // أخطاء تحميل الموارد (img وscript) ما فيها error ولا message مفيد
    if (!ev.error && !ev.message) return;
    reportClientError("window.onerror", ev.error ?? ev.message, { stack: ev.error?.stack ?? `${ev.filename}:${ev.lineno}:${ev.colno}` });
  });
  window.addEventListener("unhandledrejection", (ev) => reportClientError("unhandledrejection", ev.reason));
}
