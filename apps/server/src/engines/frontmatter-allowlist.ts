/**
 * مفاتيح الـ frontmatter اللي نخليها لما ننسخ سكلز المشروع وأوامره ووكلاءه للمجلد النظيف. أي مفتاح غيرها ينحذف.
 *
 * مستخرجة من مخططات Zod اللي يقرأ بها Claude Code الـ frontmatter (مع وصف كل مفتاح)، من claude.exe المضمّن
 * في @anthropic-ai/claude-agent-sdk 0.3.299 (Claude Code 2.1.299)، وانقارنت أوصافها مع 0.3.358 (2.1.358): ما تغيّر معنى أي مفتاح مسموح. sdk.d.ts ما فيه قائمة السكلز كاملة.
 * القائمة «مسموح» مو «ممنوع»: مفتاح جديد يضيفه إصدار قادم ينحذف حتى نراجعه.
 *
 * انحذفت عن قصد (تعطي صلاحيات أو تشغّل أوامر أو خوادم): allowed-tools وhooks وshell وmcpServers وlspServers
 * وagents وsettings وmonitors وchannels وworkflows وdependencies وuserConfig، وفي الوكلاء permissionMode
 * وmcpServers وhooks وinitialPrompt وisolation وobserver*. تجربة فعلية (خادم Anthropic وهمي): allowed-tools في سكل
 * أو أمر يشغّل Bash بدون بطاقة، وhooks في سكل تشتغل.
 *
 * test/frontmatter-allowlist.test.ts يفشل لو تغيّر إصدار الـ SDK: راجع القائمة مع كل تحديث وحدّث الرقم هنا.
 */
export const ALLOWLIST_SDK_VERSION = "0.3.358";

/** سكل (SKILL.md) أو أمر (.claude/commands/*.md): نفس المخطط في Claude Code */
export const SKILL_KEYS: readonly string[] = [
  "name",
  "description",
  "model",
  "argument-hint",
  "arguments",
  "disable-model-invocation",
  "user-invocable",
  "effort",
  "when_to_use",
  "paths",
  // تشيل أدوات (ما تضيف)
  "disallowed-tools",
  "disallowedTools",
  // context: fork يشغّل السكل في وكيل؛ الوكيل نفسه منقّى
  "context",
  "agent",
  "background",
  "version",
  "metadata",
];

/** وكيل (.claude/agents/*.md) */
export const AGENT_KEYS: readonly string[] = [
  "name",
  "description",
  "model",
  // tools يحدد الأدوات المتاحة بس، والإذن يبقى على البطاقة
  "tools",
  "disallowedTools",
  "color",
  "effort",
  "skills",
  "memory",
  "background",
  "omitClaudeMd",
];
