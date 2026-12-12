import type { DelegateStdio } from "./types.js";

/**
 * أداة kecode_delegate لـ Codex: خادم MCP محلي (stdio) في إعداد الجلسة (config.mcp_servers في thread/start وthread/resume).
 * default_tools_approval_mode = approve: Codex ما يطلب موافقة على الأداة (بدونه يرسل mcpServer/elicitation/request ونرده بخطأ)،
 * والبطاقة الحقيقية تطلع من Kecode نفسه مع كل استدعاء. tool_timeout_sec الافتراضي 60 ثانية فنرفعه لمهلة التفويض + هامش.
 * تحققنا بتشغيل مباشر على Codex 0.170.0 (الأداة تنستدعى بدون طلب موافقة والنتيجة ترجع)؛ الأقدم ما ياخذها (MIN_CODEX_DELEGATE_VERSION).
 */
export function codexDelegateConfig(d: DelegateStdio) {
  return {
    mcp_servers: {
      kecode: {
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
