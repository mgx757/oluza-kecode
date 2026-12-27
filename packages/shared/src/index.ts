// البروتوكول المشترك بين الواجهة والخادم.
// أي تغيير هنا يظهر فوراً كخطأ type في الطرفين.

/** ملف واحد داخل طلب تعديل */
export interface EditFile {
  /** Delete = حذف الملف (Codex)؛ الباقي بصيغة أدوات Claude */
  tool: "Edit" | "MultiEdit" | "Write" | "Delete";
  filePath: string;
  /** المحتوى الحالي للملف (فارغ إذا الملف جديد) */
  before: string;
  /** المحتوى بعد تطبيق التعديل */
  after: string;
  /** المسار الجديد لو التعديل ينقل الملف أو يعيد تسميته (Codex) */
  movePath?: string;
  /**
   * تعذّر حساب المحتوى بعد التعديل (التغيير ما ينطبق على الملف الحالي): هذا التغيير كما أرسله المحرّك،
   * وbefore/after فارغين. الواجهة تعرضه خاماً والقرار للمستخدم، ما نوافق عليه تلقائياً.
   */
  raw?: string;
  /**
   * موجود فقط في السجل المحفوظ لما يكون التعديل أكبر من حد الحفظ: before وafter (وraw) فارغين،
   * ونحفظ عدد الأسطر المضافة والمحذوفة (تقريبي) بدل المحتوى
   */
  truncated?: { added: number; removed: number; newFile: boolean };
}

/** تعديل مقترح من الوكيل وينتظر موافقة المستخدم */
export interface PendingEdit extends EditFile {
  id: string;
  /**
   * ملفات إضافية في نفس الطلب. Codex يطلب الموافقة على تغيير عدة ملفات كوحدة وحدة،
   * فتظهر كلها في بطاقة وحدة والموافقة أو الرفض يشملها كلها.
   */
  more?: EditFile[];
}

/** طلب إذن لأداة غير تعديل الملفات (مثل Bash) */
export interface PendingTool {
  id: string;
  tool: string;
  input: Record<string, unknown>;
}

/** أداة Claude اللي يسأل بها الوكيل المستخدم؛ تظهر كبطاقة سؤال بدل بطاقة موافقة */
export const ASK_TOOL = "AskUserQuestion";

export interface QuestionOption {
  label: string;
  description: string;
}

/** سؤال واحد من AskUserQuestion (من 1 إلى 4 في البطاقة) */
export interface AskQuestion {
  question: string;
  /** شارة قصيرة فوق السؤال */
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

/** فاصل الخيارات في جواب الاختيار المتعدد (صيغة SDK: نص واحد مفصول بفواصل) */
export const MULTI_ANSWER_SEPARATOR = ", ";

/** بداية كل ملاحظات تبديل المحرّك (sessionEngineSwitch.ts): الواجهة تعرضها في لوحة «البيئة» بدل المحادثة */
/** تنبيهات تبديل النموذج المحفوظة قبل علامة warn */
export const MODEL_FALLBACK_TEXT = "فكمّلت المحادثة بـ";
/** الخادم توقف والدور شغّال. الواجهة تعرضه علامة جنب الرسالة لين يكمل الشغل (chatLayout.ts) */
export const INTERRUPTED_NOTICE = "انقطع الدور بسبب إعادة تشغيل الخادم.";
export const ENGINE_SWITCH_PREFIX = "تم تبديل المحرّك إلى ";

/** حد طول الجواب الواحد (الإجابة الحرة) */
export const MAX_ANSWER_CHARS = 4000;

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** غير معرّف = المحرّك لا يبلّغ عن التكلفة (يختلف عن 0 اللي يعني مجاني فعلاً) */
  costUsd?: number;
}

// تصنيف أخطاء المحرّكات. داخل نفس الملف لأن Node يحمّل هذي الحزمة مباشرة في vite.config.ts،
// وما يحوّل استيراد "./x.js" إلى "./x.ts".
const ENGINE_ERROR_PATTERNS = [
  ["subagent_blocked", /أوقف طلب الوكيل الفرعي/i],
  // الدخول انلغى من حساب المستخدم أو انتهى. قبل الباقي: الرسالة تجي أحياناً داخل «تعذّر تشغيل…» أو مع رقم 401
  ["invalid_credentials", /انسجّل خروج|\brefresh token (?:was|has been|is) (?:already )?(?:revoked|expired|invalid(?:ated)?|used)|\baccess token could not be refreshed|\binvalidated oauth token|\boauth (?:access )?token (?:has |is |was )?(?:been )?(?:expired|revoked|invalid)|\b(?:log|sign) out and (?:log|sign) (?:back )?in\b/i],
  ["plan_policy_blocked", /تعذّر تقييد أدوات .*لوضع التخطيط|تعذّر التحقق.*وضع التخطيط|تعذّر تفعيل التخطيط الآمن/i],
  ["policy_blocked", /ما طبّق (?:وضع الأمان|قواعد الموافقة) المطلوب/i],
  ["managed_auth_blocked", /ما بدأنا Claude: .*إعدادات Claude/i],
  ["unsupported_version", /إصدار.*(?:غير مدعوم|أقل إصدار مدعوم)|إصداره غير مدعوم|يدعم إصدار OpenCode|\b(?:unsupported (?:engine |cli )?version|version (?:is )?(?:unsupported|too old)|minimum supported version)\b/i],
  ["missing_dependency", /غير مثبّت|opencode غير موجود|\b(?:enoent|command not found|not installed|missing dependenc(?:y|ies)|cannot find (?:module|package)|module_not_found)\b/i],
  ["model_unavailable", /النموذج.*غير متاح|\b(?:model_(?:unavailable|not_available)|model (?:is )?(?:(?:temporarily|currently) )?(?:unavailable|not available)|model [^\r\n]{1,80} is (?:unavailable|not available))\b/i],
  ["model_not_found", /\b(?:model[_ ]not[_ ]found|(?:provider)?modelnotfound(?:error)?|(?:unknown|invalid) model|model (?:was |is )?not found|model [^\r\n]{1,80} (?:was not found|does not exist))\b/i],
  ["invalid_credentials", /(?:مفتاح|مصدر مصادقة) ثاني|\b(?:invalid[_ ](?:api[_ -]?key|credentials?|token)|incorrect api[_ -]?key|expired (?:credentials?|token)|cloud_credential_error|invalid authentication credentials)\b/i],
  ["authentication_required", /يحتاج (?:تسجيل دخول|مفتاح API)|ما فيه مفتاح API محفوظ|سجّل دخول.*codex login|\b(?:authentication[_ ]required|login required|sign-in required|not authenticated|not logged in|please (?:log|sign) in|missing api[_ -]?key|providerauth(?:entication)?error|unauthenticated)\b/i],
  // Claude Code مسجّل بحساب منظمة عطّلت استخدام الاشتراك فيه: الحل حساب ثاني أو مفتاح API، مو صلاحيات ملفات
  ["subscription_access_disabled", /\boauth_org_not_allowed\b|disabled claude subscription access/i],
  ["insufficient_permissions", /\b(?:insufficient[_ ]permissions?|permission[_ ]denied|access[_ ]denied|forbidden|eacces|eperm)\b/i],
  ["quota_limit", /\b(?:insufficient[_ ]quota|quota[_ ]exceeded|exceeded (?:your )?(?:current )?quota|usage[_ ]limit(?:_exceeded)?|out of credits|credit balance is too low|billing_error|error_max_budget_usd|usageLimitExceeded|sessionBudgetExceeded)\b/i],
  ["rate_limit", /\b(?:rate[_ -]limit(?:ed|_exceeded|_error)?|too many requests|ratelimiterror|rateLimitExceeded)\b/i],
  ["timeout", /انتهت مهلة|(?:الخادم ما رد بقائمة الأوامر|المحرّك ما رد بمستويات الاستدلال)|\b(?:timeout|timed out|etimedout|esockettimedout|deadline exceeded)\b/i],
  ["connection_failed", /غير متصل بالخادم|\b(?:econnrefused|econnreset|econnaborted|enotfound|eai_again|enetunreach|network error|connection (?:failed|refused|reset|closed|lost|error)|failed to (?:connect|fetch)|unable to connect|fetch failed|socket hang up|httpConnectionFailed|responseStreamConnectionFailed|responseStreamDisconnected)\b/i],
  ["provider_unavailable", /\b(?:provider (?:is )?unavailable|service unavailable|overloaded(?:_error)?|bad gateway|serverOverloaded)\b/i],
  ["invalid_credentials", /\b(?:authentication_failed|unauthorized)\b|(?:http(?: status)?|status(?:[ _]?code)?)[\s":=]+401\b|^401\b/i],
  ["insufficient_permissions", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+403\b|^403\b/i],
  ["rate_limit", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+429\b|^429\b/i],
  ["timeout", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+(?:408|504)\b|^(?:408|504)\b/i],
  ["provider_unavailable", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+(?:502|503|529)\b|^(?:502|503|529)\b/i],
  ["engine_stopped", /توقفت عملية.*بشكل غير متوقع|\b(?:process exited unexpectedly|engine (?:crashed|stopped unexpectedly))\b/i],
  ["engine_not_ready", /غير جاهز بعد|(?:Codex|OpenCode|Claude) مو جاهز/i],
  ["startup_failed", /تعذّر (?:بدء تشغيل|تشغيل)|فشل تشغيل|\b(?:failed to (?:start|launch) (?:the )?(?:engine|process|claude|codex|opencode)|engine startup failed|startup failure)\b/i],
] as const;

export type EngineErrorKind = (typeof ENGINE_ERROR_PATTERNS)[number][0] | "unexpected_engine_error";

/** Returns a fixed category. Provider messages and codes are never used as display text. */
export function classifyEngineError(message: string, code?: string): EngineErrorKind | undefined {
  const text = message.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  return ENGINE_ERROR_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0]
    ?? ENGINE_ERROR_PATTERNS.find(([kind, pattern]) => code && (code === kind || pattern.test(code)))?.[0];
}

/** المحرّكات المعروفة في الكود */
export type BuiltinEngine = "claude-code" | "codex" | "opencode" | "cursor" | "gemini" | "grok" | "antigravity" | "copilot" | "kiro";
/** وكيل ACP أضافه المستخدم من الإعدادات (محفوظ في مجلد بيانات SeeWork)؛ معرّفه يبدأ بـ acp- */
export type CustomAcpEngine = `acp-${string}`;
/** المحرّك اللي يشغّل الجلسة */
export type Engine = BuiltinEngine | CustomAcpEngine;

/** معرّف وكيل ACP مضاف: acp- ثم حروف إنجليزية صغيرة وأرقام وشرطات (يدخل في أسماء السجلات والملفات) */
export const CUSTOM_ACP_ID = /^acp-[a-z0-9][a-z0-9-]{0,39}$/;
export const isCustomAcpEngine = (id: unknown): id is CustomAcpEngine => typeof id === "string" && CUSTOM_ACP_ID.test(id);

/** حدود وكيل ACP المضاف */
export const CUSTOM_ACP_LIMITS = { label: 40, command: 1024, args: 32, arg: 4096, env: 32, envValue: 8192 } as const;

/** اسم متغير بيئة مقبول لوكيل مضاف */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** متغيرات ما توصل لأي وكيل ACP: مفاتيح المزوّدين الثانيين ومتغيرات SeeWork الداخلية (نفس قاعدة acpEnvironment) */
export const ACP_FOREIGN_ENV = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|AZURE_OPENAI_API_KEY)$|^SEEWORK_/i;

/** وكيل ACP مضاف كما يوصل للواجهة: قيم متغيرات البيئة ما تطلع من الخادم، أسماؤها بس */
export interface CustomAcpAgentInfo {
  id: CustomAcpEngine;
  label: string;
  command: string;
  args: string[];
  envKeys: string[];
  /** الملف المحفوظ تغيّر من برا SeeWork بعد آخر تأكيد: ما يشتغل لين يتأكد من جديد */
  needsConfirm?: true;
}

/**
 * نص التأكيد لأمر تشغيل وكيل مضاف: الواجهة تعرضه للمستخدم وترسله بعد موافقته الصريحة، والخادم ما يحفظ
 * إضافة ولا تغييراً في الأمر أو الوسائط أو متغيرات البيئة إلا لو طابق الأمر المرسل بالضبط.
 */
export const acpConfirmText = (a: { command: string; args: readonly string[]; envKeys: readonly string[] }) =>
  JSON.stringify({ command: a.command, args: [...a.args], env: [...a.envKeys].sort() });

export interface EngineInfo {
  id: Engine;
  label: string;
  /** اسم الأداة نفسها لو يختلف عن label: يظهر بس في رسائل تثبيتها وتسجيل الدخول فيها (والأوامر اللي تحتاج طرفيتها) */
  toolLabel?: string;
  /** له محوّل في الخادم */
  available: boolean;
  /** يبلّغ عن التكلفة بالدولار؛ غيره يعمل باشتراك المستخدم فتظهر التكلفة "ضمن اشتراكك" */
  reportsCost: boolean;
  /** ما يُختار إلا لما فحص المحرّكات يقول جاهز (مثلاً لأن بروتوكوله تجريبي ومرتبط بإصدار) */
  requiresReady?: boolean;
  /** يدعم اختيار النموذج وتغييره أثناء الجلسة */
  models?: boolean;
  /** وش يدعم المحرّك؛ الواجهة والخادم يقرؤونها بدل ما يسألون عن اسمه */
  caps: EngineCaps;
}

/**
 * قدرات المحرّك. أي شرط في الواجهة يعتمد على المحرّك يقرأ من هنا، مو من اسمه،
 * فإضافة محرّك جديد = سطر في ENGINES بقدراته، بدون تعديل الواجهة.
 */
export interface EngineCaps {
  /** وضع التخطيط الآمن (للقراءة فقط) */
  planMode: boolean;
  /** دخوله خاص بـ SeeWork (مجلد إعدادات مستقل): أمر الدخول في طرفية عادية يسجّل في الأداة نفسها مو هنا، فما نعرضه */
  ownLogin?: boolean;
  /** مستويات التفكير: static = معروفة من المحرّك نفسه، dynamic = يعلنها الوكيل بعد ما يشتغل (وكلاء ACP) */
  effort?: "static" | "dynamic";
  /** قائمة نماذج احتياطية تنعرض قبل أول تشغيل */
  fallbackModels?: boolean;
  /** النماذج تنجلب قبل أول رسالة بطلب get-models */
  preloadModels?: boolean;
  /**
   * نافذة الثقة بالمجلد قبل أول جلسة: claude = إعدادات المشروع مع موافقة على كل خادم MCP،
   * project = إعدادات المشروع كاملة أو بدونها. بدون قيمة = ما فيه قرار ثقة
   */
  trust?: "claude" | "project";
  /**
   * توجيه الوكيل أثناء الدور: رسالة تدخل الدور الشغّال بدل ما تنتظر نهايته. true بس لمحرّك يأكّد الاستلام
   * (Codex: turn/steer، OpenCode: delivery "steer"). Claude ما يضمن دمجها في نفس الدور، ووكلاء ACP ما عندهم توجيه
   */
  steer?: boolean;
  /** /compact موجود دائماً؛ غيابه = حسب قائمة أوامر المحرّك */
  compact?: boolean;
  /** ملفاته فيها وكلاء، ونموذج لكل ملف، وأوامر للمشروع (toolkitEdit.ts) */
  agentFiles?: boolean;
  /** نماذج اشتراكه تحتاج مفتاحاً محفوظاً في إعدادات SeeWork */
  subscriptionKey?: boolean;
  /**
   * أداة seework_delegate: الوكيل نفسه يقدر يفوّض مهمة لمحرّك ثاني (Claude داخل العملية، وغيره عبر خادم MCP محلي).
   * التفويض لأي محرّك جاهز من الواجهة يشتغل بدونها
   */
  delegateTool?: boolean;
}

/** قدرات المحرّك؛ محرّك غير معروف = بدون أي قدرة اختيارية */
export const engineCaps = (id: string): EngineCaps => ENGINES.find((e) => e.id === id)?.caps ?? { planMode: false };

export const ENGINES: EngineInfo[] = [
  { id: "claude-code", label: "Claude", toolLabel: "Claude Code", available: true, reportsCost: true, models: true, caps: { compact: true, agentFiles: true, planMode: true, effort: "static", fallbackModels: true, trust: "claude", ownLogin: true, delegateTool: true } },
  { id: "codex", label: "Codex", available: true, reportsCost: false, requiresReady: true, models: true, caps: { compact: true, planMode: true, effort: "static", preloadModels: true, steer: true, delegateTool: true } },
  // OpenCode: واجهة V2 تجريبية ومرتبطة بإصدار (MIN_OPENCODE_VERSION)، والنماذج من مزوّديه بصيغة مزوّد/نموذج
  { id: "opencode", label: "OpenCode", available: true, reportsCost: true, requiresReady: true, models: true, caps: { delegateTool: true, planMode: true, effort: "static", trust: "project", steer: true, subscriptionKey: true } },
  // وكلاء ACP (Agent Client Protocol): محوّل واحد لهم كلهم (apps/server/src/engines/acp.ts)، والتكلفة ضمن اشتراك المستخدم
  { id: "cursor", label: "Cursor", toolLabel: "Cursor CLI", available: true, reportsCost: false, requiresReady: true, models: true, caps: { delegateTool: true, planMode: true, effort: "dynamic" } },
  { id: "gemini", label: "Gemini", toolLabel: "Gemini CLI", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic" } },
  { id: "grok", label: "Grok Build", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic" } },
  // أداة التفويض لوكلاء ACP بعد تحقق مباشر بس (scripts/delegate-live-probe.mts): Antigravity نجح؛ Gemini وGrok ما انفحصوا (يحتاجون دخول على جهاز التحقق)
  { id: "antigravity", label: "Antigravity", toolLabel: "Antigravity CLI", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic", delegateTool: true } },
  // ما انفحصوا بحساب حقيقي بعد، فبدون أداة التفويض
  { id: "copilot", label: "Copilot", toolLabel: "GitHub Copilot CLI", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic" } },
  { id: "kiro", label: "Kiro", toolLabel: "Kiro CLI", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic" } },
];

/** وصف وكيل ACP مضاف في قائمة المحرّكات: نفس قدرات وكلاء ACP المعروفين */
export const customAcpEngineInfo = (a: Pick<CustomAcpAgentInfo, "id" | "label">): EngineInfo => ({
  id: a.id,
  label: a.label,
  available: true,
  reportsCost: false,
  requiresReady: true,
  models: true,
  caps: { planMode: true, effort: "dynamic" },
});

/**
 * يحدّث وكلاء ACP المضافين داخل ENGINES نفسها (الخادم عند التحميل والتعديل، والواجهة عند حدث acp-agents)،
 * فكل مكان يقرأ ENGINES أو engineCaps يشوفهم بدون تعديل. المحرّكات المعروفة ما تتغير.
 */
export function setCustomEngines(agents: readonly Pick<CustomAcpAgentInfo, "id" | "label">[]) {
  for (let i = ENGINES.length - 1; i >= 0; i--) if (isCustomAcpEngine(ENGINES[i].id)) ENGINES.splice(i, 1);
  for (const a of agents) if (isCustomAcpEngine(a.id) && !ENGINES.some((e) => e.id === a.id)) ENGINES.push(customAcpEngineInfo(a));
}

/** محرّك له مكان في القائمة، أو وكيل مضاف (حتى لو انحذف بعدين: جلساته المحفوظة تبقى) */
export const isKnownEngine = (id: unknown): id is Engine => (typeof id === "string" && ENGINES.some((e) => e.id === id)) || isCustomAcpEngine(id);

/** اسم أداة المحرّك في رسائل التثبيت وتسجيل الدخول (Claude Code مثلاً، مو Claude) */
export const engineToolName = (id: string) => {
  const e = ENGINES.find((x) => x.id === id);
  return e?.toolLabel ?? e?.label ?? id;
};

/** رسالة رفض أمر يحتاج طرفية الأداة نفسها (مثل /config و/login)؛ toolName من engineToolName */
export const terminalOnlyMessage = (toolName: string) => `هذا الأمر يحتاج طرفية ${toolName} نفسها.`;

/** نموذج يقدر المستخدم يختاره (من supportedModels في SDK، أو القائمة الاحتياطية) */
/** أمر أو سكل يقبله محرّك الجلسة (يُرسل له كنص /الاسم) */
export interface EngineCommand {
  /** بدون / */
  name: string;
  description: string;
  /** مثل "<file>" أو "[low|high]" */
  argumentHint?: string;
  aliases?: string[];
  /** Display provenance only. Command execution still uses the advertised name. */
  skill?: { provider: "claude-code" | "codex"; source: SkillSource };
}

export type ToolkitKind = "skill" | "agent" | "command" | "mcp" | "plugin";
export type ToolkitScope = "user" | "project";
/** شي مركّب للمحرّكات من ملفاتها (toolkit.ts) */
export interface ToolkitItem {
  kind: ToolkitKind;
  name: string;
  /** المحرّك اللي يقراه */
  engine: "claude-code" | "codex";
  scope: ToolkitScope;
  /** الملف اللي معرّف فيه */
  file: string;
  description?: string;
  model?: string;
  /** إضافة أو خادم مطفّي */
  off?: true;
  /** خادم MCP مضاف من SeeWork: يشتغل مع Claude وCodex، وينحذف ويتطفّى من الصفحة */
  own?: true;
  /** في إعداد Claude العادي بس، فما يشتغل داخل SeeWork */
  outside?: true;
}

export type ToolkitEditable = "skill" | "agent" | "command";
/** إنشاء (بدون file)، أو تعديل ملف من القائمة (file وhash من toolkit-file) */
export interface ToolkitDraft {
  kind: ToolkitEditable;
  engine: "claude-code" | "codex";
  scope: ToolkitScope;
  /** مجلد المشروع المختار في الصفحة */
  dir?: string;
  name: string;
  description: string;
  model?: string;
  body: string;
  file?: string;
  hash?: string;
}
export interface ToolkitFile {
  file: string;
  description: string;
  model: string;
  body: string;
  hash: string;
}

/** خادم MCP جديد: url (ومعه token) أو command (ومعه env: سطر KEY=VALUE لكل متغيّر) */
export interface McpDraft {
  name: string;
  url?: string;
  token?: string;
  command?: string;
  env?: string;
}

/** تطبيقات تنربط بتسجيل دخول من المتصفح (connectors.ts). setup = المستخدم ينشئ عميلاً في حسابه أول مرة */
export const APP_CONNECTORS = [
  { id: "google", label: "Google Docs + Drive", setup: true },
  { id: "canva", label: "Canva" },
  { id: "notion", label: "Notion" },
  { id: "linear", label: "Linear" },
] as const satisfies readonly { id: string; label: string; setup?: true }[];
/** أطول تسجيل من المايك */
export const MAX_VOICE_SECONDS = 180;
/** تحويل الصوت لنص على الجهاز (voice.ts) */
export type VoiceState =
  | { state: "unsupported" }
  | { state: "missing" | "ready"; bytes?: number; error?: string }
  | { state: "installing"; percent: number };

export type AppConnectorId = (typeof APP_CONNECTORS)[number]["id"];
export interface AppConnectorState {
  id: AppConnectorId;
  state: "off" | "waiting" | "on" | "expired";
  /** رابط الدخول وقت الانتظار */
  url?: string;
  error?: string;
}

export type SkillSource = "project" | "user" | "plugin" | "managed" | "system" | "mcp" | "unknown";

/** أوامر ينفّذها SeeWork بنفسه (الواجهة تنفّذها، ولا تنرسل للمحرّك). أوامر المحرّك بنفس الأسماء تُخفى من قائمته */
export type SeeWorkCommandName = "clear" | "model" | "usage" | "memory" | "checks" | "pr" | "export" | "settings" | "help";

export const SEEWORK_COMMANDS: readonly { name: SeeWorkCommandName; description: string; descriptionEn: string; aliases?: string[] }[] = [
  { name: "clear", description: "جلسة جديدة بنفس المجلد (ونفس النسخة)، والقديمة تبقى في القائمة", descriptionEn: "New session in the same folder (and the same copy); the old one stays in the list", aliases: ["new", "reset"] },
  { name: "model", description: "اختيار النموذج للرسائل الجاية", descriptionEn: "Choose the model for the next messages" },
  { name: "usage", description: "التكلفة: الجلسة والمشروع واليوم والأسبوع", descriptionEn: "Cost: session, project, today and this week", aliases: ["cost", "stats"] },
  { name: "memory", description: "ذاكرة المشروع: القرارات والقواعد والملاحظات وملخصات الجلسات", descriptionEn: "Project memory: decisions, conventions, notes and session summaries", aliases: ["remember"] },
  { name: "checks", description: "فحوص المشروع: الأوامر (مثل الاختبارات) وتشغيلها التلقائي", descriptionEn: "Project checks: the commands (like tests) and running them automatically", aliases: ["check"] },
  { name: "pr", description: "مراجعة أي طلب دمج (PR) على GitHub برابطه", descriptionEn: "Review any GitHub pull request by its link" },
  { name: "export", description: "تصدير المحادثة: ملخص أو كاملة، كملف Markdown أو HTML", descriptionEn: "Export the chat: a summary or all of it, as a Markdown or HTML file" },
  { name: "settings", description: "فتح الإعدادات", descriptionEn: "Open settings" },
  { name: "help", description: "كل الأوامر مع وصفها", descriptionEn: "All commands with their descriptions" },
];

/** استهلاك في نافذة زمنية (من سجلات الجلسات الموجودة) */
/** سياسة المشروع: سطر لكل أمر (النجمة في آخره = أي مدخلات) أو ملف */
export interface PrCheck {
  name: string;
  url?: string;
}
/** حالة طلب الدمج وفحوصه على GitHub (prWatch.ts) */
export interface PrStatus {
  state: "open" | "merged" | "closed";
  /** المتخطّى ينحسب ناجح، مثل GitHub */
  passed: number;
  failed: number;
  pending: number;
  /** أول الفحوص الفاشلة */
  failures: PrCheck[];
  /** يتعارض مع الفرع الأساسي */
  conflicts?: true;
  /** آخر جلب فشل، والأرقام من قبله */
  stale?: true;
  /** الـ commit اللي الفحوص عليه */
  head?: string;
}

/** أقصى محاولات للإصلاح التلقائي لطلب الدمج قبل ما ينطفي */
export const MAX_PR_FIX_ROUNDS = 3;

/** إصلاح فحوص الطلب ورفع الإصلاح بدون مراجعة: موجود = المستخدم فعّله لهذا الطلب */
export interface PrAutoFix {
  round: number;
  /** الـ commit اللي بدأنا إصلاحه: نفس الفشل ما ينصلح مرتين */
  handled?: string;
  /** بصمة آخر فشل */
  signature?: string;
  /** لغة الرسالة للوكيل */
  lang?: "en";
}

/** سبب فشل فحص: آخر الخطوة الفاشلة وأسطر الخطأ فيها، من سجل GitHub Actions */
export interface PrFailure extends PrCheck {
  /** الخطوة الفاشلة مثل ما هي في السجل (أمرها غالباً) */
  step?: string;
  log?: string;
  /** ليش ما فيه سجل: فحص من خدمة ثانية، أو السجل فاضي، أو تعذّر الجلب */
  error?: "external" | "empty" | "fetch";
  /** رسالة gh لما يتعذّر الجلب */
  detail?: string;
}

/** نتيجة تستاهل تنبيه: أول فشل بدون انتظار الباقي، أو نجاح الكل. null = لسه، أو الطلب مو مفتوح */
export function prOutcome(p: PrStatus | undefined): "passed" | "failed" | null {
  if (p?.state !== "open") return null;
  if (p.failed) return "failed";
  return p.passed && !p.pending ? "passed" : null;
}

export interface ProjectPolicy {
  /** تشتغل بدون سؤال في الوصول الجزئي */
  allow: string[];
  /** تسأل دائماً، حتى في الوصول الكامل */
  ask: string[];
  /** ترفض في كل الأوضاع */
  deny: string[];
  /** ملفات ما تتعدّل في كل الأوضاع */
  protect: string[];
  /** مواقع يفتحها الوكيل بدون سؤال في الوصول الجزئي (example.com أو *.example.com) */
  sites: string[];
  /** المواقع برا القائمة: تسأل دائماً، أو ترفض. ما له أثر والقائمة فاضية و"ask" */
  otherSites: "ask" | "block";
}
export const EMPTY_POLICY: ProjectPolicy = { allow: [], ask: [], deny: [], protect: [], sites: [], otherSites: "ask" };

/** ليش سمح SeeWork بدون سؤال: وضع الموافقات، أو عنوان معاينة وافقت عليه، أو فحص من إعداد الفحوص، أو سياسة المشروع */
export const AUDIT_WHY = ["partial", "full", "address", "check", "policy"] as const;
export type AuditWhy = (typeof AUDIT_WHY)[number];
/** سطر في سجل السماح التلقائي (audit-log) */
export interface AuditEntry {
  at: number;
  engine: Engine;
  tool: string;
  /** الأمر أو الملفات أو المدخلات، مقصوص وبدون أسرار */
  what: string;
  why: AuditWhy;
  sessionId: string;
  /** مجلد المشروع؛ غير موجود = محادثة سريعة */
  dir?: string;
  /** من وكيل فرعي */
  sub?: true;
}

/** نتائج محرّك في مدة (engine-stats) */
export interface EngineStats {
  engine: Engine;
  /** أدوار خلصت، وأدوار فشل فيها المحرّك نفسه */
  ok: number;
  failed: number;
  /** وقفت لسبب مو من المحرّك: حد الاشتراك أو الدخول أو الشبكة */
  blocked: number;
  /** أوقفها المستخدم أو السقف */
  stopped: number;
  /** أول فحص بعد الدور: كم مرة انحسب، وكم مرة نجح */
  checks: number;
  checksPassed: number;
  merged: number;
  /** متوسط الدور اللي خلص؛ غير معرّف = ما فيه، أو المحرّك ما يبلّغ عن التكلفة */
  avgMs?: number;
  avgCostUsd?: number;
}

export interface UsageWindow {
  /** غير معرّف = المحرّك ما يبلّغ عن التكلفة */
  costUsd?: number;
  /** توكنات جديدة: إدخال + إخراج + كتابة الكاش. قراءات الكاش مو داخلها (تتكرر مع كل دور وتضخّم الرقم) */
  tokens: number;
  /** قراءات الكاش، منفصلة عن tokens */
  cacheReadTokens: number;
  turns: number;
}

/** حد من حدود خطة الاشتراك (نسبة الاستخدام ووقت التصفير) */
export interface PlanLimit {
  /** اسم النافذة كما يسميها المحرّك (مثل «كل 5 ساعات» و«كل 7 أيام») */
  label: string;
  /** 0-100 */
  utilization: number | null;
  resetsAt: string | null;
  /** طول النافذة بالدقائق لو المحرّك يعطيه */
  windowMins?: number | null;
}

/**
 * حدود خطة محرّك واحد في صفحة الاستهلاك.
 * ok = رجّعها المحرّك (أو آخر قيمة معروفة: stale)؛ unavailable = ما فيه جلسة لهذا المحرّك أو ما يعطي حدوداً؛ error = فشل الطلب
 */
export interface EnginePlan {
  engine: Engine;
  state: "ok" | "unavailable" | "error";
  subscription?: string | null;
  limits: PlanLimit[];
  /** السطر اللي ينعرض بدل الأشرطة لما الحالة مو ok (أو تنبيه إن القيم قديمة) */
  message?: string;
  /** وقت جلب الحدود (ملي ثانية) */
  at?: number;
  /** القيم من آخر جلب ناجح، مو من هذا الطلب */
  stale?: boolean;
}

/** استهلاك مشروع واحد (من سجلات جلساته الموجودة) */
export interface ProjectUsage {
  /** المجلد الأصلي للمشروع (محادثات سريعة = "") */
  dir: string;
  sessions: number;
  today: UsageWindow;
  week: UsageWindow;
}

export interface ModelChoice {
  /** القيمة اللي تنرسل للمحرّك (اسم مختصر مثل sonnet، أو معرّف كامل) */
  value: string;
  label: string;
  description?: string;
  /** المعرّف الكامل اللي تشير له القيمة (مثل claude-sonnet-5)، لربط اسم النموذج في التكلفة بالاسم المعروض */
  resolved?: string;
  supportedEfforts?: ReasoningEffort[];
  /** ما يشمله الاشتراك: يشتغل برصيد إضافي بس */
  paid?: true;
}

export const REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return (REASONING_EFFORTS as readonly unknown[]).includes(value);
}

/** «الافتراضي» = ما نحدد نموذجاً ويستخدم المحرّك افتراضيه */
export const DEFAULT_MODEL = "default";

/** قبل ما يشتغل المحرّك أول مرة ما نعرف قائمته، فنعرض هذي */
export const FALLBACK_MODELS: ModelChoice[] = [
  { value: DEFAULT_MODEL, label: "الافتراضي", description: "النموذج الافتراضي في إعدادات Claude" },
  { value: "sonnet", label: "Sonnet" },
  { value: "opus", label: "Opus" },
  { value: "haiku", label: "Haiku" },
  { value: "fable", label: "Fable" },
];

/**
 * شكل معرّف النموذج المقبول (اسم مختصر أو معرّف كامل مثل claude-opus-4-7 أو sonnet[1m]،
 * أو مزوّد/نموذج في OpenCode، والنموذج نفسه ممكن فيه / أو @ مثل openrouter/anthropic/claude-x)
 */
export const MODEL_ID = /^[A-Za-z0-9][\w.:@/\-[\]]{0,149}$/;

/** اسم مقروء لمعرّف نموذج: من القائمة، أو من شكل المعرّف (claude-opus-4-7 ← Opus 4.7) */
export function modelLabel(model: string | undefined, list: ModelChoice[] = FALLBACK_MODELS): string {
  const m = model || DEFAULT_MODEL;
  const lower = m.toLowerCase();
  const hit = list.find((c) => c.value.toLowerCase() === lower || c.resolved?.toLowerCase() === lower) ?? FALLBACK_MODELS.find((c) => c.value === lower);
  if (hit) return hit.label;
  const parts = lower.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[.*\])?$/);
  if (parts) return `${parts[1][0].toUpperCase()}${parts[1].slice(1)} ${parts[2]}${parts[3] ? `.${parts[3]}` : ""}`;
  return m;
}

/**
 * حالة جاهزية المحرّك على هذا الجهاز؛ unsupported = مثبّت لكن إصداره أقدم من أقل إصدار مدعوم،
 * needs-api-key = Claude أو Codex بطريقة «مفتاح API» وما فيه مفتاح محفوظ
 */
export type EngineState = "ready" | "not-installed" | "needs-login" | "needs-api-key" | "unsupported" | "unknown" | "error";

/**
 * طريقة اتصال SeeWork بـ Claude:
 * claudeLogin = تسجيل دخول Claude الخاص بـ SeeWork، منفصل عن Claude Code على الجهاز (الافتراضي)؛ apiKey = مفتاح API يدخله المستخدم
 */
export type ClaudeAuthMode = "apiKey" | "claudeLogin";

/** حالة إعداد Claude كما تراها الواجهة: المفتاح نفسه ما يرجع أبداً، بس آخر 4 أحرف */
export interface ClaudeAuthInfo {
  mode: ClaudeAuthMode;
  keySaved: boolean;
  /** آخر 4 أحرف من المفتاح المحفوظ */
  keyHint?: string;
  /** مخزن كلمات المرور في النظام ما اشتغل (السبب بالعربي) */
  storeError?: string;
  /** الحساب المسجّل في Claude Code حالياً (من claude auth status)؛ غير معرّف = ما انفحص بعد أو تعذّر */
  account?: ClaudeAccount;
}

/** سر في مشروع: متغيّر بيئة قيمته في مخزن كلمات المرور وما ترجع للواجهة. agent = الوكيل وأوامره تشوفه */
export interface ProjectSecret {
  name: string;
  agent: boolean;
}
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const MAX_PROJECT_SECRETS = 50;
/** مخزن ويندوز ياخذ 2560 بايت للقيمة (1280 حرف) */
export const MAX_SECRET_CHARS = 1200;

/** طريقة اتصال Codex: حساب ChatGPT أو مفتاح OpenAI API */
export type CodexAuthMode = "chatgpt" | "apiKey";
/** المفتاح نفسه ما يرجع أبداً، بس آخر 4 أحرف */
export interface CodexAuthInfo {
  mode: CodexAuthMode;
  keySaved: boolean;
  keyHint?: string;
}

/** حساب Claude Code المسجّل (للعرض فقط) */
export interface ClaudeAccount {
  loggedIn: boolean;
  email?: string;
  orgName?: string;
  subscriptionType?: string;
  authMethod?: string;
}

/** المحرّكات اللي يقدر SeeWork يسجّل دخولها بنفسه (claude auth login و codex login) */
export type LoginEngine = "claude-code" | "codex";

/** تسجيل دخول محرّك من داخل SeeWork */
export type EngineLoginState =
  | { state: "idle" }
  | { state: "waiting"; url?: string }
  | { state: "done" }
  | { state: "cancelled" }
  | { state: "failed"; message: string };

/** نتيجة «اختبار المفتاح» */
export type ClaudeKeyTest = "valid" | "invalid" | "unreachable";

/** شكل مفتاح Anthropic المقبول (بدون مسافات، وطول معقول) */
export const ANTHROPIC_KEY_PATTERN = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;

export interface EngineStatus {
  engine: Engine;
  state: EngineState;
  /** إصدار الأداة إذا كانت مثبّتة */
  version?: string;
  /** سبب الحالة بالعربي (يلزم مع error وunsupported، ويفيد مع unknown) */
  message?: string;
  /** أمر التثبيت الرسمي للطرفية، يظهر لما تكون الأداة غير مثبّتة أو إصدارها غير مدعوم (يثبّت الأحدث) */
  installCommand?: string;
  /** أمر تسجيل الدخول الرسمي للطرفية، يظهر لما يلزم دخول أو تكون الحالة غير معروفة */
  loginCommand?: string;
  /** Claude فقط: طريقة الاتصال اللي انفحصت بها الحالة */
  auth?: ClaudeAuthMode;
  /** كان يشتغل وانسجّل خروجه (من الموقع، أو من الجهاز): الواجهة تنبّه فوراً */
  signedOut?: true;
  /** آخر مشكلة من محادثة حقيقية (حد استهلاك، شبكة، خدمة)؛ تروح مع أول دور ناجح */
  issue?: { kind: EngineErrorKind; at: number };
  /** الفحص ما رد في وقته (جهاز مضغوط غالباً): مؤقت، والخادم يعيد فحص المحرّك لحاله بمهلة أطول */
  slow?: boolean;
}

/** حالة git على الجهاز؛ بدونه نسخة الجلسة (worktree) ولقطات الأوامر ما تشتغل */
export interface GitStatus {
  installed: boolean;
  version?: string;
  /** سبب المشكلة بالعربي */
  message?: string;
}

/** أقل إصدار git ندعمه (git worktree remove ومسارات --git-path) */
export const MIN_GIT_VERSION = "2.20.0";

/** أجزاء إصدار x.y.z ولاحقته التجريبية (مثل beta.1 في 1.2.0-beta.1)؛ null لو ما فيه رقم إصدار */
function parseVersion(v: string): { nums: number[]; pre: string } | null {
  const m = v.match(/(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? "" } : null;
}

/**
 * يقارن إصدارين x.y.z: سالب لو a أقدم. يقبل نصاً حوله كلام (مثل «codex-cli 0.162.1»)،
 * والإصدار التجريبي أقدم من نفس الرقم بدون لاحقة (1.0.0-beta.1 < 1.0.0)، ولاحقتين تتقارنان أبجدياً.
 */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    const d = (x?.nums[i] ?? 0) - (y?.nums[i] ?? 0);
    if (d) return d;
  }
  const [p, q] = [x?.pre ?? "", y?.pre ?? ""];
  if (p === q) return 0;
  if (!p) return 1;
  if (!q) return -1;
  return p < q ? -1 : 1;
}

/** إصدار تجريبي (فيه لاحقة بعد x.y.z مثل -beta أو -rc) */
export const isPrereleaseVersion = (v: string) => !!parseVersion(v)?.pre;

/**
 * المستودع العام اللي ينشر فيه CI إصدارات SeeWork (مستودع الكود خاص). منه يقرأ الخادم releases/latest،
 * وروابط صفحة الإصدار مسموحة عليه فقط.
 */
export const RELEASES_REPO = "mgx757/seework-releases";

/**
 * رابط يُفتح من لوحة التحديث: https على github.com وداخل RELEASES_REPO فقط (بدون منفذ ولا اسم مستخدم).
 * الخادم يتحقق قبل ما يحفظ الرابط، والواجهة تتحقق قبل الفتح، وElectron يتحقق مرة ثالثة (apps/desktop/release-url.cjs).
 */
export function isAllowedReleaseUrl(raw: unknown): boolean {
  if (typeof raw !== "string" || raw.length > 500) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.port || u.username || u.password) return false;
  const prefix = `/${RELEASES_REPO}`;
  return u.pathname === prefix || u.pathname.startsWith(`${prefix}/`);
}

