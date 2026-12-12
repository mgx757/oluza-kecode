import type * as acp from "@agentclientprotocol/sdk";
import type { DelegateStdio } from "./types.js";

/**
 * أداة kecode_delegate لوكلاء ACP: خادم MCP المحلي (stdio، إلزامي في المواصفة) في mcpServers عند session/new وresume وload.
 * أغلب الوكلاء يطلبون session/request_permission قبل أداة MCP؛ Kecode يرد allow_once تلقائياً بس لما الطلب
 * يخص خادم kecode وأداته delegate بالضبط (البطاقة الحقيقية تطلع من Kecode نفسه مع كل استدعاء)، وكل سماح ينكتب في السجل.
 */
export function acpMcpServers(d: DelegateStdio | null): acp.McpServer[] {
  if (!d) return [];
  return [{ name: "kecode", command: d.command, args: d.args, env: Object.entries(d.env).map(([name, value]) => ({ name, value })) }];
}

/** طلب إذن الأداة كما يرسله الوكيل (اللي نحتاجه منه بس) */
export interface PermissionCall {
  toolCallId: string;
  title?: string | null;
  kind?: string | null;
  rawInput?: unknown;
}

const SERVER = "kecode";
const TOOL = "delegate";

/** مدخلات الأداة نفسها بالضبط: engine وtask نصوص، وmode اختياري، وما فيه غيرها */
const isDelegateArgs = (x: unknown): boolean => {
  const a = x as Record<string, unknown> | null | undefined;
  return !!a && typeof a === "object" && !Array.isArray(a) && typeof a.engine === "string" && typeof a.task === "string"
    && (a.mode === undefined || typeof a.mode === "string") && Object.keys(a).every((k) => k === "engine" || k === "task" || k === "mode");
};

/**
 * الطلب لأداة delegate من خادم kecode بالضبط؟ مطابقة صارمة لاسم الخادم واسم الأداة كما يرسلها الوكيل نفسه،
 * بالصيغ اللي تحققنا منها بتشغيل مباشر بس (أي صيغة ثانية = طلب عادي يمر على بطاقته أو ينرفض، ما ينسمح تلقائياً):
 *  - Antigravity 1.5.30: rawInput = { ServerName: "kecode", ToolName: "delegate", Arguments: {...} } (العنوان «MCP Tool delegate» ما فيه الخادم).
 */
export function isKecodeDelegate(call: PermissionCall): boolean {
  const raw = call.rawInput as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== "object") return false;
  return raw.ServerName === SERVER && raw.ToolName === TOOL && isDelegateArgs(raw.Arguments);
}
