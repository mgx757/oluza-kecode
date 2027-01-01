import { clip } from "../log.js";
import type { EngineHost, McpBridge, McpBridgeTool, SeeWorkToolSpec } from "./types.js";

/**
 * خوادم MCP والتطبيقات المربوطة لمحرّك HUOM. الاتصال والمفاتيح وبطاقة الموافقة لكل استدعاء كلها في وسيط SeeWork (mcpGate.ts)؛
 * هنا بس كيف تنعرض الأدوات على النموذج وكيف ترجع نتيجتها نصاً.
 *
 * خادم واحد ممكن فيه مئات الأدوات، ووصفها ياكل السياق قبل ما يبدأ الشغل. لو تجاوزت حصتها نعرض أداتين بدلها:
 * بحث في الأدوات، وتشغيل أداة باسمها.
 */

/** حصة الأدوات من سياق النموذج، وأقصى عدد ينعرض مباشرة */
const SHARE = 0.12;
const MAX_DIRECT = 60;
/** أول اتصال ممكن ينزّل حزمة: ما نأخر الرد أكثر من كذا، واللي يتصل بعدها يدخل مع الجولة اللي بعدها */
const WAIT_MS = 20_000;
const MAX_FOUND = 8;
const MAX_DESCRIPTION = 1000;

export const FIND_TOOL = "find_external_tools";
export const USE_TOOL = "use_external_tool";

interface Known {
  /** الاسم المعروض: حروف يقبلها كل المزوّدين */
  id: string;
  server: string;
  tool: McpBridgeTool;
}
/** shots: صور النتيجة base64 */
type Outcome = { text: string; isError: boolean; shots?: string[] };