/** إصدار منشور من SeeWork (آخر إصدار نهائي في RELEASES_REPO) */
export interface UpdateRelease {
  /** الرقم بدون v */
  version: string;
  /** تاريخ النشر ISO */
  publishedAt: string;
  /** ملاحظات الإصدار نصاً كما كُتبت في CHANGELOG.md؛ الواجهة تعرضها نصاً عادياً (بدون HTML) */
  notes: string;
  /** صفحة الإصدار على GitHub (isAllowedReleaseUrl) */
  url: string;
  /** SHA256 لملف SeeWork-Setup.exe لو عرفناه */
  sha256?: string;
}

/** حالة التحقق من التحديثات (رد get-updates، وتُبث لكل النوافذ بعد أي تغيير) */
export interface UpdateInfo {
  /** إصدار SeeWork الشغّال */
  current: string;
  /** التحقق التلقائي (بعد 30 ثانية من التشغيل ثم كل 6 ساعات) */
  autoCheck: boolean;
  /** فيه تحقق شغّال الحين */
  checking: boolean;
  /** آخر تحقق نجح (ملي ثانية) */
  checkedAt?: number;
  /** آخر إصدار نهائي معروف، ولو كان أقدم أو نفس الحالي */
  latest?: UpdateRelease;
  /** latest أحدث من الحالي وما تخطّاه المستخدم */
  available: boolean;
  /** إصدارات اختار المستخدم «تخطَّ هذا الإصدار» لها */
  skipped: string[];
  /** سبب فشل آخر تحقق، بالعربي (يُعرض في الإعدادات فقط) */
  error?: string;
}

/** ملف يرفعه المستخدم مع رسالته؛ المحتوى base64 لأن القناة JSON */
export interface Attachment {
  name: string;
  mime: string;
  dataBase64: string;
}

/* ===== الصور والفيديو في المحادثة ===== */

/** أنواع الملفات اللي تنعرض في المحادثة. SVG ينعرض داخل <img> بس، وسكربتاته ما تشتغل فيها */
export const MEDIA_TYPES: Readonly<Record<string, { kind: "image" | "video"; mime: string }>> = {
  png: { kind: "image", mime: "image/png" },
  jpg: { kind: "image", mime: "image/jpeg" },
  jpeg: { kind: "image", mime: "image/jpeg" },
  gif: { kind: "image", mime: "image/gif" },
  webp: { kind: "image", mime: "image/webp" },
  avif: { kind: "image", mime: "image/avif" },
  bmp: { kind: "image", mime: "image/bmp" },
  svg: { kind: "image", mime: "image/svg+xml" },
  mp4: { kind: "video", mime: "video/mp4" },
  m4v: { kind: "video", mime: "video/mp4" },
  mov: { kind: "video", mime: "video/quicktime" },
  webm: { kind: "video", mime: "video/webm" },
  ogv: { kind: "video", mime: "video/ogg" },
};

/** نوع الملف من امتداده، أو null لو ما ينعرض */
export function mediaType(file: string): { kind: "image" | "video"; mime: string } | null {
  const ext = /\.([a-z0-9]{2,4})$/i.exec(file)?.[1]?.toLowerCase();
  return ext && Object.hasOwn(MEDIA_TYPES, ext) ? MEDIA_TYPES[ext]! : null;
}

export type FileKind = "image" | "video" | "audio" | "pdf" | "text" | "file";

const plain = { kind: "text", mime: "text/plain" } as const;
const binary = { kind: "file", mime: "application/octet-stream" } as const;
/** ملفات غير الصور والفيديو يسلّمها الوكيل. النصي ينقرأ نصاً دايماً (حتى HTML)، والباقي ينحفظ بس */
const FILE_TYPES: Readonly<Record<string, { kind: FileKind; mime: string }>> = {
  pdf: { kind: "pdf", mime: "application/pdf" },
  mp3: { kind: "audio", mime: "audio/mpeg" }, wav: { kind: "audio", mime: "audio/wav" }, m4a: { kind: "audio", mime: "audio/mp4" }, ogg: { kind: "audio", mime: "audio/ogg" }, flac: { kind: "audio", mime: "audio/flac" },
  txt: plain, md: plain, csv: plain, tsv: plain, json: plain, html: plain, htm: plain, xml: plain, yaml: plain, yml: plain, log: plain, srt: plain, vtt: plain, ics: plain,
  doc: binary, docx: binary, xls: binary, xlsx: binary, ppt: binary, pptx: binary, odt: binary, ods: binary, odp: binary, rtf: binary, epub: binary, psd: binary, ai: binary, zip: binary, rar: binary, "7z": binary, tar: binary, gz: binary,
};

/** نوع أي ملف نعرضه أو نحفظه من المحادثة، أو null */
export function fileType(file: string): { kind: FileKind; mime: string } | null {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(file)?.[1]?.toLowerCase();
  return mediaType(file) ?? (ext && Object.hasOwn(FILE_TYPES, ext) ? FILE_TYPES[ext]! : null);
}

/** أكبر ملف ينعرض داخل المحادثة */
export const MAX_MEDIA_BYTES = 200 * 1024 * 1024;
/** حجم الجزء الواحد: صغير عشان ما يعطّل باقي الرسائل على نفس الاتصال */
export const MEDIA_CHUNK_BYTES = 1024 * 1024;
/** بداية مسار صورة رجّعها المحرّك نفسه وحفظها SeeWork مع مرفقات الجلسة (مو ملف في المشروع) */
export const STORED_MEDIA = "seework-media:";

export type MediaChunk =
  | { offset: number; size: number; mime: string; /** يتغيّر لو تغيّر الملف */ rev: string; /** base64 */ data: string }
  | { error: "missing" | "large"; size?: number };

/** حد حجم الملف الواحد المرفوع */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** أقصى عدد مرفقات في الرسالة الواحدة */
export const MAX_ATTACHMENTS = 4;

/** حد الرسالة الواحدة على WebSocket: أقصى مرفقات بعد ترميز base64 (×4/3) + هامش للنص والـ JSON */
export const MAX_MESSAGE_BYTES = Math.ceil((MAX_ATTACHMENTS * MAX_ATTACHMENT_BYTES * 4) / 3) + 1024 * 1024;

/** مسار الواجهة في وضع التطوير اللي يقدّم رمز الاتصال (Vite middleware) */
export const DEV_TOKEN_PATH = "/__seework/token";

/** بروتوكول فرعي ثابت يختاره الخادم؛ والرمز نفسه يُرسل كبروتوكول ثاني بهذه البادئة */
export const WS_PROTOCOL = "seework.v1";
export const WS_TOKEN_PREFIX = "seework.token.";
/**
 * بروتوكول فرعي إضافي: العميل يتعهّد إن أول رسالة منه resume (ولو فاضي)، فالخادم يحجز أحداث الجلسات لين توصل
 * بدون مهلة. بدونه (عميل قديم) البث الحي يبدأ بعد مهلة قصيرة، وresume يوصل بعدها يكرر أحداث انبثّت
 */
export const WS_RESUME_PROTOCOL = "seework.resume";

/** هل العميل عرض WS_RESUME_PROTOCOL في Sec-WebSocket-Protocol؟ */
export function offersResume(header: string | string[] | undefined): boolean {
  return (Array.isArray(header) ? header.join(",") : (header ?? "")).split(",").some((p) => p.trim() === WS_RESUME_PROTOCOL);
}

export interface DirEntry {
  name: string;
  path: string;
}

/** awaiting-answer = الوكيل سأل سؤالاً (AskUserQuestion) وينتظر جواب المستخدم */
export type SessionStatus = "idle" | "running" | "awaiting-approval" | "awaiting-answer" | "error";

/** worktree = نسخة git مستقلة للجلسة (الافتراضي في مستودع git)؛ direct = العمل مباشرة في المجلد */
export type Isolation = "worktree" | "direct";

/** ملفات منعت الدمج وفرقها عن آخر commit نهايات الأسطر بس (CRLF وLF) */
export interface LineEndingsOnly {
  /** كم ملف من اللي منعت الدمج */
  count: number;
  /** أمر يرجّعها مثل آخر commit؛ غير موجود لو الأسماء كثيرة أو فيها علامات ما تنكتب بأمان */
  command?: string;
  /** المشروع فيه ملف .gitattributes */
  attributes: boolean;
}

/** أين تشتغل الجلسة فعلياً */
export interface WorkspaceInfo {
  mode: Isolation;
  /** عدد الجلسات الثانية النشطة على نفس النسخة (بعد /clear)؛ لا ينحفظ، الخادم يحسبه عند البث */
  sharedBy?: number;
  /** المجلد اللي اختاره المستخدم */
  originalDir: string;
  /** المجلد مستودع git (في direct: هل لقطات الأوامر والتراجع متوفرة) */
  git: boolean;
  /** worktree فقط: مسار النسخة داخل مجلد البيانات */
  worktreePath?: string;
  /** worktree فقط: فرع الجلسة seework/<معرّف قصير> */
  branch?: string;
  /** worktree فقط: الـ commit اللي بدأت منه الجلسة */
  baseCommit?: string;
  /** worktree فقط: الفرع اللي كان مفتوح في المجلد الأصلي (null = HEAD منفصل، ما يُدمج) */
  baseBranch?: string | null;
  /** active = النسخة شغّالة؛ merged = جلسة من إصدار قديم انحذفت نسختها بعد الدمج (أول رسالة تفتح لها نسخة جديدة) */
  state?: "active" | "merged";
  /** worktree فقط: وقت آخر «حفظ ودمج»، ويروح لما تتغيّر ملفات بعده (isMerged) */
  mergedAt?: number;
  /** النسخة انحذفت من برا (عند التحميل)؛ الجلسة تنعرض وما تشتغل */
  missing?: boolean;
  /** محادثة سريعة: بلا مشروع، تشتغل في مجلد مؤقت خاص بها داخل مجلد البيانات (direct دائماً) */
  scratch?: boolean;
  /** worktree فقط: آخر طلب دمج (PR) انفتح لفرع الجلسة من SeeWork */
  pr?: { url: string; status?: PrStatus; auto?: PrAutoFix };
  /** worktree فقط: تحديث النسخة من الفرع الأصلي وقف على تعارض، وهذي ملفاته (باقي تنحل وتنحفظ) */
  conflicts?: string[];
  /** worktree فقط: ملفات كان فيها تعارض وانحلّ؛ تنعرض أول المراجعة */
  resolved?: string[];
  /** worktree فقط: مجلدات node_modules في النسخة اللي حزمها روابط للمشروع الأصلي (مسارات نسبية) */
  packagesLinks?: string[];
  /** نفس الشي من إصدار قديم: المجلد كله رابط واحد */
  packagesLink?: string;
  /** المستخدم تجاهل بطاقة الحزم في هذي الجلسة */
  packagesDismissed?: boolean;
}

/** شغل الجلسة كله في الفرع الأصلي: اندمجت، وما تغيّر بعد الدمج شي */
export const isMerged = (ws: Pick<WorkspaceInfo, "state" | "mergedAt"> | undefined): boolean => ws?.state === "merged" || ws?.mergedAt !== undefined;

/** ملف تغيّر (في لوحة التغييرات أو بعد أمر shell) */
/** نوع مدخل ذاكرة المشروع: summary يكتبه SeeWork (ملخص جلسة)، والباقي يكتبها المستخدم */
export const MEMORY_KINDS = ["decision", "convention", "note", "summary"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
/** الأنواع اللي يقدر الوكيل يقترحها (الملخص يكتبه SeeWork بنفسه) */
export const MEMORY_PROPOSAL_KINDS = ["decision", "convention", "note"] as const;
export type MemoryProposalKind = (typeof MEMORY_PROPOSAL_KINDS)[number];
export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  text: string;
  /** آخر تحديث (ms) */
  at: number;
  /** الجلسة اللي كتبته (الملخص: جلسته) */
  sessionId?: string;
  /** عدّله المستخدم بيده: الملخص التلقائي ما يكتب فوقه */
  edited?: boolean;
}

export interface ChangedFile {
  /** مسار نسبي لمجلد الجلسة */
  path: string;
  status: "added" | "modified" | "deleted";
  before: string;
  after: string;
  /** ملف ثنائي: ما نعرض محتواه */
  binary?: boolean;
  /** المحتوى أكبر من حد العرض: before/after فارغين */
  truncated?: boolean;
}

/** فحص مجلد قبل بدء جلسة فيه (رد على inspect-folder) */
/** سقف العمل من آخر رسالة للمستخدم؛ حقل غير موجود = بدون حد */
export interface WorkLimits {
  costUsd?: number;
  minutes?: number;
}
export const MAX_LIMIT_USD = 1000;
export const MAX_LIMIT_MINUTES = 1440;

export interface FolderInfo {
  path: string;
  /** المجلد داخل مستودع git له commit واحد على الأقل */
  git: boolean;
  /** سبب عدم توفر worktree (مثلاً ما فيه commit بعد، أو git غير مثبّت) */
  reason?: string;
  /** الفرع الحالي (null = HEAD منفصل) */
  branch?: string | null;
  /** عدد الملفات المعدّلة أو غير المتتبَّعة في المستودع (ما تنتقل لنسخة الجلسة) */
  dirtyFiles?: number;
  /** إعداد «ملفات تنسخ للنسخة» لهذا المشروع (فقط لو git وفيه commit) */
  copy?: CopyInfo;
  /** إعداد فحص ما قبل الدمج للمستودع */
  mergeGuard?: MergeGuardInfo;
  /** سقف التكلفة والوقت لشغل المشروع؛ error = سبب رفض آخر حفظ */
  limits?: WorkLimits & { error?: string };
  /** بعد كل دمج، المحرّك يقترح ملاحظات للذاكرة (مطفّي من البداية) */
  mergeNotes?: boolean;
  /** وش نسوي بحزم النسخ الجديدة */
  packages?: PackagesChoice;
  /** سياسة المشروع؛ error = سبب رفض آخر حفظ، broken = الملف ما ينقرأ (كل شي يسأل لين ينحفظ من جديد) */
  policy?: ProjectPolicy & { error?: string; broken?: true };
  /** أسماء أسرار المشروع بدون قيمها */
  secrets?: { list: ProjectSecret[]; error?: string };
  /** إعدادات Claude في المجلد (سكلز ووكلاء وأوامر وخوادم MCP) وقرار الثقة فيه */
  trust?: ProjectTrustInfo;
  openCodeTrust?: ProjectTrustInfo;
}

/** محرّكات لها قرار ثقة بالمجلد (caps.trust) */
export type TrustEngine = "claude-code" | "opencode";

/** قرار الثقة بمجلد: موثوق (تنحمّل سكلزه ووكلاؤه وأوامره) أو بدون إعدادات المشروع */
export type TrustDecision = "trusted" | "untrusted";

/**
 * حالة خادم MCP من .mcp.json: approved/declined = وافق أو رفض المستخدم على أمره الحالي بالضبط،
 * changed = وافق قبل لكن أمره تغيّر (يحتاج موافقة جديدة)، new = ما انسأل عنه
 */
export type McpServerState = "approved" | "declined" | "changed" | "new";

/** خادم MCP في .mcp.json حق المشروع كما يُعرض للموافقة (بدون قيم env: ممكن تكون أسرار) */
export interface ProjectMcpServer {
  name: string;
  /** stdio (يشغّل أمراً على جهازك) أو http/sse (يتصل بعنوان) */
  kind: string;
  /** stdio: الأمر مع وسائطه كما ينكتب في الطرفية */
  command?: string;
  /** http/sse: العنوان */
  url?: string;
  /** أسماء متغيرات البيئة اللي يمررها (بدون قيمها) */
  envKeys?: string[];
  state: McpServerState;
}

/** أمر يشتغل لحاله مع شغل Claude، من .claude/settings.json حق المشروع. كل أمر يحتاج موافقة لحاله */
export interface ProjectHook {
  /** بصمة الأمر ومحتوى سكربته: الموافقة عليها */
  key: string;
  event: string;
  /** الأدوات اللي يشتغل معها */
  matcher?: string;
  command: string;
  /** ملفات المشروع اللي يشغّلها */
  files: string[];
  state: McpServerState;
}

/** ما بينحمّل من مجلد المشروع لو وثقت فيه */
export interface ProjectTrustInfo {
  engine?: TrustEngine;
  /** المجلد اللي ينحفظ له القرار: جذر المستودع، أو المجلد نفسه لو مو git */
  root: string;
  /** null = ما انسأل المستخدم بعد */
  decision: TrustDecision | null;
  skills: number;
  agents: number;
  commands: number;
  mcp: ProjectMcpServer[];
  /** عدد مفاتيح الـ frontmatter اللي بتنحذف لأنها تعطي صلاحيات أو تشغّل أوامر (مثل allowed-tools وhooks) */
  strippedKeys: number;
  /** سكلز أكبر من الحد فما بتنحمّل */
  oversize: string[];
  /** سبب تعذّر قراءة .mcp.json (ملف تالف مثلاً) */
  mcpError?: string;
  hooks?: ProjectHook[];
  /** hooks بنوع ما يشغّله SeeWork */
  unsupportedHooks?: number;
}

/** قرار ثقة محفوظ (لقائمة «المجلدات الموثوقة» في الإعدادات) */
export interface TrustEntry {
  engine?: TrustEngine;
  root: string;
  decision: TrustDecision;
  decidedAt: number;
  /** خوادم .mcp.json الحالية في المجلد مع حالتها */
  mcp: ProjectMcpServer[];
  hooks?: ProjectHook[];
  /** المجلد ما عاد موجوداً */
  missing?: boolean;
}

/** نافذة الثقة لازم تطلع قبل بدء الجلسة: ما انسأل وفيه شي ينحمّل، أو موثوق وفيه خادم MCP جديد أو تغيّر أمره */
export function needsTrustPrompt(t: ProjectTrustInfo | undefined): boolean {
  if (!t) return false;
  if (t.engine === "opencode") return t.decision === null;
  if (t.decision === null) return t.skills + t.agents + t.commands + t.mcp.length + (t.hooks?.length ?? 0) > 0;
  return t.decision === "trusted" && [...t.mcp, ...(t.hooks ?? [])].some((m) => m.state === "new" || m.state === "changed");
}

/** إعداد نسخ الملفات المتجاهلة (مثل .env) لنسخة الجلسة، مربوط بمسار المستودع ومحفوظ في مجلد البيانات */
/**
 * فحص ما قبل «حفظ ودمج» (إعداد المشروع): يوقف الدمج للمراجعة لو الـ commit بيضم شي مشبوه.
 * generatedDirs: أنماط اسم مجلد (جزء واحد من المسار، * و ?) تنطبق على الملفات الجديدة غير المتتبَّعة فقط.
 * sensitive: أنماط اسم ملف (* و ?)؛ النمط اللي يبدأ بـ ! استثناء (مثل !.env.example).
 */
export interface MergeGuardSettings {
  maxUntracked: number;
  maxFileMB: number;
  maxTotalMB: number;
  generatedDirs: string[];
  sensitive: string[];
}

export const DEFAULT_MERGE_GUARD: MergeGuardSettings = {
  maxUntracked: 200,
  maxFileMB: 5,
  maxTotalMB: 50,
  generatedDirs: ["node_modules*", "dist", "build", "out", ".venv", "venv", "__pycache__", ".next", "target", "coverage"],
  sensitive: [".env", ".env.*", "!.env.example", "*.pem", "*.key", "id_rsa*"],
};

/** حدود الإعداد (القيم برا الحدود ترفض) */
export const MERGE_GUARD_LIMITS = { maxUntracked: [1, 1_000_000], maxFileMB: [1, 10_000], maxTotalMB: [1, 100_000], patterns: 50, patternLength: 100 } as const;

/** إعداد الفحص كما يظهر في إعدادات المشروع */
export interface MergeGuardInfo {
  settings: MergeGuardSettings;
  /** للمشروع إعداد محفوظ (غير كذا الافتراضي) */
  custom: boolean;
  /** سبب رفض آخر حفظ */
  error?: string;
}

export type MergeReviewReason = "count" | "generated" | "sensitive" | "file-size" | "total-size" | "secret" | "package" | "code";

/** سر محتمل بيدخل الدمج أو الـ PR. السر نفسه ما ينرسل: المكان والنوع وأول حروف بس */
export interface SecretFinding {
  /** فاضي = في النص المكتوب (رسالة الـ commit أو عنوان الطلب ووصفه)، أو الفحص نفسه تعذّر (unscanned) */
  path: string;
  line?: number;
  /** انشال من الملف لكنه باقي في commit سابق من الجلسة */
  past?: true;
  kind: "key" | "private-key" | "password" | "unscanned";
  /** الخدمة صاحبة المفتاح (مثل GitHub) */
  label?: string;
  hint?: string;
}

/** بطاقة مراجعة الدمج: اللي بيدخل الـ commit لو كمّلنا */
export interface MergeReview {
  /** بصمة قائمة الملفات المعروضة؛ ترجع مع الأمر، و«ادمج كما هي» ما تنفّذ إلا لو طابقت الحالة الحالية */
  fingerprint: string;
  reasons: MergeReviewReason[];
  settings: MergeGuardSettings;
  counts: { files: number; untracked: number; bytes: number; generated: number; sensitive: number; large: number };
  /** أكبر 20 مسار، مجمّعة حسب المجلد ("" = جذر النسخة) */
  largest: { dir: string; files: { path: string; bytes: number }[] }[];
  /** ملفات جديدة غير متتبَّعة يستبعدها «استبعد المشبوهة» (عينة) */
  suspicious: { path: string; why: "generated" | "sensitive" | "large" }[];
  /** ملفات حساسة متتبَّعة أصلاً وفيها تعديل: الاستبعاد ما يشملها، وتنشال من التتبع يدوياً */
  trackedSensitive: string[];
  secrets?: SecretFinding[];
  packages?: PackageFinding[];
  code?: CodeFinding[];
}

/** سطر جديد فيه نمط كود خطر (codeScan.ts) */
export interface CodeFinding {
  path: string;
  line?: number;
  kind: "command" | "sql" | "eval" | "html" | "tls" | "deserialize";
  /** السطر نفسه مختصر، والأسرار ممسوحة منه */
  code: string;
}

/** حزمة أضافتها الجلسة (أو غيّرت نسختها) وفيها ثغرة معروفة عالية أو حرجة */
export interface PackageFinding {
  name: string;
  versions: string[];
  severity: "high" | "critical";
  /** عنوان أخطر ثغرة ورابطها، وعدد الثغرات العالية والحرجة */
  title: string;
  url?: string;
  count: number;
}

export interface CopyInfo {
  /** للمشروع إعداد محفوظ (حتى لو قائمته فاضية) */
  configured: boolean;
  /** الأنماط المحفوظة (نسبة لجذر المستودع) */
  patterns: string[];
  /** الملفات الموجودة الحين اللي تطابق الأنماط وبتنتقل للنسخة */
  files: string[];
  /** ملفات .env* موجودة وما لها إعداد: اقتراح للمستخدم (يظهر فقط لو configured = false) */
  suggested: string[];
  /** سبب رفض آخر حفظ للأنماط */
  error?: string;
}

/** أقصى عدد أنماط في إعداد المشروع */
export const MAX_COPY_PATTERNS = 50;

/** مدير الحزم اللي يحدده ملف lock في النسخة */
export type PackageManager = "pnpm" | "npm" | "yarn" | "bun";

/** تثبيت الحزم في نسخة الجلسة: يظهر زره لو فيها ملف lock؛ ما ينشغّل إلا بضغطة المستخدم */
export interface InstallInfo {
  manager: PackageManager;
  /** الأمر اللي بينشغّل بالضبط (يظهر للمستخدم قبل الضغط) */
  command: string;
  /** مجلد التثبيت نسبةً لجذر النسخة ("." = الجذر) */
  dir: string;
  /** التثبيت شغّال الحين */
  running?: boolean;
  /** النسخة ما فيها الحزم */
  missing?: boolean;
  /** نقدر نربطها من المشروع الأصلي (نفس ملف lock وحزمه موجودة) */
  linkable?: boolean;
  /** الأصل ناقصه الحزم: الأمر اللي يثبّتها فيه مرة وحدة، وبعدها ترتبط بها النسخ */
  shareCommand?: string;
  /** node_modules رابط لمجلد المشروع الأصلي */
  linked?: boolean;
}

/** برنامج ماسك ملف مقفول. ours = شغّله SeeWork (سيرفر تجربة مثلاً) فنقدر نوقفه بضغطة */
export interface FileHolder {
  pid: number;
  name: string;
  ours?: true;
  startedAt?: number;
}

/** خطأ معروف في مخرجات أمر فشل، نعرضه ببطاقة تشرحه */
export type SessionProblem =
  | {
      id: string;
      kind: "native";
      /** إصدار Node اللي انبنت له المكتبة، واللي شغّلها */
      built?: string;
      running?: string;
      /** أمر الحل (إعادة بناء، أو تثبيت لو الحزم مربوطة)؛ ناقص = ما لقينا ملف lock */
      command?: string;
      linked?: true;
    }
  | {
      id: string;
      kind: "locked";
      path: string;
      /** جاري البحث عن البرنامج */
      checking?: true;
      holders?: FileHolder[];
      /** الملف ما عاد موجوداً */
      gone?: true;
    };

/** حزم النسخ الجديدة لكل مشروع: ask = بطاقة تسأل، link = اربط من الأصلي، main = ولو ناقصه ثبّتها فيه مرة واربط، install = ثبّت في النسخة، never = لا تسأل */
export const PACKAGES_CHOICES = ["ask", "link", "main", "install", "never"] as const;
export type PackagesChoice = (typeof PACKAGES_CHOICES)[number];

/** أوامر فحص المشروع (زر «شغّل الفحوص»): ما تنشغّل إلا بطلب المستخدم، أو بعد كل دور غيّر ملفات لو فعّل auto */
export interface ChecksConfig {
  commands: string[];
  /** يشغّل الفحوص تلقائياً بعد كل دور غيّر ملفات (مطفأ افتراضياً) */
  auto: boolean;
  /** لو فشلت الفحوص التلقائية: يرسل الفشل للوكيل يصلحه ويعيد الفحص، بحد أقصى */
  fix?: boolean;
  /** لغة رسالة الإصلاح (لغة الواجهة وقت الحفظ) */
  lang?: "ar" | "en";
}

export const MAX_CHECK_COMMANDS = 8;

/** نتيجة أمر فحص واحد؛ output = آخر جزء من المخرجات */
/** خطوة في خطة الوكيل (update_plan) */
export interface AgentPlanStep {
  step: string;
  status: "pending" | "in_progress" | "completed";
}
export const AGENT_PLAN_STATUSES = ["pending", "in_progress", "completed"] as const;
export const MAX_AGENT_PLAN_STEPS = 20;
export const MAX_AGENT_PLAN_STEP_CHARS = 200;

export interface CheckRun {
  command: string;
  ok: boolean;
  code?: number;
  output: string;
  /** سبب غير الكود: ما انشغّل، تجاوز المهلة، أُوقف، أو ما انشغّل لأن اللي قبله فشل بإيقاف */
  message?: string;
}

/** آخر جزء من مخرجات الأمر الفاشل اللي نرسله للوكيل */
export const FAILURE_OUTPUT_CHARS = 3000;

/** رسالة «صلّح الفحوص» للوكيل: الأوامر اللي فشلت وآخر جزء من مخرجاتها. auto = أرسلها SeeWork لحاله ويعيد الفحص بنفسه */
export function checksFailurePrompt(results: readonly CheckRun[], english: boolean, auto = false): string {
  const t = (ar: string, en: string) => (english ? en : ar);
  const tail = (s: string) => (s.length > FAILURE_OUTPUT_CHARS ? `…\n${s.slice(s.length - FAILURE_OUTPUT_CHARS)}` : s);
  const parts = results
    .filter((r) => !r.ok && !r.message?.startsWith("ما انشغّل"))
    .map((r) => {
      const status = r.code !== undefined ? t(`الكود ${r.code}`, `exit code ${r.code}`) : (r.message ?? t("فشل", "failed"));
      return `$ ${r.command} (${status})\n\`\`\`\n${tail(r.output.trim()) || t("(بدون مخرجات)", "(no output)")}\n\`\`\``;
    });
  const head = auto
    ? t(
        "فشلت فحوص المشروع بعد التغييرات. صلّح السبب، ولا تحذف الاختبارات أو تعطّلها عشان تنجح. SeeWork بيعيد الفحص بعد ما تخلص:",
        "The project checks failed after the changes. Fix the cause, and don’t delete or disable tests to make them pass. SeeWork will run the checks again when you finish:",
      )
    : t("فشلت فحوص المشروع بعد التغييرات. صلّحها وشغّلها مرة ثانية للتأكد:", "The project checks failed after the changes. Please fix them, then run them again to confirm:");
  return `${head}\n\n${parts.join("\n\n")}`;
}

/** مهمة في لوحة مهام المشروع (من خطة أو يضيفها المستخدم)؛ حالتها تنحسب من الجلسة المربوطة */
/** أقصى محاولات متوازية لمهمة وحدة */
export const MAX_TASK_ATTEMPTS = 4;

/** نتيجة آخر موعد لمهمة مجدولة. skipped: شغل المرة السابقة ما انراجع. missed: SeeWork ما كان شغّال وقتها */
export interface Reminder {
  id: string;
  title: string;
  detail?: string;
  lang: "ar" | "en";
  /** موعده الأصلي */
  at: number;
  /** فات وقته والتطبيق مقفول، وانعرض أول ما انفتح */
  late?: true;
}

export interface ScheduleRun {
  at: number;
  result: "started" | "failed" | "skipped" | "missed" | "reminded";
  message?: string;
  /** جلسة هذي المرة، أو الجلسة السابقة اللي تنتظر المراجعة (skipped) */
  sessionId?: string;
  /** عدد المحادثات القديمة اللي انحذفت بعد هذي المرة (keep) */
  cleaned?: number;
}

/** أكثر عدد محادثات تحتفظ فيه مهمة مجدولة لو فيها تنظيف */
export const MAX_SCHEDULE_KEEP = 100;

/** مهمة تتكرر في وقت وأيام محددة بتوقيت الجهاز. كل موعد يضيف مهمة في اللوحة ويبدأ جلستها */
export interface TaskSchedule {
  id: string;
  title: string;
  detail?: string;
  /** تذكير: إشعار بالعنوان والتفاصيل في وقته، بدون وكيل ولا محادثة. المحرّك والموافقات ما تُستخدم */
  remind?: true;
  engine: Engine;
  model?: string;
  /** بدون «الوصول الكامل»: المهمة تبدأ وما فيه أحد يتابعها */
  approvalMode: "ask" | "partial";
  lang: "ar" | "en";
  /** HH:MM */
  time: string;
  /** 0 = الأحد … 6 = السبت؛ فاضية لو date موجود */
  days: number[];
  /** YYYY-MM-DD: مرة وحدة في هذا اليوم، وبعدها تنحذف الجدولة */
  date?: string;
  /** لو فات الموعد (الجهاز مقفول)، تشتغل أول ما يفتح SeeWork */
  catchUp?: true;
  /** سقف كل مرة تشتغل فيها؛ الحقل غير الموجود يمشي على سقف المشروع */
  limits?: WorkLimits;
  /** تبقى آخر keep محادثة، والأقدم تنحذف لحالها؛ بدونه تبقى كلها */
  keep?: number;
  paused?: true;
  createdAt: number;
  last?: ScheduleRun;
  /** الموعد الجاي (يحسبه الخادم) */
  next?: number;
}

export type ScheduleInput = Omit<TaskSchedule, "id" | "createdAt" | "last" | "next"> & { /** بدونه: جدولة جديدة */ id?: string };

/** Issue مفتوح في مستودع المشروع، مثل ما يرجعه gh */
export interface GithubIssue {
  number: number;
  title: string;
  labels: string[];
  author: string;
  updatedAt: string;
}

/** الـ Issue اللي جات منه المهمة */
export interface TaskIssue {
  /** owner/name */
  repo: string;
  number: number;
  url: string;
  author?: string;
}

export interface ProjectTask {
  id: string;
  title: string;
  detail?: string;
  /** جات من GitHub: تفاصيلها كتبها صاحب الـ Issue، مو المستخدم */
  issue?: TaskIssue;
  /** الخطة اللي انقسمت منها (سياق لجلسة المهمة) */
  plan?: string;
  createdAt: number;
  /** الجلسة اللي بدأت لهذي المهمة (أول محاولة) */
  sessionId?: string;
  /** محاولات متوازية لنفس المهمة (كل وحدة جلسة بنسختها المستقلة، غالباً بمحرّكات مختلفة)؛ فيها sessionId */
  attempts?: string[];
  /** علّمها المستخدم «تمت» */
  doneAt?: number;
  /** تبدأ لحالها بعد ما تخلص مهمة ثانية؛ ينشال لما تبدأ */
  after?: TaskAfter;
  /** الجدولة اللي أضافت المهمة */
  schedule?: string;
  /** آخر رأي للحَكَم في محاولاتها */
  verdict?: TaskVerdict;
  /** سقف لهذي المهمة لحالها، لكل محاولة؛ الحقل غير الموجود يمشي على سقف المشروع */
  limits?: WorkLimits;
}

