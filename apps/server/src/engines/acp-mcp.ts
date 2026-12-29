import type * as acp from "@agentclientprotocol/sdk";
import type { DelegateStdio, SeeWorkToolProp, SeeWorkToolSpec } from "./types.js";

/** اسم خادم المستخدم عند الوكيل، عبر وسيطنا (mcpGate.ts) */
export const GATE_PREFIX = "seework-";

/**
 * أدوات SeeWork لوكلاء ACP: خادم MCP المحلي (stdio، إلزامي في المواصفة) في mcpServers عند session/new وresume وload.
 * أغلب الوكلاء يطلبون session/request_permission قبل أداة MCP؛ SeeWork يرد allow_once تلقائياً بس لما الطلب
 * يخص خادم seework وأداة من أدواته بالضبط (البطاقة الحقيقية، لو تحتاج، تطلع من SeeWork نفسه)، وكل سماح ينكتب في السجل.
 */
export function acpMcpServers(d: DelegateStdio | null): acp.McpServer[] {
  if (!d) return [];
  const env = Object.entries(d.env).map(([name, value]) => ({ name, value }));
  return [
    { name: "seework", command: d.command, args: d.args, env },
    ...(d.gates ?? []).map((g) => ({ name: GATE_PREFIX + g, command: d.command, args: d.args, env: [...env, { name: "SEEWORK_MCP_SERVER", value: g }] })),
  ];
}

/** طلب إذن الأداة كما يرسله الوكيل (اللي نحتاجه منه بس) */
export interface PermissionCall {
  toolCallId: string;
  title?: string | null;
  kind?: string | null;
  rawInput?: unknown;
  _meta?: Record<string, unknown> | null;
}

/**
 * أداة MCP في طلب الوكيل: خادمها واسمها ومدخلاتها، بالصيغ اللي نعرفها. null = مو أداة MCP معروفة.
 *  - Antigravity 1.5.30 و1.6.5 (تشغيل مباشر): rawInput = { ServerName, ToolName, Arguments }.
 *  - Cursor 2026.10.22 (تشغيل مباشر): rawInput = { providerIdentifier, toolName, args }.
 *  - Gemini CLI 0.74.1 (من كوده): _meta["gemini-cli"].mcp = { server_name, tool_name }، بدون مدخلات.
 */
export function mcpCall(call: Pick<PermissionCall, "rawInput" | "_meta">): { server: string; tool: string; args?: unknown } | null {
  const raw = (call.rawInput ?? {}) as Record<string, unknown>;
  const meta = (call._meta?.["gemini-cli"] as { mcp?: Record<string, unknown> } | undefined)?.mcp;
  const [server, tool, args] = raw.ServerName !== undefined ? [raw.ServerName, raw.ToolName, raw.Arguments]
    : raw.providerIdentifier !== undefined ? [raw.providerIdentifier, raw.toolName, raw.args]
    : [meta?.server_name, meta?.tool_name];
  return typeof server === "string" && server && typeof tool === "string" && tool ? { server, tool, ...(args !== undefined ? { args } : {}) } : null;
}

const SERVER = "seework";

/** القيمة من نوع الخاصية في المخطط */
const fits = (v: unknown, p: SeeWorkToolProp): boolean =>
  p.type === "string" ? typeof v === "string" && (!p.enum || p.enum.includes(v))
  : p.type === "integer" ? Number.isInteger(v)
  : p.type === "number" ? typeof v === "number" && Number.isFinite(v)
  : p.type === "boolean" ? typeof v === "boolean"
  : p.type === "array" ? Array.isArray(v) && v.every((x) => fits(x, p.items))
  : !!v && typeof v === "object" && !Array.isArray(v)
    && Object.entries(v as Record<string, unknown>).every(([k, x]) => Object.hasOwn(p.properties, k) && fits(x, p.properties[k]!))
    && p.required.every((k) => (v as Record<string, unknown>)[k] !== undefined);

/** المدخلات كائن مفاتيحه من خصائص الأداة بس وبأنواعها، والمطلوب منها موجود */
const argsFit = (x: unknown, spec: SeeWorkToolSpec): boolean => {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const a = x as Record<string, unknown>;
  const props = spec.inputSchema.properties;
  return Object.entries(a).every(([k, v]) => Object.hasOwn(props, k) && fits(v, props[k]!)) && (spec.inputSchema.required ?? []).every((k) => a[k] !== undefined);
};

/**
 * الطلب لأداة من خادم seework بالضبط، أو من خادم يمر على وسيطنا (gates)؟ يرجع اسمها، أو null. مطابقة صارمة لاسم الخادم واسم أداة
 * معروضة ومدخلاتها كما يرسلها الوكيل نفسه، بالصيغ في mcpCall بس (أي صيغة ثانية = طلب عادي يمر على بطاقته، ما ينسمح تلقائياً،
 * فمع وكيل ما نعرف صيغته تطلع بطاقتين بدل ما يمر شي بدون سؤال).
 * الأداة اللي تحتاج موافقة (تفويض، تشغيل أمر، أي أداة من خوادم المستخدم) تطلع بطاقتها من SeeWork نفسه
 */
export function seeworkToolCall(call: PermissionCall, tools: readonly SeeWorkToolSpec[], gates: readonly string[] = []): string | null {
  const shape = mcpCall(call);
  if (!shape) return null;
  if (shape.server.startsWith(GATE_PREFIX) && gates.includes(shape.server.slice(GATE_PREFIX.length))) return `${shape.server}/${shape.tool}`;
  if (shape.server !== SERVER) return null;
  const spec = tools.find((t) => t.name === shape.tool);
  // Gemini ما يرسل المدخلات مع الطلب: SeeWork يفحصها وقت الاستدعاء
  return spec && (!("args" in shape) && !call.rawInput ? true : argsFit(shape.args, spec)) ? spec.name : null;
}
