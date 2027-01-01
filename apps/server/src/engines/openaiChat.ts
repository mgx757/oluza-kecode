import type { ChatTarget } from "../providers.js";
import { imageUrl, type StoredImage } from "./huomImages.js";

/**
 * نداء واحد لواجهة ‎/chat/completions المتوافقة مع OpenAI (OpenRouter وGroq وLM Studio وOllama وllama.cpp وغيرها) بالبث.
 * الردود تجي من خوادم كثيرة، وكل واحد يلتزم بجزء: نقبل النقص ونرفض الغريب، وما نرمي نص الخادم للمستخدم كما هو.
 */

export interface ToolCall {
  id: string;
  name: string;
  /** JSON كما كتبه النموذج */
  arguments: string;
}
export type ChatMessage =
  | { role: "system"; content: string }
  | {
      role: "user";
      content: string;
      images?: StoredImage[];
      /** كتبها المحرّك، مو المستخدم (صور أداة، أو طلب خلاصة). ما ينرسل */
      auto?: true;
    }
  | { role: "assistant"; content: string; /** تفكير OpenRouter الموقّع: بعض النماذج ترفض نتيجة الأداة بدونه */ reasoning_details?: unknown[]; /** النموذج اللي كتبه: تفكيره ما يفهمه غيره. ما ينرسل */ by?: string; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ChatReply {
  text: string;
  thinking: string;
  calls: ToolCall[];
  details: unknown[];
  usage?: { input: number; output: number; cached: number; cost?: number };
  /** النموذج اللي رد فعلاً، لو الخادم قاله */
  model?: string;
  /** وقف لأن الرد وصل حده */
  cut: boolean;
}

export type ChatFailure = "key" | "credit" | "rate" | "model" | "busy" | "offline" | "timeout" | "context" | "bad";
export class ChatError extends Error {
  constructor(readonly kind: ChatFailure, detail: string, readonly retryAfterMs?: number) {
    super(detail);
  }
}

let doFetch: typeof fetch = (...a) => fetch(...a);
/** للاختبارات: خادم وهمي بدون شبكة */
export function setChatFetch(fn: typeof fetch | null) {
  doFetch = fn ?? ((...a) => fetch(...a));
}

/** أول حرف من السحابة، ومن جهاز يحمّل نموذجاً من القرص */
const FIRST_MS = { cloud: 120_000, local: 300_000 };
/** سكوت وسط الرد */
const QUIET_MS = 90_000;
const MAX_TEXT = 400_000;
const MAX_CALLS = 16;
/** مدخلات أداة وحدة (ملف كامل ينكتب) */
const MAX_ARGS = 4_000_000;
const MAX_DETAILS = 400;

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

export function failureOf(status: number, body: string): ChatFailure {
  if (status === 401) return "key";
  // LM Studio وllama.cpp وOpenRouter كل واحد بصياغته
  if ((status === 400 || status === 413 || status >= 500) && /context (?:length|size|window)|n_ctx|n_keep|maximum context|too many tokens|prompt is too long/i.test(body)) return "context";
  if (status === 402) return "credit";
  if (status === 403) return /credit|balance|quota/i.test(body) ? "credit" : "key";
  if (status === 429) return "rate";
  if (status === 404) return "model";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "busy";
  return /model/i.test(body) && /not found|does not exist|no endpoints|not a valid|unload|load/i.test(body) ? "model" : "bad";
}

/** بعض النماذج المحلية تكتب طلب الأداة نصاً بدل ما ترسله في مكانه */
export function callsInText(text: string, known: (name: string) => boolean): { text: string; calls: ToolCall[] } {
  const calls: ToolCall[] = [];
  const rest = text.replace(/<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/g, (whole, json: string) => {
    try {
      const x = JSON.parse(json) as { name?: unknown; arguments?: unknown; parameters?: unknown };
      if (typeof x.name !== "string" || !known(x.name)) return whole;
      const args = x.arguments ?? x.parameters ?? {};
      calls.push({ id: `text-${calls.length + 1}`, name: x.name, arguments: typeof args === "string" ? args : JSON.stringify(args) });
      return "";
    } catch {
      return whole;
    }
  });
  return { text: rest.trim(), calls: calls.slice(0, MAX_CALLS) };
}

/** الرسالة كما تنرسل: التفكير الموقّع لنفس النموذج بس */
function wire(m: ChatMessage, t: ChatTarget): object {
  if (m.role === "user") {
    const { images, auto: _, ...rest } = m;
    if (!images?.length) return rest;
    const urls = t.vision ? images.flatMap((i) => imageUrl(i) ?? []) : [];
    const lost = images.length - urls.length;
    const text = [m.content, lost ? `(${lost} image(s) left out${t.vision ? "" : ": you can't see images"}.)` : ""].filter(Boolean).join("\n\n");
    return urls.length ? { role: "user", content: [{ type: "text", text: text || "(image)" }, ...urls.map((url) => ({ type: "image_url", image_url: { url } }))] } : { role: "user", content: text };
  }
  if (m.role !== "assistant") return m;
  const { by, reasoning_details, ...rest } = m;
  return reasoning_details?.length && by === t.model && t.provider === "openrouter" ? { ...rest, reasoning_details } : rest;
}

export async function chat(t: ChatTarget, body: { messages: readonly ChatMessage[]; tools?: readonly object[]; maxTokens?: number }, o: { signal: AbortSignal; onText?: (delta: string) => void; firstMs?: number; quietMs?: number }): Promise<ChatReply> {
  const quiet = new AbortController();
  const signal = AbortSignal.any([o.signal, quiet.signal]);
  let timer = setTimeout(() => quiet.abort(), o.firstMs ?? FIRST_MS[t.local ? "local" : "cloud"]);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => quiet.abort(), o.quietMs ?? QUIET_MS);
  };
  const out: ChatReply = { text: "", thinking: "", calls: [], details: [], cut: false };
  const parts = new Map<number, ToolCall>();
  const take = (raw: any) => {
    if (raw?.error) {
      const code = Number(raw.error.code ?? raw.error.status);
      throw new ChatError(failureOf(Number.isInteger(code) ? code : 502, str(raw.error.message)), str(raw.error.message).slice(0, 300));
    }
    if (typeof raw?.model === "string") out.model = raw.model.slice(0, 200);
    if (raw?.usage) {
      const u = raw.usage;
      out.usage = { input: num(u.prompt_tokens), output: num(u.completion_tokens), cached: num(u.prompt_tokens_details?.cached_tokens), ...(typeof u.cost === "number" && u.cost >= 0 ? { cost: u.cost } : {}) };
    }
    const c = raw?.choices?.[0];
    if (!c) return;
    if (c.finish_reason === "length") out.cut = true;
    // stream: delta، وخادم تجاهل stream: message
    const d = c.delta ?? c.message;
    if (!d) return;
    const text = str(d.content);
    if (text) {
      out.text += text;
      o.onText?.(text);
    }
    out.thinking += str(d.reasoning) || str(d.reasoning_content);
    if (t.provider === "openrouter" && Array.isArray(d.reasoning_details) && out.details.length < MAX_DETAILS) out.details.push(...d.reasoning_details);
    if (out.text.length + out.thinking.length > MAX_TEXT) throw new ChatError("bad", "reply too long");
    for (const [n, x] of (Array.isArray(d.tool_calls) ? d.tool_calls : []).entries()) {
      const at = Number.isInteger(x?.index) ? x.index : n;
      if (at < 0 || at >= MAX_CALLS) continue;
      const p = parts.get(at) ?? { id: "", name: "", arguments: "" };
      parts.set(at, p);
      p.id ||= str(x.id);
      // الاسم يوصل كامل مرة؛ خادم يكرره مع كل جزء ما ينضاف مرتين
      if (str(x.function?.name) && p.name !== x.function.name) p.name += x.function.name;
      const a = x.function?.arguments;
      p.arguments += typeof a === "string" ? a : a && typeof a === "object" ? JSON.stringify(a) : "";
      if (p.arguments.length > MAX_ARGS) throw new ChatError("bad", "tool arguments too long");
    }
  };
  try {
    const res = await doFetch(`${t.base}/chat/completions`, {
      method: "POST",
      // المفتاح والمحادثة ما يلحقون تحويلة لخادم ثاني
      redirect: "error",
      signal,
      headers: { "content-type": "application/json", accept: "text/event-stream, application/json", ...(t.key ? { authorization: `Bearer ${t.key}` } : {}) },
      body: JSON.stringify({
        model: t.model, messages: body.messages.map((m) => wire(m, t)), stream: true, stream_options: { include_usage: true },
        ...(t.provider === "openrouter" ? { usage: { include: true } } : {}),
        ...(body.tools?.length ? { tools: body.tools } : {}), ...(body.maxTokens ? { max_tokens: body.maxTokens } : {}),
      }),
    });
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 4000);
      const after = Number(res.headers.get("retry-after"));
      throw new ChatError(failureOf(res.status, text), `HTTP ${res.status} ${text.slice(0, 300)}`, after > 0 ? after * 1000 : undefined);
    }
    if (!res.body) throw new ChatError("bad", "empty reply");
    // المهلة الأولى تبقى لين يوصل أول جزء من الرد: خادم محلي يرد بالعناوين قبل ما يحمّل النموذج
    const decoder = new TextDecoder();
    let rest = "";
    let events = 0;
    let finished = false;
    /** رد كامل بدون بث، ممكن على عدة أسطر */
    let plain = "";
    const line = (l: string) => {
      if (!l.startsWith("data:")) {
        if (!events && !l.startsWith(":")) plain += `${l}\n`;
        return;
      }
      const data = l.slice(5).trim();
      if (data === "[DONE]") finished = true;
      if (!data || finished) return;
      events++;
      take(JSON.parse(data));
    };
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      alive();
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split(/\r?\n/);
      rest = lines.pop()!;
      for (const l of lines) line(l);
      if (rest.length + plain.length > MAX_ARGS) throw new ChatError("bad", "reply too long");
      // مزوّد يترك الاتصال مفتوحاً بعد ما خلص: الخروج من الحلقة يقفله
      if (finished) break;
    }
    rest += decoder.decode();
    if (rest.startsWith("data:")) line(rest);
    else if (!events && (plain + rest).trim().startsWith("{")) take(JSON.parse(plain + rest));
  } catch (err) {
    if (err instanceof ChatError) throw err;
    if (o.signal.aborted) throw err;
    if (quiet.signal.aborted) throw new ChatError("timeout", "no reply in time");
    if (err instanceof SyntaxError) throw new ChatError("bad", "unreadable reply");
    throw new ChatError("offline", (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).message);
  } finally {
    clearTimeout(timer);
  }
  out.calls = [...parts].sort(([a], [b]) => a - b).map(([, p], i) => ({ ...p, id: p.id || `call-${i + 1}` })).filter((p) => p.name);
  return out;
}