/** رأي الحَكَم (محرّك يقارن المحاولات المتوازية): ترشيح بس، والدمج بيد المستخدم */
export interface TaskVerdict {
  at: number;
  engine: Engine;
  /** جلسات المحاولات اللي قارنها، بترتيب أرقامها في كلامه */
  attempts: string[];
  /** الجلسة المرشّحة؛ بدونها = ما رشّح وحدة */
  pick?: string;
  reason: string;
  /** ملاحظة لكل محاولة، بمعرّف جلستها */
  notes: Record<string, string>;
}

/** متى تبدأ المهمة المربوطة لو مو بعد الدمج: نجحت اللي قبلها (بدون انتظار الدمج) أو فشلت */
export type TaskCondition = "passed" | "failed";

/** بدء تلقائي بعد مهمة ثانية (اندمجت أو انعلّمت «تمت»، أو حسب when)، بالمحرّك اللي اختاره المستخدم */
export interface TaskAfter {
  /** معرّف المهمة اللي ننتظرها */
  task: string;
  /** بدونه: بعد الدمج أو «تمت» */
  when?: TaskCondition;
  engine: Engine;
  model?: string;
  /** بدون «الوصول الكامل»: المهمة تبدأ والمستخدم ممكن يكون مو موجود */
  approvalMode: "ask" | "partial";
  lang: "ar" | "en";
  /** سبب فشل البدء التلقائي (المهمة تبقى تنتظر بدء يدوي) */
  failed?: string;
}

/** نطاق «راجع بمحرّك ثاني»: آخر دور فيه تغييرات، أو كل تغييرات الجلسة */
export type ReviewScope = "turn" | "session";

/**
 * تفويض مهمة لمحرّك ثاني داخل نفس الجلسة (وكيل فرعي): execute = ينفّذ (بموافقات الجلسة نفسها)،
 * review = يراجع التغييرات للقراءة فقط
 */
export type DelegationMode = "execute" | "review";
/** مين بدأ التفويض: المستخدم من الواجهة، أو وكيل الجلسة بأداة seework_delegate */
export type DelegationSource = "ui" | "tool";

/** تفويض شغّال الحين على الجلسة */
export interface DelegationRunning {
  id: string;
  engine: Engine;
  mode: DelegationMode;
  source: DelegationSource;
  startedAt: number;
}

/** حدود مهلة التفويض بالدقائق (الإعداد العام delegationTimeoutMin) */
export const DELEGATION_TIMEOUT_RANGE = { min: 1, max: 120 } as const;
/** أقصى طول لنص مهمة التفويض */
export const MAX_DELEGATION_TASK = 20_000;

/** الفحوص شغّالة الحين: الأمر الحالي وترتيبه */
export interface ChecksRunning {
  current: string;
  index: number;
  total: number;
}

export interface PendingPlan {
  id: string;
  text: string;
}

export const MAX_PLAN_CHARS = 64_000;
export const PLAN_READ_ONLY = "وضع التخطيط للقراءة فقط.";

/** رسالة تنتظر دورها: كتبها المستخدم والوكيل شغّال، وتنرسل تلقائياً بعد ما يخلص الدور (بالترتيب) */
export interface QueuedPrompt {
  id: string;
  text: string;
  /** النموذج اللي تنرسل به (اختيار المستخدم وقت الإضافة)؛ بدونه = نموذج الجلسة وقت الإرسال */
  model?: string;
  /** مرفقات محفوظة على الخادم: رسالة توجيه ما وصلت للدور ترجع للانتظار بمرفقاتها */
  files?: QueuedFile[];
  /** أرسلها وكيل محادثة ثانية في المشروع، مو المستخدم */
  from?: AgentSender;
  createdAt: number;
}
/** المحادثة اللي أرسل وكيلها الرسالة؛ hops = كم مرة انتقلت الرسايل بين الوكلاء من آخر رسالة للمستخدم */
export interface AgentSender {
  id: string;
  title: string;
  hops: number;
}
/** تقرير المحادثة: ملخص، أو معه كل الرسائل */
export type ReportKind = "summary" | "full";
export type ReportLang = "ar" | "en";
/** مرفق رسالة في الانتظار (محفوظ في مجلد مرفقات الجلسة) */
export interface QueuedFile {
  name: string;
  mime: string;
  path: string;
}
/** أقصى عدد رسائل في الانتظار، وأقصى طول للرسالة الوحدة */
export const MAX_QUEUE = 20;
export const MAX_QUEUED_CHARS = 100_000;

export interface SessionInfo {
  switchingEngine?: boolean;
  /** حجم السياق بعد آخر رد، وأقصى حجم للنموذج (بالتوكن). غير موجود = المحرّك ما بلّغ عنه */
  context?: { used: number; window?: number };
  /** SeeWork يضغط السياق الحين (تلقائي) */
  compacting?: true;
  /** رسائل تنتظر دورها (بالترتيب) */
  queue?: QueuedPrompt[];
  /** الانتظار موقوف (بعد خطأ أو إيقاف أو فشل إرسال) لين يضغط المستخدم «كمّل» */
  queuePaused?: boolean;
  id: string;
  /** المجلد اللي يشتغل فيه المحرّك فعلياً (مسار الـ worktree، أو المجلد نفسه في direct) */
  cwd: string;
  workspace: WorkspaceInfo;
  /** زر «تثبيت الحزم»: فقط لنسخة شغّالة فيها ملف lock */
  install?: InstallInfo;
  /** خطأ معروف في آخر أمر فشل (مكتبة لإصدار Node ثاني، أو ملف مقفول) */
  problem?: SessionProblem;
  /** فحوص المشروع شغّالة */
  checks?: ChecksRunning;
  /** الإصلاح التلقائي شغّال (الوكيل يصلح فشل الفحوص، أو الفحص ينعاد بعده) */
  fix?: { round: number; max: number };
  /** SeeWork أوقف الشغل لأنه وصل سقف التكلفة أو الوقت؛ يختفي مع الرسالة الجاية */
  limitHit?: "cost" | "time";
  /** وقت الشغل الفعلي من بداية الجلسة: بدون انتظار المستخدم أو الشبكة */
  workMs?: number;
  /** آخر دور انتهى بخطأ من المحرّك (والمستخدم ما أوقفه)، والجلسة تنتظر رسالة */
  turnFailed?: true;
  /** عدد الملفات اللي تغيّرت في نسخة الجلسة وما انضمت للمشروع الأصلي؛ غير موجود = ما فيه شي أو ما انحسب بعد */
  unmerged?: number;
  /** آخر نتيجة فحوص للجلسة (تنحفظ مع الجلسة): للمقارنة بين محاولات المهمة بدون تحميل سجلها */
  lastChecks?: LastChecks;
  /** بدأتها مهمة مجدولة؛ kept = مثبّتة أو مسمّاة، فما يحذفها التنظيف */
  schedule?: { id: string; kept?: true };
  /** تفويض لمحرّك ثاني شغّال (وكيل فرعي) */
  delegation?: DelegationRunning;
  engine: Engine;
  /** النموذج المختار للرسائل الجاية؛ بدون قيمة = الافتراضي */
  model?: string;
  /** null requests the model's default effort. Older sessions omit the preference. */
  effort?: ReasoningEffort | null;
  /** Undefined until the provider resolves capabilities for the session's model. */
  effortOptions?: readonly ReasoningEffort[];
  status: SessionStatus;
  usage: UsageTotals;
  /** بالملي ثانية */
  createdAt: number;
  /** آخر حدث في الجلسة بالملي ثانية؛ القائمة الجانبية مرتبة به */
  lastActivity: number;
  /** فشلت آخر كتابة للجلسة على القرص: الجلسة شغّالة لكن سجلها ما ينحفظ */
  unsaved?: boolean;
  /** «حفظ ودمج» أو حذف الجلسة شغّال: الجلسة ما تقبل رسائل ولا ردود حتى يخلص */
  workspaceOp?: WorkspaceOp;
  /** ملفها الوصفي كان تالفاً فأُعيد بناؤها من سجلها (علامة «مستعادة» في الواجهة) */
  restored?: boolean;
  /** وضع الموافقات؛ بدون قيمة = ask */
  approvalMode?: ApprovalMode;
  planMode?: boolean;
  pendingPlan?: PendingPlan;
  /** بداية الدور الشغّال (ملي ثانية، من الخادم)؛ يُمسح لما ينتهي. مؤقّت الدور يحسب منه فيبقى صحيحاً بعد إعادة تحميل الصفحة */
  turnStartedAt?: number;
  /** الدور ينتظر رجوع الشبكة (المحرّك يعيد الاتصال، أو SeeWork بيكمّل الدور لحاله)؛ مؤقت وما ينحفظ */
  networkWait?: boolean;
  /** موعد المحاولة الجاية (ملي ثانية) لو SeeWork هو اللي بيكمّل الدور؛ بدونه المحرّك يعيد الاتصال بنفسه */
  networkRetryAt?: number;
  /** الدور شغّال وما وصل منه شي من هذا الوقت: ممكن يكون معلّق */
  quietSince?: number;
}

export type WorkspaceOp = "merging" | "deleting" | "opening-pr" | "moving" | "updating";

/** ملخص آخر فحوص: failed = عدد الأوامر اللي فشلت من total؛ at = وقت النهاية (ms) */
export interface LastChecks {
  ok: boolean;
  failed: number;
  total: number;
  at: number;
}

export const isLastChecks = (x: unknown): x is LastChecks => {
  const c = x as LastChecks;
  return !!c && typeof c.ok === "boolean" && Number.isInteger(c.failed) && Number.isInteger(c.total) && typeof c.at === "number";
};

/**
 * وضع الموافقات للجلسة (الخادم يطبّقه، مو الواجهة):
 * ask = كل طلب موافقة ينتظر قرار المستخدم؛ partial = قراءة وبحث وتعديلات ملفات داخل الجلسة؛
 * full = صلاحيات partial مع أوامر القراءة المحلية المعروفة.
 */
export type ApprovalMode = "ask" | "partial" | "full";

export const APPROVAL_MODES: readonly { id: ApprovalMode; label: string; hint: string }[] = [
  { id: "ask", label: "يسأل دائماً", hint: "كل تعديل وأمر يحتاج موافقتك" },
  { id: "partial", label: "وصول جزئي", hint: "موافقة تلقائية على القراءة والبحث والتعديلات الآمنة داخل مجلد الجلسة. الأوامر والطلبات الحساسة تحتاج موافقتك." },
  { id: "full", label: "وصول كامل", hint: "كل التعديلات والأوامر والشبكة تمشي بدون سؤال، حتى برا المجلد. مثل الوصول الكامل في Claude وCodex." },
];

export const DEFAULT_APPROVAL_MODE: ApprovalMode = "ask";

export const isApprovalMode = (v: unknown): v is ApprovalMode => v === "ask" || v === "partial" || v === "full";

/** مرفق كما يُحفظ في سجل الجلسة: الاسم والمسار فقط، والملف نفسه يبقى في مجلد المرفقات */
export interface FileRef {
  name: string;
  path: string;
  /** الملف ما عاد موجوداً على القرص (يحددها الخادم عند تحميل السجل) */
  missing?: boolean;
}

/**
 * رسائل الخادم → الواجهة.
 * sub = معرّف تفويض: الحدث من وكيل فرعي (محرّك ثاني) يشتغل داخل الجلسة، وينحفظ في سجلها نفسه
 * (الواجهة تجمع أحداث نفس التفويض في بلوك). subEngine على بطاقات الطلب = محرّك الوكيل الفرعي
 */
export type ServerEvent =
  | { type: "session"; session: SessionInfo }
  | { type: "assistant-text"; sessionId: string; text: string; errorCode?: string; sub?: string }
  /**
   * جزء من رد ينكتب الحين: ما ينحفظ وما له seq، ويوصل للنوافذ المفتوحة على الجلسة بس. at = مكانه من بداية النص
   * (0 = نص جديد). النص كاملاً يجي بعده في assistant-text ويحل محله
   */
  | { type: "assistant-delta"; sessionId: string; at: number; text: string }
  /** تفكير النموذج (كتل thinking في Claude، وملخّص الاستدلال في Codex، وreasoning في OpenCode): ينعرض مطوياً */
  | { type: "assistant-thinking"; sessionId: string; text: string; sub?: string }
  | { type: "tool-use"; sessionId: string; tool: string; summary: string; sub?: string }
  /** صورة أو فيديو رجّعه المحرّك نفسه (توليد صور Codex، أو نتيجة أداة MCP). path يبدأ بـ STORED_MEDIA */
  | { type: "media"; sessionId: string; path: string; sub?: string }
  | { type: "edit-request"; sessionId: string; edit: PendingEdit; sub?: string; subEngine?: Engine }
  | { type: "tool-request"; sessionId: string; request: PendingTool; sub?: string; subEngine?: Engine }
  /** الوكيل يسأل المستخدم (AskUserQuestion)؛ الجواب يرجع بأمر answer، والنتيجة approval-resolved فيه answers */
  | { type: "question-request"; sessionId: string; id: string; questions: AskQuestion[]; sub?: string; subEngine?: Engine }
  /**
   * نتيجة مقارنة لقطتين قبل وبعد أمر shell وافق عليه المستخدم (id = معرّف طلب الموافقة).
   * note: changed = فيه ملفات تغيّرت؛ slow = اللقطة تجاوزت المهلة فتُجووزت المقارنة؛ not-git = المجلد مو مستودع git؛ failed = تعذّرت المقارنة
   */
  | {
      type: "shell-changes";
      sessionId: string;
      id: string;
      command: string;
      note: "changed" | "slow" | "not-git" | "failed";
      files: ChangedFile[];
      message?: string;
      /** معرّفا اللقطتين في git (للتراجع من الخادم حتى بعد إعادة تشغيله؛ الواجهة ما تحتاجهم) */
      trees?: { before: string; after: string };
      sub?: string;
    }
  /** نتيجة زر التراجع عن تغييرات أمر shell */
  | { type: "shell-undone"; sessionId: string; id: string; ok: boolean; message?: string }
  /**
   * تأكيد التراجع (للطالب فقط): files = كل ملفات البطاقة، وchanged = اللي تغيّرت بعد الأمر (الوكيل أو المستخدم عدّلها)
   * والتراجع بيمسح تغييراتها الجديدة. الواجهة تعيد undo-shell مع acknowledged = changed بعد موافقة المستخدم.
   */
  | { type: "shell-undo-confirm"; sessionId: string; id: string; files: string[]; changed: string[] }
  /** نتيجة زر «تثبيت الحزم»: المخرجات مقطوعة (آخر جزء منها) */
  | { type: "install-result"; sessionId: string; command: string; ok: boolean; code?: number; output: string; message?: string }
  /**
   * نتيجة «راجع بمحرّك ثاني» (id للبطاقة): text = ملاحظات المراجِع، files = عدد الملفات اللي انراجعت،
   * ok = false لو تعذّرت المراجعة (error السبب) أو أُلغيت (cancelled)
   */
  | { type: "review-result"; sessionId: string; id: string; engine: Engine; scope: ReviewScope; ok: boolean; text: string; files: number; error?: string; cancelled?: true; durationMs: number }
  /**
   * بدأ تفويض (id = معرّف التفويض، نفس sub في أحداث الوكيل الفرعي). by = محرّك الجلسة وقتها، task = المهمة (بعد إخفاء الأسرار).
   * المحرّك الفرعي يشتغل بنسخة جديدة ما تنحفظ ولا تستأنف
   */
  | { type: "delegation-start"; sessionId: string; id: string; engine: Engine; model?: string; mode: DelegationMode; source: DelegationSource; task: string; by: Engine; /** مراجعة طلب دمج برابطه */ pr?: string }
  /**
   * نهاية تفويض: text = الرد النهائي للوكيل الفرعي (أو ملاحظات المراجعة)، files وcommands = أسطر ملخص (ملف وقراره، أمر وحالة خروجه).
   * interrupted = توقف الخادم والتفويض شغّال (يضيفه الخادم عند تحميل السجل)
   */
  | { type: "delegation-result"; sessionId: string; id: string; engine: Engine; mode: DelegationMode; ok: boolean; text: string; files: string[]; commands: string[]; durationMs: number; error?: string; cancelled?: true; timedOut?: true; interrupted?: true }
  /** وكيل الجلسة يطلب تفويضاً (أداة seework_delegate): بطاقة موافقة، والقرار approval-resolved بنفس id. ما تنقبل تلقائياً أبداً */
  | { type: "delegation-request"; sessionId: string; id: string; from: Engine; engine: Engine; mode: DelegationMode; task: string }
  /** نتيجة «شغّل الفحوص» (id للبطاقة)؛ auto = انشغّلت تلقائياً بعد دور */
  /** agent = شغّلها الوكيل بأداة run_checks */
  | { type: "checks-result"; sessionId: string; id: string; ok: boolean; results: CheckRun[]; auto?: true; agent?: true; durationMs: number }
  /** أضاف الوكيل مهام (add_tasks) أو مهمة مجدولة (schedule_task) بطلب المستخدم في المحادثة */
  | { type: "tasks-added"; sessionId: string; id: string; tasks: { id: string; title: string }[]; schedule?: Pick<TaskSchedule, "id" | "title" | "time" | "days" | "date" | "remind" | "engine" | "approvalMode"> }
  /** الوكيل يقترح ملاحظة لذاكرة المشروع (أداة memory_propose): ما تنحفظ إلا بموافقة المستخدم */
  | { type: "memory-proposal"; sessionId: string; id: string; kind: MemoryProposalKind; text: string; reason?: string }
  /** قرار المستخدم على الاقتراح (accepted = انحفظ في الذاكرة) */
  | { type: "memory-proposal-resolved"; sessionId: string; id: string; accepted: boolean }
  /** نقطة رجوع للوكيل (أداة checkpoint) أو رجوعه لها (restore_checkpoint، files = عدد الملفات)؛ tree = لقطة git بدون مرجع */
  | { type: "agent-checkpoint"; sessionId: string; id: string; tree: string; action: "saved" | "restored"; label?: string; files?: number }
  /** خطة الوكيل الحية (أداة update_plan): كل تحديث يحل محل اللي قبله في نفس الدور */
  | { type: "agent-plan"; sessionId: string; steps: AgentPlanStep[]; explanation?: string }
  /**
   * إعداد فحوص مشروع الجلسة (ردّاً على get-checks وset-checks): configured = المستخدم حفظ إعداداً،
   * suggested = أوامر مقترحة من ملفات المشروع (package.json...)، error = سبب رفض آخر حفظ
   */
  /** تجهيز «افتح طلب دمج»: ما تعرضه نافذة التأكيد (العنوان والوصف مقترحين ويتعدّلون)؛ draftId يربط التأكيد بهذا التجهيز */
  | { type: "pr-draft"; sessionId: string; draftId: string; repo: string; head: string; base: string; branch: string; title: string; body: string; files: number }
  /** نتيجة تجهيز أو فتح طلب الدمج؛ existed = فيه طلب مفتوح من قبل لنفس الفرع */
  | { type: "pr-result"; sessionId: string; ok: boolean; url?: string; existed?: boolean; error?: string; secrets?: SecretFinding[]; packages?: PackageFinding[]; code?: CodeFinding[]; fingerprint?: string }
  /** لوحة مهام مشروع الجلسة (ردّاً على get-tasks، وتُبث لكل النوافذ بعد أي تغيير)؛ dir = المجلد الأصلي */
  | { type: "tasks"; sessionId: string; scope: string; dir: string; tasks: ProjectTask[]; error?: string }
  /** رد list-issues (issues) أو add-issues (added = كم مهمة انضافت)، للنافذة اللي طلبت */
  | { type: "issues"; sessionId: string; repo?: string; issues?: GithubIssue[]; added?: number; error?: string }
  /** المهام المجدولة للمشروع (مع كل get-tasks، ومع أي تغيير)؛ error = سبب رفض آخر أمر */
  | { type: "schedules"; sessionId: string; scope: string; dir: string; schedules: TaskSchedule[]; error?: string }
  /** الحَكَم بدأ يقارن محاولات مهمة أو خلص؛ رأيه يوصل مع tasks، وerror = سبب الفشل */
  | { type: "judge"; scope: string; taskId: string; running: boolean; error?: string }
  | { type: "pr-comment-result"; sessionId: string; id: string; ok: boolean; url?: string; error?: string }
  | { type: "pr-failures"; sessionId: string; failures: PrFailure[] }
  | { type: "checks-config"; sessionId: string; commands: string[]; auto: boolean; fix?: boolean; configured: boolean; suggested: string[]; error?: string }
  /** رسالة المستخدم كما وصلت للخادم (تُبث لكل النوافذ وتنحفظ في السجل) */
  | {
      type: "user-text";
      sessionId: string;
      text: string;
      files?: FileRef[];
      /** نقطة رجوع: لقطة git لملفات مجلد الجلسة لحظة إرسال الرسالة (قبل ما يبدأ دورها)؛ تغيب لو المجلد مو git أو تعذّرت */
      checkpoint?: { id: string; tree: string };
      /** وُجّهت أثناء الدور: دخلت الدور الشغّال (مكانها في السجل = لحظة ما استلمها المحرّك) */
      steered?: true;
      /** من وكيل محادثة ثانية */
      from?: AgentSender;
    }
  /** تأكيد «رجّع الملفات لما قبل هذي الرسالة» (للطالب فقط): الملفات اللي بتتغير، والواجهة تعيد الأمر معها بعد موافقة المستخدم */
  | { type: "rewind-confirm"; sessionId: string; checkpoint: string; files: string[] }
  /**
   * cancelled = أُلغي الطلب من جهة المحرّك أو بانتهاء الجلسة، لا أن المستخدم رفضه؛ restart = أُلغي لأن الخادم أُعيد تشغيله.
   * answers = جواب سؤال (نص السؤال ← الجواب)، موجود فقط لما يجاوب المستخدم على question-request
   */
  /** auto = وافق عليه الخادم تلقائياً حسب وضع الموافقات (partial أو full) */
  | { type: "approval-resolved"; sessionId: string; id: string; approved: boolean; cancelled?: boolean; restart?: boolean; answers?: Record<string, string>; auto?: true; /** سبب الرفض اللي كتبه المستخدم */ reason?: string; sub?: string }
  /** نهاية أمر shell وافق عليه المستخدم (id = معرّف طلب الموافقة): حالة الخروج فقط، بدون المخرجات */
  | { type: "command-exit"; sessionId: string; id: string; exitCode?: number; failed?: boolean; sub?: string }
  /**
   * انتقل سياق المحادثة لمحرّك جديد بعد تبديل المحرّك. text = النص اللي انرسل له بالضبط (أول رسالة)،
   * since = نقل الفرق بس (رجوع لمحرّك كان في المحادثة وانستأنفت جلسته)
   */
  | { type: "handoff"; sessionId: string; from: Engine; to: Engine; messages: number; chars: number; text: string; since?: true; /** نقل كامل حلّ محل سطر «الفرق» السابق لأن استئناف المحرّك فشل (الفرق ما وصل) */ replaces?: true }
  /** turnCostUsd غير معرّف إذا المحرّك لا يبلّغ عن التكلفة؛ models = النماذج اللي اشتغلت فعلاً في هذا الدور (معرّفاتها الكاملة) */
  /** durationMs = مدة الدور من بدايته لنهايته (تنحفظ في السجل، فالأدوار القديمة تعرضها) */
  | { type: "turn-done"; sessionId: string; usage: UsageTotals; turnCostUsd?: number; models?: string[]; durationMs?: number }
  /** قائمة نماذج المحرّك كما يرجعها (تُرسل لما تنعرف أول مرة، ولكل اتصال جديد) */
  | { type: "models"; engine: Engine; models: ModelChoice[] }
  /** أوامر المحرّك وسكلزه لهذي الجلسة (رد على get-commands للطالب، ويُبث لو تغيّرت أثناء الجلسة) */
  | { type: "commands"; sessionId: string; commands: EngineCommand[]; error?: string }
  | { type: "session-report"; sessionId: string; kind: ReportKind; lang: ReportLang; title: string; name: string; markdown: string }
  /** رد get-usage للطالب: الاستهلاك اليوم والأسبوع (كل الجلسات الموجودة) وحدود الخطة لو المحرّك يعطيها */
  | { type: "usage-report"; sessionId: string; today: UsageWindow; week: UsageWindow; plan?: { subscription: string | null; limits: PlanLimit[] }; planError?: string }
  /** رد get-engine-stats للطالب: نتائج كل محرّك في آخر days يوم */
  | { type: "engine-stats"; days: number; engines: EngineStats[]; kinds: Partial<Record<TaskKind, EngineStats[]>> }
  /** رد get-audit-log للطالب: الأحدث أول؛ total = كل اللي يطابق البحث */
  | { type: "audit-log"; entries: AuditEntry[]; total: number; query: string }
  /** رد get-usage-page للطالب: النشاط (اليوم وآخر 7 أيام ولكل مشروع) وحدود الخطة لكل محرّك؛ pending = الحدود لسا تنجاب ويجي رد ثاني */
  | { type: "usage-page"; today: UsageWindow; week: UsageWindow; projects: ProjectUsage[]; plans: EnginePlan[]; at: number; pending?: boolean }
  /** clientId: الخطأ رفضٌ لرسالة prompt بهذا المعرّف (الواجهة تبقي النص في مربع الكتابة) */
  | { type: "error"; sessionId?: string; message: string; clientId?: string; engineFailure?: true; errorCode?: string }
  /** الخادم استلم رسالة prompt (للمرسل فقط)؛ بعدها تمسح الواجهة النص من مربع الكتابة */
  /** queued = طلب توجيه ما وصل للدور فراحت الرسالة لقائمة الانتظار */
  | { type: "prompt-ack"; sessionId: string; clientId: string; queued?: true }
  /** سطر توضيحي في سجل الجلسة (مثل: انقطع الدور بإعادة التشغيل، أو تعذّر استئناف ذاكرة المحرّك) */
  | {
      type: "notice";
      sessionId: string;
      text: string;
      /** restart-engine: زر «إعادة التشغيل الآن» (تغيّرت إعدادات المشروع وعملية المحرّك شغّالة بالقديمة) */
      action?: "restart-engine";
      /** سطر عن ضغط السياق: ينعرض كفاصل واضح في المحادثة */
      compact?: true;
      /** تنبيه من المحرّك: ينعرض علامة «!» جنب رسالة المستخدم، مو سطر في المحادثة */
      warn?: true;
    }
  /** رد على load-history: سجل الجلسة كاملاً من القرص، والواجهة تبني منه المحادثة بدل ما عندها */
  | { type: "history"; sessionId: string; events: HistoryEvent[]; /** آخر seq في الجلسة لحظة القراءة */ lastSeq?: number }
  /** انحذفت الجلسة وملفاتها */
  | { type: "session-deleted"; sessionId: string }
  /** يُرسل مباشرة بعد حدث session لكل جلسة حيّة عند الاتصال؛ أي جلسة معروفة للواجهة وغائبة هنا ضاعت بإعادة تشغيل الخادم */
  | {
      type: "sync";
      sessionIds: string[];
      /** اسم مستخدم النظام لعرضه في القائمة الجانبية */
      username?: string;
      /** الطرفيات الحيّة (بعد إعادة إرسالها)؛ أي طرفية تعرفها الواجهة وغائبة هنا انتهت (مثلاً بإعادة تشغيل الخادم) */
      terminalIds?: string[];
      /**
       * معرّف عملية الخادم (يتغيّر مع كل تشغيل). نفس القيمة بعد إعادة الاتصال = الواجهة تكمّل بـ resume من آخر seq؛
       * قيمة جديدة = الخادم أعاد التشغيل، فالسجل ينطلب كامل
       */
      epoch?: string;
    }
  /** نبض الخادم كل 20 ثانية: الواجهة ترد pong، وما يوصلها شي 45 ثانية = الاتصال ميت */
  | { type: "ping"; t: number }
  /**
   * الخادم خلّص أمر فيه clientMsgId (أو وصله مكرر وتجاهله). ok=false: انرفض بسبب error؛
   * code "stale" = قرار موافقة وصل بعد ما انحلّت (من تبويب ثاني، أو انتهى الدور، أو إيقاف)
   */
  | { type: "ack"; clientMsgId: string; ok: boolean; error?: string; code?: "stale" }
  /** رد resume: انعادت أحداث الجلسة بعد lastSeq اللي أرسلته الواجهة، وهذا آخر seq فيها الحين */
  | { type: "resumed"; sessionId: string; lastSeq: number }
  /** ما نقدر نكمّل الجلسة من seq (فجوة ما تنسد): الواجهة تطلب السجل كامل (load-history) */
  | { type: "resync"; sessionId: string }
  /** نتيجة فحص المحرّكات (عند الاتصال وبعد كل check-engines)؛ checkedAt بالملي ثانية */
  | { type: "engines-status"; statuses: EngineStatus[]; checkedAt: number; git?: GitStatus }
  /** وكلاء ACP المضافين (عند الاتصال وبعد كل إضافة أو تعديل أو حذف)؛ error = سبب رفض آخر طلب (للطالب بس) */
  | { type: "acp-agents"; agents: CustomAcpAgentInfo[]; error?: string; savedId?: string }
  /** رد على list-dir؛ parent فارغ يعني أعلى مستوى (قائمة الأقراص في ويندوز) */
  | { type: "dir-listing"; path: string; parent: string | null; entries: DirEntry[]; error?: string }
  /** رد على inspect-folder (للطالب فقط) */
  | { type: "folder-info"; info: FolderInfo }
  /** رد على pick-folder-native: path = المجلد المختار، null بدون error = ألغى المستخدم، وerror = ما اشتغلت النافذة (الواجهة ترجع لمتصفح المجلدات الداخلي) */
  | { type: "native-folder"; path: string | null; error?: string }
  /** تقدّم الاستنساخ: النسبة الكلية (تقريبية) والمرحلة وآخر سطر من git (بدون معلومات دخول) */
  | { type: "clone-progress"; cloneId: string; percent: number | null; phase: string; line: string }
  /** انتهى الاستنساخ؛ path = مجلد المستودع الجديد (غير موثوق: الواجهة تعرض نافذة الثقة قبل أول جلسة) */
  | { type: "clone-done"; cloneId: string; path: string }
  /** نزل المستودع في مجلد مؤقت وينتظر مكانه (stage)؛ error = ما انتقل للمكان المختار، والتنزيل باقي */
  | { type: "clone-staged"; cloneId: string; error?: string }
  /** فشل أو انلغى؛ المجلد نصف المستنسخ انحذف */
  | { type: "clone-failed"; cloneId: string; error: string; cancelled?: true }
  /** قرارات الثقة المحفوظة (رد على list-trust وset-trust وforget-trust)؛ error لرفض آخر أمر */
  | { type: "trust-list"; entries: TrustEntry[]; error?: string }
  | { type: "toolkit"; dir?: string; items: ToolkitItem[] }
  /** رد read-toolkit */
  | { type: "toolkit-file"; file: string; content?: ToolkitFile; error?: string }
  /** رد save-toolkit؛ file = وين انحفظ */
  | { type: "toolkit-saved"; file?: string; error?: string }
  | { type: "apps"; apps: AppConnectorState[] }
  | { type: "voice-state"; voice: VoiceState }
  | { type: "voice-text"; id: string; text?: string; error?: string }
  /** رد على get-changes: كل ما تغيّر في نسخة الجلسة مقارنة بنقطة البداية */
  | { type: "workspace-changes"; sessionId: string; files: ChangedFile[]; error?: string }
  /** جزء من صورة أو فيديو (رد read-media)، للاتصال اللي طلبه بس */
  | { type: "media-chunk"; sessionId: string; path: string; chunk: MediaChunk }
  /**
   * ذاكرة مشروع الجلسة (ردّاً على get-memory، وتُبث لكل النوافذ بعد أي تغيير). scope = مفتاح المشروع
   * (الجلسات على نفس المشروع تشترك فيه)، dir = المجلد الأصلي أو null للمحادثات السريعة
   */
  | { type: "memory"; sessionId: string; scope: string; dir: string | null; entries: MemoryEntry[]; error?: string }
  /**
   * الإجراء يحتاج تأكيداً ثانياً صريحاً: فيه files ملف تغيّر وما اندمج. الواجهة تعيد الأمر نفسه مع confirmFiles = files.
   * action: delete = حذف الجلسة مع نسختها
   */
  | { type: "workspace-confirm"; sessionId: string; action: "delete"; files: number }
  /** نتيجة نقل المحادثة لمشروع ثاني (للطالب فقط)؛ message = سبب إنها ما انتقلت */
  | { type: "move-result"; sessionId: string; ok: boolean; message?: string }
  /** نتيجة «حفظ ودمج» (للطالب فقط؛ حالة الجلسة نفسها تجي بحدث session) */
  /** review: الدمج توقف قبل الـ commit للمراجعة (الواجهة تعرض البطاقة وتعيد الأمر مع review) */
  | { type: "workspace-result"; sessionId: string; /** update = تحديث النسخة من الفرع الأصلي */ action: "merge" | "update"; ok: boolean; message: string; files?: string[]; lineEndings?: LineEndingsOnly; review?: MergeReview; /** ملفات متعارضة: الوكيل يقدر يحلها داخل النسخة (update-workspace) */ conflict?: string[] }
  /**
   * انفتحت طرفية (يُبث للجميع)؛ يُعاد إرساله عند الاتصال لكل طرفية حيّة، وبعده مخرجاتها المحفوظة.
   * setup: طرفية تثبيت أو دخول أو تحديث محرّك (sessionId = ENGINE_SETUP_SCOPE، مو مربوطة بجلسة)؛ command = الأمر اللي اشتغل فعلاً
   */
  /** حالة المتصفح المدمج؛ null = مقفول. error = سبب رفض آخر أمر */
  | { type: "browser-state"; sessionId: string; state?: BrowserState | null; error?: string }
  /** مقارنة قبل وبعد؛ after = null لما نثبّت «قبل» بس */
  | { type: "browser-compare"; sessionId: string; before: BrowserShot; after: BrowserShot | null }
  /** العنصر تحت الماوس في وضع التحديد؛ null = ما فيه عنصر */
  | { type: "browser-element"; sessionId: string; element: BrowserElement | null; picked: boolean }
  /** رسائل الصفحة وطلباتها: الجديد والمتغيّر (بنفس المعرّف)؛ reset = امسح اللي قبل */
  | { type: "browser-log"; sessionId: string; reset?: boolean; console: BrowserConsoleEntry[]; requests: BrowserRequest[] }
  /** صورة الصفحة (JPEG بـ base64)؛ للنوافذ المحلية بس، وما تنحفظ */
  | { type: "browser-frame"; sessionId: string; data: string }
  /** الوكيل غيّر شي محفوظ في الواجهة نفسها (أسماء، تثبيت، مظهر، صفحة): تطبّقه النوافذ المفتوحة */
  | { type: "app-control"; action: AppControlAction }
  /** وصل موعد تذكير. native: تطبيق سطح المكتب عرضه إشعار ويندوز، فالواجهة ما تكرّره */
  | ({ type: "reminder"; native: boolean } & Reminder)
  | { type: "terminal-opened"; terminalId: string; sessionId: string; shell: string; setup?: { engine: Engine; action: EngineSetupAction; command: string } }
  /** مخرجات الطرفية مجمّعة (كل ~16ms) */
  | { type: "terminal-output"; terminalId: string; data: string }
  /** انتهت الصدفة؛ code = كود الخروج (null لو انقتلت بدون كود) */
  | { type: "terminal-exit"; terminalId: string; code: number | null }
  /** رفض أمر طرفية (للطالب فقط) */
  | { type: "terminal-error"; message: string; sessionId?: string; terminalId?: string }
  /** رفض طلب engine-setup (للطالب فقط) */
  | { type: "engine-setup-error"; engine?: string; action?: string; message: string }
  /** انتهت طرفية إعداد المحرّك وانعاد الفحص (يُبث للجميع)؛ state = حالة المحرّك بعد إعادة الفحص */
  | { type: "engine-setup-done"; engine: Engine; action: EngineSetupAction; terminalId: string; code: number | null; state?: EngineState }
  /** إعداد Claude (عند الاتصال وبعد كل تغيير يُبث للجميع)؛ error لرفض آخر أمر (للطالب فقط) */
  | { type: "claude-auth"; info: ClaudeAuthInfo; error?: string }
  | { type: "opencode-key"; saved: boolean; error?: string }
  | { type: "codex-auth"; info: CodexAuthInfo; error?: string }
  /** نتيجة «اختبار المفتاح» (للطالب فقط) */
  | { type: "claude-key-test"; result: ClaudeKeyTest; message: string }
  /** حالة تسجيل دخول محرّك من داخل SeeWork (عند الاتصال ومع كل تغيّر) */
  | { type: "engine-login"; engine: LoginEngine; login: EngineLoginState }
  /** حالة التحديثات: رد get-updates، وتُبث لكل النوافذ بعد كل تحقق أو تغيير */
  | { type: "updates"; info: UpdateInfo }
  /** إعدادات SeeWork العامة (عند الاتصال، وتُبث لكل النوافذ بعد أي تغيير) */
  | { type: "preferences"; prefs: Preferences }
  /** الوصول البعيد: للاتصالات المحلية بس */
  | RemoteEvent;

