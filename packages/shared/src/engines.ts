import type { SkillSource } from "./toolkit.ts";

// تصنيف أخطاء المحرّكات. داخل نفس الملف لأن Node يحمّل هذي الحزمة مباشرة في vite.config.ts،
// وما يحوّل استيراد "./x.js" إلى "./x.ts".
const ENGINE_ERROR_PATTERNS = [
  ["subagent_blocked", /أوقف طلب الوكيل الفرعي/i],
  // قبل الباقي: يوصل برمز «يحتاج دخول»
  ["gemini_retired", /Gemini CLI للحسابات الشخصية|no longer supported for Gemini Code Assist/i],
  // الدخول انلغى من حساب المستخدم أو انتهى. قبل الباقي: الرسالة تجي أحياناً داخل «تعذّر تشغيل…» أو مع رقم 401
  ["invalid_credentials", /سُجّل خروج|\brefresh token (?:was|has been|is) (?:already )?(?:revoked|expired|invalid(?:ated)?|used)|\baccess token could not be refreshed|\binvalidated oauth token|\boauth (?:access )?token (?:has |is |was )?(?:been )?(?:expired|revoked|invalid)|\b(?:log|sign) out and (?:log|sign) (?:back )?in\b/i],
  ["plan_policy_blocked", /تعذّر تقييد أدوات .*لوضع التخطيط|تعذّر التحقق.*وضع التخطيط|تعذّر تفعيل التخطيط الآمن/i],
  ["policy_blocked", /لم يطبّق (?:\S+ )?(?:وضع الأمان|قواعد الموافقة) المطلوب/i],
  ["managed_auth_blocked", /لم يُشغَّل Claude: .*إعدادات Claude/i],
  ["unsupported_version", /إصدار.*(?:غير مدعوم|أقل إصدار مدعوم)|إصداره غير مدعوم|يدعم إصدار OpenCode|\b(?:unsupported (?:engine |cli )?version|version (?:is )?(?:unsupported|too old)|minimum supported version)\b/i],
  ["missing_dependency", /غير مثبّت|opencode غير موجود|\b(?:enoent|command not found|not installed|missing dependenc(?:y|ies)|cannot find (?:module|package)|module_not_found)\b/i],
  ["model_unavailable", /النموذج.*غير متاح|\b(?:model_(?:unavailable|not_available)|model (?:is )?(?:(?:temporarily|currently) )?(?:unavailable|not available)|model [^\r\n]{1,80} is (?:unavailable|not available))\b/i],
  ["model_not_found", /\b(?:model[_ ]not[_ ]found|(?:provider)?modelnotfound(?:error)?|(?:unknown|invalid) model|model (?:was |is )?not found|model [^\r\n]{1,80} (?:was not found|does not exist))\b/i],
  ["invalid_credentials", /(?:مفتاح|مصدر مصادقة) آخر|\b(?:invalid[_ ](?:api[_ -]?key|credentials?|token)|incorrect api[_ -]?key|expired (?:credentials?|token)|cloud_credential_error|invalid authentication credentials)\b/i],
  ["authentication_required", /يحتاج (?:\S+ )?(?:إلى )?(?:تسجيل دخول|مفتاح API)|لا يوجد مفتاح API محفوظ|سجّل (?:ال)?دخول.*codex login|\b(?:authentication[_ ]required|login required|sign-in required|not authenticated|not logged in|please (?:log|sign) in|missing api[_ -]?key|providerauth(?:entication)?error|unauthenticated)\b/i],
  // Claude Code مسجّل بحساب منظمة عطّلت استخدام الاشتراك فيه: الحل حساب ثاني أو مفتاح API، مو صلاحيات ملفات
  ["subscription_access_disabled", /\boauth_org_not_allowed\b|disabled claude subscription access/i],
  ["insufficient_permissions", /\b(?:insufficient[_ ]permissions?|permission[_ ]denied|access[_ ]denied|forbidden|eacces|eperm)\b/i],
  ["quota_limit", /\b(?:insufficient[_ ]quota|quota[_ ]exceeded|exceeded (?:your )?(?:current )?quota|usage[_ ]limit(?:_exceeded)?|out of credits|credit balance is too low|billing_error|error_max_budget_usd|usageLimitExceeded|sessionBudgetExceeded)\b/i],
  ["rate_limit", /\b(?:rate[_ -]limit(?:ed|_exceeded|_error)?|too many requests|ratelimiterror|rateLimitExceeded)\b/i],
  ["timeout", /انتهت مهلة|(?:لم يردّ الخادم بقائمة الأوامر|لم يردّ المحرّك بمستويات الاستدلال)|\b(?:timeout|timed out|etimedout|esockettimedout|deadline exceeded)\b/i],
  ["connection_failed", /غير متصل بالخادم|\b(?:econnrefused|econnreset|econnaborted|enotfound|eai_again|enetunreach|network error|connection (?:failed|refused|reset|closed|lost|error)|failed to (?:connect|fetch)|unable to connect|fetch failed|socket hang up|httpConnectionFailed|responseStreamConnectionFailed|responseStreamDisconnected)\b/i],
  ["provider_unavailable", /\b(?:provider (?:is )?unavailable|service unavailable|overloaded(?:_error)?|bad gateway|serverOverloaded)\b/i],
  ["invalid_credentials", /\b(?:authentication_failed|unauthorized)\b|(?:http(?: status)?|status(?:[ _]?code)?)[\s":=]+401\b|^401\b/i],
  ["insufficient_permissions", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+403\b|^403\b/i],
  ["rate_limit", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+429\b|^429\b/i],
  ["timeout", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+(?:408|504)\b|^(?:408|504)\b/i],
  ["provider_unavailable", /(?:\bhttp(?: status)?|\bstatus(?:[ _]?code)?)[\s":=]+(?:502|503|529)\b|^(?:502|503|529)\b/i],
  ["engine_stopped", /توقفت عملية.*بشكل غير متوقع|\b(?:process exited unexpectedly|engine (?:crashed|stopped unexpectedly))\b/i],
  ["engine_not_ready", /غير جاهز بعد|(?:Codex|OpenCode|Claude) غير جاهز/i],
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
export type BuiltinEngine = "claude-code" | "codex" | "opencode" | "cursor" | "gemini" | "grok" | "antigravity" | "copilot" | "kiro" | "huom";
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
  /** داخل SeeWork نفسه: ما ينثبّت ولا له دخول، وجاهز أول ما يكون فيه نموذج من «المزوّدون» أو على الجهاز */
  builtIn?: true;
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
  { id: "gemini", label: "Gemini", toolLabel: "Gemini CLI", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic", delegateTool: true } },
  { id: "grok", label: "Grok Build", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic", delegateTool: true } },
  // أدوات SeeWork وصلت كل وكلاء ACP: الموافقة من SeeWork نفسه، فوكيل ما جربناه أسوأ ما فيه بطاقتين لنفس الأداة (acp-mcp.ts).
  // انجرّبت مباشرة على Cursor وAntigravity
  { id: "antigravity", label: "Antigravity", toolLabel: "Antigravity CLI", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic", delegateTool: true } },
  // مبنيين على توثيقهم، وما انجربوا بحساب حقيقي بعد
  { id: "copilot", label: "Copilot", toolLabel: "GitHub Copilot CLI", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic", delegateTool: true } },
  { id: "kiro", label: "Kiro", toolLabel: "Kiro CLI", available: true, reportsCost: false, requiresReady: true, models: true, caps: { planMode: true, effort: "dynamic", delegateTool: true } },
  // داخل الخادم نفسه بدون أداة تنثبّت (apps/server/src/engines/huom.ts): يكلّم OpenRouter وGroq والنماذج المحلية مباشرة
  { id: "huom", label: "HUOM", available: true, builtIn: true, reportsCost: true, requiresReady: true, models: true, caps: { compact: true, planMode: true, delegateTool: true } },
];

/** وصف وكيل ACP مضاف في قائمة المحرّكات: نفس قدرات وكلاء ACP المعروفين */
export const customAcpEngineInfo = (a: Pick<CustomAcpAgentInfo, "id" | "label">): EngineInfo => ({
  id: a.id,
  label: a.label,
  available: true,
  reportsCost: false,
  requiresReady: true,
  models: true,
  caps: { planMode: true, effort: "dynamic", delegateTool: true },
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
export const terminalOnlyMessage = (toolName: string) => `هذا الأمر يحتاج إلى طرفية ${toolName} نفسها.`;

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
  /** يشتغل على خادم نماذج في هذا الجهاز */
  local?: true;
  /** بدون تكلفة عند مزوّده */
  free?: true;
  /** يرى الصور اللي ترسلها */
  vision?: true;
  /** ما يستخدم الأدوات أو سياقه قصير: للمهام الخفيفة، مو وكيل كامل (modelFit) */
  light?: true;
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
