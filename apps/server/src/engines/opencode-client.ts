import type { ScopedLogger } from "../log.js";
import { clip } from "../log.js";
import type { OpenCodeEvent } from "./opencode-protocol.js";

/**
 * عميل HTTP لـ `opencode serve` على 127.0.0.1 فقط: Basic بالمستخدم opencode وكلمة سر العملية.
 * كلمة السر في الذاكرة بس: ما تنكتب في السجل ولا في رسائل الخطأ ولا في سطر الأمر.
 */

/** خطأ HTTP من OpenCode: status والوسم (_tag مثل SessionNotFoundError) والرسالة */
export class OpenCodeHttpError extends Error {
  constructor(
    readonly status: number,
    readonly tag: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = "OpenCodeHttpError";
  }
}

type Query = Record<string, string | undefined>;

export class OpenCodeClient {
  private readonly auth: string;

  constructor(
    readonly baseUrl: string,
    password: string,
    private readonly log?: ScopedLogger,
  ) {
    this.auth = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  }

  /** طلب JSON. 204 = undefined. أي رد غير 2xx يرمي OpenCodeHttpError */
  async request<T>(method: string, path: string, opts: { body?: unknown; query?: Query; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 30_000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const res = await fetch(url, {
      method,
      headers: { authorization: this.auth, ...(opts.body !== undefined ? { "content-type": "application/json" } : {}), accept: "application/json" },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal,
      redirect: "error",
    });
    const text = await res.text();
    if (!res.ok) {
      let tag: string | undefined;
      let message = text;
      try {
        const j = JSON.parse(text) as { _tag?: unknown; message?: unknown };
        if (typeof j._tag === "string") tag = j._tag;
        if (typeof j.message === "string") message = j.message;
      } catch {
        /* رد مو JSON */
      }
      throw new OpenCodeHttpError(res.status, tag, `${method} ${path} → ${res.status}${tag ? ` ${tag}` : ""}: ${clip(message, 300)}`);
    }
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  /** ?location[directory]=… (deepObject) لمسارات القوائم */
  static location(directory: string): Query {
    return { "location[directory]": directory };
  }

  /**
   * يشترك في GET /api/event ويعيد الاتصال تلقائياً (بانتظار متزايد حتى 5 ثواني) لين ينلغى signal.
   * OpenCode يسمّي البث «متطاير»: اللي ينرسل وقت الانقطاع يضيع، فـ onReconnect ينادى بعد كل رجوع
   * حتى يعيد المحوّل مزامنة الحالة من REST.
   */
  subscribe(handlers: { onEvent(e: OpenCodeEvent): void; onReady(): void; onReconnect(): void; onDown(): void }, signal: AbortSignal): void {
    let attempt = 0;
    let connectedBefore = false;
    const loop = async () => {
      while (!signal.aborted) {
        try {
          const res = await fetch(this.baseUrl + "/api/event", { headers: { authorization: this.auth, accept: "text/event-stream" }, signal, redirect: "error" });
          if (!res.ok || !res.body || !res.headers.get("content-type")?.startsWith("text/event-stream")) throw new OpenCodeHttpError(res.status, undefined, `GET /api/event → ${res.status}`);
          if (connectedBefore) handlers.onReconnect();
          else handlers.onReady();
          connectedBefore = true;
          attempt = 0;
          await readSse(res.body, (data) => {
            let e: OpenCodeEvent;
            try {
              e = JSON.parse(data) as OpenCodeEvent;
            } catch {
              return;
            }
            if (e && typeof e.type === "string") handlers.onEvent(e);
          });
        } catch (err) {
          if (signal.aborted) return;
          this.log?.debug("تعذّر الاتصال ببث أحداث OpenCode؛ تُعاد المحاولة", { data: { attempt, message: clip((err as Error).message, 200) } });
        }
        if (!signal.aborted) handlers.onDown();
        attempt++;
        await sleep(Math.min(5000, 100 * 2 ** Math.min(attempt, 6)), signal);
      }
    };
    void loop();
  }
}

/** يقرأ بث SSE: كتل مفصولة بسطر فاضي، ونجمع أسطر data: في كل كتلة */
export async function readSse(body: ReadableStream<Uint8Array>, onData: (data: string) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf = (buf + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      if (buf.length > 8 * 1024 * 1024) throw new Error("OpenCode SSE buffer exceeded 8 MiB");
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) onData(data);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
