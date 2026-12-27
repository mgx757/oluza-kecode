import type { DelegateStdio, McpLaunch } from "./types.js";

/** خوادم المستخدم: prompt = كل أداة تطلب موافقة، وتطلع بطاقة (codex.ts: onMcpApproval) */
export const codexUserMcp = (list: McpLaunch[]) => Object.fromEntries(list.map((s) => [s.name, {
  ...("url" in s ? { url: s.url, ...(Object.keys(s.headers).length ? { http_headers: s.headers } : {}) } : { command: s.command, args: s.args, env: s.env }),
  default_tools_approval_mode: "prompt",
}]));

/** طلب موافقة على أداة MCP من Codex (غيره من طلبات الخوادم نرده). tool_name مو موجود في كل نسخة، فنص الطلب احتياط */
export function mcpToolApproval(p: { mode?: string; message?: string; serverName?: string; _meta?: unknown }): { tool: string; input: Record<string, unknown> } | null {
  const meta = p._meta && typeof p._meta === "object" ? (p._meta as Record<string, unknown>) : {};
  if (p.mode !== "form" || meta.codex_approval_kind !== "mcp_tool_call" || !p.serverName) return null;
  const name = typeof meta.tool_name === "string" && meta.tool_name ? meta.tool_name : /tool "([^"]{1,200})"/.exec(p.message ?? "")?.[1];
  const params = meta.tool_params && typeof meta.tool_params === "object" ? (meta.tool_params as Record<string, unknown>) : {};
  return { tool: `mcp__${p.serverName}${name ? `__${name}` : ""}`, input: { ...params, ...(name ? {} : { description: p.message ?? "" }) } };
}

/**
 * أداة seework_delegate لـ Codex: خادم MCP محلي (stdio) في إعداد الجلسة (config.mcp_servers في thread/start وthread/resume).
 * default_tools_approval_mode = approve: Codex ما يطلب موافقة على الأداة (بدونه يرسل mcpServer/elicitation/request ونرده بخطأ)،
 * والبطاقة الحقيقية تطلع من SeeWork نفسه مع كل استدعاء. tool_timeout_sec الافتراضي 60 ثانية فنرفعه لمهلة التفويض + هامش.
 * تحققنا بتشغيل مباشر على Codex 0.170.0 (الأداة تنستدعى بدون طلب موافقة والنتيجة ترجع)؛ الأقدم ما ياخذها (MIN_CODEX_DELEGATE_VERSION).
 */
export function codexDelegateConfig(d: DelegateStdio) {
  return {
    mcp_servers: {
      seework: {
        command: d.command,
        args: d.args,
        env: d.env,
        default_tools_approval_mode: "approve",
        tool_timeout_sec: d.timeoutSec,
        startup_timeout_sec: 30,
      },
    },
  };
}