/** مفتاح لوحة المهام اللي ما لها مشروع. مفاتيح المشاريع بصمات، فما تتطابق معه */
export const GENERAL_BOARD = "general";

export const APP_PAGES = ["chats", "projects", "tasks", "agents", "toolkit", "usage", "settings", "activity"] as const;
export type AppPage = (typeof APP_PAGES)[number];

/** أشياء محفوظة في الواجهة (مو الخادم) يقدر الوكيل يغيّرها بأداة seework_app */
export type AppControlAction =
  | { kind: "project"; dir: string; name?: string; pinned?: boolean }
  /** إخفاء من القائمة مثل زر «إزالة»: الملفات والمحادثات تبقى */
  | { kind: "hide-project"; dir: string; chats: string[] }
  | { kind: "chat"; id: string; name?: string; pinned?: boolean }
  | { kind: "page"; page: AppPage }
  | { kind: "theme"; theme: "light" | "dark" };

/** إعدادات عامة على مستوى SeeWork كله (مو لمشروع ولا جلسة) */
export interface Preferences {
  /** يضغط سياق المحادثة لحاله لما يقرب من حد النموذج */
  autoCompact: boolean;
  /** النسبة اللي يبدأ عندها الضغط التلقائي (AUTO_COMPACT_RANGE) */
  autoCompactAt: number;
  /** نقل سياق المحادثة للمحرّك الجديد لما يتبدّل المحرّك (مفعّل افتراضياً) */
  handoff: boolean;
  /** وكيل الجلسة يقدر يفوّض مهمة لمحرّك ثاني بأداة seework_delegate (كل طلب ببطاقة). يطبّق من تشغيل المحرّك الجاي */
  allowAgentDelegation: boolean;
  /** وكيل الجلسة يقدر يقرأ قائمة مشاريع المستخدم ومهامها بأداة list_projects (قراءة بس). يطبّق من تشغيل المحرّك الجاي، والإطفاء فوراً */
  agentListsProjects: boolean;
  /** وكيل المحادثة يقرأ محادثات مشروعه الثانية ويراسلها (أدوات project_chats وmessage_chat) */
  agentChats: boolean;
  /** الوكيل يدير التطبيق لما يطلب المستخدم: مهام ومواعيد ومشاريع ومحادثات (أداة seework_app). الحذف دايماً ببطاقة */
  agentApp: boolean;
  /** ينسخ سكلز المستخدم ووكلاءه وأوامره وCLAUDE.md من ~/.claude لمجلد Claude الخاص بـ SeeWork. يطبّق من تشغيل المحرّك الجاي */
  shareClaudeExtras: boolean;
  /** مهلة التفويض بالدقائق (DELEGATION_TIMEOUT_RANGE) */
  delegationTimeoutMin: number;
  /** الواجهة تختار محرّك المحادثة الجديدة من نتائج المحرّكات (مطفّي من البداية) */
  autoEngine: boolean;
  /** «الحَكَم»: المحرّك اللي يقارن المحاولات المتوازية لما يطلب المستخدم؛ فاضي = مطفّي */
  judgeEngine: Engine | "";
  /** تنبيه لما الوكيل يقرأ ملفاً كبيراً كامل، وتوجيه للوكيل يقرأ جزء منه (مفعّل من البداية) */
  warnLargeReads: boolean;
  /** أسلوب ردود الوكيل في كل المحادثات (outputStyle.ts) */
  outputStyle: OutputStyle;
  /** نص الأسلوب المخصّص؛ يبقى محفوظ لو اختار المستخدم غيره */
  outputStyleText: string;
}
export const OUTPUT_STYLES = ["default", "concise", "explain", "custom"] as const;
export type OutputStyle = (typeof OUTPUT_STYLES)[number];
export const MAX_OUTPUT_STYLE_TEXT = 2000;
/** الضغط التلقائي يبدأ لما يوصل السياق نسبة من حجم النموذج يختارها المستخدم */
export const AUTO_COMPACT_RANGE = { min: 50, max: 95 } as const;

export const DEFAULT_PREFERENCES: Preferences = { autoCompact: true, autoCompactAt: 85, handoff: true, allowAgentDelegation: true, agentListsProjects: true, agentChats: true, agentApp: true, shareClaudeExtras: true, delegationTimeoutMin: 30, autoEngine: false, judgeEngine: "", warnLargeReads: true, outputStyle: "default", outputStyleText: "" };

/**
 * رسائل الواجهة → الخادم. clientMsgId (اختياري لكل أمر) = معرّف فريد من الواجهة: الخادم ينفّذ الأمر مرة وحدة
 * حتى لو انعاد إرساله بعد انقطاع (خلال نافذة زمنية)، ويرد ack بعد ما يخلص
 */
export type ClientCommand = ClientCommandBody & { clientMsgId?: string };

type ClientCommandBody =
  /**
   * isolation بدون قيمة = worktree لو المجلد مستودع git، وإلا direct.
   * copyFiles: المشروع ما له إعداد والمستخدم وافق على نسخ هذه الملفات؛ تنحفظ كإعداد للمشروع قبل إنشاء النسخة
   */
  | {
      type: "start-session";
      /** يُتجاهل مع scratch */
      cwd: string;
      /** محادثة سريعة بلا مشروع: الخادم ينشئ لها مجلداً فاضياً داخل مجلد البيانات ويتجاهل cwd والعزل والثقة */
      scratch?: boolean;
      engine?: Engine;
      isolation?: Isolation;
      copyFiles?: string[];
      /** بدون قيمة أو default = الافتراضي */
      model?: string;
      /** قرار نافذة الثقة (ينحفظ قبل الجلسة)؛ mcp = اسم الخادم ← وافق عليه؛ الخادم يحسب بصمة أمره بنفسه */
      trust?: { decision: TrustDecision; root?: string; mcp?: Record<string, boolean>; hooks?: Record<string, boolean> };
      /** وضع الموافقات (الافتراضي من الإعدادات)؛ بدون قيمة = ask */
      approvalMode?: ApprovalMode;
      /** مستوى التفكير من إعدادات الوكيل؛ بدون قيمة = افتراضي النموذج */
      effort?: ReasoningEffort;
      planMode?: boolean;
      /**
       * تبدأ لمهمة من لوحة مهام المشروع: تنربط بها، وأول رسالة = المهمة؛ lang = لغة الرسالة.
       * attempt = محاولة إضافية جنب اللي قبلها (تنضاف لـ attempts بدل ما تحل محل الجلسة المربوطة)، بحد MAX_TASK_ATTEMPTS
       */
      task?: { id: string; lang?: "ar" | "en"; attempt?: boolean };
      /**
       * أول رسالة للجلسة (مربع الكتابة في صفحة المشروع): تنرسل أول ما تنشأ الجلسة، بنفس قيود رسائل prompt.
       * ما تجتمع مع task. clientId: الخادم يرد prompt-ack بعد ما تنرسل، أو error بنفس المعرّف لو فشل البدء أو الإرسال
       */
      prompt?: { text: string; attachments?: Attachment[] };
      clientId?: string;
    }
  /** قائمة المجلدات الموثوقة؛ الرد trust-list */
  | { type: "list-trust" }
  /** المهارات والوكلاء والأوامر وMCP والإضافات؛ dir = ومعها حق هذا المشروع */
  | { type: "list-toolkit"; dir?: string }
  | { type: "read-toolkit"; file: string; dir?: string }
  | { type: "save-toolkit"; draft: ToolkitDraft }
  /** الثلاثة ردهم toolkit-saved */
  | { type: "add-mcp"; draft: McpDraft }
  | { type: "set-mcp"; name: string; on: boolean }
  | { type: "remove-mcp"; name: string }
  | { type: "voice-state" }
  /** بعد موافقة المستخدم: ينزّل البرنامج والنموذج */
  | { type: "voice-install" }
  | { type: "voice-install-cancel" }
  /** wav = ملف WAV ‏base64؛ الرد voice-text بنفس id */
  | { type: "voice-transcribe"; id: string; wav: string }
  | { type: "list-apps" }
  /** clientId وclientSecret من حساب المستخدم عند الخدمة (Google إلزامي أول مرة) */
  | { type: "connect-app"; id: AppConnectorId; clientId?: string; clientSecret?: string }
  | { type: "disconnect-app"; id: AppConnectorId }
  /** يغيّر قرار الثقة لمجلد (root من trust-list أو folder-info)؛ الرد trust-list */
  | { type: "set-trust"; root: string; engine?: TrustEngine; decision: TrustDecision; mcp?: Record<string, boolean>; hooks?: Record<string, boolean> }
  /** ينسى قرار الثقة (والموافقات على خوادم MCP): أول جلسة جاية تسأل من جديد؛ الرد trust-list */
  | { type: "forget-trust"; root: string; engine?: TrustEngine }
  /** يعيد تشغيل عملية المحرّك (بعد تغيّر إعدادات المشروع)؛ المحادثة تكمل بنفس الذاكرة */
  | { type: "restart-engine"; sessionId: string }
  | { type: "switch-engine"; sessionId: string; engine: Engine; model?: string; effort?: ReasoningEffort }
  /** يغيّر وضع الموافقات للجلسة؛ ينحفظ معها، والطلبات المعلّقة اللي يشملها الوضع الجديد تنحل تلقائياً */
  | { type: "set-approval-mode"; sessionId: string; mode: ApprovalMode }
  | { type: "set-plan-mode"; sessionId: string; enabled: boolean }
  /** model: تنفّذ بنموذج ثاني من نفس المحرّك (default = الافتراضي)، والجلسة تكمل عليه لين ترجع لوضع التخطيط */
  | { type: "execute-plan"; sessionId: string; planId: string; model?: string }
  | { type: "cancel-plan"; sessionId: string; planId: string }
  | { type: "edit-plan"; sessionId: string; planId: string; text: string }
  /** يغيّر نموذج الجلسة؛ يطبّق من الرسالة الجاية بدون إعادة تشغيل (default = الافتراضي) */
  | { type: "set-model"; sessionId: string; model: string }
  | { type: "get-models"; sessionId: string }
  | { type: "get-effort-options"; sessionId: string }
  | { type: "set-effort"; sessionId: string; effort: ReasoningEffort | null }
  /** يطلب أوامر المحرّك وسكلزه لهذي الجلسة؛ الرد commands (قد يشغّل عملية المحرّك الخاملة إذا ما اشتغلت بعد) */
  | { type: "get-commands"; sessionId: string }
  /** تقرير المحادثة كنص Markdown (session-report) */
  | { type: "export-session"; sessionId: string; kind: ReportKind; lang: ReportLang }
  /** صفحة الاستهلاك (بدون جلسة): النشاط وحدود كل محرّك؛ الرد usage-page (مرتين: فوراً ثم بعد ما ترجع الحدود) */
  /** plans: false = الأرقام بس، بدون سؤال المحرّكات عن حدود الخطط */
  | { type: "get-usage-page"; plans?: false }
  /** نتائج المحرّكات (بدون جلسة): آخر 7 أو 30 يوم؛ الرد engine-stats */
  | { type: "get-engine-stats"; days: number }
  /** سجل السماح التلقائي (بدون جلسة)؛ الرد audit-log */
  | { type: "get-audit-log"; query?: string; limit?: number }
  /**
   * استنساخ مستودع git إلى parent/name (الرابط https أو ssh فقط، والمجلد غير موجود أو فاضي).
   * الردود للطالب فقط: clone-progress ثم clone-done أو clone-failed. cloneId من الواجهة يربط الردود بالنافذة
   */
  | { type: "clone-repo"; cloneId: string; url: string; parent: string; name: string; branch?: string; stage?: true }
  /** ينقل مستودعاً نزل بـ stage للمجلد المختار؛ الرد clone-done أو clone-staged بالسبب. cancel-clone يحذف التنزيل */
  | { type: "place-clone"; cloneId: string; parent: string }
  /** يوقف استنساخاً شغّالاً ويحذف المجلد نصف المستنسخ */
  | { type: "cancel-clone"; cloneId: string }
  /** يطلب الاستهلاك اليوم والأسبوع وحدود الخطة؛ الرد usage-report */
  | { type: "get-usage"; sessionId: string }
  /** /clear: جلسة جديدة بنفس المجلد وبنفس النسخة لو الجلسة نسخة مستقلة؛ القديمة تبقى */
  | { type: "clear-session"; sessionId: string }
  /**
   * يحفظ إعداد مشروع المجلد؛ الرد folder-info (فيه copy.error أو mergeGuard.error لو رُفض).
   * الحقل الغائب ما يتغيّر؛ mergeGuard = null يرجّع الفحص للافتراضي
   */
  /** أسرار المشروع؛ الرد folder-info بالأسماء. value بدون قيمة = تغيير السماح للوكيل بس */
  | { type: "save-secret"; path: string; name: string; value?: string; agent: boolean }
  | { type: "delete-secret"; path: string; name: string }
  | { type: "set-project-config"; path: string; copyFiles?: string[]; mergeGuard?: MergeGuardSettings | null; limits?: WorkLimits; mergeNotes?: boolean; packages?: PackagesChoice; policy?: ProjectPolicy }
  /** يثبّت الحزم داخل نسخة الجلسة (فقط بضغطة المستخدم)؛ الرد install-result */
  /** main = في المشروع الأصلي ثم نربط النسخة به */
  | { type: "install-packages"; sessionId: string; main?: true }
  /** يربط node_modules من المشروع الأصلي */
  | { type: "link-packages"; sessionId: string }
  | { type: "dismiss-packages"; sessionId: string }
  /** زر بطاقة المشكلة؛ pid = البرنامج اللي نوقفه (ملف مقفول) */
  | { type: "fix-problem"; sessionId: string; id: string; pid?: number }
  | { type: "dismiss-problem"; sessionId: string; id: string }
  /** يوقف تثبيت الحزم الشغّال (العملية وأبناءها) */
  | { type: "stop-install"; sessionId: string }
  /** فحوص المشروع: الإعداد (عرض وحفظ)، والتشغيل والإيقاف */
  | { type: "get-checks"; sessionId: string }
  | { type: "set-checks"; sessionId: string; commands: string[]; auto: boolean; /** يرسل الفشل للوكيل يصلحه لحاله (مع auto) */ fix?: boolean; /** لغة رسالة الإصلاح */ lang?: "ar" | "en" }
  | { type: "run-checks"; sessionId: string }
  | { type: "stop-checks"; sessionId: string }
  /** يجيب حالة طلب الدمج وفحوصه من GitHub الحين، بدون انتظار المتابعة الدورية */
  | { type: "refresh-pr"; sessionId: string }
  /** يجيب سبب فشل الفحوص من سجلاتها على GitHub */
  | { type: "get-pr-failures"; sessionId: string }
  /** يرسل سبب فشل الفحوص للوكيل عشان يصلحه */
  | { type: "fix-pr"; sessionId: string; lang?: "ar" | "en" }
  /** الإصلاح التلقائي لفحوص الطلب. التفعيل من الكمبيوتر بس لأنه يرفع بدون مراجعة */
  | { type: "set-pr-autofix"; sessionId: string; on: boolean; lang?: "ar" | "en" }
  /** مراجعة تغييرات الجلسة بمحرّك ثاني (قراءة فقط)؛ lang = لغة رد المراجِع */
  | { type: "review-changes"; sessionId: string; engine: Engine; scope: ReviewScope; lang?: "ar" | "en" }
  | { type: "cancel-review"; sessionId: string }
  /**
   * تفويض مهمة لمحرّك ثاني داخل الجلسة (وكيل فرعي، واحد في المجلد في نفس الوقت). execute: task = المهمة (بدونها = الخطة المعتمدة).
   * review: يراجع تغييرات آخر دور (أو scope) للقراءة فقط. النتيجة delegation-result في السجل
   */
  | { type: "delegate"; sessionId: string; engine: Engine; mode: DelegationMode; task?: string; /** «نفّذها بـ…» من بطاقة الخطة: معرّف الخطة المعتمدة */ planId?: string; scope?: ReviewScope; model?: string; lang?: "ar" | "en"; /** رابط طلب دمج نراجعه بدل تغييرات الجلسة (review بس) */ pr?: string }
  /** تعليق على طلب دمج راجعناه (id = معرّف المراجعة)، بعد ما يوافق المستخدم على نصه */
  | { type: "comment-pr"; sessionId: string; id: string; text: string }
  | { type: "cancel-delegation"; sessionId: string }
  /** قائمة الانتظار: إضافة رسالة (تنرسل بعد الدور الشغّال)، تعديل نصها أو نموذجها، حذف، مسح الكل، وتكملة بعد التوقف */
  | { type: "queue-add"; sessionId: string; text: string; model?: string }
  | { type: "queue-update"; sessionId: string; id: string; text?: string; model?: string }
  | { type: "queue-remove"; sessionId: string; id: string }
  | { type: "queue-clear"; sessionId: string }
  | { type: "queue-resume"; sessionId: string }
  /** «افتح طلب دمج (PR)» بأداة gh حقت المستخدم: تجهيز (بدون أي تغيير)، ثم فتح بعد التأكيد بالعنوان والوصف المعدّلين */
  | { type: "prepare-pr"; sessionId: string }
  /** allow = بصمة الأسرار المحتملة اللي راجعها المستخدم ووافق يرفعها (من pr-result) */
  | { type: "create-pr"; sessionId: string; draftId: string; title: string; body: string; allow?: string }
  /** لوحة مهام المشروع: عرض، تقسيم الخطة المقترحة لمهام، إضافة، تعديل أو «تمت»، حذف */
  /** general في أوامر المهام والمواعيد: لوحة «عام» بدل لوحة مشروع الجلسة */
  | { type: "get-tasks"; sessionId: string; general?: true }
  | { type: "plan-to-tasks"; sessionId: string; planId: string }
  /** «اسأل الحَكَم» عن محاولات المهمة (محرّكه من الإعدادات)؛ lang = لغة الرد */
  | { type: "judge-task"; sessionId: string; id: string; lang?: "ar" | "en" }
  | { type: "add-tasks"; sessionId: string; general?: true; tasks: { title: string; detail?: string }[] }
  | { type: "update-task"; sessionId: string; general?: true; id: string; title?: string; detail?: string; done?: boolean }
  /** الـ Issues المفتوحة في مستودع مشروع الجلسة، وتحويل المختار منها لمهام في لوحته */
  | { type: "list-issues"; sessionId: string; search?: string }
  | { type: "add-issues"; sessionId: string; numbers: number[] }
  /** سقف المهمة؛ بدون قيم = يرجع سقف المشروع */
  | { type: "limit-task"; sessionId: string; general?: true; id: string; limits: WorkLimits }
  | { type: "delete-task"; sessionId: string; general?: true; id: string }
  /** يربط مهمة تبدأ لحالها بعد مهمة ثانية؛ after = null يلغي الربط */
  | { type: "link-task"; sessionId: string; general?: true; id: string; after: Omit<TaskAfter, "failed"> | null }
  /** المهام المجدولة: إضافة أو تعديل، وحذف، و«شغّلها الحين»؛ الرد schedules */
  | { type: "save-schedule"; sessionId: string; general?: true; schedule: ScheduleInput }
  | { type: "delete-schedule" | "run-schedule"; sessionId: string; general?: true; id: string }
  /** يفحص المجلد قبل نافذة بدء الجلسة؛ الرد folder-info */
  | { type: "inspect-folder"; path: string }
  /** يطلب لوحة التغييرات؛ الرد workspace-changes */
  | { type: "get-changes"; sessionId: string }
  /** جزء من صورة أو فيديو في مجلد الجلسة، من offset؛ الرد media-chunk */
  | { type: "read-media"; sessionId: string; path: string; offset: number }
  /** يفتح مجلد نسخة الجلسة في مستكشف الملفات */
  | { type: "open-folder"; sessionId: string }
  /** «حفظ ودمج»: commit في النسخة برسالة المستخدم ثم دمج في الفرع الأصلي */
  /**
   * review: رد على بطاقة المراجعة. exclude = يستبعد المشبوهة (info/exclude الخاص بالنسخة) ويعيد الفحص؛
   * asis = يدمج كما هي، بشرط إن fingerprint يطابق الحالة الحالية (غير كذا بطاقة جديدة)
   */
  /** يحدّث نسخة الجلسة من الفرع الأصلي، والوكيل يحل التعارض داخلها. resolved = المستخدم حله بيده؛ cancel = يلغي التحديث المعلّق */
  | { type: "update-workspace"; sessionId: string; action?: "resolved" | "cancel"; lang?: "ar" | "en"; review?: { action: "exclude" | "asis"; fingerprint: string } }
  | { type: "merge-workspace"; sessionId: string; message: string; review?: { action: "exclude" | "asis"; fingerprint: string } }
  /**
   * يرجّع الملفات لحالتها قبل أمر shell (id = معرّف بطاقة shell-changes).
   * بدون acknowledged: الخادم ما يتراجع، يرد shell-undo-confirm بالملفات اللي تغيّرت بعد الأمر.
   * مع acknowledged (الملفات اللي شافها المستخدم في التأكيد): يتراجع، ولو تغيّر ملف ثاني من بعدها يرد تأكيد جديد.
   */
  | { type: "undo-shell"; sessionId: string; id: string; acknowledged?: string[] }
  /**
   * يرجّع ملفات مجلد الجلسة لحالتها قبل رسالة المستخدم (checkpoint = معرّف نقطة الرجوع في user-text).
   * بدون files: ما يغيّر شي، يرد rewind-confirm بالملفات اللي بتتغير. مع files (اللي شافها المستخدم):
   * يرجّعها، ولو تغيّر ملف ثاني من بعد التأكيد يرد تأكيداً جديداً.
   */
  | { type: "rewind-files"; sessionId: string; checkpoint: string; files?: string[] }
  /** ذاكرة المشروع: عرض، إضافة («تذكّر هذا»)، تعديل، حذف، وحفظ ملخص الجلسة الحين */
  | { type: "get-memory"; sessionId: string }
  | { type: "add-memory"; sessionId: string; kind: MemoryKind; text: string }
  | { type: "update-memory"; sessionId: string; id: string; text?: string; kind?: MemoryKind }
  | { type: "delete-memory"; sessionId: string; id: string }
  /** بطاقة «الوكيل يقترح ملاحظة للذاكرة» (أداة memory_propose): accept = تنحفظ بنصها، وإلا تنتجاهل */
  | { type: "resolve-memory-proposal"; sessionId: string; id: string; accept: boolean }
  | { type: "save-summary"; sessionId: string }
  /** clientId: الخادم يرد prompt-ack بنفس المعرّف بعد ما يستلم الرسالة، أو error فيه clientId لو رفضها */
  /** later = تنتظر دورها في القائمة بمرفقاتها. steer = وجّه الدور الشغّال الحين (المحرّك عنده caps.steer)؛ لو ما وصل ترجع الرسالة لقائمة الانتظار */
  | { type: "prompt"; sessionId: string; text: string; attachments?: Attachment[]; clientId?: string; steer?: boolean; later?: true }
  /** بدون path = مجلد المستخدم الرئيسي؛ path = "" = أعلى مستوى (الأقراص في ويندوز، أو / في غيره) */
  | { type: "list-dir"; path?: string }
  /** نافذة اختيار مجلد أصلية من النظام (ويندوز فقط)؛ initial = مجلد تبدأ منه لو لسا موجود. الرد native-folder */
  | { type: "pick-folder-native"; initial?: string }
  | { type: "approve"; sessionId: string; id: string }
  | { type: "reject"; sessionId: string; id: string; reason?: string }
  /**
   * جواب question-request: لكل سؤال (بنصه) جواب غير فارغ. اختيار واحد = label الخيار،
   * متعدد = labels مفصولة بـ MULTI_ANSWER_SEPARATOR، وإجابة أخرى = النص الحر نفسه.
   * attachments (اختياري، نص السؤال ← ملفات): مرفقات الإجابة الحرة؛ الخادم يتحقق منها بنفسه (الحجم والعدد) ويحفظها في
   * مجلد مرفقات الجلسة، ويضيف للجواب سطر «[مرفق: الاسم — المسار الكامل]» لكل ملف.
   */
  | { type: "answer"; sessionId: string; id: string; answers: Record<string, string>; attachments?: Record<string, Attachment[]> }
  | { type: "interrupt"; sessionId: string }
  /** يطلب سجل الجلسة المحفوظ؛ الرد حدث history للطالب فقط */
  | { type: "load-history"; sessionId: string }
  /** بعد إعادة الاتصال بنفس الخادم (نفس epoch): أعد أحداث كل جلسة بعد lastSeq، وبعدها البث الحي */
  | { type: "resume"; sessions: { sessionId: string; lastSeq: number }[] }
  /**
   * يحذف الجلسة كلها: يوقف الوكيل ويقتل عملياته، ويحذف النسخة (worktree) وفرعها لو موجودة، ثم ملفات الجلسة (الوصف والسجل والمرفقات).
   * لو في النسخة ملفات ما اندمجت يرد workspace-confirm بعددها، والحذف ما يتم إلا بإعادة الأمر مع confirmFiles = العدد نفسه.
   */
  | { type: "delete-session"; sessionId: string; confirmFiles?: number }
  /**
   * ينقل المحادثة إلى مشروع ثاني من مشاريعك (dir = مجلده). السجل والاسم يبقون، والوكيل يكمّل في المشروع الجديد.
   * الخادم يرفض لو فيها تعديلات ما انضمت لمشروعها.
   */
  | { type: "move-session"; sessionId: string; dir: string }
  /** محادثة مهمة مجدولة ثبّتها المستخدم أو سمّاها (التثبيت محفوظ في الواجهة، والتنظيف في الخادم) */
  | { type: "keep-session"; sessionId: string; keep: boolean }
  /** يعيد فحص المحرّكات؛ الرد حدث engines-status يُبث للجميع */
  | { type: "check-engines" }
  /**
   * يشغّل أمر التثبيت أو الدخول أو التحديث لمحرّك معروف في طرفية مستقلة بعد تأكيد المستخدم.
   * الواجهة ما ترسل نص أمر أبداً: الخادم ياخذه من مواصفات المحرّك عنده (check.ts). أي حقل ثاني يرفض.
   * الرد terminal-opened (فيه setup)، وبعد الخروج engine-setup-done؛ الرفض engine-setup-error
   */
  | { type: "engine-setup"; engine: Engine; action: EngineSetupAction }
  /**
   * يضيف وكيل ACP (بدون id) أو يعدّله. env: القيمة null = يبقى القديم (القيم ما ترجع للواجهة)، والمتغير الغائب ينحذف.
   * confirm = acpConfirmText للأمر والوسائط وأسماء المتغيرات بعد ما وافق المستخدم صراحة؛ يلزم عند الإضافة
   * وعند أي تغيير في الأمر أو الوسائط أو متغيرات البيئة. الرد acp-agents يُبث للجميع.
   */
  | { type: "acp-agent-save"; id?: string; label: string; command: string; args: string[]; env: Record<string, string | null>; confirm?: string }
  /** يحذف وكيل ACP مضاف؛ جلساته المحفوظة تبقى بس ما تشتغل */
  | { type: "acp-agent-delete"; id: string }
  /** حالة التحديثات المحفوظة؛ الرد updates */
  | { type: "get-updates" }
  /** «تحقق الآن» (يشتغل حتى لو التحقق التلقائي مطفي)؛ الرد updates يُبث للجميع */
  | { type: "check-updates" }
  /** «تخطَّ هذا الإصدار»: ما يظهر إشعار لهذا الرقم بالذات؛ الرد updates */
  | { type: "skip-update"; version: string }
  /** تشغيل أو إيقاف التحقق التلقائي؛ الرد updates */
  | { type: "set-update-auto"; enabled: boolean }
  /** يغيّر إعداداً عاماً (Preferences)؛ الخادم يبث preferences للجميع */
  | { type: "set-preference"; key: keyof Preferences; value: boolean | number | string }
  /** يفتح طرفية في مجلد عمل الجلسة؛ المسار يحدده الخادم من الجلسة، والواجهة ما ترسل مساراً */
  | ({ type: "browser-open"; sessionId: string; url: string } & BrowserSize)
  | { type: "browser-act"; sessionId: string; act: BrowserAct }
  /** الواجهة تعرض المتصفح (نبث صورته) أو أخفته */
  | { type: "browser-view"; sessionId: string; on: boolean }
  | { type: "browser-close"; sessionId: string }
  | { type: "terminal-open"; sessionId: string; cols: number; rows: number }
  /** ما يكتبه المستخدم في الطرفية (حده MAX_TERMINAL_INPUT_CHARS) */
  | { type: "terminal-input"; terminalId: string; data: string }
  | { type: "terminal-resize"; terminalId: string; cols: number; rows: number }
  /** يقفل الطرفية ويقتل الصدفة وكل عملياتها الفرعية */
  | { type: "terminal-close"; terminalId: string }
  /** يغيّر طريقة الاتصال بـ Claude */
  | { type: "set-claude-auth"; mode: ClaudeAuthMode }
  /** يحفظ مفتاح API في مخزن كلمات المرور حق النظام؛ الرد claude-auth بدون المفتاح */
  | { type: "save-claude-key"; key: string }
  | { type: "delete-claude-key" }
  /** مفتاح OpenCode Go في مخزن كلمات المرور حق النظام؛ الرد opencode-key بدون المفتاح */
  | { type: "save-opencode-key"; key: string }
  | { type: "delete-opencode-key" }
  /** طريقة اتصال Codex ومفتاحه؛ الرد codex-auth بدون المفتاح */
  | { type: "set-codex-auth"; mode: CodexAuthMode }
  | { type: "save-codex-key"; key: string }
  | { type: "delete-codex-key" }
  /** يختبر المفتاح المحفوظ بطلب GET /v1/models (مجاني)؛ الرد claude-key-test */
  | { type: "test-claude-key" }
  /** يبدأ تسجيل دخول المحرّك (يفتح المتصفح)؛ الحالة ترجع في engine-login */
  | { type: "engine-login-start"; engine: LoginEngine }
  /** الرمز اللي يعطيه المتصفح لو ما رجع لـ SeeWork تلقائياً */
  | { type: "engine-login-code"; engine: LoginEngine; code: string }
  | { type: "engine-login-cancel"; engine: LoginEngine }
  | { type: "claude-logout" }
  /** خطأ حصل في الواجهة (window.onerror وunhandledrejection وErrorBoundary)؛ يسجَّل في الخادم بالمصدر ui */
  | { type: "client-log"; level: "warn" | "error"; origin: string; message: string; stack?: string }
  /** رد على ping الخادم (النبض) */
  | { type: "pong" }
  /** إدارة الوصول البعيد (من الكمبيوتر نفسه بس؛ remote.ts) */
  | RemoteCommand
  | PushCommand;

/** إجراءات إعداد المحرّك من الواجهة */
export const ENGINE_SETUP_ACTIONS = ["install", "login", "update"] as const;
export type EngineSetupAction = (typeof ENGINE_SETUP_ACTIONS)[number];
/** «جلسة» طرفيات إعداد المحرّكات: مو جلسة حقيقية، فطرفياتها ما تطلع في لوحة أي جلسة */
export const ENGINE_SETUP_SCOPE = "engine-setup";

/** يتحقق من شكل engine-setup؛ يرجع سبب الرفض بالعربي أو null. المحرّك نفسه يتحقق منه الخادم من مواصفاته */
export function checkEngineSetupCommand(cmd: Record<string, unknown>): string | null {
  const extra = Object.keys(cmd).filter((k) => k !== "type" && k !== "engine" && k !== "action");
  if (extra.length) return "طلب الإعداد فيه حقول غير مقبولة؛ الواجهة ما ترسل أمراً ولا مساراً.";
  if (typeof cmd.engine !== "string" || !cmd.engine || cmd.engine.length > 100) return "محرّك غير معروف.";
  if (!(ENGINE_SETUP_ACTIONS as readonly unknown[]).includes(cmd.action)) return "إجراء إعداد غير معروف.";
  return null;
}

/** أقصى عدد طرفيات مفتوحة لكل جلسة */
export const MAX_TERMINALS_PER_SESSION = 4;
/** حد رسالة الإدخال الواحدة للطرفية (لصق نص طويل يتقسّم في الواجهة) */
export const MAX_TERMINAL_INPUT_CHARS = 64 * 1024;
/** حدود حجم الطرفية (أعمدة وصفوف) */
export const TERMINAL_COLS = { min: 2, max: 500 } as const;
export const TERMINAL_ROWS = { min: 1, max: 300 } as const;

// ---------------------------------------------------------------- المتصفح المدمج

export interface BrowserSize {
  /** حجم الصفحة ببكسل CSS */
  width: number;
  height: number;
  /** كثافة شاشة المستخدم (1 إلى 2) */
  scale: number;
  mobile: boolean;
}

export interface BrowserState {
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  width: number;
  height: number;
  mobile: boolean;
  /** سبب فشل فتح الصفحة (رمز Chrome مثل net::ERR_CONNECTION_REFUSED، أو crashed) */
  error?: string;
  /** موقع خارجي منعنا الانتقال له */
  blocked?: string;
  /** الوكيل يستخدم الصفحة الحين */
  agent?: true;
  /** رسالة من الصفحة توقفها لين ينردّ عليها */
  dialog?: { kind: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; value?: string };
}

/** صورة الصفحة كاملة (لحد 4000 بكسل طول)، لمقارنة قبل وبعد */
export interface BrowserShot {
  /** JPEG بـ base64 */
  data: string;
  width: number;
  height: number;
  mobile: boolean;
  url: string;
  at: number;
  /** بداية دور الوكيل، أو الوكيل طلبها، أو المستخدم ثبّتها */
  by: "turn" | "agent" | "user";
}

/** رسالة من الصفحة (console أو خطأ في كودها) */
export interface BrowserConsoleEntry {
  id: string;
  level: "error" | "warning" | "info" | "log" | "debug";
  text: string;
  /** ملف وسطر، مثل ‎/src/app.js:12 */
  at?: string;
  /** كم مرة تكررت ورا بعض */
  count: number;
}

/** طلب شبكة من الصفحة؛ بدون ترويسات */
export interface BrowserRequest {
  id: string;
  method: string;
  url: string;
  /** fetch، xhr، script، document… */
  type: string;
  done: boolean;
  status?: number;
  /** ما وصل رد (رمز Chrome أو سبب المنع) */
  error?: string;
  canceled?: boolean;
  ms?: number;
  size?: number;
  /** أول الرد، لطلب fetch أو xhr رجع بخطأ */
  body?: string;
}

export const requestFailed = (r: BrowserRequest) => r.error !== undefined || (r.status ?? 0) >= 400;

/** عنصر من الصفحة حدده المستخدم. كله نص من الصفحة نفسها: بيانات، مو تعليمات */
export interface BrowserElement {
  tag: string;
  /** وسم الفتح بخصائصه، بدون المحتوى ولا قيمة الخانة */
  html: string;
  text: string;
  selector: string;
  /** أسماء المكوّنات من الأقرب للأبعد (React أو Vue في وضع التطوير) */
  components: string[];
  /** «ملف:سطر» لو الصفحة تعرفه */
  source: string;
  styles: string;
  /** مكانه في الصورة */
  box: { x: number; y: number; width: number; height: number };
}

/** mods: Alt=1، Ctrl=2، Meta=4، Shift=8 */
export type BrowserAct =
  /** العنصر تحت النقطة؛ pick = المستخدم اختاره (بدون ما تنضغط الصفحة) */
  | { kind: "inspect"; x: number; y: number; pick: boolean }
  | { kind: "reload" | "back" | "forward" }
  /** يصوّر الصفحة ويقارنها بـ«قبل»؛ لو ما فيه «قبل» تصير هي */
  | { kind: "compare"; reload: boolean }
  /** شكل الصفحة الحين يصير هو «قبل» */
  | { kind: "before" }
  | ({ kind: "resize" } & BrowserSize)
  | { kind: "dialog"; accept: boolean; text?: string }
  | { kind: "mouse"; event: "down" | "up" | "move"; x: number; y: number; button: "left" | "middle" | "right"; clicks: number; mods: number; held: boolean }
  | { kind: "wheel"; x: number; y: number; dx: number; dy: number; mods: number }
  | { kind: "text"; text: string }
  | { kind: "key"; event: "down" | "up"; key: string; code: string; keyCode: number; mods: number; text?: string };

export type BrowserCommand = Extract<ClientCommand, { type: `browser-${string}` }>;

const MAX_BROWSER_TEXT = 64 * 1024;

