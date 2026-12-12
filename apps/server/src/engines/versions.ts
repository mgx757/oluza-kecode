/**
 * أقل إصدار codex مدعوم: نفس الإصدار اللي ولّدنا منه أنواع البروتوكول (codex-protocol/package.json)
 * وجرّبنا عليه فعلياً. البروتوكول (codex app-server) موسوم تجريبي ويتغير بين الإصدارات:
 * على 0.130.0 مثلاً فشل كل دور بالنموذج الافتراضي، وتغيّرت حقول initialize والطلبات.
 */
export const MIN_CODEX_VERSION = "0.162.1";
/**
 * أقل إصدار codex لأداة التفويض (خادم MCP مع default_tools_approval_mode وtool_timeout_sec): الإصدار اللي تحققنا عليه
 * بتشغيل مباشر. الأقدم يشتغل بدون الأداة (التفويض له من الواجهة يبقى)
 */
export const MIN_CODEX_DELEGATE_VERSION = "0.170.0";

/** المقارنة صارت في @kecode/shared (يستخدمها فحص التحديثات كمان)؛ نعيد تصديرها هنا لمستوردي المحرّكات */
export { compareVersions } from "@kecode/shared";

/**
 * أقل إصدار opencode مدعوم: الإصدار اللي قرينا منه مواصفة V2 HttpApi (GET /openapi.json) وجرّبنا عليه الصلاحيات فعلياً
 * (docs/opencode-compat.md). الواجهة موسومة تجريبية (إصدار المواصفة 0.0.1)، فالأقدم unsupported.
 */
export const MIN_OPENCODE_VERSION = "2.4.4";
