import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { resolveCommand } from "./engines/check.js";
import { FOREIGN_KEYS } from "./engines/acp-agents.js";
import type { McpLaunch } from "./engines/types.js";
import { killProcessTree, trackProcess } from "./procs.js";

/**
 * عميل MCP صغير (أدوات بس) لخوادم المستخدم: أمر على الجهاز (stdio، سطر لكل رسالة) أو رابط (Streamable HTTP).
 * يستخدمه وسيط SeeWork (mcpGate.ts)، فالمفاتيح ما تطلع من عملية SeeWork. JSON-RPC يدوي بدون مكتبات مثل seework-mcp.mjs.
 */

const VERSION = "2025-11-25";
/** أول تشغيل بـ npx ينزّل الحزمة */
const CONNECT_MS = 60_000;
const CALL_MS = 10 * 60_000;
const MAX_TOOLS = 500;
/** أقصى حجم لقائمة أدوات خادم واحد (حروف) */
const MAX_CATALOG = 4_000_000;
const MAX_REPLY = 20 * 1024 * 1024;

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}
export interface McpResult {
  content: unknown[];
  isError?: boolean;
  structuredContent?: unknown;
}

interface Message {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}
interface Waiting {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

/** الخادم رفض الدخول: المفتاح انتهى أو غلط */
export class McpUnauthorized extends Error {}
/** الخادم نسى الجلسة (404): نتصل من جديد */
export class McpExpired extends Error {}
class McpRedirected extends Error {}

export class McpClient {
  private seq = 0;
  private readonly waiting = new Map<number | string, Waiting>();
  private child: ChildProcess | null = null;
  private session: string | undefined;
  private version: string | undefined;
  private readonly stopped = new AbortController();

  constructor(private readonly launch: McpLaunch, private readonly opts: { cwd: string; onClose?: () => void; fetch?: typeof fetch }) {}

  async connect(): Promise<McpTool[]> {
    try {
      if ("command" in this.launch) this.start(this.launch);
      const init = (await this.request("initialize", { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: "seework", version: "1.0.0" } }, CONNECT_MS)) as { protocolVersion?: string; capabilities?: { tools?: unknown } };
      this.version = typeof init?.protocolVersion === "string" ? init.protocolVersion : VERSION;
      await this.send({ method: "notifications/initialized" });
      if (!init?.capabilities?.tools) return [];
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      let size = 0;
      do {
        const page = (await this.request("tools/list", cursor ? { cursor } : {}, CONNECT_MS)) as { tools?: unknown; nextCursor?: unknown };
        for (const t of Array.isArray(page?.tools) ? (page.tools as McpTool[]) : []) if (t && typeof t.name === "string" && t.inputSchema && typeof t.inputSchema === "object") tools.push(t);
        // كل صفحة تحت حدها، بس مجموعها يبقى في الذاكرة
        if ((size += JSON.stringify(page?.tools ?? []).length) > MAX_CATALOG) throw new Error("The MCP server's tool list is too large.");
        const next = typeof page?.nextCursor === "string" && page.nextCursor !== cursor ? page.nextCursor : undefined;
        cursor = next;
      } while (cursor && tools.length < MAX_TOOLS);
      return tools.slice(0, MAX_TOOLS);
    } catch (err) {
      await this.close();
      throw err;
    }
  }

  async call(name: string, args: unknown, signal: AbortSignal): Promise<McpResult> {
    const r = (await this.request("tools/call", { name, arguments: args ?? {} }, CALL_MS, signal)) as McpResult | undefined;
    return { content: Array.isArray(r?.content) ? r.content : [], ...(r?.isError ? { isError: true } : {}), ...(r?.structuredContent !== undefined ? { structuredContent: r.structuredContent } : {}) };
  }

  async close(): Promise<void> {
    if (this.stopped.signal.aborted) return;
    if ("url" in this.launch && this.session) void this.fetch(this.launch.url, { method: "DELETE", headers: this.headers(), signal: AbortSignal.timeout(5000) }).catch(() => {});
    this.stopped.abort();
    this.failAll(new Error("The MCP server connection was closed."));
    const { child } = this;
    this.child = null;
    if (child?.pid && child.exitCode === null) await killProcessTree(child.pid).catch(() => {});
    this.opts.onClose?.();
  }