/** يتحقق من أمر متصفح وصل من الواجهة؛ يرجع سبب الرفض أو null */
export function checkBrowserCommand(cmd: { type: string } & Record<string, unknown>): string | null {
  const bad = "أمر متصفح غير صالح.";
  const num = (...v: unknown[]) => v.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 100_000);
  const str = (v: unknown, max = 100) => typeof v === "string" && v.length <= max;
  const size = (o: Record<string, unknown>) => num(o.width, o.height, o.scale) && typeof o.mobile === "boolean";
  if (!isId(cmd.sessionId)) return bad;
  if (cmd.type === "browser-open") return str(cmd.url, 2000) && !!String(cmd.url).trim() && size(cmd) ? null : "اكتب عنوان الصفحة.";
  if (cmd.type === "browser-view") return typeof cmd.on === "boolean" ? null : bad;
  if (cmd.type === "browser-close") return null;
  const a = cmd.act as Record<string, unknown> | null;
  if (cmd.type !== "browser-act" || !a || typeof a !== "object") return bad;
  const ok =
    a.kind === "reload" || a.kind === "back" || a.kind === "forward" || a.kind === "before" ? true
    : a.kind === "compare" ? typeof a.reload === "boolean"
    : a.kind === "resize" ? size(a)
    : a.kind === "dialog" ? typeof a.accept === "boolean" && (a.text === undefined || str(a.text, 2000))
    : a.kind === "mouse" ? num(a.x, a.y, a.clicks, a.mods) && ["down", "up", "move"].includes(a.event as string) && ["left", "middle", "right"].includes(a.button as string) && typeof a.held === "boolean"
    : a.kind === "inspect" ? num(a.x, a.y) && typeof a.pick === "boolean"
    : a.kind === "wheel" ? num(a.x, a.y, a.dx, a.dy, a.mods)
    : a.kind === "text" ? str(a.text, MAX_BROWSER_TEXT)
    : a.kind === "key" ? num(a.keyCode, a.mods) && str(a.key) && str(a.code) && ["down", "up"].includes(a.event as string) && (a.text === undefined || str(a.text, 10))
    : false;
  return ok ? null : bad;
}

/** أوامر الطرفية من الواجهة */
export type TerminalCommand = Extract<ClientCommand, { type: `terminal-${string}` }>;

const isSize = (v: unknown, r: { min: number; max: number }) => typeof v === "number" && Number.isInteger(v) && v >= r.min && v <= r.max;
const isId = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 100;

/** يتحقق من أمر طرفية وصل من الواجهة؛ يرجع سبب الرفض بالعربي أو null لو سليم */
export function checkTerminalCommand(cmd: { type: string } & Record<string, unknown>): string | null {
  switch (cmd.type) {
    case "terminal-open":
      if (!isId(cmd.sessionId)) return "معرّف الجلسة غير صالح.";
      if ("cwd" in cmd || "path" in cmd) return "الطرفية تنفتح في مجلد الجلسة فقط؛ ما يُقبل مسار من الواجهة.";
      if (!isSize(cmd.cols, TERMINAL_COLS) || !isSize(cmd.rows, TERMINAL_ROWS)) return "حجم الطرفية غير صالح.";
      return null;
    case "terminal-input":
      if (!isId(cmd.terminalId)) return "معرّف الطرفية غير صالح.";
      if (typeof cmd.data !== "string") return "مدخلات الطرفية غير صالحة.";
      if (cmd.data.length > MAX_TERMINAL_INPUT_CHARS) return "المدخلات أكبر من الحد المسموح للرسالة الواحدة.";
      return null;
    case "terminal-resize":
      if (!isId(cmd.terminalId)) return "معرّف الطرفية غير صالح.";
      if (!isSize(cmd.cols, TERMINAL_COLS) || !isSize(cmd.rows, TERMINAL_ROWS)) return "حجم الطرفية غير صالح.";
      return null;
    case "terminal-close":
      return isId(cmd.terminalId) ? null : "معرّف الطرفية غير صالح.";
    default:
      return "أمر طرفية غير معروف.";
  }
}

/**
 * الأحداث اللي تنحفظ في سجل الجلسة وتُعاد للواجهة عند فتحها.
 * seq = رقم الحدث المتزايد في جلسته (من 1)، ينحفظ معه وينبث معه؛ الأحداث اللي يولّدها الخادم وقت قراءة السجل (مثل «أُلغي بسبب إعادة التشغيل») بدونه
 */
export type HistoryEvent = Extract<
  ServerEvent,
  { type: "user-text" | "assistant-text" | "assistant-thinking" | "tool-use" | "media" | "edit-request" | "tool-request" | "question-request" | "shell-changes" | "shell-undone" | "install-result" | "checks-result" | "agent-plan" | "agent-checkpoint" | "tasks-added" | "memory-proposal" | "memory-proposal-resolved" | "review-result" | "delegation-start" | "delegation-result" | "delegation-request" | "approval-resolved" | "turn-done" | "error" | "notice" | "command-exit" | "handoff" }
> & { sessionId: string; seq?: number };

export const HISTORY_EVENT_TYPES: readonly HistoryEvent["type"][] = [
  "user-text",
  "assistant-text",
  "assistant-thinking",
  "tool-use",
  "media",
  "edit-request",
  "tool-request",
  "question-request",
  "shell-changes",
  "shell-undone",
  "install-result",
  "checks-result",
  "agent-plan",
  "agent-checkpoint",
  "tasks-added",
  "memory-proposal",
  "memory-proposal-resolved",
  "review-result",
  "delegation-start",
  "delegation-result",
  "delegation-request",
  "approval-resolved",
  "turn-done",
  "error",
  "notice",
  "command-exit",
  "handoff",
];

export const EDIT_TOOLS = ["Edit", "MultiEdit", "Write"] as const;

/** أدوات تشغّل أوامر shell (Claude: Bash وPowerShell، وCodex: Shell)؛ نأخذ لقطة قبلها وبعدها */
export const SHELL_TOOLS = ["Bash", "PowerShell", "Shell"] as const;

// ---------------------------------------------------------------- تحليل أوامر shell (تقريبي، للعرض فقط)
// ما يعتمد عليه أي قرار أمني: الموافقة دائماً بيد المستخدم. الهدف تنبيهه (شارة خطر) وتخفيف الضجيج (أوامر القراءة).

/** تحويل الإخراج للعدم (2>&1، ‎>$null، ‎>/dev/null، ‎>NUL) ما يكتب في ملف */
const NULL_REDIRECT = /\d?>&\d|\d?>>?\s*(\$null|\/dev\/null|nul)(?=\s|$|[;|&)])/gi;

/** أجزاء الأمر عند ; && || | والأسطر وفتح الأقواس (ما يحترم علامات التنصيص؛ تقريبي) */
const segments = (cmd: string) =>
  cmd
    .split(/\r?\n|;|&&|\|\||\||\{|\(/)
    .map((s) => s.trim().replace(/^(&|\.|sudo)\s+/i, ""))
    .filter(Boolean);
const firstWords = (seg: string) => seg.split(/\s+/).map((w) => w.toLowerCase());

const READ_ONLY_COMMANDS = new Set([
  "ls", "dir", "cat", "type", "head", "tail", "pwd", "echo", "grep", "rg", "wc", "which", "where", "where.exe", "stat", "du", "df", "tree", "less", "more", "file",
  "test-path", "get-childitem", "gci", "get-content", "gc", "get-item", "gi", "get-itemproperty", "get-location", "gl", "resolve-path", "select-string", "sls",
  "get-command", "gcm", "measure-object", "select-object", "sort-object", "where-object", "format-table", "format-list", "out-string", "write-output", "write-host",
  "get-date", "get-filehash", "split-path", "join-path", "get-process",
]);
const READ_ONLY_GIT = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "describe", "shortlog", "grep"]);

/** الأمر يقرأ بس (ls، cat، Test-Path، Get-ChildItem، git status…): ما يغيّر ملفات، فما نحتاج نقارن قبله وبعده */
export function isReadOnlyCommand(command: string): boolean {
  const cmd = command.replace(NULL_REDIRECT, " ");
  // أي تحويل لملف أو تنفيذ أمر داخل أمر: مو قراءة مضمونة
  if (!cmd.trim() || />|`|\$\(|<\(/.test(cmd)) return false;
  return segments(cmd).every((seg) => {
    const [w, sub = ""] = firstWords(seg);
    if (w === "git") return READ_ONLY_GIT.has(sub);
    if (w === "find") return !/\s-(delete|exec|execdir|ok|fprint)\b/i.test(seg);
    return READ_ONLY_COMMANDS.has(w);
  });
}

export type CommandRiskKind = "delete" | "overwrite" | "git" | "outside";
/** danger = حذف أو كتابة فوق ملفات أو git هدّام (أو أي كتابة برا المجلد)؛ outside = قراءة بس برا مجلد الجلسة (تنبيه، مو خطر) */
export type RiskLevel = "danger" | "outside";
export interface CommandRisk {
  kind: CommandRiskKind;
  level: RiskLevel;
  /** وصف قصير بالعربي يظهر في شارة الخطر */
  label: string;
  /** المسار برا مجلد الجلسة (لما kind = outside) */
  path?: string;
}

/** أعلى مستوى في قائمة مخاطر: خطر، أو خارج المشروع فقط، أو null بدون مخاطر */
export function riskLevel(risks: readonly CommandRisk[]): RiskLevel | null {
  if (risks.some((r) => r.level === "danger")) return "danger";
  return risks.length ? "outside" : null;
}

/** أدوات قراءة بس (Claude): على مسار برا المجلد تنبيه «خارج المشروع» مو خطر */
export const READ_REQUEST_TOOLS = ["Read", "Grep", "Glob", "LS", "NotebookRead"] as const;

/** طلب أداة يقرأ بس: أداة قراءة، أو أمر طرفية للقراءة (ls، Test-Path، git status…) */
export function isReadRequest(tool: string, input: Record<string, unknown>): boolean {
  if ((READ_REQUEST_TOOLS as readonly string[]).includes(tool)) return true;
  return (SHELL_TOOLS as readonly string[]).includes(tool) && typeof input.command === "string" && isReadOnlyCommand(input.command);
}

const DELETE_FIRST = new Set(["rm", "rmdir", "rd", "del", "erase", "ri", "unlink", "shred", "remove-item", "clear-content", "clc"]);
const DELETE_ANYWHERE = /\b(remove-item|clear-content)\b/i;
const OVERWRITE_FIRST = new Set(["mv", "move", "move-item", "mi", "set-content", "out-file", "truncate", "dd"]);
const OVERWRITE_ANYWHERE = /\b(set-content|out-file)\b/i;
const GIT_RISKS: [RegExp, string][] = [
  [/\bgit\s+reset\b[^;&|\n]*\s--hard\b/i, "git reset --hard"],
  [/\bgit\s+push\b[^;&|\n]*\s(--force(-with-lease)?|-f)\b/i, "git push --force"],
  [/\bgit\s+clean\b[^;&|\n]*\s-[a-z]*f/i, "git clean -f"],
  [/\bgit\s+checkout\s+(--\s+)?\.(\s|$)/i, "git checkout ."],
  [/\bgit\s+restore\b/i, "git restore"],
  [/\bgit\s+branch\b[^;&|\n]*\s-D\b/, "git branch -D"],
  [/\bgit\s+stash\s+(drop|clear)\b/i, "git stash drop"],
];

/** مسار مطلق موحّد (شرطات أمامية، بدون . و..، حروف صغيرة لمسارات ويندوز)؛ /c/x في Git Bash = C:/x */
export function normalizePath(p: string, base = ""): string {
  let s = p.replace(/\\/g, "/");
  const bash = s.match(/^\/([a-zA-Z])(\/|$)/);
  if (bash) s = `${bash[1]}:/${s.slice(3)}`;
  const absolute = /^[a-zA-Z]:/.test(s) || s.startsWith("/");
  if (!absolute && base) s = `${normalizePath(base)}/${s}`;
  const win = /^[a-zA-Z]:/.test(s);
  const head = win ? s.slice(0, 2) : s.startsWith("//") ? "/" : "";
  const parts: string[] = [];
  for (const part of s.slice(win ? 2 : 0).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const out = `${head}/${parts.join("/")}`;
  return win ? out.toLowerCase() : out;
}

/** الجزء داخل المجلد (أو هو نفسه) */
export function isInside(p: string, dir: string): boolean {
  const a = normalizePath(p, dir);
  const d = normalizePath(dir);
  return a === d || a.startsWith(d.endsWith("/") ? d : `${d}/`);
}

/** المسارات المكتوبة في الأمر: المطلقة (C:\، ‎\\server، ‎/a/b، ‎~) والنسبية اللي تطلع لفوق (..) */
function commandPaths(cmd: string): string[] {
  const tokens = cmd.match(/"[^"]*"|'[^']*'|[^\s"';|&<>(){}]+/g) ?? [];
  const out: string[] = [];
  for (let t of tokens) {
    t = t.replace(/^["']|["']$/g, "");
    if (t.includes("://")) continue;
    // -Path:C:\x أو --out=C:\x
    const eq = t.match(/^-{1,2}[\w-]+[:=](.+)$/);
    if (eq) t = eq[1];
    if (/^(\$null|nul|\/dev\/null)$/i.test(t)) continue;
    const isPath =
      /^[a-zA-Z]:[\\/]/.test(t) ||
      t.startsWith("\\\\") ||
      /^~([\\/]|$)/.test(t) ||
      (t.startsWith("/") && (t.indexOf("/", 1) > 0 || t.length >= 5)) ||
      /^\.\.([\\/]|$)/.test(t);
    if (isPath) out.push(t);
  }
  return out;
}

/**
 * مخاطر أمر shell قبل الموافقة: حذف، كتابة فوق ملفات، أوامر git تمسح شغلاً، أو مسار برا مجلد الجلسة (cwd).
 * تقريبي وواسع عن قصد: الهدف شارة تنبّه المستخدم، مو منع.
 */
export function commandRisks(command: string, cwd: string): CommandRisk[] {
  const risks: CommandRisk[] = [];
  const add = (kind: CommandRiskKind, label: string, level: RiskLevel = "danger", path?: string) => {
    if (!risks.some((r) => r.kind === kind && r.label === label)) risks.push({ kind, level, label, ...(path ? { path } : {}) });
  };
  const cmd = command.replace(NULL_REDIRECT, " ");
  const segs = segments(cmd);
  if (DELETE_ANYWHERE.test(cmd) || segs.some((s) => DELETE_FIRST.has(firstWords(s)[0])) || /\bfind\b[^;&|\n]*\s-delete\b/i.test(cmd)) add("delete", "يحذف ملفات");
  if (
    OVERWRITE_ANYWHERE.test(cmd) ||
    segs.some((s) => OVERWRITE_FIRST.has(firstWords(s)[0])) ||
    // تحويل لملف (‎>)، مو ‎>> ولا => ولا >= ولا ->
    /(^|[^>\d&=-])>(?![>=])\s*[^\s&]/.test(cmd) ||
    /\bsed\s+(-[a-z]*i|--in-place)\b/i.test(cmd) ||
    /\b(copy-item|cp|copy)\b[^;&|\n]*\s-(force|f)\b/i.test(cmd)
  )
    add("overwrite", "يكتب فوق ملفات");
  for (const [re, label] of GIT_RISKS) if (re.test(cmd)) add("git", label);
  if (cwd) {
    // أمر قراءة بس على مسار برا المجلد = تنبيه «خارج المشروع»؛ أي أمر ثاني (يكتب أو يشغّل شي) برا المجلد = خطر
    const level: RiskLevel = isReadOnlyCommand(command) ? "outside" : "danger";
    for (const p of commandPaths(cmd)) {
      if (p.startsWith("~") || !isInside(p, cwd)) add("outside", `مسار برا مجلد الجلسة: ${p}`, level, p);
    }
  }
  return risks;
}

/** نص الأمر في طلب أداة (Bash/PowerShell/Shell)، أو null لو الأداة مو أمر */
export const requestCommand = (r: { id?: string; input: Record<string, unknown> }): string | null => (typeof r.input.command === "string" ? r.input.command : null);

/** المسار المستهدف في مدخلات أداة ملفات (Read/Grep/Glob/LS/NotebookEdit…) */
export function requestPath(r: { id?: string; input: Record<string, unknown> }): string | null {
  for (const k of ["file_path", "notebook_path", "path"] as const) {
    const p = r.input[k];
    if (typeof p === "string" && p) return p;
  }
  return null;
}

/**
 * مخاطر طلب أداة: مخاطر الأمر، ومسار ملف برا مجلد الجلسة.
 * أداة قراءة (Read/Grep/Glob/LS) على مسار برا = «خارج المشروع» (تنبيه)، وأي أداة ثانية تكتب برا = خطر.
 */
export function requestRisks(r: { id?: string; tool: string; input: Record<string, unknown> }, cwd: string): CommandRisk[] {
  const command = requestCommand(r);
  const risks = command ? commandRisks(command, cwd) : [];
  const p = requestPath(r);
  if (p && cwd && !isInside(p, cwd) && !risks.some((x) => x.kind === "outside")) {
    const read = (READ_REQUEST_TOOLS as readonly string[]).includes(r.tool);
    risks.push({ kind: "outside", level: read ? "outside" : "danger", label: `مسار برا مجلد الجلسة: ${p}`, path: p });
  }
  return risks;
}

// ---------------------------------------------------------------- الملفات الحساسة (أسرار ومفاتيح)

/**
 * أسماء ملفات فيها أسرار (بعد تصغير الحروف): ما تدخل في أي موافقة جماعية، وتبان عليها شارة «ملف حساس».
 * القائمة الوحيدة؛ أي ملف جديد يتضاف هنا ومعه حالة في apps/web/test/sensitive-files.test.ts.
 */
export const SENSITIVE_FILE_NAMES: readonly RegExp[] = [
  /^\.env(\..*)?$/,
  /^(?!(process|import\.meta)\.env$).*\.env$/,
  /^\.envrc$/,
  /\.(pem|key|p12|pfx|jks|keystore|ppk|kdbx)$/,
  // مفاتيح SSH (بدون .pub)
  /^(?!.*\.pub$)id_(rsa|dsa|ecdsa|ed25519|xmss)(_sk)?([_.-].*)?$/,
  /^(\.npmrc|\.netrc|_netrc|\.pypirc|\.git-credentials|\.pgpass|\.htpasswd|\.dockercfg|\.token|token\.txt|dev-token)$/,
  /^\.credentials$|^\.?credentials\.(json|ya?ml|toml|ini|xml|db)$|[_-]credentials\.json$/,
  /^(client_secret.*|service[-_]?account.*|secrets?|tokens?|auth)\.(json|ya?ml|toml)$/,
];

/** مسارات حساسة بمجلدها (بشرطات أمامية وحروف صغيرة) */
export const SENSITIVE_PATHS: readonly RegExp[] = [
  // أي شي في .ssh ما عدا المفاتيح العامة وknown_hosts
  /(^|\/)\.ssh(\/(?!.*\.pub$|known_hosts$).*)?$/,
  /(^|\/)\.aws\/(credentials|config)$/,
  /(^|\/)\.docker\/config\.json$/,
  /(^|\/)\.kube\/config$/,
  /(^|\/)\.config\/gh\/hosts\.yml$/,
];

export function isSensitivePath(p: string): boolean {
  const path = p.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  // ويندوز يتجاهل النقاط والمسافات في آخر الاسم، و«::$DATA» نفس الملف
  const name = path.slice(path.lastIndexOf("/") + 1).split(":")[0].replace(/[. ]+$/, "");
  if (!name) return false;
  return SENSITIVE_FILE_NAMES.some((r) => r.test(name)) || SENSITIVE_PATHS.some((r) => r.test(path));
}

/** أسماء نجرّب عليها نمط فيه * أو ?: لو النمط ممكن يطابق واحد منها فهو حساس */
const SENSITIVE_SAMPLES = [".env", ".env.local", ".envrc", "server.pem", "server.key", "cert.p12", "cert.pfx", "id_rsa", "id_ed25519", "id_ecdsa", ".npmrc", ".netrc", ".pypirc", ".git-credentials", "credentials.json"];

function globMayBeSensitive(token: string): boolean {
  const name = token.replace(/\\/g, "/").toLowerCase().split("/").pop() ?? "";
  if (!/[*?[{]/.test(name)) return false;
  const body = name.replace(/\[[^\]]*\]|\{[^}]*\}|\*+|\?|[.+^$()|\\[\]{}]/g, (m) => {
    if (m[0] === "*") return ".*";
    if (m === "?") return ".";
    if (m.length > 1 && m[0] === "[") return m.replace(/^\[!/, "[^");
    if (m.length > 1 && m[0] === "{") return `(${m.slice(1, -1).split(",").map((x) => x.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("|")})`;
    return `\\${m}`;
  });
  try {
    const re = new RegExp(`^${body}$`);
    return SENSITIVE_SAMPLES.some((s) => re.test(s));
  } catch {
    return false;
  }
}

/**
 * الملفات الحساسة اللي يذكرها طلب أداة: مسار الأداة، وglob الـ Grep، وكل كلمة في أمر الطرفية.
 * يقرأ النص بس: أمر يقرأ مجلد كامل (grep -r، git diff) ممكن يطلّع سر بدون ما يذكر اسمه.
 */
export function sensitiveTargets(r: { tool: string; input: Record<string, unknown> }): string[] {
  const found: string[] = [];
  const check = (value: string) => {
    if (isSensitivePath(value) || globMayBeSensitive(value)) found.push(value);
  };
  for (const k of ["file_path", "notebook_path", "path", ...(r.tool === "Grep" ? ["glob"] : [])]) {
    const v = r.input[k];
    if (typeof v === "string" && v) check(v);
  }
  const command = requestCommand(r);
  // علامات التنصيص تنشال (.e"n"v)، والفاصلة داخل {a,b} تبقى
  if (command) command.replace(/["'`]/g, "").split(/[\s;|&<>()=:]+|,(?![^{}]*\})/).filter(Boolean).forEach(check);
  return [...new Set(found)];
}

/** قراءة ممكن تطلّع سر: أداة قراءة، أو أمر طرفية، يذكر ملفاً حساساً */
export function isSensitiveRead(tool: string, input: Record<string, unknown>): boolean {
  if (!(READ_REQUEST_TOOLS as readonly string[]).includes(tool) && !(SHELL_TOOLS as readonly string[]).includes(tool)) return false;
  return sensitiveTargets({ tool, input }).length > 0;
}

// ---------------------------------------------------------------- الموافقة التلقائية (وضع الموافقات)

/** أدوات الشبكة (Claude)؛ في الوصول الجزئي تسأل دائماً */
export const NETWORK_TOOLS = ["WebFetch", "WebSearch"] as const;

/** مسار داخل .git (مو .gitignore ولا .github) */
const touchesGitDir = (p: string) => /(^|\/)\.git(\/|$)/.test(normalizePath(p));

/** ما يحتاجه قرار الموافقة التلقائية من الطلب */
export type AutoApprovalRequest =
  | { kind: "tool"; tool: string; input: Record<string, unknown> }
  /** تعديل ملفات (Claude: Edit/Write/MultiEdit، Codex: تغيير ملفات)؛ raw = تعذّر حساب التغيير، delete = يحذف ملفاً */
  | { kind: "edit"; files: { filePath: string; movePath?: string; raw?: boolean; delete?: boolean }[] };

/**
 * هل يوافق الخادم تلقائياً على الطلب في هذا الوضع؟ (false = يسأل المستخدم كالعادة)
 * - ask: لا شي.
 * - partial: القراءة والبحث داخل المجلد، وتعديل ملفات داخل المجلد. الأوامر والشبكة وما برا المجلد وأي خطر = يسأل.
 * - full: كل شي بدون سؤال (مثل وضع تجاوز الصلاحيات في Claude Code والوصول الكامل في Codex).
 * أسئلة الوكيل (AskUserQuestion) تنتظر المستخدم دائماً، والتغيير اللي ما قدرنا نحسبه (raw) يسأل في الوصول الجزئي.
 */
export function autoApprove(mode: ApprovalMode | undefined, req: AutoApprovalRequest, cwd: string): boolean {
  if (!mode || mode === "ask" || !cwd) return false;
  // الوصول الكامل مثل Claude Code (bypassPermissions) وCodex (Full access): كل شي بدون سؤال إلا أسئلة الوكيل لك
  if (mode === "full") return req.kind === "edit" ? req.files.length > 0 : req.tool !== ASK_TOOL;
  if (req.kind === "edit") {
    if (!req.files.length) return false;
    return req.files.every((f) => {
      const paths = [f.filePath, ...(f.movePath ? [f.movePath] : [])];
      if (f.raw || paths.some((p) => !isInside(p, cwd) || touchesGitDir(p))) return false;
      return !f.delete && !f.movePath;
    });
  }
  const { tool, input } = req;
  if (tool === ASK_TOOL) return false;
  if ((EDIT_TOOLS as readonly string[]).includes(tool)) {
    const p = requestPath(req);
    return !!p && isInside(p, cwd) && !touchesGitDir(p);
  }
  const path = requestPath(req);
  // Codex يرسل مجلد التنفيذ مع الأمر
  const execDir = typeof input.cwd === "string" && input.cwd ? input.cwd : null;
  if (path && (!isInside(path, cwd) || touchesGitDir(path))) return false;
  if (execDir && !isInside(execDir, cwd)) return false;
  // ملف أسرار أو مفتاح: يسأل دائماً، ولو داخل المجلد
  if (isSensitiveRead(tool, input)) return false;
  if ((READ_REQUEST_TOOLS as readonly string[]).includes(tool)) return (tool !== "Read" && tool !== "NotebookRead") || !!path;
  // الأوامر والشبكة تسأل في الوصول الجزئي
  return false;
}

/**
 * اسم التطبيق قبل SeeWork. ينقرا بس، عشان نكمل على المحفوظ قبل التغيير (فروع، مفاتيح، سجلات، إعدادات الواجهة)،
 * وما ينكتب به شي جديد. تطبيق سطح المكتب عنده نسخته في apps/desktop/legacy.cjs.
 */
export const LEGACY_NAME = "kecode";
/** نفس الاسم كما كان في مجلد البيانات ومخزن كلمات المرور */
export const LEGACY_LABEL = "Kecode";

/** فرع جلسة SeeWork: seework/ ثم معرّف قصير (حروف hex صغيرة فقط)؛ والمحادثات القديمة فروعها بالاسم السابق */
export const SESSION_BRANCH = new RegExp(`^(?:seework|${LEGACY_NAME})/[0-9a-f]{8}$`);

export const emptyUsage = (): UsageTotals => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
});

/** أقصى عدد رسائل client-log في الدقيقة؛ الواجهة تلتزم به قبل الإرسال والخادم يفرضه لكل اتصال */
export const CLIENT_LOG_LIMIT_PER_MIN = 20;

/** يبني محدّد معدّل بنافذة منزلقة: allow() ترجع false إذا تجاوز العدد المسموح داخل النافذة */
export function createRateLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  let hits: number[] = [];
  return {
    allow(): boolean {
      const t = now();
      hits = hits.filter((h) => t - h < windowMs);
      if (hits.length >= max) return false;
      hits.push(t);
      return true;
    },
  };
}

/** الأصول المسموح لها تضمين الواجهة في iframe واستقبال رسائل الانتباه (SeeWork Shell على Tauri/ويندوز) */
export const ALLOWED_PARENT_ORIGINS = ["http://tauri.localhost", "https://tauri.localhost"] as const;

/** أصل أب إضافي للتطوير (SEEWORK_EXTRA_PARENT_ORIGIN): فقط http://127.0.0.1:<منفذ> أو http://localhost:<منفذ> بالضبط؛ أي قيمة ثانية تُتجاهل */
export function parseExtraParentOrigin(value: string | undefined | null): string | null {
  const v = value?.trim();
  if (!v) return null;
  const m = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d{1,5})$/.exec(v);
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 65535) return null;
  return v;
}

/** الأصول المسموحة مع الأصل الإضافي (إن وُجد وصحّ) */
export function allowedParentOrigins(extra?: string | null): string[] {
  const e = parseExtraParentOrigin(extra);
  return e && !(ALLOWED_PARENT_ORIGINS as readonly string[]).includes(e) ? [...ALLOWED_PARENT_ORIGINS, e] : [...ALLOWED_PARENT_ORIGINS];
}

/** ترويسة CSP ضد التضمين من مواقع أخرى (clickjacking): نفس الأصل + الأصول المسموحة فقط */
export const frameAncestorsCsp = (extra?: string | null): string => `frame-ancestors 'self' ${allowedParentOrigins(extra).join(" ")}`;
export const FRAME_ANCESTORS_CSP = frameAncestorsCsp();

/** ترويسات الأمان اللي يقدّمها Vite (dev وpreview) */
export const securityHeaders = (extra?: string | null): Record<string, string> => ({ "Content-Security-Policy": frameAncestorsCsp(extra) });
export const SECURITY_HEADERS: Record<string, string> = securityHeaders();

/** رسالة انتباه من الواجهة للإطار الأب: أعداد فقط، بدون أسماء ملفات أو مسارات أو محتوى */
export interface AttentionMessage {
  type: "seework:attention";
  pending: number;
  working: boolean;
}

/* ===== الاستنساخ من Git ===== */

/** أطول رابط مستودع نقبله */
const MAX_REPO_URL = 2048;

/**
 * يتحقق من رابط مستودع للاستنساخ: https:// أو ssh (ssh:// أو git@host:owner/repo).
 * يرفض file:// وext:: والمسارات المحلية وأي شي يبدأ بشرطة (يُقرأ كخيار لـ git) أو فيه مسافات ورموز تحكم.
 * يرجّع الرابط بعد قص المسافات، أو رسالة الخطأ بالعربي.
 */
export function validateRepoUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const url = String(raw ?? "").trim();
  const bad = (error: string) => ({ ok: false as const, error });
  if (!url) return bad("اكتب رابط المستودع.");
  if (url.length > MAX_REPO_URL) return bad("رابط المستودع طويل جداً.");
  if (url.startsWith("-")) return bad("رابط المستودع ما يبدأ بشرطة.");
  if (/[\s\x00-\x1f\x7f]/.test(url)) return bad("رابط المستودع فيه مسافات أو رموز غير مسموحة.");
  if (/^ext::/i.test(url) || url.includes("::")) return bad("هذا النوع من الروابط غير مسموح (ext::).");
  if (/^file:/i.test(url)) return bad("الاستنساخ من ملفات محلية (file://) غير مسموح.");
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  if (scheme) {
    if (scheme !== "https" && scheme !== "ssh") return bad("الروابط المسموحة: https:// أو ssh (git@… أو ssh://).");
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return bad("رابط المستودع غير صالح.");
    }
    if (!u.hostname || u.hostname.startsWith("-")) return bad("رابط المستودع ما فيه اسم خادم صالح.");
    if (u.pathname.replace(/\/+/g, "") === "") return bad("رابط المستودع ما فيه مسار المستودع.");
    return { ok: true, url };
  }
  // صيغة scp لـ ssh: user@host:path (بدون //)، والمستخدم والخادم بحروف آمنة فقط
  const scp = /^([A-Za-z0-9._~-]+)@([A-Za-z0-9.-]+):(.+)$/.exec(url);
  if (scp) {
    const [, user, host, repo] = scp;
    if (user.startsWith("-") || host.startsWith("-") || host.startsWith(".")) return bad("رابط المستودع غير صالح.");
    if (repo.startsWith("-") || repo.startsWith("//")) return bad("رابط المستودع غير صالح.");
    return { ok: true, url };
  }
  return bad("الروابط المسموحة: https://… أو git@host:owner/repo.git أو ssh://…");
}

/** يشيل user:password@ (أو أي معلومات دخول) من الرابط قبل ما يُكتب في سجل أو يُعرض. صيغة scp (git@host:) تبقى لأنها اسم مستخدم بلا سر */
export function redactRepoUrl(url: string): string {
  return String(url).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, "$1");
}

/** يشيل معلومات الدخول من أي رابط داخل نص (مثل سطر خطأ من git) */
export function redactUrlsInText(text: string): string {
  return String(text).replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]*@/gi, "$1");
}

