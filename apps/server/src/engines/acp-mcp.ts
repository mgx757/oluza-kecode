import type * as acp from "@agentclientprotocol/sdk";
import type { DelegateStdio, SeeWorkToolProp, SeeWorkToolSpec } from "./types.js";

/**
 * أدوات SeeWork لوكلاء ACP: خادم MCP المحلي (stdio، إلزامي في المواصفة) في mcpServers عند session/new وresume وload.
 * أغلب الوكلاء يطلبون session/request_permission قبل أداة MCP؛ SeeWork يرد allow_once تلقائياً بس لما الطلب
 * يخص خادم seework وأداة من أدواته بالضبط (البطاقة الحقيقية، لو تحتاج، تطلع من SeeWork نفسه)، وكل سماح ينكتب في السجل.
 */
export function acpMcpServers(d: DelegateStdio | null): acp.McpServer[] {
  if (!d) return [];
  return [{ name: "seework", command: d.command, args: d.args, env: Object.entries(d.env).map(([name, value]) => ({ name, value })) }];
}

/** طلب إذن الأداة كما يرسله الوكيل (اللي نحتاجه منه بس) */
export interface PermissionCall {
  toolCallId: string;
  title?: string | null;
  kind?: string | null;
  rawInput?: unknown;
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
 * الطلب لأداة من أدوات خادم seework بالضبط؟ يرجع اسمها، أو null. مطابقة صارمة لاسم الخادم واسم أداة معروضة ومدخلاتها كما يرسلها
 * الوكيل نفسه، بالصيغ اللي تحققنا منها بتشغيل مباشر بس (أي صيغة ثانية = طلب عادي يمر على بطاقته أو ينرفض، ما ينسمح تلقائياً):
 *  - Antigravity 1.5.30: rawInput = { ServerName: "seework", ToolName: "delegate", Arguments: {...} } (العنوان «MCP Tool delegate» ما فيه الخادم).
 *  - Cursor 2026.10.22: rawInput = { providerIdentifier: "seework", toolName: "update_plan", args: {...} } (العنوان «seework-update_plan: update_plan»).
 * الأداة اللي تحتاج موافقة (تفويض، تشغيل أمر) تطلع بطاقتها من SeeWork نفسه
 */
export function seeworkToolCall(call: PermissionCall, tools: readonly SeeWorkToolSpec[]): string | null {
  const raw = call.rawInput as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== "object") return null;
  // Antigravity: { ServerName, ToolName, Arguments }؛ Cursor: { providerIdentifier, toolName, args }
  const shape = raw.ServerName !== undefined ? { server: raw.ServerName, tool: raw.ToolName, args: raw.Arguments }
    : raw.providerIdentifier !== undefined ? { server: raw.providerIdentifier, tool: raw.toolName, args: raw.args }
    : null;
  if (!shape || shape.server !== SERVER) return null;
  const spec = tools.find((t) => t.name === shape.tool);
  return spec && argsFit(shape.args, spec) ? spec.name : null;
}
