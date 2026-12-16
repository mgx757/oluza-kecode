import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { userDataDir } from "./datadir.js";

/**
 * مجلد إعدادات Claude الخاص بـ Kecode (CLAUDE_CONFIG_DIR)، منفصل عن ~/.claude اللي تستخدمه الطرفية وClaude Desktop:
 * - تسجيل الدخول والخروج والجلسات والإعدادات هنا ما تأثر على أي Claude Code ثاني، ولا العكس.
 * - ما ننسخ أبداً بيانات الدخول (نسختين من نفس refresh token تبطل وحدة منهم الثانية)، ولا settings.json ولا ‎.claude.json
 *   (قواعد allow وhooks وخوادم MCP).
 */

export const claudeConfigDir = () => path.join(userDataDir(), "claude");

// ------------------------------------------------------------------ البيئة

/**
 * متغيرات يحطها Claude Code أو Claude Desktop لأبنائه. لو Kecode انفتح من داخل واحد منهم يرثها، فتظهر جلساتنا باسم
 * claude-desktop وتنتظر تجديد الدخول من تطبيق ثاني. إعدادات المستخدم نفسه (Bedrock، الحدود، البروكسي…) تبقى.
 */
const INHERITED =
  /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_JOB_DIR|CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR|CLAUDE_(AGENT_SDK|BG|PREVIEW)_\w+|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SIMPLE|ACCOUNT_UUID|USER_EMAIL|ORGANIZATION_UUID|SUBSCRIPTION_TYPE|RATE_LIMIT_TIER|CHILD_SESSION|CHILD_NOTES_DIR|OAUTH_TOKEN_FILE_DESCRIPTOR|(SESSION|HOST|SDK_HAS|MESSAGING|DESKTOP|STARTER|STARTUP)_\w+))$/i;
/** علامات إن التطبيق الأب هو اللي يعطي التوكن: وقتها CLAUDE_CODE_OAUTH_TOKEN حقه هو، مو إعداد من المستخدم */
const HOST_AUTH = /^CLAUDE_CODE_(SDK_HAS_\w*AUTH_REFRESH|HOST_AUTH_ENV_VAR|HOST_CREDS_FILE)$/i;

/** نسخة من بيئة الخادم لأي أمر Claude يشغّله Kecode: بدون الموروث، وبمجلد إعداداتنا */
export function ownClaudeEnv(source: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const hosted = Object.keys(source).some((k) => HOST_AUTH.test(k));
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(source)) {
    if (INHERITED.test(k) || (hosted && /^CLAUDE_CODE_OAUTH_(TOKEN|SCOPES)$/i.test(k))) continue;
    env[k] = v;
  }
  env.CLAUDE_CONFIG_DIR = claudeConfigDir();
  return env;
}

/**
 * إعدادات المؤسسة اللي حمّلها Claude في مجلدنا (remote-settings.json): resolveSettings يشتغل داخل الخادم ويقرأ ~/.claude،
 * فنمررها له بأنفسنا حتى يشوف فحص عنوان API نفس اللي يشوفه Claude
 */
export function ownRemoteSettings(): Record<string, unknown> | undefined {
  const file = path.join(claudeConfigDir(), "remote-settings.json");
  if (!existsSync(file)) return undefined;
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
}
