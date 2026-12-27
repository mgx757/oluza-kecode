import { requestFailed, type BrowserConsoleEntry, type BrowserRequest } from "@seework/shared";
import { redactSecrets } from "./log.js";

/**
 * رسائل الصفحة وطلباتها من أحداث DevTools. نحفظ آخرها بس، ونبدأ من جديد مع كل صفحة.
 * الترويسات (headers) ما نقرأها: فيها كوكيز ومفاتيح. والنصوص والروابط تمر على مخفي الأسرار.
 */

export const MAX_ENTRIES = 300;
const FLUSH_MS = 100;
const MAX_TEXT = 1000;
const MAX_BODY = 600;

const clean = (t: string, max = MAX_TEXT) => {
  // نقص قبل الإخفاء: رسالة بالميجابايت ما تمر كاملة على الأنماط
  const s = redactSecrets(t.slice(0, max * 4));
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

interface Remote {
  type?: string;
  subtype?: string;
  value?: unknown;
  description?: string;
  preview?: { subtype?: string; overflow?: boolean; properties?: { name: string; value?: string; type: string }[] };
}

/** قيمة من console.log بنص مختصر */
export function argText(a: Remote): string {
  if (a.value !== undefined) return typeof a.value === "string" ? a.value : JSON.stringify(a.value);
  const props = a.subtype === "error" ? undefined : a.preview?.properties;
  if (props) {
    const list = props.map((p) => `${a.preview?.subtype === "array" ? "" : `${p.name}: `}${p.type === "string" ? JSON.stringify(p.value ?? "") : p.value ?? p.type}`);
    const body = [...list, ...(a.preview?.overflow ? ["…"] : [])].join(", ");
    return a.preview?.subtype === "array" ? `[${body}]` : `{${body}}`;
  }
  return a.description ?? a.subtype ?? a.type ?? "";
}

/** console.log("%s", x): نركّب النص، ونشيل تنسيق %c */
export function consoleText(args: Remote[]): string {
  const [first, ...rest] = args;
  if (typeof first?.value !== "string" || !/%[sdifoOc]/.test(first.value)) return args.map(argText).join(" ");
  const head = first.value.replace(/%([sdifoOc%])/g, (all, k: string) => {
    if (k === "%") return "%";
    if (!rest.length) return all;
    const next = argText(rest.shift()!);
    return k === "c" ? "" : next;
  });
  return [head, ...rest.map(argText)].join(" ");
}

function place(url: unknown, line: unknown): string | undefined {
  if (typeof url !== "string" || !/^https?:/.test(url)) return undefined;
  return clean(`${url.replace(/^https?:\/\/[^/]+/, "").replace(/[?#].*$/, "") || "/"}${typeof line === "number" ? `:${line + 1}` : ""}`, 200);
}

const LEVELS: Record<string, BrowserConsoleEntry["level"]> = { error: "error", assert: "error", warning: "warning", info: "info", debug: "debug", verbose: "debug" };
/** أوامر console اللي ما تكتب شي */
const SILENT = new Set(["clear", "endGroup", "profile", "profileEnd"]);

export interface LogUpdate {
  reset?: boolean;
  console: BrowserConsoleEntry[];
  requests: BrowserRequest[];
}

export class PageLog {
  private seq = 0;
  private messages: BrowserConsoleEntry[] = [];
  private requests = new Map<string, BrowserRequest & { started: number }>();
  private dirty = new Set<string>();
  private reset = false;
  private timer?: NodeJS.Timeout;

  /** body: يجيب رد طلب فاشل */
  constructor(private readonly o: { frame: string; emit: (u: LogUpdate) => void; body: (requestId: string) => Promise<string> }) {}

  /** كل اللي عندنا، لنافذة انفتحت من جديد */
  all(): LogUpdate {
    this.dirty.clear();
    this.reset = false;
    return { reset: true, console: this.messages.map((m) => ({ ...m })), requests: [...this.requests.values()].map(publicRequest) };
  }

  /** للوكيل: الأخطاء والتحذيرات والطلبات الفاشلة، الأحدث آخر */
  problems(max = 20): string[] {
    return [
      ...this.messages.filter((m) => m.level === "error" || m.level === "warning").map((m) => `${m.level}: ${m.text}${m.at ? ` (${m.at})` : ""}${m.count > 1 ? ` x${m.count}` : ""}`),
      ...[...this.requests.values()].filter(requestFailed).map((r) => `request ${r.method} ${r.url}: ${r.error ?? r.status}${r.body ? ` ${r.body.replace(/\s+/g, " ")}` : ""}`),
    ].slice(-max);
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private clear() {
    this.messages = [];
    this.requests.clear();
    this.dirty.clear();
    this.reset = true;
    this.changed();
  }

  private changed(id?: string) {
    if (id) this.dirty.add(id);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const update: LogUpdate = {
        ...(this.reset ? { reset: true } : {}),
        console: this.messages.filter((m) => this.dirty.has(m.id)).map((m) => ({ ...m })),
        requests: [...this.requests.values()].filter((r) => this.dirty.has(r.id)).map(publicRequest),
      };
      this.dirty.clear();
      this.reset = false;
      this.o.emit(update);
    }, FLUSH_MS).unref();
  }

  private say(level: BrowserConsoleEntry["level"], raw: string, at?: string) {
    const text = clean(raw);
    const last = this.messages.at(-1);
    if (last && last.level === level && last.text === text && last.at === at) last.count++;
    else {
      this.messages.push({ id: `c${++this.seq}`, level, text, count: 1, ...(at ? { at } : {}) });
      if (this.messages.length > MAX_ENTRIES) this.messages.shift();
    }
    this.changed(this.messages.at(-1)!.id);
  }

  private update(key: string, p: Partial<BrowserRequest>) {
    const r = this.requests.get(key);
    if (!r) return;
    Object.assign(r, p);
    this.changed(r.id);
  }

  handle(method: string, p: Record<string, unknown>) {
    const key = String(p.requestId ?? "");
    const ms = (r: { started: number } | undefined) => (r && typeof p.timestamp === "number" ? { ms: Math.max(0, Math.round((p.timestamp - r.started) * 1000)) } : {});
    switch (method) {
      case "Runtime.consoleAPICalled": {
        const type = String(p.type);
        if (SILENT.has(type)) return;
        const frame = (p.stackTrace as { callFrames?: { url: string; lineNumber: number }[] } | undefined)?.callFrames?.[0];
        const text = consoleText((p.args as Remote[]) ?? []);
        return this.say(LEVELS[type] ?? "log", type === "assert" ? `Assertion failed: ${text}` : text, place(frame?.url, frame?.lineNumber));
      }
      case "Runtime.exceptionThrown": {
        const d = p.exceptionDetails as { text?: string; url?: string; lineNumber?: number; exception?: Remote; stackTrace?: { callFrames?: { url: string; lineNumber: number }[] } };
        const frame = d.stackTrace?.callFrames?.[0];
        const what = d.exception ? argText(d.exception) : "";
        return this.say("error", /^Uncaught \(in promise\)/.test(d.text ?? "") ? `${d.text} ${what}` : what || d.text || "error", place(frame?.url ?? d.url, frame?.lineNumber ?? d.lineNumber));
      }
      case "Log.entryAdded": {
        const e = p.entry as { source?: string; level?: string; text?: string; url?: string; lineNumber?: number };
        // فشل التحميل يطلع في الطلبات، فما نكرره هنا
        if (e.source === "network") return;
        return this.say(LEVELS[e.level ?? ""] ?? "log", e.text ?? "", place(e.url, e.lineNumber));
      }
      case "Page.frameNavigated":
        // الرجوع من ذاكرة المتصفح ما يرسل طلب، فنبدأ من هنا
        if (p.type === "BackForwardCacheRestore" && !(p.frame as { parentId?: string }).parentId) this.clear();
        return;
      case "Network.requestWillBeSent": {
        const req = p.request as { url: string; method: string };
        const moved = p.redirectResponse as { status: number } | undefined;
        if (moved) {
          const old = this.requests.get(key);
          if (old) {
            this.requests.delete(key);
            this.requests.set(`${key}>${old.id}`, Object.assign(old, { status: moved.status, done: true, ...ms(old) }));
            this.changed(old.id);
          }
        } else if (p.type === "Document" && p.frameId === this.o.frame && p.loaderId === key) this.clear();
        if (!/^https?:/i.test(req.url)) return;
        const id = `r${++this.seq}`;
        this.requests.set(key, { id, method: req.method, url: clean(req.url, 500), type: String(p.type ?? "Other").toLowerCase(), done: false, started: Number(p.timestamp) || 0 });
        if (this.requests.size > MAX_ENTRIES) this.requests.delete(this.requests.keys().next().value!);
        return this.changed(id);
      }
      case "Network.responseReceived":
        return this.update(key, { status: (p.response as { status: number }).status });
      case "Network.loadingFinished": {
        const r = this.requests.get(key);
        this.update(key, { done: true, size: Math.round(Number(p.encodedDataLength) || 0), ...ms(r) });
        if (r && (r.status ?? 0) >= 400 && (r.type === "fetch" || r.type === "xhr")) this.o.body(key).then((b) => b.trim() && this.update(key, { body: clean(b.trim(), MAX_BODY) }), () => {});
        return;
      }
      case "Network.loadingFailed": {
        const cors = p.corsErrorStatus as { corsError?: string } | undefined;
        // الصفحة نفسها ألغته (انتقال أو abort): مو خطأ
        return this.update(key, { done: true, ...(p.canceled ? { canceled: true } : { error: clean(cors?.corsError ? `CORS: ${cors.corsError}` : String(p.blockedReason ?? p.errorText ?? "failed"), 200) }), ...ms(this.requests.get(key)) });
      }
    }
  }
}

function publicRequest({ started: _started, ...r }: BrowserRequest & { started: number }): BrowserRequest {
  return r;
}