/** اسم المجلد المقترح من رابط المستودع: آخر جزء بدون .git */
export function repoNameFromUrl(url: string): string {
  const v = validateRepoUrl(url);
  if (!v.ok) return "";
  // المسار فقط (بعد الخادم)، حتى ما يطلع اسم الخادم لما يكون الرابط ناقص
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(.*)$/i.exec(v.url);
  const repoPath = scheme ? scheme[1] : v.url.slice(v.url.indexOf(":") + 1);
  const s = repoPath.replace(/[?#].*$/, "").replace(/[\\/]+$/, "");
  const last = s.split(/[/:\\]/).pop() ?? "";
  const name = last.replace(/\.git$/i, "");
  return checkCloneFolderName(name) ? "" : name;
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** اسم مجلد الاستنساخ: اسم واحد بلا فواصل مسار ولا رموز يرفضها ويندوز. null = صالح، وإلا السبب */
export function checkCloneFolderName(name: string): string | null {
  const n = String(name ?? "");
  if (!n.trim()) return "اكتب اسم المجلد.";
  if (n !== n.trim()) return "اسم المجلد ما يبدأ ولا ينتهي بمسافة.";
  if (n.length > 200) return "اسم المجلد طويل جداً.";
  if (n === "." || n === "..") return "اسم المجلد غير صالح.";
  if (n.startsWith("-")) return "اسم المجلد ما يبدأ بشرطة.";
  if (/[<>:"/\\|?*\x00-\x1f]/.test(n)) return "اسم المجلد فيه رموز غير مسموحة (مثل / \\ : * ? \" < > |).";
  if (/[. ]$/.test(n)) return "اسم المجلد ما ينتهي بنقطة أو مسافة.";
  if (WIN_RESERVED.test(n)) return "هذا الاسم محجوز في ويندوز.";
  return null;
}

/** اسم فرع اختياري للاستنساخ: نفس قيود أسماء فروع git، ولا يبدأ بشرطة. null = صالح أو فارغ */
export function checkCloneBranch(branch: string | undefined): string | null {
  const b = String(branch ?? "").trim();
  if (!b) return null;
  if (b.startsWith("-") || b.startsWith("/") || b.endsWith("/") || b.endsWith(".lock") || b.includes("..") || b.includes("@{") || /[\x00-\x20\x7f~^:?*[\\]/.test(b)) {
    return "اسم الفرع غير صالح.";
  }
  return null;
}

/** مرحلة الاستنساخ ونسبتها الكلية (تقريبية: الاستلام أغلب الوقت) */
export interface CloneProgress {
  /** 0–100، أو null لو ما عندنا نسبة بعد */
  percent: number | null;
  /** اسم المرحلة بالعربي */
  phase: string;
}

const CLONE_PHASES: { re: RegExp; label: string; from: number; to: number }[] = [
  { re: /^remote: (Enumerating|Counting) objects/i, label: "يجهّز الخادم الملفات", from: 0, to: 4 },
  { re: /^remote: Compressing objects/i, label: "يضغط الخادم الملفات", from: 4, to: 8 },
  { re: /^Receiving objects/i, label: "يستلم الملفات", from: 8, to: 85 },
  { re: /^Resolving deltas/i, label: "يرتّب التغييرات", from: 85, to: 95 },
  { re: /^(Updating files|Checking out files)/i, label: "يجهّز ملفات العمل", from: 95, to: 100 },
];

/** يقرأ سطر تقدّم من git clone --progress («Receiving objects:  45% (…)») */
export function parseCloneProgress(line: string): CloneProgress | null {
  const l = line.trim();
  for (const p of CLONE_PHASES) {
    if (!p.re.test(l)) continue;
    const m = /(\d{1,3})%/.exec(l);
    const pct = m ? Math.min(100, Number(m[1])) : null;
    return { phase: p.label, percent: pct === null ? null : Math.round(p.from + ((p.to - p.from) * pct) / 100) };
  }
  if (/^Cloning into/i.test(l)) return { phase: "يبدأ الاستنساخ", percent: 0 };
  return null;
}

// ─────────────── ترجمة رسائل الخادم للواجهة الإنجليزية ───────────────

/**
 * ترجمة رسائل الخادم للواجهة الإنجليزية.
 * الخادم يكتب رسائله بالعربي (الافتراضي، وهي اللي تنحفظ في السجل)، والواجهة لما تكون إنجليزية
 * تمرّر النص على toEnglish: تطابق كامل أولاً، ثم قوالب فيها {0} {1}… (والأجزاء المتغيرة نفسها
 * تتترجم لو كانت رسالة معروفة، مثل سبب خطأ داخل رسالة ثانية)، ثم سطر سطر. أي نص ما نعرفه يرجع كما هو،
 * فالسجل القديم والرسائل الجديدة اللي ما انضافت هنا تظهر بالعربي بدون ما يضيع شي.
 */

// ════════ الوصول البعيد (3.3) ════════
/**
 * الوصول البعيد (3.3): أنواع الأوامر والأحداث، وجدول تصنيف إلزامي لكل أمر، ورمز التحقق عند الإقران، والحدود.
 * أي أمر جديد في ClientCommand بدون تصنيف هنا يكسر الـ typecheck، وأي نوع ما له تصنيف وقت التشغيل ممنوع من البعيد.
 */

/** المنفذ الافتراضي للمستمع البعيد (SEEWORK_REMOTE_PORT يغيّره). برا منافذ ويندوز المؤقتة (49152+) وبعيد عن 4317/4318 (OTLP) */
export const REMOTE_DEFAULT_PORT = 47317;

/** بادئة البروتوكول الفرعي اللي يحمل إثبات الجهاز: seework.dev.<deviceId>.<challenge>.<signature> (كلها base64url) */
export const WS_DEVICE_PREFIX = "seework.dev.";

/** مسارات HTTP على المستمع البعيد */
export const REMOTE_API = {
  pair: "/api/pair",
  challenge: "/api/challenge",
  /** زر الموافقة أو الرفض في إشعار الجوال (برمز لمرة وحدة) */
  pushAction: "/api/push-action",
} as const;

/** مسار الـ WebSocket على المستمع البعيد */
export const REMOTE_WS_PATH = "/ws";

/** حدود الوصول البعيد (الاختبارات تصغّرها عبر خيارات الخادم) */
export const REMOTE_LIMITS = {
  /** حد رسالة WS الواحدة من جهاز بعيد */
  maxPayload: 4 * 1024 * 1024,
  /** مجموع المرفقات في الأمر الواحد بعد فك base64 */
  maxAttachmentBytes: 3 * 1024 * 1024,
  /** عدد المرفقات في الأمر الواحد */
  maxAttachments: 4,
  /** معدل الأوامر لكل جهاز (مشترك بين اتصالاته): رصيد يتعبّى بهالمعدل في الثانية */
  commandsPerSec: 20,
  /** أقصى دفعة */
  commandBurst: 40,
  /** تجاوز مستمر بهالمدة يقطع الاتصال */
  floodDisconnectMs: 10_000,
  /** الاتصالات المفتوحة لكل جهاز */
  maxConnectionsPerDevice: 4,
  /** challenges مفتوحة لكل عنوان */
  challengesPerIp: 8,
  /** challenges مفتوحة إجمالاً */
  challengesTotal: 256,
  /** صلاحية الـ challenge */
  challengeTtlMs: 60_000,
  /** صلاحية رمز الإقران */
  pairTtlMs: 120_000,
  /** محاولات إقران فاشلة قبل القفل (لكل الأجهزة) */
  pairFailMax: 5,
  /** محاولات فاشلة من عنوان واحد قبل قفله */
  pairFailPerIpMax: 3,
  /** نافذة عدّ المحاولات الفاشلة */
  pairFailWindowMs: 10 * 60_000,
  /** مدة القفل */
  pairLockMs: 15 * 60_000,
  /** مهلة انتظار قرار الكمبيوتر على طلب إقران */
  pairDecisionTtlMs: 5 * 60_000,
} as const;

export type RemoteLimits = { -readonly [K in keyof typeof REMOTE_LIMITS]: number };

/** أكواد إغلاق الـ WebSocket للأجهزة البعيدة */
export const REMOTE_CLOSE = {
  /** انسحبت صلاحية الجهاز: الواجهة تحذف مفتاحها وما تعيد الاتصال */
  revoked: 4403,
  /** انطفى الوصول البعيد */
  disabled: 4410,
  /** سيل أوامر فوق الحد */
  flood: 4429,
} as const;

/** رسالة رفض الأوامر المحلية بس (الواجهة تعرضها كما هي) */
export const LOCAL_ONLY_ERROR = "هذا يتغيّر من الكمبيوتر نفسه بس، مو من جهاز بعيد.";

// ── التصنيف ──

type CommandType = ClientCommand["type"];
type CommandOf<K extends CommandType> = ClientCommand & { type: K };

/**
 * remote = مسموح من جهاز بعيد. local-only = من الكمبيوتر نفسه بس.
 * conditional = الدالة تقرر لكل أمر؛ تستلم بيانات غير موثوقة (أي شكل)، فترجع true للقيم الآمنة المعروفة بس.
 */
export type CommandAccess<C> = "remote" | "local-only" | { conditional: (cmd: C) => boolean };

const isBool = (v: unknown): v is boolean => typeof v === "boolean";
/** وضع موافقة أقل من «الوصول الكامل» */
const safeMode = (v: unknown) => v === "ask" || v === "partial";

/**
 * جدول إلزامي: mapped type على كل أنواع الأوامر. نسيان أمر = خطأ typecheck، ومفتاح زايد = خطأ.
 * المبدأ: أي شي يغيّر الوضع الأمني الدائم (الثقة، الوصول الكامل، التفويض، المحرّكات وأوامرها، مفاتيح Claude،
 * أوامر تنحفظ وتشتغل لاحقاً، الطرفية، الوصول البعيد نفسه) = local-only. شغل الجلسات العادي = remote.
 */
export const COMMAND_ACCESS: { [K in CommandType]: CommandAccess<CommandOf<K>> } = {
  // الجلسات: بدون «الوصول الكامل» وبدون قرار ثقة (الثقة توافق على خوادم MCP وإعدادات المشروع = تنفيذ كود)
  "start-session": { conditional: (c) => (c.approvalMode === undefined || safeMode(c.approvalMode)) && c.trust === undefined },
  "list-trust": "remote",
  "list-toolkit": "remote",
  // محتوى ملفات تشتغل عليها كل الجلسات: قراءتها وكتابتها من الكمبيوتر بس
  "read-toolkit": "local-only",
  "save-toolkit": "local-only",
  // خادم MCP برنامج يشتغل على الجهاز
  "add-mcp": "local-only",
  "set-mcp": "local-only",
  "remove-mcp": "local-only",
  "voice-state": "local-only",
  "voice-install": "local-only",
  "voice-install-cancel": "local-only",
  "voice-transcribe": "local-only",
  "list-apps": "local-only",
  "connect-app": "local-only",
  "disconnect-app": "local-only",
  "set-trust": "local-only",
  "forget-trust": "local-only",
  "restart-engine": "remote",
  "switch-engine": "remote",
  // تخفيض وضع الموافقة مسموح، و«الوصول الكامل» من الكمبيوتر بس
  "set-approval-mode": { conditional: (c) => safeMode(c.mode) },
  "set-plan-mode": "remote",
  "execute-plan": "remote",
  "cancel-plan": "remote",
  "edit-plan": "remote",
  "set-model": "remote",
  "get-models": "remote",
  "get-effort-options": "remote",
  "set-effort": "remote",
  "get-commands": "remote",
  "export-session": "remote",
  "get-usage-page": "remote",
  "get-engine-stats": "remote",
  "get-audit-log": "remote",
  "clone-repo": "remote",
  "cancel-clone": "remote",
  "place-clone": "local-only",
  "get-usage": "remote",
  "clear-session": "remote",
  // إعداد المشروع (ملفات تنسخ للنسخة، وفحص الدمج) يحدد وش يمر بدون مراجعة
  "set-project-config": "local-only",
  "save-secret": "local-only",
  "delete-secret": "local-only",
  "install-packages": "remote",
  "link-packages": "remote",
  "dismiss-packages": "remote",
  "fix-problem": "remote",
  "dismiss-problem": "remote",
  "stop-install": "remote",
  "get-checks": "remote",
  // أوامر تنحفظ وتشتغل لاحقاً (وتلقائياً مع auto)
  "set-checks": "local-only",
  "run-checks": "remote",
  "stop-checks": "remote",
  "refresh-pr": "remote",
  "get-pr-failures": "remote",
  "fix-pr": "remote",
  "set-pr-autofix": { conditional: (c) => c.on === false },
  "review-changes": "remote",
  "cancel-review": "remote",
  // الخادم نفسه يرفض لو التفويض مطفّي؛ وتشغيله من الكمبيوتر بس (set-preference تحت)
  delegate: "remote",
  "cancel-delegation": "remote",
  "queue-add": "remote",
  "queue-update": "remote",
  "queue-remove": "remote",
  "queue-clear": "remote",
  "queue-resume": "remote",
  "prepare-pr": "remote",
  "create-pr": "remote",
  "comment-pr": "remote",
  "get-tasks": "remote",
  "plan-to-tasks": "remote",
  "add-tasks": "remote",
  "judge-task": "remote",
  "update-task": "remote",
  "list-issues": "remote",
  "add-issues": "remote",
  "delete-task": "remote",
  // مثل سقف المشروع: من الكمبيوتر بس، وإلا يتجاوزه الجوال برفع سقف المهمة
  "limit-task": "local-only",
  // الخادم يرفض «الوصول الكامل» في الربط من أي جهاز
  "link-task": "remote",
  // سقف الجدولة مثل سقف المهمة: من الكمبيوتر بس
  "save-schedule": { conditional: (c) => c.schedule?.limits === undefined },
  "delete-schedule": "remote",
  "run-schedule": "remote",
  "inspect-folder": "remote",
  "get-changes": "remote",
  "read-media": "remote",
  "open-folder": "local-only",
  "merge-workspace": "remote",
  "update-workspace": "remote",
  "undo-shell": "remote",
  "rewind-files": "remote",
  "get-memory": "remote",
  "add-memory": "remote",
  "update-memory": "remote",
  "delete-memory": "remote",
  "resolve-memory-proposal": "remote",
  "save-summary": "remote",
  prompt: "remote",
  "list-dir": "remote",
  // نافذة أصلية تنفتح على شاشة الكمبيوتر
  "pick-folder-native": "local-only",
  approve: "remote",
  reject: "remote",
  answer: "remote",
  interrupt: "remote",
  "load-history": "remote",
  resume: "remote",
  "delete-session": "remote",
  // لمشروع موجود في القائمة بس، والوصول الكامل ما ينتقل معها
  "move-session": "remote",
  "keep-session": "remote",
  // إدارة المحرّكات
  "check-engines": "local-only",
  "engine-setup": "local-only",
  "acp-agent-save": "local-only",
  "acp-agent-delete": "local-only",
  "get-updates": "remote",
  "check-updates": "remote",
  "skip-update": "local-only",
  "set-update-auto": "local-only",
  // التفويض يطفى من البعيد بس، ما يشتغل
  "set-preference": { conditional: (c) => ((c.key === "handoff" || c.key === "autoEngine" || c.key === "warnLargeReads" || c.key === "autoCompact") && isBool(c.value)) || ((c.key === "allowAgentDelegation" || c.key === "agentListsProjects" || c.key === "agentChats" || c.key === "agentApp") && c.value === false) || ((c.key === "delegationTimeoutMin" || c.key === "autoCompactAt") && typeof c.value === "number") },
  // الطرفية = صدفة مباشرة على الكمبيوتر
  // يفتح برنامجاً على الجهاز ويوصل لخدماته المحلية
  "browser-open": "local-only",
  "browser-act": "local-only",
  "browser-view": "local-only",
  "browser-close": "local-only",
  "terminal-open": "local-only",
  "terminal-input": "local-only",
  "terminal-resize": "local-only",
  "terminal-close": "local-only",
  "set-claude-auth": "local-only",
  "save-claude-key": "local-only",
  "delete-claude-key": "local-only",
  "save-opencode-key": "local-only",
  "delete-opencode-key": "local-only",
  "set-codex-auth": "local-only",
  "save-codex-key": "local-only",
  "delete-codex-key": "local-only",
  "test-claude-key": "local-only",
  // تسجيل دخول المحرّكات بدون طرفية = يشغّل أمر المحرّك على الكمبيوتر ويغيّر الحساب اللي تشتغل به الجلسات، زي الطرفية
  "engine-login-start": "local-only",
  "engine-login-code": "local-only",
  "engine-login-cancel": "local-only",
  "claude-logout": "local-only",
  "client-log": "remote",
  pong: "remote",
  // الوصول البعيد نفسه
  "remote-get": "local-only",
  "remote-enable": "local-only",
  "remote-disable": "local-only",
  "remote-pair-start": "local-only",
  "remote-pair-cancel": "local-only",
  "remote-pair-decide": "local-only",
  "remote-device-revoke": "local-only",
  "remote-device-rename": "local-only",
  // إشعارات الجوال: كل جهاز يدير اشتراكه هو بس (الخادم ياخذ هوية الجهاز من الاتصال، مو من الأمر)
  "push-get": "remote",
  "push-subscribe": "remote",
  "push-unsubscribe": "remote",
  "push-test": "remote",
};

/**
 * هل يُنفَّذ هذا الأمر من جهاز بعيد؟ الممنوع هو الافتراضي: شكل غلط، أو نوع ما له تصنيف، أو local-only،
 * أو دالة conditional رجّعت غير true أو رمت = false.
 */
export function remoteAllowed(cmd: unknown): boolean {
  if (!cmd || typeof cmd !== "object") return false;
  const type = (cmd as { type?: unknown }).type;
  if (typeof type !== "string" || !Object.hasOwn(COMMAND_ACCESS, type)) return false;
  const access = COMMAND_ACCESS[type as CommandType] as CommandAccess<unknown>;
  if (access === "remote") return true;
  if (access === "local-only" || typeof access !== "object" || access === null || typeof access.conditional !== "function") return false;
  try {
    return access.conditional(cmd) === true;
  } catch {
    return false;
  }
}

// ── الأوامر والأحداث ──

/** أوامر إدارة الوصول البعيد (كلها local-only) */
export type RemoteCommand =
  /** الحالة الكاملة؛ الرد remote-status للطالب */
  | { type: "remote-get" }
  /** يفعّل الوصول البعيد (يجيب الشهادة ويفتح المستمع)؛ الرد remote-status يُبث للمحليين */
  | { type: "remote-enable" }
  /** يقفل المستمع ويقطع كل الاتصالات البعيدة فوراً */
  | { type: "remote-disable" }
  /** رمز إقران جديد (يلغي أي رمز أو طلب سابق)؛ الرد remote-pairing */
  | { type: "remote-pair-start" }
  | { type: "remote-pair-cancel" }
  /** قرار الكمبيوتر على طلب الإقران المعلّق */
  | { type: "remote-pair-decide"; requestId: string; approve: boolean }
  /** يسحب صلاحية الجهاز ويقطع اتصالاته فوراً */
  | { type: "remote-device-revoke"; deviceId: string }
  | { type: "remote-device-rename"; deviceId: string; name: string };

/** سبب عدم تشغيل الوصول البعيد */
export type RemoteProblem = "tailscale-missing" | "tailscale-stopped" | "https-disabled" | "cert-failed" | "no-web-build" | "port-busy" | "failed";

export interface RemoteDeviceInfo {
  id: string;
  name: string;
  /** نوع الجهاز والمتصفح كما وصل وقت الإقران (مثل Android · Chrome) */
  kind: string;
  createdAt: number;
  lastSeenAt?: number;
  lastAddress?: string;
  /** عدد اتصالاته المفتوحة الحين */
  online: number;
}

export interface RemoteStatus {
  enabled: boolean;
  /** off = مطفّي، starting = يجيب الشهادة ويفتح المنفذ، on = يسمع، error = مفعّل بس ما قدر يشتغل */
  state: "off" | "starting" | "on" | "error";
  port: number;
  /** الرابط للجوال (https://<اسم الجهاز في tailnet>:<المنفذ>) لما يكون شغّال */
  url?: string;
  problem?: RemoteProblem;
  message?: string;
  certExpiresAt?: number;
  devices: RemoteDeviceInfo[];
  /** مجموع الاتصالات البعيدة المفتوحة */
  connected: number;
}

/** طلب إقران ينتظر قرار الكمبيوتر */
export interface PairRequestInfo {
  id: string;
  kind: string;
  address: string;
  /** رمز التحقق (6 أرقام) المحسوب من المفتاح اللي وصل */
  code: string;
  at: number;
}

/** حالة الإقران للكمبيوتر */
export interface PairingInfo {
  /** الرابط الكامل للـ QR (السر في الـ fragment). غائب بعد ما ينحرق السر */
  url?: string;
  expiresAt?: number;
  request?: PairRequestInfo;
  /** race = محاولتين بنفس الرمز؛ locked = قفل بعد محاولات فاشلة؛ expired؛ approved؛ rejected */
  outcome?: "race" | "locked" | "expired" | "approved" | "rejected";
  lockedUntil?: number;
}

/** أحداث الوصول البعيد (تنرسل للاتصالات المحلية بس) */
export type RemoteEvent =
  | { type: "remote-status"; status: RemoteStatus; error?: string }
  | { type: "remote-pairing"; pairing: PairingInfo | null }
  /** إشعارات الجهاز اللي سأل (رد على أوامر push-*) */
  | { type: "push-info"; publicKey: string; subscribed: boolean; actions: boolean };

/** إشعارات الجوال: الأوامر من الجوال المربوط نفسه، والرد push-info */
export type PushCommand =
  | { type: "push-get" }
  /** subscription = PushSubscription.toJSON()؛ actions = أزرار الموافقة والرفض في الإشعار */
  | { type: "push-subscribe"; subscription: unknown; lang: "ar" | "en"; actions: boolean }
  | { type: "push-unsubscribe" }
  | { type: "push-test" };

export const isPushCommand = (c: ClientCommand): c is PushCommand => typeof c.type === "string" && c.type.startsWith("push-");

/** محتوى الإشعار (يوصل مشفّر لمتصفح الجوال) */
export interface PushPayload {
  title: string;
  body: string;
  /** إشعار جديد بنفس الوسم يحل محل القديم */
  tag: string;
  sessionId?: string;
  /** إشعار التجربة والتذكير: يظهر حتى والتطبيق مفتوح */
  test?: boolean;
  /** نصوص الأزرار بلغة الجهاز؛ بدون approve = الطلب ما انعرض كامل، فالموافقة من التطبيق بس */
  action?: { token: string; approve?: string; reject: string; failed: string };
}

// ── التشفير المشترك (WebCrypto: نفس الكود في المتصفح وNode) ──

const enc = new TextEncoder();

/** base64url بدون حشو */
export function toBase64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array | null {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * رمز التحقق (6 أرقام) اللي يطلع على الشاشتين: SHA-256 للسر ومفتاح الجهاز العام (SPKI بـ base64url).
 * الجوال يحسبه من مفتاحه، والكمبيوتر من المفتاح اللي وصله: التطابق = المفتاح اللي بنوافق عليه هو مفتاح الجوال.
 */
export async function pairingCode(secret: string, spki: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(`seework-pair-v1\n${secret}\n${spki}`)));
  const n = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  return String(n % 1_000_000).padStart(6, "0");
}

/** النص اللي يوقّعه الجهاز لكل اتصال: مربوط بالـ challenge والـ Host ومعرّف الجهاز */
export const authMessage = (challenge: string, host: string, deviceId: string) => `seework-auth-v1\n${challenge}\n${host}\n${deviceId}`;

/** ترجمات رسائل الوصول البعيد (تنضاف لكتالوج toEnglish) */
export const REMOTE_CATALOG: readonly (readonly [string, string])[] = [
  [LOCAL_ONLY_ERROR, "This can only be changed on the computer itself, not from a remote device."],
];

/** أوامر الوصول البعيد (يتعالجون في وحدة remote بالخادم) */
export const isRemoteCommand = (c: ClientCommand): c is Extract<ClientCommand, RemoteCommand> => typeof c.type === "string" && c.type.startsWith("remote-");

type Entry = readonly [arabic: string, english: string];

const CATALOG: readonly Entry[] = [
  ...REMOTE_CATALOG,
  // ── عام ──
  ["غير معروف", "unknown"],
  ["خطأ غير معروف", "Unknown error"],
  ["الافتراضي", "Default"],
  ["{0} (الافتراضي)", "{0} (default)"],
  ["الكود {0}", "code {0}"],
  ["… و{0} غيرها", "… and {0} more"],
  ["• {0}", "• {0}"],

  // ── التحقق من رابط الاستنساخ واسم المجلد والفرع (shared) ──
  ["اكتب رابط المستودع.", "Enter the repository URL."],
  ["رابط المستودع طويل جداً.", "The repository URL is too long."],
  ["رابط المستودع ما يبدأ بشرطة.", "The repository URL can’t start with a dash."],
  ["رابط المستودع فيه مسافات أو رموز غير مسموحة.", "The repository URL contains spaces or characters that aren’t allowed."],
  ["هذا النوع من الروابط غير مسموح (ext::).", "This kind of URL isn’t allowed (ext::)."],
  ["الاستنساخ من ملفات محلية (file://) غير مسموح.", "Cloning from local files (file://) isn’t allowed."],
  ["الروابط المسموحة: https:// أو ssh (git@… أو ssh://).", "Allowed URLs: https:// or ssh (git@… or ssh://)."],
  ["الروابط المسموحة: https://… أو git@host:owner/repo.git أو ssh://…", "Allowed URLs: https://…, git@host:owner/repo.git or ssh://…"],
  ["رابط المستودع غير صالح.", "The repository URL isn’t valid."],
  ["رابط المستودع ما فيه اسم خادم صالح.", "The repository URL has no valid host name."],
  ["رابط المستودع ما فيه مسار المستودع.", "The repository URL has no repository path."],
  ["اكتب اسم المجلد.", "Enter a folder name."],
  ["اسم المجلد ما يبدأ ولا ينتهي بمسافة.", "The folder name can’t start or end with a space."],
  ["اسم المجلد طويل جداً.", "The folder name is too long."],
  ["اسم المجلد غير صالح.", "The folder name isn’t valid."],
  ["اسم المجلد ما يبدأ بشرطة.", "The folder name can’t start with a dash."],
  ['اسم المجلد فيه رموز غير مسموحة (مثل / \\ : * ? " < > |).', 'The folder name contains characters that aren’t allowed (like / \\ : * ? " < > |).'],
  ["اسم المجلد ما ينتهي بنقطة أو مسافة.", "The folder name can’t end with a dot or a space."],
  ["هذا الاسم محجوز في ويندوز.", "This name is reserved on Windows."],
  ["اسم الفرع غير صالح.", "The branch name isn’t valid."],
  ["يجهّز الخادم الملفات", "Server is preparing files"],
  ["يضغط الخادم الملفات", "Server is compressing files"],
  ["يستلم الملفات", "Receiving files"],
  ["يرتّب التغييرات", "Resolving changes"],
  ["يجهّز ملفات العمل", "Checking out files"],
  ["يبدأ الاستنساخ", "Starting the clone"],

  // ── الاستنساخ (الخادم) ──
  ["اختر المجلد اللي ينحط فيه المشروع.", "Choose the folder the project goes into."],
  ["فيه ملف بنفس الاسم: {0}. اختر اسماً ثانياً للمجلد.", "A file with that name already exists: {0}. Choose another folder name."],
  ["المجلد موجود وفيه ملفات: {0}. اختر اسماً ثانياً أو مجلداً فاضياً.", "The folder already exists and isn’t empty: {0}. Choose another name or an empty folder."],
  ["المستودع غير موجود، أو ما عندك صلاحية عليه. تأكد من الرابط ومن حسابك.", "The repository doesn’t exist, or you don’t have access to it. Check the URL and your account."],
  ["خطأ في الشبكة: ما قدرنا نوصل للخادم. تأكد من اتصالك بالإنترنت ومن الرابط، ثم حاول مرة ثانية.", "Network error: couldn’t reach the server. Check your internet connection and the URL, then try again."],
  ["المجلد موجود وفيه ملفات. اختر اسماً ثانياً أو مجلداً فاضياً.", "The folder already exists and isn’t empty. Choose another name or an empty folder."],
  ["فشل الاستنساخ: {0}", "Clone failed: {0}"],
  ["فشل الاستنساخ (كود {0}).", "Clone failed (code {0})."],
  ["git غير مثبّت على هذا الجهاز أو غير موجود في PATH. ثبّته من git-scm.com ثم أعد المحاولة.", "git isn’t installed on this computer or isn’t on PATH. Install it from git-scm.com, then try again."],
  ["معرّف استنساخ غير صالح.", "Invalid clone ID."],
  ["التنزيل ما عاد موجود. نزّله من جديد.", "The download is no longer there. Download it again."],
  ["جاري نقل المشروع؛ انتظر يخلص.", "The project is being moved; wait for it to finish."],
  ["هذا الاستنساخ شغّال.", "This clone is already running."],
  ["تعذّر تشغيل git: {0}", "Couldn’t run git: {0}"],
  ["انلغى الاستنساخ وانحذف المجلد.", "The clone was cancelled and the folder was removed."],

  // ── مخاطر الأوامر ──
  ["يحذف ملفات", "Deletes files"],
  ["يكتب فوق ملفات", "Overwrites files"],
  ["مسار برا مجلد الجلسة: {0}", "Path outside the session folder: {0}"],
  ["الوصول لمسار برا مجلد الجلسة", "Access to a path outside the session folder"],

  // ── git ──
  ["تجاوز أمر git المهلة ({0} ملي ثانية)", "The git command timed out ({0} ms)"],
  ["وسيط git غير صالح", "Invalid git argument"],
  ["git غير مثبّت على هذا الجهاز أو غير موجود في PATH.", "git isn’t installed on this computer or isn’t on PATH."],
  ["فشل أمر git {0} (الكود {1}): {2}", "git {0} failed (code {1}): {2}"],
  ["فشل أمر git {0} (الكود {1})", "git {0} failed (code {1})"],
  ["معرّف git غير صالح", "Invalid git ID"],
  ["اسم فرع غير صالح", "Invalid branch name"],
  ["مسار غير صالح", "Invalid path"],
  ["git غير مثبّت على هذا الجهاز، فنسخة الجلسة المستقلة (worktree) ولقطات الأوامر معطّلة. ثبّته من https://git-scm.com ثم اضغط «إعادة الفحص».", "git isn’t installed on this computer, so isolated session copies (worktrees) and command snapshots are off. Install it from https://git-scm.com, then press “Recheck”."],
  ["تعذّر فحص git: {0}", "Couldn’t check git: {0}"],
  ["تعذّر فحص git.", "Couldn’t check git."],
  ["git غير متوفر.", "git isn’t available."],

  // ── التحقق من التحديثات (apps/server/src/updates.ts) ──
  ["انتهت مهلة الاتصال بـ GitHub.", "The connection to GitHub timed out."],
  ["ما فيه اتصال بالإنترنت أو GitHub ما يرد.", "No internet connection, or GitHub isn’t responding."],
  ["وصلنا حد طلبات GitHub مؤقتاً؛ بنعيد المحاولة لاحقاً.", "Hit GitHub’s request limit for now; we’ll try again later."],
  ["رد غير متوقع من GitHub ({0}).", "Unexpected response from GitHub ({0})."],
  ["رد GitHub غير صالح.", "Invalid response from GitHub."],
  ["تعذّر التحقق من التحديثات.", "Couldn’t check for updates."],
  ["رقم الإصدار غير صالح.", "Invalid version number."],

  // ── نسخة الجلسة والدمج ──
  ["المجلد مو مستودع git.", "The folder isn’t a git repository."],
  ["المستودع ما فيه أي commit بعد، فما نقدر ننشئ نسخة منه.", "The repository has no commits yet, so a copy can’t be made from it."],
  ["مجلد النسخة موجود من قبل؛ جرّب مرة ثانية.", "The copy folder already exists; try again."],
  ["الفرع {0} موجود من قبل؛ جرّب مرة ثانية.", "Branch {0} already exists; try again."],
  ["الجلسة ما لها نسخة.", "The session has no copy."],
  ["مسار النسخة غير صالح.", "The copy path isn’t valid."],
  ["المجلد الأصلي غير موجود: {0}", "The original folder doesn’t exist: {0}"],
  ["المجلد الأصلي ما عاد مستودع git.", "The original folder is no longer a git repository."],
  ["نسخة الجلسة ما عادت مستودع git.", "The session copy is no longer a git repository."],
  ["اكتب رسالة للـ commit.", "Enter a commit message."],
  ["رسالة الـ commit غير صالحة.", "The commit message isn’t valid."],
  ["نسخة الجلسة مفقودة (انحذفت من برا).", "The session copy is missing (it was deleted outside SeeWork)."],
  ["المجلد الأصلي كان على HEAD منفصل (بدون فرع) لما بدأت الجلسة، فما في فرع ندمج فيه. الفرع {0} باقي تقدر تدمجه بنفسك.", "The original folder was on a detached HEAD (no branch) when the session started, so there’s no branch to merge into. Branch {0} is still there for you to merge yourself."],
  ["المجلد الأصلي الحين على الفرع {0}، والجلسة بدأت من {1}. ارجع للفرع {2} بنفسك ثم جرّب مرة ثانية؛ ما نغيّر الفرع عنك.", "The original folder is now on branch {0}, but the session started from {1}. Switch back to {2} yourself and try again; SeeWork won’t switch branches for you."],
  ["المجلد الأصلي الحين على HEAD منفصل، والجلسة بدأت من {0}. ارجع للفرع {1} بنفسك ثم جرّب مرة ثانية؛ ما نغيّر الفرع عنك.", "The original folder is now on a detached HEAD, but the session started from {0}. Switch back to {1} yourself and try again; SeeWork won’t switch branches for you."],
  ["المجلد الأصلي فيه {0} ملف متتبَّع معدّل أو staged. احفظها (commit) أو انقلها بنفسك أولاً؛ الدمج ما يصير إلا وملفاتك المتتبَّعة نظيفة (الملفات الجديدة غير المتتبَّعة ما تمنع الدمج).\n{1}", "The original folder has {0} modified or staged tracked file. Commit or move it yourself first; merging only happens when your tracked files are clean (new untracked files don’t block it).\n{1}"],
  ["المجلد الأصلي فيه {0} ملفات متتبَّعة معدّلة أو staged. احفظها (commit) أو انقلها بنفسك أولاً؛ الدمج ما يصير إلا وملفاتك المتتبَّعة نظيفة (الملفات الجديدة غير المتتبَّعة ما تمنع الدمج).\n{1}", "The original folder has {0} modified or staged tracked files. Commit or move them yourself first; merging only happens when your tracked files are clean (new untracked files don’t block it).\n{1}"],
  ["تعذّر فحص تغييرات النسخة.", "Couldn’t check the copy’s changes."],
  ["باقي تعارض ما انحل في نسخة الجلسة: {0}", "Conflicts still to resolve in the session copy: {0}"],
  ["الجلسة بدأت بدون فرع، فما فيه فرع نحدّث النسخة منه.", "The session started without a branch, so there is no branch to update the copy from."],
  ["فيه دمج ما اكتمل في نسخة الجلسة. احفظه أو ألغه أولاً.", "A merge in the session copy isn’t finished. Save or cancel it first."],
  ["الفرع {0} ما عاد موجود في المشروع الأصلي.", "Branch {0} no longer exists in the original project."],
  ["ما قدر git يحدّث النسخة، وما تغيّر فيها شي: {0}", "git couldn’t update the copy, and nothing in it changed: {0}"],
  ["ما قدر git يحدّث النسخة: {0}", "git couldn’t update the copy: {0}"],
  ["ما فيه تحديث معلّق في نسخة الجلسة.", "There is no pending update in the session copy."],
  ["ما انلغى التحديث؛ راجع نسخة الجلسة بـ git status.", "The update wasn’t cancelled; check the session copy with git status."],
  ["هذي النسخة يشتغل عليها جلسة ثانية (بعد /clear). احذف الجلسات الثانية أولاً، وبعدها حدّث النسخة.", "Another session works in this copy (after /clear). Delete it first, then update the copy."],
  ["هذي النسخة يشتغل عليها {0} جلسات ثانية (بعد /clear). احذف الجلسات الثانية أولاً، وبعدها حدّث النسخة.", "{0} other sessions work in this copy (after /clear). Delete them first, then update the copy."],
  ["نسخة الجلسة فيها آخر {0}، وما فيه شي جديد.", "The session copy already has the latest {0}."],
  ["تحدّثت نسخة الجلسة من {0}، وفيه تعارض في ملف واحد. مشروعك ما تغيّر.", "The session copy was updated from {0}, with a conflict in 1 file. Your project didn’t change."],
  ["تحدّثت نسخة الجلسة من {0}، وفيه تعارض في {1} ملفات. مشروعك ما تغيّر.", "The session copy was updated from {0}, with conflicts in {1} files. Your project didn’t change."],
  ["تحدّثت نسخة الجلسة من {0} بدون تعارض. مشروعك ما تغيّر.", "The session copy was updated from {0} without conflicts. Your project didn’t change."],
  ["الوكيل يحل التعارض داخل نسخة الجلسة. راجع النتيجة لما يخلص.", "The agent is resolving the conflicts in the session copy. Review the result when it finishes."],
  ["انلغى تحديث النسخة من {0}، فالتعارض بيرجع مع الدمج.", "The update from {0} was cancelled, so the conflict will come back when you merge."],
  ["انحل التعارض في نسخة الجلسة. راجع الملفات اللي كان فيها قبل ما تدمج.", "The conflicts in the session copy are resolved. Review the files that had them before you merge."],
  ["ما بقى تعارض في نسخة الجلسة.", "No conflicts are left in the session copy."],
  ["انلغى تحديث النسخة، ورجعت مثل ما كانت قبله.", "The update was cancelled, and the copy is back to how it was before it."],
  ["ما فيه تغييرات للدمج: النسخة مطابقة للفرع الأصلي.", "Nothing to merge: the copy matches the original branch."],
  ["رفض git الدمج لأنه بيكتب فوق {0} ملف غير متتبَّع، لكن المجلد الأصلي ما رجع بالضبط زي ما كان؛ راجعه بـ git status.\n{1}", "git refused the merge because it would overwrite {0} untracked file(s), but the original folder didn’t return exactly to how it was; check it with git status.\n{1}"],
  ["فيه تعارض في {0} ملف: {1}", "There’s a conflict in {0} file: {1}"],
  ["فيه تعارض في {0} ملفات: {1}", "There are conflicts in {0} files: {1}"],
  ["رفض git الدمج: {0}", "git refused the merge: {0}"],
  ["{0}. ألغيت الدمج والمجلد الأصلي رجع زي ما كان. تغييراتك محفوظة في الفرع {1} (والنسخة باقية)؛ حلّ التعارض بنفسك أو كمّل الجلسة.", "{0}. I aborted the merge and the original folder is back to how it was. Your changes are saved on branch {1} (and the copy is kept); resolve the conflict yourself or continue the session."],
  ["{0}. حاولت ألغي الدمج لكن المجلد الأصلي ما رجع بالضبط زي ما كان؛ راجعه بـ git status.", "{0}. I tried to abort the merge but the original folder didn’t return exactly to how it was; check it with git status."],
  ["حُفظت التغييرات ودُمجت في الفرع {0} ({1} commit).", "Changes were committed and merged into {0} ({1} commit(s))."],
  ["ما تم الدمج: الدمج بيكتب فوق ملف غير متتبَّع عندك في المجلد الأصلي، والمجلد الأصلي ما تغيّر. انقل هذا الملف أو غيّر اسمها أو احذفها بنفسك ثم جرّب مرة ثانية (تغييراتك محفوظة في الفرع {0} والنسخة باقية).\n{1}", "Not merged: the merge would overwrite an untracked file of yours in the original folder, and the original folder wasn’t changed. Move, rename or delete that file yourself, then try again (your changes are saved on branch {0} and the copy is kept).\n{1}"],
  ["ما تم الدمج: الدمج بيكتب فوق ملفات غير متتبَّعة عندك في المجلد الأصلي، والمجلد الأصلي ما تغيّر. انقل هذي الملفات أو غيّر اسمها أو احذفها بنفسك ثم جرّب مرة ثانية (تغييراتك محفوظة في الفرع {0} والنسخة باقية).\n{1}", "Not merged: the merge would overwrite untracked files of yours in the original folder, and the original folder wasn’t changed. Move, rename or delete those files yourself, then try again (your changes are saved on branch {0} and the copy is kept).\n{1}"],
  ["توقف الدمج قبل الحفظ للمراجعة: فيه سر محتمل بيدخل الـ commit. ما تغيّر شي في النسخة ولا في المجلد الأصلي.", "The merge stopped before committing for review: a possible secret would enter the commit. Nothing changed in the copy or the original folder."],
  ["ما رفعت شي: فيه كود جديد ممكن يكون ثغرة. راجعه تحت.", "Nothing was pushed: new code may be a vulnerability. Review it below."],
  ["توقف الدمج قبل الحفظ للمراجعة: فيه كود جديد ممكن يكون ثغرة. ما تغيّر شي في النسخة ولا في المجلد الأصلي.", "The merge stopped before saving, for review: new code may be a vulnerability. Nothing changed in the copy or the original folder."],
  ["ما رفعت شي: فيه حزمة جديدة فيها ثغرة معروفة. راجعها تحت.", "Nothing was pushed: a new package has a known vulnerability. Review it below."],
  ["توقف الدمج قبل الحفظ للمراجعة: فيه حزمة جديدة فيها ثغرة معروفة. ما تغيّر شي في النسخة ولا في المجلد الأصلي.", "The merge stopped before saving, for review: a new package has a known vulnerability. Nothing changed in the copy or the original folder."],
  ["ما قدر SeeWork يفحص ثغرات كل الحزم الجديدة (ما فيه اتصال بسجل npm، أو حزم من سجل خاص).", "SeeWork couldn’t check every new package for vulnerabilities (no connection to the npm registry, or packages from a private registry)."],
  ["ما رفعت شي: فيه سر محتمل بينرفع مع الطلب. راجعه تحت.", "Nothing was pushed: a possible secret would go up with the pull request. Review it below."],
  ["توقف الدمج قبل الحفظ للمراجعة: فيه ملفات مشبوهة بتدخل الـ commit. ما تغيّر شي في النسخة ولا في المجلد الأصلي.", "The merge stopped before committing for review: some suspicious files would go into the commit. Nothing changed in the copy or the original folder."],
  ["تغيّرت ملفات النسخة من آخر مراجعة، فما دمجت. راجع القائمة الجديدة.", "The copy’s files changed since the last review, so nothing was merged. Check the new list."],
  ["استبعدت الملفات المشبوهة الجديدة، لكن باقي شي يحتاج مراجعة قبل الدمج.", "The new suspicious files were excluded, but something still needs review before merging."],
  ["المسارات المشبوهة كثيرة على الاستبعاد التلقائي؛ استبعدها بنفسك (احذفها من النسخة أو أضفها لـ .gitignore) أو ادمج كما هي.", "There are too many suspicious paths to exclude automatically; exclude them yourself (delete them from the copy or add them to .gitignore) or merge as is."],
  ["ما انحذف الفرع {0}: {1}", "Branch {0} wasn’t deleted: {1}"],
  ["تعذّر حذف مجلد النسخة ({0}): ملف مفتوح في برنامج ثاني؟ أغلقه وجرّب مرة ثانية.", "Couldn’t delete the copy folder ({0}): is a file open in another program? Close it and try again."],
  ["تعذّر إلغاء تسجيل النسخة: {0}", "Couldn’t unregister the copy: {0}"],
  ["هذي النسخة يشتغل عليها جلسة ثانية (بعد /clear). احذف الجلسات الثانية أولاً، وبعدها ادمج.", "Another session is working on this copy (after /clear). Delete the other sessions first, then merge."],
  ["هذي النسخة يشتغل عليها {0} جلسات ثانية (بعد /clear). احذف الجلسات الثانية أولاً، وبعدها ادمج.", "{0} other sessions are working on this copy (after /clear). Delete the other sessions first, then merge."],
  ["{0} لكن تعذّر حذف نسخة الجلسة: {1}. تقدر تحذف المجلد {2} بنفسك.", "{0} But the session copy couldn’t be deleted: {1}. You can delete the folder {2} yourself."],
  ["{0} تقدر تكمّل في نفس المحادثة.", "{0} You can continue in the same chat."],
  ["انفتحت نسخة جديدة لهذي الجلسة من آخر {0}، فتقدر تكمّل.", "A new copy opened for this session from the latest {0}, so you can continue."],
  ["ما قدرت أفتح نسخة جديدة للجلسة: المجلد {0} موجود. احذفه وجرّب مرة ثانية.", "Couldn’t open a new copy for the session: the folder {0} exists. Delete it and try again."],
  ["جاري فتح نسخة للجلسة؛ انتظر تخلص.", "Opening a copy for the session; wait for it to finish."],
  ["تعذّر تحديث نسخة الجلسة بعد الدمج.", "Couldn’t update the session copy after the merge."],
  ["{0} انحذفت نسخة الجلسة وفرعها.", "{0} The session copy and its branch were deleted."],
  ["نُسخ ملف من المجلد الأصلي لنسخة الجلسة (ما تجي مع الـ commit): {0}.", "Copied a file from the original folder into the session copy (not included in the commit): {0}."],
  ["نُسخ {0} ملفات من المجلد الأصلي لنسخة الجلسة (ما تجي مع الـ commit): {1}.", "Copied {0} files from the original folder into the session copy (not included in the commit): {1}."],
  ["ما نُسخ: {0}.", "Not copied: {0}."],
  ["مسار غير مسموح", "path not allowed"],
  ["الملف غير موجود", "file not found"],
  ["رابط رمزي يطلع برا المستودع", "symlink points outside the repository"],
  ["مو ملف عادي", "not a regular file"],
  ["الملف كبير", "file too large"],
  ["تجاوز الحد ({0} ملف)", "over the limit ({0} files)"],
  ["الوجهة خارج النسخة", "destination outside the copy"],
  ["موجود في النسخة", "already in the copy"],
  ["تعذّر النسخ", "copy failed"],
  ["لوحة التغييرات متوفرة لجلسات النسخة المستقلة (worktree) فقط.", "The changes panel is only available for isolated copy (worktree) sessions."],
  ["الجلسة ما لها نسخة مستقلة.", "The session has no isolated copy."],
  ["فيه عملية على النسخة شغّالة؛ انتظر تخلص.", "An operation on the copy is running; wait for it to finish."],
  ["جاري حفظ ودمج النسخة؛ ما تقدر ترسل رسالة حتى يخلص.", "Committing and merging the copy; you can’t send a message until it finishes."],
  ["جاري نقل المحادثة؛ ما تقدر ترسل رسالة حتى يخلص.", "Moving the chat; you can’t send a message until it finishes."],
  ["جاري نقل المحادثة؛ انتظر يخلص.", "The chat is being moved; wait for it to finish."],
  ["المحادثة تشتغل الحين. انتظرها تخلص أو أوقفها، وبعدها انقلها.", "The chat is working. Wait for it to finish or stop it, then move it."],
  ["فيه خطة تنتظر ردك في المحادثة. رد عليها أول، وبعدها انقلها.", "A plan in this chat is waiting for your answer. Answer it first, then move the chat."],
  ["المحادثة تابعة لمهمة في مشروعها، فما تنتقل لمشروع ثاني.", "This chat belongs to a task in its project, so it can’t move to another one."],
  ["اختر المشروع أول.", "Choose the project first."],
  ["المشروع ما عاد موجود في مشاريعك.", "That project is no longer in your projects."],
  ["المحادثة في هذا المشروع أصلاً.", "The chat is already in this project."],
  ["في المحادثة تعديلات ما انضمت لمشروعها ({0}). ادمجها أو تراجع عنها أول، وبعدها انقلها.", "This chat has changes that aren’t in its project yet ({0}). Merge or undo them first, then move it."],
  ["انتقلت المحادثة إلى مشروع {0}. سياقها ينتقل للوكيل مع أول رسالة.", "Moved the chat to the project {0}. Its context goes to the agent with your next message."],
  ["انتقلت المحادثة إلى مشروع {0}. نقل السياق مطفّي في الإعدادات، فالوكيل يبدأ بدون الكلام السابق.", "Moved the chat to the project {0}. Passing context is off in settings, so the agent starts without the earlier conversation."],
  ["انتقلت المحادثة إلى مشروع {0}.", "Moved the chat to the project {0}."],
  ["ملفات المحادثة السابقة باقية في: {0}", "The chat’s earlier files are still in: {0}"],
  ["رجع وضع الموافقات إلى «يدوي»، لأن الوصول الكامل كان لمجلد المحادثة السابق.", "Approvals are back to “Manual”, because full access was for the chat’s previous folder."],
  ["جاري حذف الجلسة؛ ما تقدر ترسل رسالة.", "Deleting the session; you can’t send a message."],
  ["جاري حفظ ودمج النسخة؛ ما يمدي تبدأ جلسة جديدة عليها (/clear) لين يخلص.", "Committing and merging the copy; you can’t start a new session on it (/clear) until it finishes."],
  ["الجلسة تنحذف؛ ما يمدي تبدأ جلسة جديدة عليها (/clear).", "The session is being deleted; you can’t start a new session on it (/clear)."],
  ["نسخة الجلسة ما عادت شغّالة.", "The session copy no longer works."],

  // ── التراجع عن أمر أو رسالة ──
  ["جاري التراجع عن تغييرات أمر في هذا المجلد.", "Already undoing a command’s changes in this folder."],
  ["المجلد ما عاد مستودع git", "The folder is no longer a git repository"],
  ["ما لقيت لقطة هذا الأمر، فما أقدر أتراجع عنه.", "No snapshot of this command was found, so it can’t be undone."],
  ["تم التراجع عن هذا الأمر من قبل.", "This command was already undone."],
  ["مجلد الجلسة ما عاد مستودع git.", "The session folder is no longer a git repository."],
  ["تعذّر التحقق من حالة الملفات قبل التراجع: {0}", "Couldn’t check the files before undoing: {0}"],
  ["رجّعت 1 ملف لحالة ما قبل الأمر.", "Restored 1 file to how it was before the command."],
  ["رجّعت {0} ملفات لحالة ما قبل الأمر.", "Restored {0} files to how they were before the command."],
  ["تعذّر التراجع: {0}", "Undo failed: {0}"],
  ["ما لقيت نقطة الرجوع لهذي الرسالة.", "No restore point was found for this message."],
  ["أوقف الدور الحالي أول، وبعدها رجّع الملفات.", "Stop the current turn first, then restore the files."],
  ["تعذّر حساب الملفات اللي تغيّرت من بعد الرسالة: {0}", "Couldn’t work out which files changed since the message: {0}"],
  ["رجّعت 1 ملف لحالتها قبل الرسالة. المحادثة ما ترجع: الوكيل يتذكر اللي صار، فقل له لو تبيه يتجاهله.", "Restored 1 file to how it was before the message. The conversation isn’t rewound: the agent remembers what happened, so tell it if you want it ignored."],
  ["رجّعت {0} ملفات لحالتها قبل الرسالة. المحادثة ما ترجع: الوكيل يتذكر اللي صار، فقل له لو تبيه يتجاهله.", "Restored {0} files to how they were before the message. The conversation isn’t rewound: the agent remembers what happened, so tell it if you want it ignored."],
  ["الملفات أصلاً على حالتها قبل الرسالة؛ ما تغيّر شي.", "The files are already as they were before the message; nothing changed."],

  // ── حالة الجلسة ──
  ["نسخة هذه الجلسة (worktree) انحذفت من برا SeeWork، فالجلسة ما تقدر تشتغل. تقدر تحذفها من القائمة.", "This session’s copy (worktree) was deleted outside SeeWork, so the session can’t run. You can delete it from the list."],
  ["انتهت هذه الجلسة (حُفظت ودُمجت). افتح جلسة جديدة للمتابعة.", "This session has ended (committed and merged). Start a new session to continue."],
  ["اندمجت تغييرات هذي الجلسة وانحذفت نسختها. أرسل رسالة وتنفتح لها نسخة جديدة.", "This session’s changes were merged and its copy was deleted. Send a message and a new copy opens for it."],
  ["انتهت نسخة هذه الجلسة (worktree)، فالجلسة ما تقدر تشتغل. افتح جلسة جديدة للمتابعة، أو احذفها من القائمة.", "This session’s copy (worktree) has ended, so the session can’t run. Start a new session to continue, or delete it from the list."],
  ["تعذّر حذف هذه الجلسة وتوقّف وكيلها؛ أعد محاولة الحذف من القائمة.", "This session couldn’t be deleted and its agent stopped; try deleting it again from the list."],
  ["انقطع الدور بسبب إعادة تشغيل الخادم.", "The turn was interrupted because the server restarted."],
  ["ذاكرة المحادثة السابقة ما انحفظت عند المحرّك، فبدأت جلسة جديدة في نفس المجلد. السجل المعروض هنا باقي، لكن المحرّك ما يتذكّر ما قبل هذا السطر.", "The engine didn’t keep the previous conversation, so a new session started in the same folder. The history shown here stays, but the engine doesn’t remember anything before this line."],
  ["تغيّرت إعدادات الثقة بهذا المجلد. تنطبق من التشغيل الجاي لـ Claude، أو أعد تشغيله الآن (المحادثة تكمل بنفس الذاكرة).", "The trust settings for this folder changed. They apply from Claude’s next start, or restart it now (the conversation keeps its memory)."],
  ["تغيّرت إعدادات الثقة بهذا المجلد، وتنطبق من رسالتك الجاية.", "The trust settings for this folder changed and apply from your next message."],
  ["أُعيد تشغيل Claude. الرسالة الجاية تشتغل بإعدادات المشروع الجديدة وبنفس المحادثة.", "Claude was restarted. Your next message runs with the new project settings in the same conversation."],
  ["استُعيدت هذه الجلسة من سجلها بعد ما تلف ملف بياناتها الوصفية. المجلد والمحرّك والنسخة كما كانت، والتكلفة محسوبة من آخر دور مسجّل في السجل.", "This session was restored from its log after its metadata file was damaged. The folder, engine and copy are as they were, and the cost is taken from the last turn in the log."],
  ["انتهت الجلسة.", "The session has ended."],
  ["الجلسة غير موجودة", "Session not found"],
  ["المحرّك غير متاح.", "The engine isn’t available."],
  ["إصدار المحرّك غير مدعوم.", "The engine version isn’t supported."],
  ["ما اكتمل فحصه", "its check hasn’t finished"],
  ["المجلد غير موجود: {0}", "The folder doesn’t exist: {0}"],
  ["انضغط سياق المحادثة.", "The conversation context was compacted."],
  ["السياق وصل {0}%، فالوكيل يلخّص المحادثة الحين ويكمل من الملخّص.", "The context reached {0}%, so the agent is summarizing the chat now and will continue from the summary."],
  ["ما انضغط السياق: {0}", "The context wasn’t compacted: {0}"],
  ["انضغط سياق المحادثة: من {0} إلى {1} توكن.", "The conversation context was compacted: from {0} to {1} tokens."],
  ["انضغط سياق المحادثة، وكان {0} توكن.", "The conversation context was compacted. It was {0} tokens."],
  ["ملف خوادم MCP تالف، فما نقدر نقراه.", "The MCP servers file is damaged and can't be read."],
  ["رابط الخادم غير صالح.", "The server link isn't valid."],
  ["الرابط لازم يبدأ بـ https، إلا لو الخادم على جهازك.", "The link must start with https, unless the server is on your computer."],
  ["لا تكتب كلمة المرور في الرابط. حطها في رمز الدخول.", "Don't put a password in the link. Use the access token field."],
  ["اسم الخادم حروف إنجليزية صغيرة وأرقام وشرطات بس، مثل figma.", "Use only lowercase letters, numbers and hyphens in the server name, like figma."],
  ["فيه خادم بنفس الاسم. احذفه أول أو اختر اسم ثاني.", "A server with that name exists. Remove it first or choose another name."],
  ["وصلت الحد الأعلى لخوادم MCP.", "You reached the limit for MCP servers."],
  ["رمز الدخول ما يصير فيه مسافات.", "The access token can't contain spaces."],
  ["اكتب أمر التشغيل.", "Write the start command."],
  ["اكتب كل متغيّر في سطر، مثل API_KEY=القيمة.", "Write each variable on its own line, like API_KEY=value."],
  ["المفاتيح أطول من اللي يقبله مخزن كلمات المرور.", "The keys are longer than the system password store allows."],
  ["ما قدرنا نحفظ المفتاح في مخزن كلمات المرور.", "Couldn't save the key in the system password store."],
  ["ما قدرنا نحذف المفتاح من مخزن كلمات المرور.", "Couldn't delete the key from the system password store."],
  ["رأس الملف ناقص، فعدّله من محرّر نصوص.", "The file header is incomplete. Edit it in a text editor."],
  ["اختر مشروع أول.", "Choose a project first."],
  ["الملف برا مجلد المشروع، فما ينفتح من هنا.", "The file is outside the project folder, so it can't be opened here."],
  ["Codex ما يدعم هذا النوع هنا.", "Codex doesn't support this kind here."],
  ["الملف ما عاد موجود في القائمة.", "The file is no longer in the list."],
  ["الملف كبير، فعدّله من محرّر نصوص.", "The file is large. Edit it in a text editor."],
  ["هذا النوع ما ينحفظ من هنا.", "This kind can't be saved here."],
  ["الوصف طويل، خله أقل من 1024 حرف.", "The description is too long. Keep it under 1024 characters."],
  ["اكتب الوصف، لأن المحرّك يعرف منه متى يستخدمه.", "Write a description. The engine uses it to know when to use this."],
  ["اكتب التعليمات.", "Write the instructions."],
  ["اسم النموذج غير صالح.", "The model name isn't valid."],
  ["التعليمات طويلة جداً.", "The instructions are too long."],
  ["الملف تغيّر من برا بعد ما فتحته. اقفل النافذة وافتحه من جديد.", "The file changed after you opened it. Close this window and open it again."],
  ["الاسم حروف إنجليزية صغيرة وأرقام وشرطات بس، مثل code-reviewer.", "Use only lowercase letters, numbers and hyphens in the name, like code-reviewer."],
  ["فيه واحد بنفس الاسم. اختر اسم ثاني أو عدّل الموجود.", "That name is taken. Choose another name or edit the existing one."],
  ["المجلد مو مستودع git، فما له إعداد نسخ ملفات.", "The folder isn’t a git repository, so it has no file-copy settings."],
  ["نوع العزل غير معروف.", "Unknown isolation type."],
  ["وضع الموافقات غير معروف.", "Unknown approval mode."],
  ["وضع التخطيط غير معروف.", "Unknown plan mode."],
  ["قرار الثقة غير معروف.", "Unknown trust decision."],
  ["المحرّك لا يدعم قرار الثقة.", "The engine doesn’t support trust decisions."],
  ["قرارات خوادم MCP غير صالحة.", "Invalid MCP server decisions."],
  ["جلسة جديدة بدأت بـ /clear في نفس المجلد ونفس النسخة (الجلسة القديمة باقية في القائمة).", "A new session started with /clear in the same folder and copy (the old session stays in the list)."],
  ["جلسة جديدة بدأت بـ /clear في نفس المجلد", "A new session started with /clear in the same folder"],
  ["انتظر انتهاء العملية الحالية أو أوقفها قبل تبديل المحرّك.", "Wait for the current operation to finish, or stop it, before switching engines."],
  ["المحرّك لا يدعم وضع التخطيط.", "The engine doesn’t support plan mode."],
  ["المحرّك ما يدعم التخطيط الآمن.", "The engine doesn’t support safe planning."],
  ["تم تبديل المحرّك إلى {0}. سيستأنف المحرّك سياقه السابق مع بقاء سجل المحادثة.", "Switched the engine to {0}. It will resume its previous context, and the conversation history is kept."],
  ["تم تبديل المحرّك إلى {0}. سجل المحادثة محفوظ، وسيبدأ المحرّك بسياقه الخاص.", "Switched the engine to {0}. The conversation history is kept, and the engine starts with its own context."],
  ["تم تبديل المحرّك إلى {0}. سيستأنف سياقه السابق، وينتقل له اللي صار بعده مع أول رسالة.", "Switched the engine to {0}. It will resume its previous context and get what happened since with your first message."],
  ["تم تبديل المحرّك إلى {0}. ينتقل له سياق المحادثة مع أول رسالة.", "Switched the engine to {0}. The conversation context is passed to it with your first message."],
  ["إعداد غير معروف.", "Unknown setting."],
  ["قيمة الإعداد غير صالحة.", "Invalid setting value."],
  ["تعذّر تجهيز إعدادات المشروع، فـ Claude يشتغل بدونها: {0}", "Couldn’t prepare the project settings, so Claude runs without them: {0}"],
  ["انتظر لين يخلص الدور الحالي (أو أوقفه)، وبعدها أعد التشغيل.", "Wait for the current turn to finish (or stop it), then restart."],
  ["المحرّك ما يدعم إعادة التشغيل.", "The engine doesn’t support restarting."],
  ["جاري تبديل المحرّك.", "Switching engines."],
  ["جاري تبديل وضع التخطيط.", "Switching plan mode."],
  ["انتظر انتهاء دور التخطيط.", "Wait for the planning turn to finish."],
  ["جاري إعادة تشغيل Claude؛ ثواني وترسل.", "Restarting Claude; you can send in a few seconds."],
  ["تغيير النموذج غير مدعوم لهذا المحرّك بعد.", "Changing the model isn’t supported for this engine yet."],
  ["اسم النموذج غير صالح.", "Invalid model name."],
  ["المحرّك ما رد بمستويات الاستدلال.", "The engine didn’t return its reasoning levels."],
  ["المحرّك ما رد بقائمة النماذج.", "The engine didn’t return its model list."],
  ["تغيير مستوى الاستدلال غير مدعوم.", "Changing the reasoning level isn’t supported."],
  ["مستوى الاستدلال غير معروف.", "Unknown reasoning level."],
  ["انتظر انتهاء العملية الحالية قبل تغيير مستوى الاستدلال.", "Wait for the current operation to finish before changing the reasoning level."],
  ["مستوى الاستدلال غير متاح للنموذج الحالي.", "This reasoning level isn’t available for the current model."],
  ["انتظر انتهاء العملية الحالية قبل تغيير الخطة.", "Wait for the current operation to finish before changing the plan."],
  ["وضع التخطيط غير مدعوم.", "Plan mode isn’t supported."],
  ["نفّذ الخطة أو ألغها أولاً.", "Run or cancel the plan first."],
  ["الخطة تغيّرت أو انتهت.", "The plan changed or ended."],
  ["نص الخطة فارغ أو طويل جداً.", "The plan text is empty or too long."],
  ["المحرّك ما يدعم تنفيذ الخطة.", "The engine doesn’t support running the plan."],
  ["الخطة طويلة جداً. اطلب خطة أقصر.", "The plan is too long. Ask for a shorter plan."],
  ["المحرّك ما رد بقائمة الأوامر", "The engine didn’t return its command list"],
  ["المحرّك ما رد بحدود الخطة", "The engine didn’t return its plan limits"],
  ["أوقف المستخدم التنفيذ.", "The user stopped the run."],
  ["رفض المستخدم هذا الإجراء.", "The user rejected this action."],
  ["أُلغي الطلب.", "The request was cancelled."],
  ["تعذّر تجهيز التعديل: {0}", "Couldn’t prepare the edit: {0}"],
  ["انتهى الدور بخطأ.", "The turn ended with an error."],
  ["تغيّرت جلسة المحرّك.", "The engine session changed."],
  ["وضع التخطيط للقراءة فقط.", "Plan mode is read-only."],
  ["أرفق صورة أو ملفاً نصياً بحجم 64 كيلوبايت أو أقل للتخطيط.", "For planning, attach an image or a text file of 64 KB or less."],
  ["ملف التخطيط النصي يحتاج ترميز UTF-8.", "The text file for planning must be UTF-8."],

  // ── قائمة الانتظار ──
  ["الرسالة فاضية.", "The message is empty."],
  ["الرسالة أطول من الحد.", "The message is too long."],
  ["أقصى عدد {0} رسالة في الانتظار.", "At most {0} messages can be queued."],
  ["الرسالة ما عادت في الانتظار (يمكن انرسلت).", "The message is no longer queued (it may have been sent)."],
  ["ما انرسلت الرسالة اللي في الانتظار، ووقّفنا القائمة: {0}", "The queued message wasn’t sent, so the queue was paused: {0}"],

  // ── التثبيت والفحوص والمراجعة ──
  ["تثبيت الحزم شغّال الحين.", "Package installation is already running."],
  ["اكتمل التثبيت بنجاح.", "Installation finished successfully."],
  ["انثبتت الحزم في مشروعك الأصلي مرة وحدة، وارتبطت بها المحادثة.", "The packages were installed once in your original project, and this chat is linked to them."],
  ["انثبتت الحزم في مشروعك الأصلي، بس ما ارتبطت بها المحادثة. ثبّتها في النسخة.", "The packages were installed in your original project, but this chat couldn’t be linked to them. Install them in the copy."],
  ["ما نقدر نثبّت الحزم في المشروع الأصلي لهذي المحادثة: قائمة حزمه تختلف عن النسخة. ثبّتها في النسخة.", "The packages can’t be installed in the original project for this chat: its package list differs from the copy. Install them in the copy."],
  ["انبنت المكتبات من جديد.", "The packages were rebuilt."],
  ["خيار الحزم غير معروف.", "Unknown packages option."],
  ["ما نقدر نربط الحزم من المشروع الأصلي (تغيّر ملف lock أو ما عادت الحزم موجودة هناك). ثبّتها في النسخة.", "The packages can't be linked from the original project (the lock file changed, or they are no longer there). Install them in the copy."],
  ["ما ربطت الحزم: node_modules مو متجاهل في ‎.gitignore، فممكن يدخل في الـ commit. ثبّتها في النسخة بدلها.", "The packages were not linked: node_modules isn't ignored in .gitignore, so it could end up in a commit. Install them in the copy instead."],
  ["الوكيل قرأ ملفاً كبيراً كامل: {0} ({1}). محتواه ينرسل مع كل خطوة بعدها، فيرفع الاستهلاك.", "The agent read a whole large file: {0} ({1}). Its content is sent with every step from now on, which raises usage."],
  ["الوكيل قرأ نفس الملف الكبير مرة ثانية: {0} ({1}). لو تبي توفّر، قل له يقرأ الجزء اللي يحتاجه بس.", "The agent read the same large file again: {0} ({1}). To save usage, tell it to read only the part it needs."],
  ["المجلد غير موجود.", "The folder does not exist."],
  ["تعذّر فتح المجلد.", "Could not open the folder."],
  ["وقف الدمج: git يشوف {0} من ملفات المجلد الأصلي معدّلة.\n{1}", "The merge stopped. Files in the original folder that git sees as changed: {0}.\n{1}"],
  ["فكّيت ربط الحزم قبل هذا الأمر عشان ما يغيّر حزم مشروعك الأصلي. التثبيت الحين داخل النسخة بس.", "Unlinked the packages before this command so it can't change your original project's packages. Installing now affects only this copy."],
  ["المشكلة ما عادت موجودة.", "That problem is no longer there."],
  ["ما لقيت ملف lock في المشروع، فما نعرف أمر إعادة البناء.", "No lock file was found in the project, so the rebuild command is unknown."],
  ["نوقف بس البرامج اللي شغّلها SeeWork. أغلق البرنامج هذا بنفسك.", "SeeWork only stops programs it started. Close this one yourself."],
  ["أوقفت {0} ({1}) اللي كان ماسك الملف. قل للوكيل يعيد المحاولة.", "Stopped {0} ({1}), which was holding the file. Tell the agent to try again."],
  ["المشروع يطلب Node {0} (من {1})، والأوامر هنا تشتغل على {2}، فممكن تفشل بعض المكتبات. بدّل إصدار Node على جهازك.", "This project asks for Node {0} (from {1}), but commands here run on {2}, so some packages may fail. Switch the Node version on your computer."],
  ["المشروع يطلب Node {0} (من {1})، والأوامر هنا تشتغل على {2}، فممكن تفشل بعض المكتبات. الإصدار {3} موجود عندك في {4}، بس الثاني قبله في PATH.", "This project asks for Node {0} (from {1}), but commands here run on {2}, so some packages may fail. You do have {3} in {4}, but the other one comes first in PATH."],
  ["تجاوز التثبيت المهلة (10 دقائق) فأوقفته.", "Installation took over 10 minutes, so it was stopped."],
  ["أُوقف التثبيت.", "Installation was stopped."],
  ["فشل التثبيت (الكود {0}).", "Installation failed (code {0})."],
  ["تعذّر تشغيل التثبيت.", "Couldn’t run the installation."],
  ["وسائط غير آمنة", "unsafe arguments"],
  ["الفحوص شغّالة الحين.", "Checks are already running."],
  ["الفحوص للمشاريع، مو للمحادثات السريعة.", "Checks are for projects, not quick chats."],
  ["الجلسة تعمل الحين. انتظر نهاية الدور أو أوقفه، وبعدها شغّل الفحوص.", "The session is working. Wait for the turn to end or stop it, then run the checks."],
  ["تثبيت الحزم شغّال الحين؛ انتظره أو أوقفه.", "Package installation is running; wait for it or stop it."],
  ["ما انشغّل: أُوقفت الفحوص.", "Not run: the checks were stopped."],
  ["تجاوز المهلة (10 دقائق) فأوقفته.", "Took over 10 minutes, so it was stopped."],
  ["أُوقف.", "Stopped."],
  ["تعذّر التشغيل.", "Couldn’t run."],
  ["أمر الفحص فاضي.", "The check command is empty."],
  ["أمر الفحص أطول من {0} حرف.", "The check command is longer than {0} characters."],
  ["قائمة الفحوص غير صالحة.", "Invalid list of checks."],
  ["أقصى عدد {0} أوامر فحص.", "At most {0} check commands."],
  ["قيمة التشغيل التلقائي غير صالحة.", "Invalid auto-run value."],
  ["نطاق المراجعة غير معروف.", "Unknown review scope."],
  ["المراجعة تكون بمحرّك غير محرّك الجلسة.", "The review must use an engine other than the session’s."],
  ["فيه مراجعة شغّالة الحين.", "A review is already running."],
  ["الجلسة تعمل الحين. انتظر نهاية الدور، وبعدها راجع التغييرات.", "The session is working. Wait for the turn to end, then review the changes."],
  ["ما لقيت تغييرات في آخر دور تنراجع.", "No changes in the last turn to review."],
  ["ما فيه تغييرات في الجلسة تنراجع.", "No changes in the session to review."],
  ["المراجِع ما رجّع رد.", "The reviewer returned no reply."],
  ["انتهى دور المراجعة بخطأ.", "The review turn ended with an error."],
  ["توقف محرّك المراجعة قبل ما يرد.", "The review engine stopped before replying."],
  ["تجاوزت المراجعة المهلة (10 دقائق) فأوقفتها.", "The review took over 10 minutes, so it was stopped."],
  ["أُلغيت المراجعة.", "The review was cancelled."],
  ["انحلّت الموافقة قبل وصول قرارك.", "The request was already settled before your decision arrived."],
  // ── التفويض لمحرّك ثاني (وكيل فرعي) ──
  ["التفويض يكون لمحرّك غير محرّك الجلسة.", "Delegation must go to an engine other than the session’s."],
  ["فيه تفويض شغّال الحين. انتظر لين يخلص أو ألغه.", "A delegation is already running. Wait for it to finish or cancel it."],
  ["الجلسة تعمل الحين. انتظر نهاية الدور، وبعدها فوّض.", "The session is working. Wait for the turn to end, then delegate."],
  ["انتظر انتهاء العملية الحالية قبل التفويض.", "Wait for the current operation to finish before delegating."],
  ["جلسة ثانية «{0}» تشتغل الحين في نفس المجلد. انتظرها تخلص، وبعدها فوّض.", "Another session, “{0}”, is working in the same folder. Wait for it to finish, then delegate."],
  ["فيه تفويض شغّال في نفس المجلد من جلسة ثانية «{0}». انتظر لين يخلص.", "Another session, “{0}”, has a delegation running in the same folder. Wait for it to finish."],
  ["جلسة «{0}» فوّضت مهمة في نفس المجلد ووكيلها الفرعي شغّال. انتظر لين يخلص.", "The session “{0}” delegated a task in the same folder and its sub-agent is running. Wait for it to finish."],
  ["نص المهمة أطول من الحد.", "The task text is too long."],
  ["اكتب المهمة اللي تبي تفوّضها.", "Write the task you want to delegate."],
  ["نوع التفويض غير معروف.", "Unknown delegation mode."],
  ["نص المهمة غير صالح.", "The task text is not valid."],
  ["أُلغي التفويض.", "The delegation was cancelled."],
  ["تجاوز التفويض المهلة ({0} دقيقة) فأوقفته.", "The delegation took over {0} minutes, so it was stopped."],
  ["انتهى دور الوكيل الفرعي بخطأ.", "The sub-agent’s turn ended with an error."],
  ["توقف المحرّك الفرعي قبل ما يرد.", "The sub-agent’s engine stopped before replying."],
  ["فيه تفويض شغّال الحين. أرسل المرفقات بعد ما يخلص.", "A delegation is running. Send the attachments after it finishes."],
  ["الجلسة تعمل الحين. أوقفها أولاً.", "The session is working. Stop it first."],

  // ── المهام والذاكرة وطلب الدمج ──
  ["عنوان المهمة فاضي.", "The task title is empty."],
  ["ما فيه مهام تنضاف.", "There are no tasks to add."],
  ["أقصى عدد {0} مهمة في اللوحة؛ احذف المهام اللي خلصت.", "The board holds at most {0} tasks; delete the finished ones."],
  ["المهمة غير موجودة (يمكن انحذفت من نافذة ثانية).", "The task doesn’t exist (it may have been deleted in another window)."],
  ["أداة GitHub CLI (gh) مو مثبّتة. ثبّتها من cli.github.com وسجّل دخولك بـ gh auth login، ثم جرّب مرة ثانية.", "GitHub CLI (gh) isn’t installed. Install it from cli.github.com, sign in with gh auth login, then try again."],
  ["gh مو مسجّل دخول. شغّل gh auth login بنفسك في الطرفية، ثم جرّب مرة ثانية.", "gh isn’t signed in. Run gh auth login yourself in the terminal, then try again."],
  ["ما قدرت أعرف مستودع GitHub لهذا المشروع (يحتاج remote على GitHub): {0}", "Couldn’t find this project’s GitHub repository (it needs a remote on GitHub): {0}"],
  ["رد gh على معلومات المستودع غير مفهوم.", "gh returned repository information that couldn’t be read."],
  ["رد gh على الـ Issues غير مفهوم.", "gh returned issues that couldn’t be read."],
  ["ما قدرت أجيب الـ Issues من {0}: {1}", "Couldn’t load issues from {0}: {1}"],
  ["اختر Issue واحد على الأقل.", "Pick at least one issue."],
  ["هذي المحادثة ما لها مشروع.", "This chat has no project."],
  ["المهمة غير موجودة في لوحة هذا المشروع.", "The task isn’t on this project’s board."],
  ["انسجّل خروج هذا المحرّك أو انتهى دخوله. سجّل الدخول من جديد.", "This engine was signed out or its sign-in ended. Sign in again."],
  ["التسجيل غير صالح. سجّل مرة ثانية.", "The recording isn't valid. Record again."],
  ["التسجيل طويل. سجّل أقل من 3 دقايق.", "The recording is too long. Record less than 3 minutes."],
  ["تحويل الصوت لنص مو جاهز.", "Speech to text isn't ready."],
  ["فيه تسجيل ثاني يتحوّل الحين. انتظر لحظات.", "Another recording is being written now. Wait a moment."],
  ["ما قدرنا نحوّل الصوت لنص. سجّل مرة ثانية.", "Couldn't turn the speech into text. Record again."],
  ["ما كمل التنزيل. تأكد من النت والمساحة وأعد المحاولة.", "The download didn't finish. Check your internet and free space, then try again."],
  ["الملف اللي نزل ما يطابق الأصلي، فحذفناه وما شغّلناه.", "The downloaded file doesn't match the original, so we deleted it and didn't run it."],
  ["التطبيق غير معروف.", "Unknown app."],
  ["أدخل Client ID وClient secret أول.", "Enter the Client ID and Client secret first."],
  ["ما قدرنا نجهّز استقبال الدخول على الجهاز. أعد المحاولة.", "Couldn't get ready to receive the sign-in on this computer. Try again."],
  ["الخدمة ما قبلت ربط SeeWork مباشرة. أنشئ عميلاً في حسابك عندهم وأدخل رقمه.", "The service didn't accept SeeWork directly. Create a client in your account there and enter its ID."],
  ["ما قدرنا نوصل للخدمة. تأكد من النت.", "Couldn't reach the service. Check your internet connection."],
  ["انتهى وقت تسجيل الدخول. أعد المحاولة.", "The sign-in timed out. Try again."],
  ["ما وافقت على الربط في صفحة الخدمة.", "You didn't approve the connection on the service's page."],
  ["الخدمة رفضت تسجيل الدخول.", "The service rejected the sign-in."],
  ["ما قدرنا نحفظ الدخول في مخزن كلمات المرور.", "Couldn't save the sign-in in the password store."],
  ["ما قدرنا نحذف الدخول من مخزن كلمات المرور.", "Couldn't remove the sign-in from the password store."],
  ["لوحة المهام للمشاريع، مو للمحادثات السريعة.", "The task board is for projects, not quick chats."],
  ["الخطة ما عادت موجودة.", "The plan no longer exists."],
  ["ما لقيت خطوات في الخطة.", "No steps were found in the plan."],
  ["النص فاضي.", "The text is empty."],
  ["نوع مدخل الذاكرة غير معروف.", "Unknown memory entry type."],
  ["الملخصات يكتبها SeeWork بنفسه.", "Summaries are written by SeeWork itself."],
  ["المدخل غير موجود (يمكن انحذف من نافذة ثانية).", "The entry doesn’t exist (it may have been deleted in another window)."],
  ["طلب الدمج يحتاج جلسة بنسخة مستقلة (فرعها الخاص).", "A pull request needs a session with an isolated copy (its own branch)."],
  ["رد gh على معلومات المستودع غير مفهوم.", "gh’s reply about the repository couldn’t be read."],
  ["ما عرفت الفرع الأساسي للطلب.", "Couldn’t determine the pull request’s base branch."],
  ["اكتب عنواناً لطلب الدمج.", "Enter a title for the pull request."],
  ["العنوان أطول من {0} حرف.", "The title is longer than {0} characters."],
  ["الوصف طويل جداً أو غير صالح.", "The description is too long or invalid."],
  ["ما فيه تغييرات في نسخة الجلسة نفتح لها طلب دمج.", "There are no changes in the session copy to open a pull request for."],
  ["انتهى هذا التأكيد؛ افتح نافذة طلب الدمج مرة ثانية.", "This confirmation expired; open the pull request dialog again."],
  ["طلب الدمج مفتوح من قبل لهذا الفرع: {0}", "A pull request is already open for this branch: {0}"],
  ["فُتح طلب الدمج (PR): {0}", "Pull request opened: {0}"],

  // ── أنماط نسخ الملفات للنسخة ──
  ["مجلد بيانات SeeWork داخل المشروع نفسه؛ ما نحفظ إعداد المشروع داخل المستودع. غيّر SEEWORK_DATA_DIR لمكان برا المشروع.", "SeeWork’s data folder is inside the project itself, so project settings aren’t saved in the repository. Point SEEWORK_DATA_DIR somewhere outside the project."],
  ["النمط لازم يكون نص.", "The pattern must be text."],
  ["النمط فاضي.", "The pattern is empty."],
  ["النمط أطول من {0} حرف.", "The pattern is longer than {0} characters."],
  ["النمط فيه رموز تحكم.", "The pattern contains control characters."],
  ["«{0}»: المسار المطلق ممنوع؛ اكتب المسار نسبةً لجذر المشروع.", "“{0}”: absolute paths aren’t allowed; write the path relative to the project root."],
  ["النفي (!) غير مدعوم.", "Negation (!) isn’t supported."],
  ["«{0}»: .. ممنوع؛ الأنماط تطابق ملفات داخل المشروع فقط.", "“{0}”: .. isn’t allowed; patterns only match files inside the project."],
  ["«{0}»: مسار غير صالح.", "“{0}”: invalid path."],
  ["«{0}»: ما ننسخ مجلد .git أبداً.", "“{0}”: the .git folder is never copied."],
  ["«{0}»: النمط لازم يكون ملفاً مو مجلداً.", "“{0}”: the pattern must be a file, not a folder."],
  ["قائمة الأنماط غير صالحة.", "Invalid list of patterns."],
  ["الحد الأقصى {0} نمط.", "At most {0} patterns."],
  ["«{0}»: اكتب اسماً بدون / (النمط يطابق اسم مجلد أو ملف في أي مكان).", "“{0}”: enter a name without / (the pattern matches a folder or file name anywhere)."],
  ["النفي (!) غير مدعوم في أنماط المجلدات.", "Negation (!) isn’t supported in folder patterns."],
  ["«{0}»: نمط غير صالح.", "“{0}”: invalid pattern."],
  ["إعداد فحص الدمج غير صالح.", "The merge check settings aren’t valid."],
  ["حد الملفات الجديدة لازم يكون رقماً صحيحاً من {0} إلى {1}.", "The new-files limit must be a whole number from {0} to {1}."],
  ["حد حجم الملف لازم يكون رقماً صحيحاً من {0} إلى {1}.", "The file-size limit must be a whole number from {0} to {1}."],
  ["حد الحجم الكلي لازم يكون رقماً صحيحاً من {0} إلى {1}.", "The total-size limit must be a whole number from {0} to {1}."],

  // ── المحرّكات ──
  ["SeeWork يتصل بـ Claude بمفتاح API. أدخل المفتاح من الإعدادات.", "SeeWork connects to Claude with an API key. Enter the key in Settings."],
  ["ما فيه مفتاح API محفوظ لـ Claude. افتح الإعدادات وأدخل المفتاح، أو اختر طريقة اتصال ثانية.", "No API key is saved for Claude. Open Settings and enter the key, or choose another connection method."],
  ["المفتاح صالح.", "The key is valid."],
  ["طريقة الاتصال غير معروفة.", "Unknown connection method."],
  ["ما فيه مفتاح محفوظ.", "No key is saved."],
  ["تعذّر تقييد أدوات Claude لوضع التخطيط.", "Couldn’t restrict Claude’s tools for plan mode."],
  ["أوقفنا الجلسة: SeeWork مضبوط على «مفتاح API» لكن Claude اشتغل بمصدر مصادقة ثاني. تأكد من المفتاح في الإعدادات وجرّب مرة ثانية.", "The session was stopped: SeeWork is set to “API key” but Claude started with another authentication source. Check the key in Settings and try again."],
  ["غيّر مستوى الاستدلال من قائمة النموذج.", "Change the reasoning level from the model menu."],
  ["تعذّر تطبيق مستوى الاستدلال في Claude.", "Couldn’t apply the reasoning level in Claude."],
  ["انتهت مهلة فحص تسجيل الدخول (10 ثواني).", "The sign-in check timed out (10 seconds)."],
  ["تعذّر تشغيل أمر فحص تسجيل الدخول.", "Couldn’t run the sign-in check command."],
  ["أمر الحالة رجع كوداً غير متوقع ({0}).", "The status command returned an unexpected code ({0})."],
  ["التوثيق الرسمي لا يحدد معنى الكود {0}؛ سجّل الدخول بالأمر أدناه إن لم تكن مسجّلاً.", "The official docs don’t define code {0}; sign in with the command below if you aren’t signed in."],
  ["تعذّر تفعيل التخطيط الآمن في Codex. أُوقف الدور.", "Couldn’t turn on safe planning in Codex. The turn was stopped."],
  ["توقفت عملية Codex بشكل غير متوقع ({0}). الطلبات المعلّقة انلغت؛ أرسل رسالة جديدة لتشغيلها من جديد ومتابعة نفس المحادثة.", "The Codex process stopped unexpectedly ({0}). Pending requests were cancelled; send a new message to restart it and continue the same conversation."],
  ["Codex مو جاهز.", "Codex isn’t ready."],
  ["انتهت مهلة تشغيل {0} (10 ثواني).", "{0} timed out (10 seconds)."],
  ["{0} --version رجع الكود {1}.", "{0} --version returned code {1}."],
  ["تعذّر تشغيل {0}: {1}", "Couldn’t run {0}: {1}"],
  ["تعذّر تشغيل OpenCode: {0}", "Couldn’t start OpenCode: {0}"],
  ["انتهت مهلة فحص إصدار OpenCode ({0} ثواني)، فأوقفنا الأمر. جرّب opencode --version في الطرفية، وأعد الفحص من الإعدادات.", "Checking the OpenCode version timed out ({0} seconds), so the command was stopped. Try opencode --version in a terminal, then recheck from Settings."],
  ["إصدار OpenCode المثبّت ({0}) غير مدعوم. إصدار سياسة الموافقات المعتمد هو {1}.", "The installed OpenCode version ({0}) isn’t supported. The approved approval-policy version is {1}."],
  ["يلزم ملف OpenCode التنفيذي المباشر.", "The OpenCode executable itself is required."],
  ["تعذّر بدء التلخيص: Codex مو جاهز.", "Couldn’t start compacting: Codex isn’t ready."],
  ["ما يمدي التلخيص والدور شغّال؛ انتظره يخلص.", "You can’t compact while a turn is running; wait for it to finish."],
  ["تعذّر التلخيص في Codex: {0}", "Compacting failed in Codex: {0}"],
  ["تعذّر تشغيل Codex: {0}", "Couldn’t start Codex: {0}"],
  ["توقفت عملية Codex", "The Codex process stopped"],
  ["تعذّر بدء الدور في Codex: {0}", "Couldn’t start the turn in Codex: {0}"],
  ["انتهى الدور بخطأ من Codex: {0}", "The turn ended with a Codex error: {0}"],
  ["SeeWork أوقف طلب الوكيل الفرعي لأن حدود صلاحياته غير متحققة.", "SeeWork stopped the subagent request because its permission limits couldn’t be verified."],
  ["انقطع البث وتعذّر التحقق من نتيجة الدور.", "The stream was cut and the turn’s result couldn’t be verified."],
  ["إدخال لطرفية شغّالة", "Input to a running terminal"],
  ["تشغيل الأمر", "Run the command"],
  ["تعديل الملفات", "Edit files"],

  // ── المجلدات والطرفية والأسئلة ──
  ["تعذّر فتح المجلد: {0}", "Couldn’t open the folder: {0}"],
  ["المجلد الابتدائي لازم يكون نصاً.", "The initial folder must be text."],
  ["المجلد الابتدائي غير صالح.", "The initial folder isn’t valid."],
  ["نافذة اختيار المجلد الأصلية متوفرة في ويندوز فقط.", "The native folder picker is only available on Windows."],
  ["نافذة اختيار المجلد مفتوحة بالفعل.", "The folder picker is already open."],
  ["انتهت مهلة نافذة اختيار المجلد.", "The folder picker timed out."],
  ["تعذّر تشغيل PowerShell: {0}", "Couldn’t run PowerShell: {0}"],
  ["المسار المرجَّع غير صالح.", "The returned path isn’t valid."],
  ["المتصفح المدمج يفتح العناوين المحلية بس، مثل http://localhost:3000.", "The built-in browser opens local addresses only, like http://localhost:3000."],
  ["المتصفح قاعد يفتح، انتظر لحظة.", "The browser is opening. Wait a moment."],
  ["وصلت للحد الأقصى: {0} متصفحات مفتوحة. اقفل واحد في محادثة ثانية.", "You've reached the limit of {0} open browsers. Close one in another chat."],
  ["ما لقينا Chrome أو Edge على هذا الجهاز.", "Chrome or Edge wasn't found on this computer."],
  ["المتصفح مقفول.", "The browser is closed."],
  ["الوكيل يستخدم الصفحة الحين. انتظره يخلص ثم قارن.", "The agent is using the page. Wait for it to finish, then compare."],
  ["الصفحة تعرض رسالة. رد عليها أول ثم قارن.", "The page is showing a message. Answer it first, then compare."],
  ["الصفحة ما فتحت، فما نقدر نصوّرها.", "The page didn't open, so it can't be captured."],
  ["أمر متصفح غير صالح.", "Invalid browser command."],
  ["اكتب عنوان الصفحة.", "Enter the page address."],
  ["وصلت للحد الأقصى: {0} طرفيات لكل جلسة. اقفل وحدة قبل ما تفتح ثانية.", "You’ve reached the limit of {0} terminals per session. Close one before opening another."],
  ["الطرفية غير موجودة أو انتهت.", "The terminal doesn’t exist or has ended."],
  ["الجواب غير صالح.", "Invalid answer."],
  ["الجواب فيه سؤال ما انسأل.", "The answer includes a question that wasn’t asked."],
  ["جاوب على كل الأسئلة أولاً.", "Answer all the questions first."],
  ["الجواب أطول من المسموح.", "The answer is too long."],
  ["المسار خارج مجلد المشروع", "The path is outside the project folder"],
  ["النص المراد استبداله غير موجود في الملف", "The text to replace isn’t in the file"],
  ["النص المراد استبداله يتكرر أكثر من مرة", "The text to replace appears more than once"],
  ["طلب تعديل بدون ملفات", "An edit request with no files"],
  ["معرّف جلسة غير صالح", "Invalid session ID"],
  ["معرّف الجلسة غير صالح.", "Invalid session ID."],
  ["الطرفية تنفتح في مجلد الجلسة فقط؛ ما يُقبل مسار من الواجهة.", "The terminal only opens in the session folder; paths from the UI aren’t accepted."],
  ["حجم الطرفية غير صالح.", "Invalid terminal size."],
  ["معرّف الطرفية غير صالح.", "Invalid terminal ID."],
  ["مدخلات الطرفية غير صالحة.", "Invalid terminal input."],
  ["المدخلات أكبر من الحد المسموح للرسالة الواحدة.", "The input is larger than one message allows."],
  ["أمر طرفية غير معروف.", "Unknown terminal command."],
  ["طلب الإعداد فيه حقول غير مقبولة؛ الواجهة ما ترسل أمراً ولا مساراً.", "The setup request has fields that aren’t accepted; the UI doesn’t send a command or a path."],
  ["محرّك غير معروف.", "Unknown engine."],
  ["إجراء إعداد غير معروف.", "Unknown setup action."],
  ["الوكلاء المضافين من الإعدادات ما لهم تثبيت ولا تسجيل دخول من SeeWork.", "Agents added from Settings have no install or sign-in from SeeWork."],
  ["ما فيه أمر تثبيت لهذا المحرّك.", "This engine has no install command."],
  ["ما فيه أمر تسجيل دخول لهذا المحرّك.", "This engine has no sign-in command."],
  ["ما فيه أمر تحديث لهذا المحرّك.", "This engine has no update command."],
  ["فيه أمر إعداد شغّال لهذا المحرّك؛ انتظره يخلص.", "A setup command is already running for this engine; wait for it to finish."],
  ["هذا الأمر يحتاج طرفية {0} نفسها.", "This command needs the {0} terminal itself."],
  ["{0} مو جاهز الحين؛ هذي آخر قيم معروفة.", "{0} isn’t ready right now; these are the last known values."],
  ["{0} مو جاهز. جهّزه من إعدادات المحرّكات عشان تطلع حدوده.", "{0} isn’t ready. Set it up in the engine settings to see its limits."],
  ["كل {0} دقيقة", "Every {0} minutes"],
  ["كل 1 ساعة", "Every hour"],
  ["كل {0} ساعات", "Every {0} hours"],
  ["كل {0} ساعة", "Every {0} hours"],
  ["كل 1 يوم", "Every day"],
  ["كل {0} أيام", "Every {0} days"],
  ["كل {0} أيام ({1})", "Every {0} days ({1})"],
  ["نافذة الاستخدام", "Usage window"],
  ["OpenCode Go ({0})", "OpenCode Go ({0})"],
  ["تعذّر قراءة حالة Tailscale.", "Couldn’t read the Tailscale status."],
  ["Tailscale مو متصل. شغّله وسجّل دخولك.", "Tailscale isn’t connected. Start it and sign in."],
  ["ما لقينا اسم هذا الجهاز أو عنوانه في Tailscale.", "Couldn’t find this computer’s name or address in Tailscale."],
  ["اسم الجهاز في Tailscale غير متوقع.", "This computer’s name in Tailscale isn’t what we expected."],
  ["شهادات HTTPS مطفية في Tailscale. فعّل MagicDNS وHTTPS Certificates من لوحة Tailscale (DNS).", "HTTPS certificates are off in Tailscale. Turn on MagicDNS and HTTPS Certificates in the Tailscale admin console (DNS)."],
  ["Tailscale غير مثبّت على هذا الجهاز.", "Tailscale isn’t installed on this computer."],
  ["الشهادة اللي رجعت من Tailscale غير صالحة.", "The certificate from Tailscale isn’t valid."],
  ["ما فيه نسخة مبنية من الواجهة (pnpm build). الوصول البعيد يقدّم الواجهة المبنية بس.", "There is no built interface (pnpm build). Remote access only serves the built interface."],
  ["اختر يوماً وتاريخاً صالحين.", "Choose a valid date."],
  ["هذا الوقت فات. اختر وقتاً جاياً.", "That time has passed. Choose a later one."],
  ["{0} ما يعطي SeeWork حدود خطته.", "{0} doesn’t give SeeWork its plan limits."],
  ["{0} ما يبلّغ عن حدود خطة لطريقة الاتصال الحالية (مثل مفتاح API).", "{0} doesn’t report plan limits for the current connection method (like an API key)."],
  ["تعذّر التحديث ({0})؛ هذي آخر قيم معروفة.", "The refresh failed ({0}); these are the last known values."],
  ["تعذّر جلب حدود {0}: {1}", "Couldn’t load {0} limits: {1}"],
  ["الصق رابط طلب دمج من GitHub، مثل https://github.com/owner/repo/pull/12", "Paste a GitHub pull request link, like https://github.com/owner/repo/pull/12"],
  ["طلب الدمج ما فيه تغييرات تنراجع.", "The pull request has no changes to review."],
  ["تعذّر جلب طلب الدمج من GitHub: {0}", "Couldn’t get the pull request from GitHub: {0}"],
  ["انرسل تعليقك على طلب الدمج: {0}", "Your comment was posted on the pull request: {0}"],
  ["ما فيه فحص فاشل في طلب الدمج.", "The pull request has no failed check."],
  ["إصلاح طلب الدمج: المحاولة {0} من {1}. لما يخلص الوكيل يرفع SeeWork الإصلاح على الطلب.", "Pull request fix: attempt {0} of {1}. When the agent finishes, SeeWork pushes the fix to the pull request."],
  ["رفع SeeWork إصلاح المحاولة {0} على طلب الدمج، والفحوص تنعاد على GitHub.", "SeeWork pushed the fix from attempt {0} to the pull request, and the checks are running again on GitHub."],
  ["نجحت فحوص طلب الدمج بعد الإصلاح التلقائي. عدد المحاولات: {0}.", "The pull request checks pass after the automatic fix. Attempts: {0}."],
  ["انطفى إصلاح طلب الدمج: ما نجحت الفحوص بعد {0} محاولات.", "The pull request fix turned off: the checks still fail after {0} attempts."],
  ["انطفى إصلاح طلب الدمج: نفس الخطأ تكرر بعد المحاولة {0}.", "The pull request fix turned off: the same error came back after attempt {0}."],
  ["انطفى إصلاح طلب الدمج: ما قدرنا نجيب سجل الفشل من GitHub.", "The pull request fix turned off: the failure log isn’t available from GitHub."],
  ["انطفى إصلاح طلب الدمج: وصل الشغل حد التكلفة أو الوقت.", "The pull request fix turned off: the work reached its cost or time limit."],
  ["انطفى إصلاح طلب الدمج: دور الوكيل وقف قبل ما يخلص، وما انرفع شي.", "The pull request fix turned off: the agent’s turn stopped before finishing, and nothing was pushed."],
  ["انطفى إصلاح طلب الدمج: الفحوص المحلية فشلت بعد الإصلاح، وما انرفع شي.", "The pull request fix turned off: the local checks failed after the fix, and nothing was pushed."],
  ["انطفى إصلاح طلب الدمج: الوكيل ما غيّر شي. اقرأ رده، ممكن السبب مو من الكود.", "The pull request fix turned off: the agent changed nothing. Read its reply; the cause may not be in the code."],
  ["انطفى إصلاح طلب الدمج: الطلب تقفّل أو تغيّر على GitHub، وما انرفع شي.", "The pull request fix turned off: the pull request was closed or changed on GitHub, and nothing was pushed."],
  ["انطفى إصلاح طلب الدمج: {0}", "The pull request fix turned off: {0}"],
  ["الإصلاح التلقائي: المحاولة {0} من {1}.", "Automatic fix: attempt {0} of {1}."],
  ["نجحت الفحوص بعد الإصلاح التلقائي. عدد المحاولات: {0}.", "The checks pass after the automatic fix. Attempts: {0}."],
  ["وقف الإصلاح التلقائي: ما نجحت الفحوص بعد {0} محاولات. راجع آخر نتيجة.", "The automatic fix stopped: the checks still fail after {0} attempts. Review the last result."],
  ["وقف الإصلاح التلقائي: نفس الخطأ تكرر بعد المحاولة {0}.", "The automatic fix stopped: attempt {0} ended with the same failure."],
  ["وقف الإصلاح التلقائي: الوكيل ما غيّر أي ملف في المحاولة {0}.", "The automatic fix stopped: the agent changed no files in attempt {0}."],
  ["وقف الإصلاح التلقائي: {0}", "The automatic fix stopped: {0}"],
  ["وقف SeeWork الشغل: وصل حد الوقت ({0} دقيقة). أرسل رسالة لو تبي تكمّل.", "SeeWork stopped the work: it reached the time limit ({0} min). Send a message to continue."],
  ["وقف SeeWork الشغل: وصلت التكلفة {0} والحد {1}. أرسل رسالة لو تبي تكمّل.", "SeeWork stopped the work: the cost reached {0} and the limit is {1}. Send a message to continue."],
  ["وصلت التكلفة {0} والحد {1}، فما بنبدأ شي جديد لحالنا. أرسل رسالة لو تبي تكمّل.", "The cost reached {0} and the limit is {1}, so SeeWork won’t start anything else on its own. Send a message to continue."],
  ["وصل الشغل الحد وما قدرنا نوقفه: {0}", "The work reached its limit, but SeeWork couldn’t stop it: {0}"],
  ["حد التكلفة لازم يكون بين 0.01 و{0} دولار.", "The cost limit must be between $0.01 and ${0}."],
  ["سياسة المشروع تمنع تعديل هذا الملف: {0}", "This project's policy blocks editing this file: {0}"],
  ["سياسة المشروع تمنع هذا الأمر: {0}", "This project's policy blocks this command: {0}"],
  ["تغيّر السكربت اللي يشغّله hook المشروع بعد موافقتك، فما شغّلناه: {0}", "The script this project hook runs has changed since you approved it, so it didn't run: {0}"],
  ["فشل hook المشروع (تعدّى وقته): {0}", "The project hook failed (timed out): {0}"],
  ["فشل hook المشروع (ما اشتغل): {0}", "The project hook failed (it didn't start): {0}"],
  ["فشل hook المشروع ({0}): {1}", "The project hook failed ({0}): {1}"],
  ["في المشروع hooks ما وافقت عليها أو تغيّرت، فما شغّلناها: {0}. راجعها من الإعدادات (المجلدات الموثوقة).", "This project has hooks that you haven't approved or that changed, so they didn't run: {0}. Review them in Settings (Trusted folders)."],
  ["تعذّرت قراءة ‎.claude/settings.json، فما شغّلنا hooks المشروع.", "Couldn't read .claude/settings.json, so the project's hooks didn't run."],
  ["هذا الموقع برا قائمة المواقع المسموحة في سياسة المشروع: {0}", "This site isn't on the project policy's list of allowed sites: {0}"],
  ["اكتب اسم موقع واحد في كل سطر، مثل example.com أو *.example.com: {0}", "Write one site name per line, like example.com or *.example.com: {0}"],
  ["الحد {0} سطر لكل قائمة في السياسة.", "Each policy list can have up to {0} lines."],
  ["سطر أطول من {0} حرف في السياسة: {1}", "A policy line is longer than {0} characters: {1}"],
  ["اكتب أمراً واحداً في كل سطر، والنجمة في آخره بس: {0}", "Write one command per line, with a star only at the end: {0}"],
  ["اكتب اسم ملف أو مسار داخل المشروع: {0}", "Write a file name or a path inside the project: {0}"],
  ["حد الوقت لازم يكون رقماً صحيحاً بين 1 و{0} دقيقة.", "The time limit must be a whole number from 1 to {0} minutes."],
  ["انقطع الاتصال بالشبكة وسط الدور. SeeWork بيكمّل لحاله لما ترجع، وتقدر توقفه بزر الإيقاف.", "The connection dropped during the turn. SeeWork will continue it when the network is back. You can cancel with the stop button."],
  ["حاولنا نكمّل بعد انقطاع الشبكة وما رجع الاتصال. لما ترجع الشبكة اضغط «إعادة المحاولة».", "SeeWork tried to continue after the connection dropped, but it didn’t come back. Press “Try again” when the network is back."],
  ["إشعارات الجوال تتفعّل من الجوال المربوط نفسه.", "Phone notifications are turned on from the linked phone itself."],
  ["بيانات الإشعارات من المتصفح غير صالحة، أو خدمة إشعاراته غير مدعومة.", "The browser's notification details are invalid, or its notification service isn't supported."],
  ["فعّل الإشعارات أول.", "Turn on notifications first."],
  ["ما انرسل الإشعار. تأكد إن الكمبيوتر متصل بالإنترنت، ثم أطفئ الإشعارات وشغّلها.", "The notification wasn't sent. Check the computer's internet connection, then turn notifications off and on."],
  ["تعذّر حفظ إعداد الإشعارات على الكمبيوتر.", "Couldn't save the notification setting on the computer."],
  ["الجدولة غير موجودة (يمكن انحذفت من نافذة ثانية).", "This schedule doesn't exist (it may have been deleted in another window)."],
  ["أقصى عدد 20 مهمة مجدولة في المشروع.", "A project can have at most 20 scheduled tasks."],
  ["وقت الجدولة غير صالح.", "The schedule time isn't valid."],
  ["اختر يوم واحد على الأقل.", "Choose at least one day."],
  ["الحَكَم مطفّي. اختر محرّكه من الإعدادات أول.", "The judge is off. Choose its engine in Settings first."],
  ["انتظر المحاولات تخلص، وبعدها اسأل الحَكَم.", "Wait for the attempts to finish, then ask the judge."],
  ["الحَكَم يقارن المحاولات الحين.", "The judge is already comparing the attempts."],
  ["الحَكَم يحتاج محاولتين فيها تعديلات على الأقل.", "The judge needs at least two attempts with changes."],
  ["تجاوز الحَكَم المهلة.", "The judge timed out."],
  ["انلغى سؤال الحَكَم.", "The question to the judge was cancelled."],
  ["رد الحَكَم مو مفهوم. حاول مرة ثانية.", "The judge's reply couldn't be understood. Try again."],
  ["توقف المحرّك قبل ما يرد.", "The engine stopped before it replied."],
  ["المهمة اللي تبي تنتظرها غير موجودة.", "The task you want to wait for doesn't exist."],
  ["المهمة بدأت أو خلصت، فما ينفع تربطها.", "This task has already started or finished, so it can't be linked."],
  ["المهمة اللي تبي تنتظرها خلصت. ابدأ هذي المهمة مباشرة.", "The task you want to wait for is finished. Start this task directly."],
  ["هذا الربط يخلي المهام تنتظر بعضها بدون نهاية.", "This link would make the tasks wait for each other forever."],
  ["المحرّك غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: {0} ثم اضغط «إعادة الفحص».", "This engine isn't installed on this computer. Install it from a terminal with: {0} then press “Recheck”."],
  ["المحرّك يحتاج تسجيل دخول. سجّل الدخول من إعدادات SeeWork ثم أرسل رسالتك من جديد؛ دخوله هنا مستقل عن الطرفية وClaude Desktop.", "This engine needs you to sign in. Sign in from SeeWork's settings, then send your message again. The sign-in here is separate from the terminal and Claude Desktop."],
  ["المحرّك يحتاج تسجيل دخول. شغّل في الطرفية: {0} ثم اضغط «إعادة الفحص».", "This engine needs you to sign in. Run this in a terminal: {0} then press “Recheck”."],
  ["المحرّك يحتاج تسجيل دخول. سجّل الدخول بطريقة الوكيل نفسه من الطرفية ثم اضغط «إعادة الفحص».", "This engine needs you to sign in. Sign in from a terminal the way the agent itself does, then press “Recheck”."],
  ["المجلد غير موجود: {0}", "The folder doesn't exist: {0}"],
  ["اسم السر حروف إنجليزية وأرقام و _ بس، ويبدأ بحرف. مثل DATABASE_URL.", "A secret's name uses English letters, digits, and _ only, and starts with a letter. For example, DATABASE_URL."],
  ["هذا الاسم يستخدمه النظام أو أدواته، فما ينحفظ كسر. اختر اسماً ثانياً.", "The system or its tools use this name, so it can't be saved as a secret. Choose another name."],
  ["هذا الاسم يستخدمه المحرّك لدخوله، فما ينعطى للوكيل. احفظه للطرفية بس، أو غيّر اسمه.", "The engine uses this name to sign in, so it can't be given to the agent. Save it for the terminal only, or rename it."],
  ["قيمة السر لازم تكون من 1 إلى 1200 حرف.", "A secret's value must be 1 to 1200 characters."],
  ["الحد 50 سر لكل مشروع.", "Each project can have up to 50 secrets."],
  ["السر غير موجود.", "That secret doesn't exist."],
  ["مفتاح OpenAI غير صحيح. يبدأ بـ sk- وينسخ كامل بدون مسافات.", "That OpenAI key isn’t valid. It starts with sk-. Copy the whole key, without spaces."],
  ["ما فيه مفتاح API محفوظ لـ Codex. افتح إعدادات Codex وأدخل المفتاح، أو اختر حساب ChatGPT.", "No API key is saved for Codex. Open the Codex settings and enter the key, or choose your ChatGPT account."],
  ["رفض OpenAI المفتاح المحفوظ (invalid api key). احفظ مفتاحاً صحيحاً من إعدادات Codex.", "OpenAI rejected the saved key (invalid api key). Save a valid key in the Codex settings."],
  ["إعدادات Codex توجّه الطلبات لمزوّد أو عنوان غير OpenAI، فما أرسلت المفتاح. احذف model_provider وopenai_base_url من config.toml، أو اختر حساب ChatGPT.", "Your Codex settings send requests to a provider or address other than OpenAI, so the key wasn’t sent. Remove model_provider and openai_base_url from config.toml, or choose your ChatGPT account."],
  ["مفتاح OpenCode Go غير صحيح. انسخه كامل بدون مسافات.", "That OpenCode Go key isn’t valid. Copy the whole key, without spaces."],
  ["OpenCode رفض مفتاح Go المحفوظ. احفظ مفتاح جديد من الإعدادات وأرسل رسالتك مرة ثانية.", "OpenCode rejected the saved Go key. Save a new one in Settings, then send your message again."],
  ["{0} مو ضمن النماذج اللي يفتحها مفتاح OpenCode Go. اختر نموذج من القائمة.", "{0} isn’t one of the models your OpenCode Go key unlocks. Choose a model from the list."],
  ["{0} مدفوع وخارج اشتراكك في Claude، فكمّلت المحادثة بـ {1}. يشتغل لو عندك رصيد استخدام إضافي في حسابك.", "{0} is paid and outside your Claude subscription, so the chat continued with {1}. It works if your account has extra usage credits."],
  ["ما قدرت أشغّل {0}، فكمّلت المحادثة بـ {1}.", "Couldn’t switch to {0}, so the chat continued with {1}."],
  ["{0} مو ضمن النماذج اللي يفتحها مفتاح OpenCode Go، فكمّلت المحادثة بـ {1}.", "Your OpenCode Go key doesn’t include {0}, so the chat continued with {1}."],
  ["{0} يحتاج مفتاح OpenCode Go، فكمّلت المحادثة بـ {1}. احفظ المفتاح من الإعدادات عشان تستخدمه.", "{0} needs an OpenCode Go key, so the chat continued with {1}. Save the key in Settings to use it."],
  ["{0} يحتاج اشتراك OpenCode، وSeeWork ما يستخدم حسابك في تطبيق OpenCode. احفظ مفتاح OpenCode Go من الإعدادات، أو اختر نموذج مجاني من القائمة.", "{0} needs an OpenCode subscription, and SeeWork doesn’t use your account from the OpenCode app. Save an OpenCode Go key in Settings, or choose a free model from the list."],
  ["شرط بدء المهمة غير معروف.", "Unknown start condition for this task."],
  ["المهمة اللي تبدأ لحالها ما تقبل وضع «الوصول الكامل».", "A task that starts on its own can't use full access."],
];

const ARABIC = /[؀-ۿ]/;
const exact = new Map<string, string>();
const templates: { re: RegExp; en: string; literal: number }[] = [];
for (const [ar, en] of CATALOG) {
  if (!/\{\d\}/.test(ar)) {
    exact.set(ar, en);
    continue;
  }
  const parts = ar.split(/\{\d\}/);
  const body = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("([\\s\\S]+?)");
  templates.push({ re: new RegExp(`^${body}$`), en, literal: parts.join("").length });
}
// الأطول نصاً ثابتاً أولاً: القالب الأخص يكسب لو انطبق قالبين
templates.sort((a, b) => b.literal - a.literal);

/**
 * نص رسالة من الخادم بالإنجليزي، أو النص نفسه لو ما نعرف ترجمته.
 * الأجزاء المتغيرة (أسماء ملفات، أسباب أخطاء) تتترجم هي بعد لو كانت رسائل معروفة.
 */
export function toEnglish(text: string, depth = 0): string {
  if (typeof text !== "string" || !ARABIC.test(text) || depth > 4) return text;
  const hit = exact.get(text);
  if (hit !== undefined) return hit;
  const trimmed = text.trim();
  if (trimmed !== text) {
    const inner = toEnglish(trimmed, depth);
    if (inner !== trimmed) return text.replace(trimmed, inner);
  }
  for (const t of templates) {
    const m = t.re.exec(text);
    if (!m) continue;
    const groups = m.slice(1).map((g) => toEnglish(g, depth + 1));
    // قوائم الأسماء داخل الرسالة مفصولة بالفاصلة العربية؛ بالإنجليزي فاصلة عادية
    return t.en.replace(/\{(\d)\}/g, (_, i: string) => groups[Number(i)] ?? "").replace(/، /g, ", ");
  }
  if (text.includes("\n")) {
    const lines = text.split("\n");
    const out = lines.map((l) => toEnglish(l, depth + 1));
    if (out.some((l, i) => l !== lines[i])) return out.join("\n");
  }
  return text;
}

/** رسالة الخادم بلغة الواجهة: العربي كما هو، والإنجليزي عبر toEnglish */
export function localizeServerText(text: string, lang: "ar" | "en"): string {
  return lang === "en" ? toEnglish(text) : text;
}

/**
 * نوع المهمة من نص رسالة المستخدم، بالكلمات وبدون ما نسأل نموذج: نستخدمه لتقسيم نتائج المحرّكات
 * ولاقتراح المحرّك قبل الإرسال. أول فعل في الرسالة يغلب («أصلح الزر وأضف اختبار» = إصلاح).
 * null = ما نعرف («كمّل»، «طيب»)، والأفضل نقول ما نعرف على إننا نخمّن.
 */
export const TASK_KINDS = ["fix", "feature", "refactor", "tests", "docs", "question"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** اللي يهمنا أول الرسالة: بعدها سجلات وكود ملصوق فيها كلمات ما تخص الطلب */
const KIND_CHARS = 400;

// حدود الكلمة: \b ما تعرف العربي. قبل الكلمة العربية نقبل و/ف/ال
const enWords = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${words})(?![\\p{L}\\p{N}_-])`, "iu");
const arWords = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])[وف]?(?:${words})(?![\\p{L}\\p{N}])`, "u");

const KIND_MAKE_EN = "add|write|create|generate|update|improve|increase|cover";
const KIND_MAKE_AR = "اضف|ضيف|اضافه|اكتب|سو|سوي|انشي|انشاء|حدث|زد|زود|حسن";
const KIND_PATTERNS: Array<[TaskKind, RegExp[]]> = [
  ["tests", [enWords(`(?:${KIND_MAKE_EN})\\b[^.\\n]{0,40}?\\b(?:tests?|specs?|test coverage)`), arWords(`(?:${KIND_MAKE_AR})[^.\\n]{0,40}?(?<!\\p{L})(?:ال)?(?:اختبار|اختبارات|تستات)`), enWords("test")]],
  ["docs", [enWords(`(?:${KIND_MAKE_EN})\\b[^.\\n]{0,40}?\\b(?:docs?|documentation|readme|changelog|jsdoc|comments?)`), arWords(`(?:${KIND_MAKE_AR})[^.\\n]{0,40}?(?<!\\p{L})(?:ال)?(?:توثيق|دليل|تعليقات|readme)`), enWords("document|docs"), arWords("وثق|توثيق")]],
  ["fix", [enWords("fix(?:es|ed|ing)?|repair|resolve|debug|bug|broken|crash(?:es|ed|ing)?|error|fails?|failing|not working|doesn't work"), arWords("اصلح|صلح|اصلاح|تصليح|عالج|حل|خطا|مشكله|عطل|خربان|يعلق|ما يشتغل|ما تشتغل|ما يظهر|ما تظهر|ما يفتح|ما تفتح")]],
  ["refactor", [enWords("refactor(?:ing)?|clean ?up|simplify|rename|restructure|reorganize|split|extract|dedupe|optimi[sz]e"), arWords("نظف|رتب|بسط|اعد هيكله|اعاده هيكله|اعد تنظيم|اعد تسميه|غير اسم|قسم|حسن الكود|حسن الاداء")]],
  ["feature", [enWords("add|build|create|implement|make|support|introduce|write|develop|integrate|change|update"), arWords("اضف|ضيف|اضافه|ابن|ابني|سو|سوي|انشي|انشاء|نفذ ميزه|ميزه|طور|خل|خلي|ابي|ابغي|اكتب|غير|حدث|اربط")]],
  ["question", [enWords("why|how|what|where|which|when|who|explain|describe|review|compare|is there|does|can you tell"), arWords("ليش|لماذا|كيف|ايش|وش|شنو|ما هو|ما هي|وين|اين|متي|كم|هل|اشرح|وضح|راجع|قارن")]],
];

const kindText = (text: string) =>
  text.slice(0, KIND_CHARS).normalize("NFKC").replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[ئ]/g, "ي").replace(/’/g, "'");

export function taskKind(text: string): TaskKind | null {
  const t = kindText(text);
  let best: { kind: TaskKind; at: number } | null = null;
  // بنفس الموضع يغلب الأول في القائمة: «أضف اختبارات» = اختبارات، مو ميزة
  for (const [kind, patterns] of KIND_PATTERNS) {
    for (const p of patterns) {
      const at = p.exec(t)?.index ?? -1;
      if (at >= 0 && (!best || at < best.at)) best = { kind, at };
    }
  }
  return best?.kind ?? null;
}