  private failAll(err: Error) {
    for (const w of this.waiting.values()) w.reject(err);
    this.waiting.clear();
  }

  private request(method: string, params: unknown, ms: number, signal?: AbortSignal): Promise<unknown> {
    const id = ++this.seq;
    // خادم يخلي رد HTTP مفتوح بعد الجواب: نقفله نحن
    const reply = new AbortController();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.waiting.delete(id);
        reply.abort();
      };
      const give = (err: Error) => {
        done();
        reject(err);
      };
      const cancel = () => {
        give(new Error("cancelled"));
        void this.send({ method: "notifications/cancelled", params: { requestId: id } }).catch(() => {});
      };
      const timer = setTimeout(() => give(new Error(`The MCP server did not answer within ${Math.round(ms / 1000)}s.`)), ms);
      this.waiting.set(id, { resolve: (v) => (done(), resolve(v)), reject: give });
      if (signal?.aborted) return cancel();
      signal?.addEventListener("abort", cancel, { once: true });
      this.send({ id, method, params }, reply.signal).then(
        // رد HTTP انتهى بدون جواب لهذا الطلب
        () => "url" in this.launch && this.waiting.has(id) && give(new Error("The MCP server closed the reply without an answer.")),
        give,
      );
    });
  }

  private receive(msg: Message) {
    if (msg.method !== undefined) {
      // طلب من الخادم (roots أو sampling أو سؤال): ما ندعمها، إلا ping
      if (msg.id !== undefined && msg.id !== null) void this.send(msg.method === "ping" ? { id: msg.id, result: {} } : { id: msg.id, error: { code: -32601, message: "Method not found" } }).catch(() => {});
      return;
    }
    const w = msg.id !== undefined ? this.waiting.get(msg.id) : undefined;
    if (!w) return;
    if (msg.error) w.reject(new Error(String(msg.error.message ?? "The MCP server returned an error.").slice(0, 1000)));
    else w.resolve(msg.result);
  }

  /** بدون reply (إشعار أو رد على الخادم): ما ننتظر خادم معلّق أكثر من مهلة الاتصال */
  private send(msg: Message, reply: AbortSignal = AbortSignal.timeout(CONNECT_MS)): Promise<void> {
    if (this.stopped.signal.aborted) return Promise.reject(new Error("The MCP server connection was closed."));
    const body = JSON.stringify({ jsonrpc: "2.0", ...msg });
    if ("url" in this.launch) return this.post(this.launch.url, body, msg.method === "initialize", reply);
    const { child } = this;
    if (!child?.stdin?.writable) return Promise.reject(new Error("The MCP server is not running."));
    child.stdin.write(`${body}\n`);
    return Promise.resolve();
  }

  // ------------------------------------------------------------------ أمر على الجهاز

  private start(l: Extract<McpLaunch, { command: string }>) {
    // مفاتيح مزوّدي الوكلاء ومتغيرات SeeWork ما تخص الخادم
    const env: NodeJS.ProcessEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !FOREIGN_KEYS.test(k) && !/^(?:SEEWORK_|ELECTRON_RUN_AS_NODE$)/i.test(k))), ...l.env };
    const file = resolveCommand(l.command) ?? l.command;
    const batch = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(file);
    const quote = (a: string) => (!a || /[\s"&|<>^%()]/.test(a) ? `"${a.replaceAll('"', '""')}"` : a);
    // npx وأمثاله على ويندوز ملفات .cmd ما تشتغل إلا مع الصدفة؛ الأمر كتبه المستخدم بنفسه
    const child = batch
      ? spawn(quote(file), l.args.map(quote), { cwd: this.opts.cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, shell: true })
      : spawn(file, l.args, { cwd: this.opts.cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, detached: process.platform !== "win32" });
    this.child = child;
    trackProcess(child, batch ? "cmd.exe" : file);
    child.stdin!.on("error", () => {});
    child.once("error", (err) => {
      this.failAll(new Error(`The MCP server could not start: ${(err as NodeJS.ErrnoException).code ?? err.message}`));
      void this.close();
    });
    child.once("exit", (code) => {
      this.failAll(new Error(`The MCP server stopped (code ${code ?? "none"}).`));
      void this.close();
    });
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (!line.trim() || line.length > MAX_REPLY) return;
      try {
        const m = JSON.parse(line) as Message | Message[];
        for (const x of Array.isArray(m) ? m : [m]) if (x && typeof x === "object") this.receive(x);
      } catch {
        // سطر سجل من الخادم، مو رسالة
      }
    });
  }

  // ------------------------------------------------------------------ رابط

  private get fetch() {
    return this.opts.fetch ?? fetch;
  }

  private headers(): Record<string, string> {
    return { ...("url" in this.launch ? this.launch.headers : {}), ...(this.session ? { "mcp-session-id": this.session } : {}), ...(this.version ? { "mcp-protocol-version": this.version } : {}) };
  }

  /** التحويل: داخل نفس العنوان بس (مثل شرطة في الآخر)، عشان المفتاح والطلب ما يروحون لخادم ثاني أو بدون تشفير */
  private async open(url: string, init: RequestInit): Promise<Response> {
    for (let to = url, n = 0; ; n++) {
      const res = await this.fetch(to, { ...init, redirect: "manual" });
      if (res.status < 300 || res.status > 399) return res;
      await res.body?.cancel().catch(() => {});
      const location = res.headers.get("location");
      const next = location && URL.canParse(location, to) ? new URL(location, to) : null;
      if ((res.status !== 307 && res.status !== 308) || n >= 3 || !next || next.origin !== new URL(url).origin) throw new McpRedirected("The MCP server redirects to another address. Update its link in SeeWork.");
      to = next.href;
    }
  }

  private async post(url: string, body: string, first: boolean, reply: AbortSignal): Promise<void> {
    let res: Response;
    const signal = AbortSignal.any([this.stopped.signal, reply]);
    try {
      res = await this.open(url, { method: "POST", headers: { ...this.headers(), "content-type": "application/json", accept: "application/json, text/event-stream" }, body, signal });
    } catch (err) {
      if (err instanceof McpRedirected) throw err;
      const cause = (err as { cause?: { code?: string } }).cause?.code;
      throw new Error(`The MCP server is not reachable${cause ? ` (${cause})` : ""}.`);
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      throw new McpUnauthorized(`The MCP server refused the sign-in (HTTP ${res.status}).`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      if (res.status === 404 && this.session && !first) throw new McpExpired("The MCP server ended this connection.");
      throw new Error(`The MCP server answered HTTP ${res.status}.`);
    }
    if (first) this.session = res.headers.get("mcp-session-id") ?? undefined;
    const type = res.headers.get("content-type") ?? "";
    if (res.status === 202 || !res.body) return;
    if (/text\/event-stream/i.test(type)) return this.events(res.body);
    if (!/json/i.test(type)) return void (await res.body.cancel().catch(() => {}));
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      text += decoder.decode(chunk, { stream: true });
      if (text.length > MAX_REPLY) throw new Error("The MCP server's reply is too large.");
    }
    if (!text.trim()) return;
    const m = JSON.parse(text) as Message | Message[];
    for (const x of Array.isArray(m) ? m : [m]) if (x && typeof x === "object") this.receive(x);
  }

  private async events(body: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let rest = "";
    let data: string[] = [];
    let size = 0;
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      rest += decoder.decode(chunk, { stream: true });
      if (rest.length > MAX_REPLY) throw new Error("The MCP server's reply is too large.");
      let at: number;
      while ((at = rest.indexOf("\n")) >= 0) {
        const line = rest.slice(0, at).replace(/\r$/, "");
        rest = rest.slice(at + 1);
        if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
          if ((size += line.length) > MAX_REPLY) throw new Error("The MCP server's reply is too large.");
        }
        else if (!line && data.length) {
          const text = data.join("\n");
          data = [];
          size = 0;
          try {
            this.receive(JSON.parse(text) as Message);
          } catch {
            // حدث مو رسالة
          }
        }
      }
    }
  }
}