/** أسماء الدوال عند المزوّدين: حروف إنجليزية وأرقام وشرطات، 64 بالكثير */
function functionName(server: string, tool: string, taken: ReadonlySet<string>): string {
  const base = `${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
  return id;
}

/** نتيجة MCP ← نص للنموذج. الصورة تنعرض للمستخدم، وتنرسل لنموذج يرى الصور */
export function mcpText(content: readonly unknown[], structured: unknown, image: (data: string) => void): string {
  const out: string[] = [];
  for (const raw of content) {
    const c = raw as { type?: unknown; text?: unknown; data?: unknown; uri?: unknown; name?: unknown; resource?: { text?: unknown; uri?: unknown } } | null;
    if (c?.type === "text" && typeof c.text === "string") out.push(c.text);
    else if (c?.type === "image" && typeof c.data === "string") {
      image(c.data);
      out.push("(an image, shown to the user)");
    } else if (c?.type === "resource" && typeof c.resource?.text === "string") out.push(c.resource.text);
    else if (c?.type === "resource_link" && typeof c.uri === "string") out.push(`${typeof c.name === "string" ? `${c.name}: ` : ""}${c.uri}`);
    else if (c?.type) out.push(`(${String(c.type).slice(0, 40)} content, not shown)`);
  }
  if (!out.some((t) => t.trim()) && structured !== undefined) out.push(JSON.stringify(structured));
  return out.join("\n").trim();
}

export class McpTools {
  private known: Known[] = [];
  private readonly servers = new Map<string, McpBridgeTool[]>();

  constructor(private readonly bridge: McpBridge, private readonly host: Pick<EngineHost, "onToolUse" | "onMedia">, private readonly waitMs = WAIT_MS) {}

  /** بداية الدور: الخوادم الشغّالة الحين. اللي انطفى أو انحذف تروح أدواته */
  async refresh(signal: AbortSignal): Promise<void> {
    const names = this.bridge.names();
    for (const name of this.servers.keys()) if (!names.includes(name)) this.servers.delete(name);
    this.index();
    if (!names.length) return;
    const all = Promise.all(names.map(async (name) => {
      // خادم ما اتصل: الوسيط يقول للمستخدم مرة، والوكيل يكمل بدونه
      const tools = await this.bridge.tools(name).catch(() => []);
      if (!this.bridge.names().includes(name)) return;
      this.servers.set(name, tools);
      this.index();
    }));
    let timer: NodeJS.Timeout | undefined;
    let stop = () => {};
    await Promise.race([all, new Promise<void>((resolve) => {
      stop = resolve;
      timer = setTimeout(resolve, this.waitMs);
      signal.addEventListener("abort", stop, { once: true });
    })]);
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }

  /** خادم وأداة ← اسمها المعروض. ثابت طول المحادثة: ترتيب القائمة يتغيّر، والنموذج يستخدم اسماً شافه قبل */
  private readonly ids = new Map<string, string>();
  private readonly taken = new Set<string>([FIND_TOOL, USE_TOOL]);

  private index() {
    this.known = [...this.servers].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([server, tools]) => tools.map((tool) => {
      const key = `${server}\n${tool.name}`;
      const id = this.ids.get(key) ?? functionName(server, tool.name, this.taken);
      this.ids.set(key, id);
      this.taken.add(id);
      return { id, server, tool };
    }));
  }

  private spec({ id, server, tool }: Known): SeeWorkToolSpec {
    const { $schema: _, ...schema } = tool.inputSchema;
    return { name: id, description: clip(`[${server}] ${tool.description ?? tool.name}`, MAX_DESCRIPTION), inputSchema: { type: "object", properties: {}, ...schema } as never };
  }

  /** الأدوات لسياق بهذا الحجم (توكن). tokens: تقدير المحرّك */
  specs(window: number, tokens: (text: string) => number): SeeWorkToolSpec[] {
    if (!this.known.length) return [];
    const direct = this.known.map((k) => this.spec(k));
    if (direct.length <= MAX_DIRECT && tokens(JSON.stringify(direct)) <= window * SHARE) return direct;
    const servers = [...this.servers].filter(([, t]) => t.length).map(([name, t]) => `${name} (${t.length})`).join(", ");
    return [
      {
        name: FIND_TOOL,
        description: `Search the tools of the services the user connected: ${clip(servers, 600)}. Returns each tool's name, what it does and its arguments. Then run one with ${USE_TOOL}.`,
        inputSchema: { type: "object", properties: { query: { type: "string", description: "What you want to do, in a few English words, or a service name." } }, required: ["query"], additionalProperties: false },
      },
      {
        name: USE_TOOL,
        description: `Run a tool found with ${FIND_TOOL}.`,
        inputSchema: { type: "object", properties: { name: { type: "string", description: "The tool's exact name." }, arguments: { type: "object", description: "Its arguments, as its description says.", properties: {}, additionalProperties: true } }, required: ["name", "arguments"], additionalProperties: false } as never,
      },
    ];
  }

  async call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<Outcome> {
    if (name === FIND_TOOL) return this.find(typeof args.query === "string" ? args.query : "");
    if (name !== USE_TOOL) return this.run(name, args, signal);
    if (typeof args.name !== "string") return { text: "name is required.", isError: true };
    let input: unknown = args.arguments ?? {};
    // نماذج ترسل المدخلات كنص JSON
    if (typeof input === "string") try { input = JSON.parse(input) as unknown; } catch { /* يرفضها الفحص تحت */ }
    if (!input || typeof input !== "object" || Array.isArray(input)) return { text: "arguments must be an object.", isError: true };
    return this.run(args.name, input as Record<string, unknown>, signal);
  }

  private find(query: string): Outcome {
    const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
    const scored = this.known.map((k) => {
      const name = k.id.toLowerCase(), about = (k.tool.description ?? "").toLowerCase();
      return { k, score: words.reduce((n, w) => n + (name.includes(w) ? 3 : 0) + (about.includes(w) ? 1 : 0), 0) };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
    if (!scored.length) return { text: `No tool matches. Names: ${clip(this.known.map((k) => k.id).join(", "), 3000)}`, isError: false };
    const rest = scored.length - MAX_FOUND;
    return { text: [...scored.slice(0, MAX_FOUND).map(({ k }) => {
      const s = this.spec(k);
      return `${s.name}\n${s.description}\narguments: ${clip(JSON.stringify(s.inputSchema), 3000)}`;
    }), ...(rest > 0 ? [`… ${rest} more. Search with more exact words.`] : [])].join("\n\n"), isError: false };
  }

  private async run(id: string, args: Record<string, unknown>, signal: AbortSignal): Promise<Outcome> {
    const k = this.known.find((x) => x.id === id);
    if (!k) return { text: `There is no external tool named "${clip(id, 80)}".`, isError: true };
    this.host.onToolUse(`mcp__${k.server}__${k.tool.name}`, "");
    const r = await this.bridge.call(k.server, k.tool.name, args, signal);
    const shots: string[] = [];
    const text = mcpText(r.content, r.structuredContent, (data) => {
      shots.push(data);
      this.host.onMedia?.({ data });
    });
    return { text: text || "(no output)", isError: r.isError === true, ...(shots.length ? { shots } : {}) };
  }
}
