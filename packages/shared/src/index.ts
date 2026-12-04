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
  ["plan_policy_blocked", /تعذّر تقييد أدوات .*لوضع التخطيط|تعذّر التحقق.*وضع التخطيط|تعذّر تفعيل التخطيط الآمن/i],
  ["policy_blocked", /ما طبّق (?:وضع الأمان|قواعد الموافقة) المطلوب/i],
  ["managed_auth_blocked", /ما بدأنا Claude: .*إعدادات Claude/i],
  ["unsupported_version", /إصدار.*(?:غير مدعوم|أقل إصدار مدعوم)|إصداره غير مدعوم|يدعم إصدار OpenCode|\b(?:unsupported (?:engine |cli )?version|version (?:is )?(?:unsupported|too old)|minimum supported version)\b/i],
  ["missing_dependency", /غير مثبّت|opencode غير موجود|\b(?:enoent|command not found|not installed|missing dependenc(?:y|ies)|cannot find (?:module|package)|module_not_found)\b/i],
  ["model_unavailable", /النموذج.*غير متاح|\b(?:model_(?:unavailable|not_available)|model (?:is )?(?:(?:temporarily|currently) )?(?:unavailable|not available)|model [^\r\n]{1,80} is (?:unavailable|not available))\b/i],
  ["model_not_found", /\b(?:model[_ ]not[_ ]found|(?:provider)?modelnotfound(?:error)?|(?:unknown|invalid) model|model (?:was |is )?not found|model [^\r\n]{1,80} (?:was not found|does not exist))\b/i],
  ["invalid_credentials", /(?:مفتاح|مصدر مصادقة) ثاني|\b(?:invalid[_ ](?:api[_ -]?key|credentials?|token)|incorrect api[_ -]?key|expired (?:credentials?|token)|cloud_credential_error|invalid authentication credentials)\b/i],
  ["authentication_required", /يحتاج (?:تسجيل دخول|مفتاح API)|ما فيه مفتاح API محفوظ|سجّل دخول.*codex login|\b(?:authentication[_ ]required|login required|sign-in required|not authenticated|not logged in|please (?:log|sign) in|missing api[_ -]?key|providerauth(?:entication)?error|unauthenticated)\b/i],
  ["insufficient_permissions", /\b(?:insufficient[_ ]permissions?|permission[_ ]denied|access[_ ]denied|forbidden|oauth_org_not_allowed|eacces|eperm)\b/i],
  ["quota_limit", /\b(?:insufficient[_ ]quota|quota[_ ]exceeded|exceeded (?:your )?(?:current )?quota|usage[_ ]limit(?:_exceeded)?|out of credits|credit balance is too low|billing_error|error_max_budget_usd|usageLimitExceeded|sessionBudgetExceeded)\b/i],
  ["rate_limit", /\b(?:rate[_ -]limit(?:ed|_exceeded|_error)?|too many requests|ratelimiterror|rateLimitExceeded)\b/i],
  ["timeout", /انتهت مهلة|(?:الخادم ما رد بقائمة الأوامر|المحرّك ما رد بمستويات الاستدلال)|\b(?:timeout|timed out|etimedout|esockettimedout|deadline exceeded)\b/i],
  ["connection_failed", /غير متصل بالخادم|\b(?:econnrefused|econnreset|econnaborted|enotfound|eai_again|enetunreach|network error|connection (?:failed|refused|reset|closed|lost)|failed to (?:connect|fetch)|unable to connect|fetch failed|socket hang up|httpConnectionFailed|responseStreamConnectionFailed|responseStreamDisconnected)\b/i],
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

/** المحرّك اللي يشغّل الجلسة */
export type Engine = "claude-code" | "codex" | "opencode" | "cursor";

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
}

export const ENGINES: EngineInfo[] = [
  { id: "claude-code", label: "Claude", toolLabel: "Claude Code", available: true, reportsCost: true, models: true },
  { id: "codex", label: "Codex", available: true, reportsCost: false, requiresReady: true, models: true },
  // OpenCode: واجهة V2 تجريبية ومرتبطة بإصدار (MIN_OPENCODE_VERSION)، والنماذج من مزوّديه بصيغة مزوّد/نموذج
  { id: "opencode", label: "OpenCode", available: true, reportsCost: true, requiresReady: true, models: true },
  { id: "cursor", label: "Cursor", available: false, reportsCost: false },
];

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

export type SkillSource = "project" | "user" | "plugin" | "managed" | "system" | "mcp" | "unknown";

/** أوامر ينفّذها Kecode بنفسه (الواجهة تنفّذها، ولا تنرسل للمحرّك). أوامر المحرّك بنفس الأسماء تُخفى من قائمته */
export type KecodeCommandName = "clear" | "model" | "usage" | "memory" | "checks" | "settings" | "help";

export const KECODE_COMMANDS: readonly { name: KecodeCommandName; description: string; descriptionEn: string; aliases?: string[] }[] = [
  { name: "clear", description: "جلسة جديدة بنفس المجلد (ونفس النسخة)، والقديمة تبقى في القائمة", descriptionEn: "New session in the same folder (and the same copy); the old one stays in the list", aliases: ["new", "reset"] },
  { name: "model", description: "اختيار النموذج للرسائل الجاية", descriptionEn: "Choose the model for the next messages" },
  { name: "usage", description: "التكلفة: الجلسة والمشروع واليوم والأسبوع", descriptionEn: "Cost: session, project, today and this week", aliases: ["cost", "stats"] },
  { name: "memory", description: "ذاكرة المشروع: القرارات والأعراف والملاحظات وملخصات الجلسات", descriptionEn: "Project memory: decisions, conventions, notes and session summaries", aliases: ["remember"] },
  { name: "checks", description: "فحوص المشروع: الأوامر (مثل الاختبارات) وتشغيلها التلقائي", descriptionEn: "Project checks: the commands (like tests) and running them automatically", aliases: ["check"] },
  { name: "settings", description: "فتح الإعدادات", descriptionEn: "Open settings" },
  { name: "help", description: "كل الأوامر مع وصفها", descriptionEn: "All commands with their descriptions" },
];

/** استهلاك في نافذة زمنية (من سجلات الجلسات الموجودة) */
export interface UsageWindow {
  /** غير معرّف = المحرّك ما يبلّغ عن التكلفة */
  costUsd?: number;
  tokens: number;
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
 * needs-api-key = Claude بطريقة «مفتاح API» وما فيه مفتاح محفوظ
 */
export type EngineState = "ready" | "not-installed" | "needs-login" | "needs-api-key" | "unsupported" | "unknown" | "error";

/**
 * طريقة اتصال Kecode بـ Claude:
 * claudeLogin = تسجيل دخول Claude Code الموجود على الجهاز (الافتراضي)؛ apiKey = مفتاح API يدخله المستخدم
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
}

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

/** ملف يرفعه المستخدم مع رسالته؛ المحتوى base64 لأن القناة JSON */
export interface Attachment {
  name: string;
  mime: string;
  dataBase64: string;
}

/** حد حجم الملف الواحد المرفوع */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** أقصى عدد مرفقات في الرسالة الواحدة */
export const MAX_ATTACHMENTS = 4;

/** حد الرسالة الواحدة على WebSocket: أقصى مرفقات بعد ترميز base64 (×4/3) + هامش للنص والـ JSON */
export const MAX_MESSAGE_BYTES = Math.ceil((MAX_ATTACHMENTS * MAX_ATTACHMENT_BYTES * 4) / 3) + 1024 * 1024;

/** مسار الواجهة في وضع التطوير اللي يقدّم رمز الاتصال (Vite middleware) */
export const DEV_TOKEN_PATH = "/__kecode/token";

/** بروتوكول فرعي ثابت يختاره الخادم؛ والرمز نفسه يُرسل كبروتوكول ثاني بهذه البادئة */
export const WS_PROTOCOL = "kecode.v1";
export const WS_TOKEN_PREFIX = "kecode.token.";

export interface DirEntry {
  name: string;
  path: string;
}

/** awaiting-answer = الوكيل سأل سؤالاً (AskUserQuestion) وينتظر جواب المستخدم */
export type SessionStatus = "idle" | "running" | "awaiting-approval" | "awaiting-answer" | "error";

/** worktree = نسخة git مستقلة للجلسة (الافتراضي في مستودع git)؛ direct = العمل مباشرة في المجلد */
export type Isolation = "worktree" | "direct";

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
  /** worktree فقط: فرع الجلسة kecode/<معرّف قصير> */
  branch?: string;
  /** worktree فقط: الـ commit اللي بدأت منه الجلسة */
  baseCommit?: string;
  /** worktree فقط: الفرع اللي كان مفتوح في المجلد الأصلي (null = HEAD منفصل، ما يُدمج) */
  baseBranch?: string | null;
  /** active = النسخة شغّالة؛ merged = حُفظت ودُمجت (حذف الجلسة يحذف النسخة معها، فما فيه حالة «محذوفة») */
  state?: "active" | "merged";
  /** النسخة انحذفت من برا (عند التحميل)؛ الجلسة تنعرض وما تشتغل */
  missing?: boolean;
  /** محادثة سريعة: بلا مشروع، تشتغل في مجلد مؤقت خاص بها داخل مجلد البيانات (direct دائماً) */
  scratch?: boolean;
  /** worktree فقط: آخر طلب دمج (PR) انفتح لفرع الجلسة من Kecode */
  pr?: { url: string };
}

/** ملف تغيّر (في لوحة التغييرات أو بعد أمر shell) */
/** نوع مدخل ذاكرة المشروع: summary يكتبه Kecode (ملخص جلسة)، والباقي يكتبها المستخدم */
export const MEMORY_KINDS = ["decision", "convention", "note", "summary"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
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
  /** إعدادات Claude في المجلد (سكلز ووكلاء وأوامر وخوادم MCP) وقرار الثقة فيه */
  trust?: ProjectTrustInfo;
  openCodeTrust?: ProjectTrustInfo;
}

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
}

/** قرار ثقة محفوظ (لقائمة «المجلدات الموثوقة» في الإعدادات) */
export interface TrustEntry {
  engine?: TrustEngine;
  root: string;
  decision: TrustDecision;
  decidedAt: number;
  /** خوادم .mcp.json الحالية في المجلد مع حالتها */
  mcp: ProjectMcpServer[];
  /** المجلد ما عاد موجوداً */
  missing?: boolean;
}

/** نافذة الثقة لازم تطلع قبل بدء الجلسة: ما انسأل وفيه شي ينحمّل، أو موثوق وفيه خادم MCP جديد أو تغيّر أمره */
export function needsTrustPrompt(t: ProjectTrustInfo | undefined): boolean {
  if (!t) return false;
  if (t.engine === "opencode") return t.decision === null;
  if (t.decision === null) return t.skills + t.agents + t.commands + t.mcp.length > 0;
  return t.decision === "trusted" && t.mcp.some((m) => m.state === "new" || m.state === "changed");
}

/** إعداد نسخ الملفات المتجاهلة (مثل .env) لنسخة الجلسة، مربوط بمسار المستودع ومحفوظ في مجلد البيانات */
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
}

/** أوامر فحص المشروع (زر «شغّل الفحوص»): ما تنشغّل إلا بطلب المستخدم، أو بعد كل دور غيّر ملفات لو فعّل auto */
export interface ChecksConfig {
  commands: string[];
  /** يشغّل الفحوص تلقائياً بعد كل دور غيّر ملفات (مطفأ افتراضياً) */
  auto: boolean;
}

export const MAX_CHECK_COMMANDS = 8;

/** نتيجة أمر فحص واحد؛ output = آخر جزء من المخرجات */
export interface CheckRun {
  command: string;
  ok: boolean;
  code?: number;
  output: string;
  /** سبب غير الكود: ما انشغّل، تجاوز المهلة، أُوقف، أو ما انشغّل لأن اللي قبله فشل بإيقاف */
  message?: string;
}

/** مهمة في لوحة مهام المشروع (من خطة أو يضيفها المستخدم)؛ حالتها تنحسب من الجلسة المربوطة */
export interface ProjectTask {
  id: string;
  title: string;
  detail?: string;
  /** الخطة اللي انقسمت منها (سياق لجلسة المهمة) */
  plan?: string;
  createdAt: number;
  /** الجلسة اللي بدأت لهذي المهمة */
  sessionId?: string;
  /** علّمها المستخدم «تمت» */
  doneAt?: number;
}

/** نطاق «راجع بمحرّك ثاني»: آخر دور فيه تغييرات، أو كل تغييرات الجلسة */
export type ReviewScope = "turn" | "session";

/** مراجعة شغّالة الحين على الجلسة */
export interface ReviewRunning {
  engine: Engine;
  scope: ReviewScope;
  startedAt: number;
}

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
  createdAt: number;
}
/** أقصى عدد رسائل في الانتظار، وأقصى طول للرسالة الوحدة */
export const MAX_QUEUE = 20;
export const MAX_QUEUED_CHARS = 100_000;

export interface SessionInfo {
  switchingEngine?: boolean;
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
  /** فحوص المشروع شغّالة */
  checks?: ChecksRunning;
  /** مراجعة بمحرّك ثاني شغّالة */
  review?: ReviewRunning;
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
}

export type WorkspaceOp = "merging" | "deleting" | "opening-pr";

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

/** رسائل الخادم → الواجهة */
export type ServerEvent =
  | { type: "session"; session: SessionInfo }
  | { type: "assistant-text"; sessionId: string; text: string; errorCode?: string }
  /** تفكير النموذج (كتل thinking في Claude، وملخّص الاستدلال في Codex، وreasoning في OpenCode): ينعرض مطوياً */
  | { type: "assistant-thinking"; sessionId: string; text: string }
  | { type: "tool-use"; sessionId: string; tool: string; summary: string }
  | { type: "edit-request"; sessionId: string; edit: PendingEdit }
  | { type: "tool-request"; sessionId: string; request: PendingTool }
  /** الوكيل يسأل المستخدم (AskUserQuestion)؛ الجواب يرجع بأمر answer، والنتيجة approval-resolved فيه answers */
  | { type: "question-request"; sessionId: string; id: string; questions: AskQuestion[] }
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
  /** نتيجة «شغّل الفحوص» (id للبطاقة)؛ auto = انشغّلت تلقائياً بعد دور */
  | { type: "checks-result"; sessionId: string; id: string; ok: boolean; results: CheckRun[]; auto?: true; durationMs: number }
  /**
   * إعداد فحوص مشروع الجلسة (ردّاً على get-checks وset-checks): configured = المستخدم حفظ إعداداً،
   * suggested = أوامر مقترحة من ملفات المشروع (package.json...)، error = سبب رفض آخر حفظ
   */
  /** تجهيز «افتح طلب دمج»: ما تعرضه نافذة التأكيد (العنوان والوصف مقترحين ويتعدّلون)؛ draftId يربط التأكيد بهذا التجهيز */
  | { type: "pr-draft"; sessionId: string; draftId: string; repo: string; head: string; base: string; branch: string; title: string; body: string; files: number }
  /** نتيجة تجهيز أو فتح طلب الدمج؛ existed = فيه طلب مفتوح من قبل لنفس الفرع */
  | { type: "pr-result"; sessionId: string; ok: boolean; url?: string; existed?: boolean; error?: string }
  /** لوحة مهام مشروع الجلسة (ردّاً على get-tasks، وتُبث لكل النوافذ بعد أي تغيير)؛ dir = المجلد الأصلي */
  | { type: "tasks"; sessionId: string; scope: string; dir: string; tasks: ProjectTask[]; error?: string }
  | { type: "checks-config"; sessionId: string; commands: string[]; auto: boolean; configured: boolean; suggested: string[]; error?: string }
  /** رسالة المستخدم كما وصلت للخادم (تُبث لكل النوافذ وتنحفظ في السجل) */
  | {
      type: "user-text";
      sessionId: string;
      text: string;
      files?: FileRef[];
      /** نقطة رجوع: لقطة git لملفات مجلد الجلسة لحظة إرسال الرسالة (قبل ما يبدأ دورها)؛ تغيب لو المجلد مو git أو تعذّرت */
      checkpoint?: { id: string; tree: string };
    }
  /** تأكيد «رجّع الملفات لما قبل هذي الرسالة» (للطالب فقط): الملفات اللي بتتغير، والواجهة تعيد الأمر معها بعد موافقة المستخدم */
  | { type: "rewind-confirm"; sessionId: string; checkpoint: string; files: string[] }
  /**
   * cancelled = أُلغي الطلب من جهة المحرّك أو بانتهاء الجلسة، لا أن المستخدم رفضه؛ restart = أُلغي لأن الخادم أُعيد تشغيله.
   * answers = جواب سؤال (نص السؤال ← الجواب)، موجود فقط لما يجاوب المستخدم على question-request
   */
  /** auto = وافق عليه الخادم تلقائياً حسب وضع الموافقات (partial أو full) */
  | { type: "approval-resolved"; sessionId: string; id: string; approved: boolean; cancelled?: boolean; restart?: boolean; answers?: Record<string, string>; auto?: true }
  /** turnCostUsd غير معرّف إذا المحرّك لا يبلّغ عن التكلفة؛ models = النماذج اللي اشتغلت فعلاً في هذا الدور (معرّفاتها الكاملة) */
  /** durationMs = مدة الدور من بدايته لنهايته (تنحفظ في السجل، فالأدوار القديمة تعرضها) */
  | { type: "turn-done"; sessionId: string; usage: UsageTotals; turnCostUsd?: number; models?: string[]; durationMs?: number }
  /** قائمة نماذج المحرّك كما يرجعها (تُرسل لما تنعرف أول مرة، ولكل اتصال جديد) */
  | { type: "models"; engine: Engine; models: ModelChoice[] }
  /** أوامر المحرّك وسكلزه لهذي الجلسة (رد على get-commands للطالب، ويُبث لو تغيّرت أثناء الجلسة) */
  | { type: "commands"; sessionId: string; commands: EngineCommand[]; error?: string }
  /** رد get-usage للطالب: الاستهلاك اليوم والأسبوع (كل الجلسات الموجودة) وحدود الخطة لو المحرّك يعطيها */
  | { type: "usage-report"; sessionId: string; today: UsageWindow; week: UsageWindow; plan?: { subscription: string | null; limits: PlanLimit[] }; planError?: string }
  /** رد get-usage-page للطالب: النشاط (اليوم وآخر 7 أيام ولكل مشروع) وحدود الخطة لكل محرّك؛ pending = الحدود لسا تنجاب ويجي رد ثاني */
  | { type: "usage-page"; today: UsageWindow; week: UsageWindow; projects: ProjectUsage[]; plans: EnginePlan[]; at: number; pending?: boolean }
  /** clientId: الخطأ رفضٌ لرسالة prompt بهذا المعرّف (الواجهة تبقي النص في مربع الكتابة) */
  | { type: "error"; sessionId?: string; message: string; clientId?: string; engineFailure?: true; errorCode?: string }
  /** الخادم استلم رسالة prompt (للمرسل فقط)؛ بعدها تمسح الواجهة النص من مربع الكتابة */
  | { type: "prompt-ack"; sessionId: string; clientId: string }
  /** سطر توضيحي في سجل الجلسة (مثل: انقطع الدور بإعادة التشغيل، أو تعذّر استئناف ذاكرة المحرّك) */
  | {
      type: "notice";
      sessionId: string;
      text: string;
      /** restart-engine: زر «إعادة التشغيل الآن» (تغيّرت إعدادات المشروع وعملية المحرّك شغّالة بالقديمة) */
      action?: "restart-engine";
    }
  /** رد على load-history: سجل الجلسة كاملاً من القرص، والواجهة تبني منه المحادثة بدل ما عندها */
  | { type: "history"; sessionId: string; events: HistoryEvent[] }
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
    }
  /** نتيجة فحص المحرّكات (عند الاتصال وبعد كل check-engines)؛ checkedAt بالملي ثانية */
  | { type: "engines-status"; statuses: EngineStatus[]; checkedAt: number; git?: GitStatus }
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
  /** فشل أو انلغى؛ المجلد نصف المستنسخ انحذف */
  | { type: "clone-failed"; cloneId: string; error: string; cancelled?: true }
  /** قرارات الثقة المحفوظة (رد على list-trust وset-trust وforget-trust)؛ error لرفض آخر أمر */
  | { type: "trust-list"; entries: TrustEntry[]; error?: string }
  /** رد على get-changes: كل ما تغيّر في نسخة الجلسة مقارنة بنقطة البداية */
  | { type: "workspace-changes"; sessionId: string; files: ChangedFile[]; error?: string }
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
  /** نتيجة «حفظ ودمج» (للطالب فقط؛ حالة الجلسة نفسها تجي بحدث session) */
  | { type: "workspace-result"; sessionId: string; action: "merge"; ok: boolean; message: string; files?: string[] }
  /** انفتحت طرفية (يُبث للجميع)؛ يُعاد إرساله عند الاتصال لكل طرفية حيّة، وبعده مخرجاتها المحفوظة */
  | { type: "terminal-opened"; terminalId: string; sessionId: string; shell: string }
  /** مخرجات الطرفية مجمّعة (كل ~16ms) */
  | { type: "terminal-output"; terminalId: string; data: string }
  /** انتهت الصدفة؛ code = كود الخروج (null لو انقتلت بدون كود) */
  | { type: "terminal-exit"; terminalId: string; code: number | null }
  /** رفض أمر طرفية (للطالب فقط) */
  | { type: "terminal-error"; message: string; sessionId?: string; terminalId?: string }
  /** إعداد Claude (عند الاتصال وبعد كل تغيير يُبث للجميع)؛ error لرفض آخر أمر (للطالب فقط) */
  | { type: "claude-auth"; info: ClaudeAuthInfo; error?: string }
  /** نتيجة «اختبار المفتاح» (للطالب فقط) */
  | { type: "claude-key-test"; result: ClaudeKeyTest; message: string };

/** رسائل الواجهة → الخادم */
export type ClientCommand =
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
      trust?: { decision: TrustDecision; root?: string; mcp?: Record<string, boolean> };
      /** وضع الموافقات (الافتراضي من الإعدادات)؛ بدون قيمة = ask */
      approvalMode?: ApprovalMode;
      planMode?: boolean;
      /** تبدأ لمهمة من لوحة مهام المشروع: تنربط بها، وأول رسالة = المهمة؛ lang = لغة الرسالة */
      task?: { id: string; lang?: "ar" | "en" };
    }
  /** قائمة المجلدات الموثوقة؛ الرد trust-list */
  | { type: "list-trust" }
  /** يغيّر قرار الثقة لمجلد (root من trust-list أو folder-info)؛ الرد trust-list */
  | { type: "set-trust"; root: string; engine?: TrustEngine; decision: TrustDecision; mcp?: Record<string, boolean> }
  /** ينسى قرار الثقة (والموافقات على خوادم MCP): أول جلسة جاية تسأل من جديد؛ الرد trust-list */
  | { type: "forget-trust"; root: string; engine?: TrustEngine }
  /** يعيد تشغيل عملية المحرّك (بعد تغيّر إعدادات المشروع)؛ المحادثة تكمل بنفس الذاكرة */
  | { type: "restart-engine"; sessionId: string }
  | { type: "switch-engine"; sessionId: string; engine: Engine; model?: string }
  /** يغيّر وضع الموافقات للجلسة؛ ينحفظ معها، والطلبات المعلّقة اللي يشملها الوضع الجديد تنحل تلقائياً */
  | { type: "set-approval-mode"; sessionId: string; mode: ApprovalMode }
  | { type: "set-plan-mode"; sessionId: string; enabled: boolean }
  | { type: "execute-plan" | "cancel-plan"; sessionId: string; planId: string }
  | { type: "edit-plan"; sessionId: string; planId: string; text: string }
  /** يغيّر نموذج الجلسة؛ يطبّق من الرسالة الجاية بدون إعادة تشغيل (default = الافتراضي) */
  | { type: "set-model"; sessionId: string; model: string }
  | { type: "get-models"; sessionId: string }
  | { type: "get-effort-options"; sessionId: string }
  | { type: "set-effort"; sessionId: string; effort: ReasoningEffort | null }
  /** يطلب أوامر المحرّك وسكلزه لهذي الجلسة؛ الرد commands (قد يشغّل عملية المحرّك الخاملة إذا ما اشتغلت بعد) */
  | { type: "get-commands"; sessionId: string }
  /** صفحة الاستهلاك (بدون جلسة): النشاط وحدود كل محرّك؛ الرد usage-page (مرتين: فوراً ثم بعد ما ترجع الحدود) */
  | { type: "get-usage-page" }
  /**
   * استنساخ مستودع git إلى parent/name (الرابط https أو ssh فقط، والمجلد غير موجود أو فاضي).
   * الردود للطالب فقط: clone-progress ثم clone-done أو clone-failed. cloneId من الواجهة يربط الردود بالنافذة
   */
  | { type: "clone-repo"; cloneId: string; url: string; parent: string; name: string; branch?: string }
  /** يوقف استنساخاً شغّالاً ويحذف المجلد نصف المستنسخ */
  | { type: "cancel-clone"; cloneId: string }
  /** يطلب الاستهلاك اليوم والأسبوع وحدود الخطة؛ الرد usage-report */
  | { type: "get-usage"; sessionId: string }
  /** /clear: جلسة جديدة بنفس المجلد وبنفس النسخة لو الجلسة نسخة مستقلة؛ القديمة تبقى */
  | { type: "clear-session"; sessionId: string }
  /** يحفظ أنماط الملفات اللي تنسخ للنسخة لمشروع المجلد؛ الرد folder-info (فيه copy.error لو رُفضت الأنماط) */
  | { type: "set-project-config"; path: string; copyFiles: string[] }
  /** يثبّت الحزم داخل نسخة الجلسة (فقط بضغطة المستخدم)؛ الرد install-result */
  | { type: "install-packages"; sessionId: string }
  /** يوقف تثبيت الحزم الشغّال (العملية وأبناءها) */
  | { type: "stop-install"; sessionId: string }
  /** فحوص المشروع: الإعداد (عرض وحفظ)، والتشغيل والإيقاف */
  | { type: "get-checks"; sessionId: string }
  | { type: "set-checks"; sessionId: string; commands: string[]; auto: boolean }
  | { type: "run-checks"; sessionId: string }
  | { type: "stop-checks"; sessionId: string }
  /** مراجعة تغييرات الجلسة بمحرّك ثاني (قراءة فقط)؛ lang = لغة رد المراجِع */
  | { type: "review-changes"; sessionId: string; engine: Engine; scope: ReviewScope; lang?: "ar" | "en" }
  | { type: "cancel-review"; sessionId: string }
  /** قائمة الانتظار: إضافة رسالة (تنرسل بعد الدور الشغّال)، تعديل نصها أو نموذجها، حذف، مسح الكل، وتكملة بعد التوقف */
  | { type: "queue-add"; sessionId: string; text: string; model?: string }
  | { type: "queue-update"; sessionId: string; id: string; text?: string; model?: string }
  | { type: "queue-remove"; sessionId: string; id: string }
  | { type: "queue-clear"; sessionId: string }
  | { type: "queue-resume"; sessionId: string }
  /** «افتح طلب دمج (PR)» بأداة gh حقت المستخدم: تجهيز (بدون أي تغيير)، ثم فتح بعد التأكيد بالعنوان والوصف المعدّلين */
  | { type: "prepare-pr"; sessionId: string }
  | { type: "create-pr"; sessionId: string; draftId: string; title: string; body: string }
  /** لوحة مهام المشروع: عرض، تقسيم الخطة المقترحة لمهام، إضافة، تعديل أو «تمت»، حذف */
  | { type: "get-tasks"; sessionId: string }
  | { type: "plan-to-tasks"; sessionId: string; planId: string }
  | { type: "add-tasks"; sessionId: string; tasks: { title: string; detail?: string }[] }
  | { type: "update-task"; sessionId: string; id: string; title?: string; detail?: string; done?: boolean }
  | { type: "delete-task"; sessionId: string; id: string }
  /** يفحص المجلد قبل نافذة بدء الجلسة؛ الرد folder-info */
  | { type: "inspect-folder"; path: string }
  /** يطلب لوحة التغييرات؛ الرد workspace-changes */
  | { type: "get-changes"; sessionId: string }
  /** «حفظ ودمج»: commit في النسخة برسالة المستخدم ثم دمج في الفرع الأصلي */
  | { type: "merge-workspace"; sessionId: string; message: string }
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
  | { type: "save-summary"; sessionId: string }
  /** clientId: الخادم يرد prompt-ack بنفس المعرّف بعد ما يستلم الرسالة، أو error فيه clientId لو رفضها */
  | { type: "prompt"; sessionId: string; text: string; attachments?: Attachment[]; clientId?: string }
  /** بدون path = مجلد المستخدم الرئيسي؛ path = "" = أعلى مستوى (الأقراص في ويندوز، أو / في غيره) */
  | { type: "list-dir"; path?: string }
  /** نافذة اختيار مجلد أصلية من النظام (ويندوز فقط)؛ initial = مجلد تبدأ منه لو لسا موجود. الرد native-folder */
  | { type: "pick-folder-native"; initial?: string }
  | { type: "approve"; sessionId: string; id: string }
  | { type: "reject"; sessionId: string; id: string; reason?: string }
  /**
   * جواب question-request: لكل سؤال (بنصه) جواب غير فارغ. اختيار واحد = label الخيار،
   * متعدد = labels مفصولة بـ MULTI_ANSWER_SEPARATOR، وإجابة أخرى = النص الحر نفسه
   */
  | { type: "answer"; sessionId: string; id: string; answers: Record<string, string> }
  | { type: "interrupt"; sessionId: string }
  /** يطلب سجل الجلسة المحفوظ؛ الرد حدث history للطالب فقط */
  | { type: "load-history"; sessionId: string }
  /**
   * يحذف الجلسة كلها: يوقف الوكيل ويقتل عملياته، ويحذف النسخة (worktree) وفرعها لو موجودة، ثم ملفات الجلسة (الوصف والسجل والمرفقات).
   * لو في النسخة ملفات ما اندمجت يرد workspace-confirm بعددها، والحذف ما يتم إلا بإعادة الأمر مع confirmFiles = العدد نفسه.
   */
  | { type: "delete-session"; sessionId: string; confirmFiles?: number }
  /** يعيد فحص المحرّكات؛ الرد حدث engines-status يُبث للجميع */
  | { type: "check-engines" }
  /** يفتح طرفية في مجلد عمل الجلسة؛ المسار يحدده الخادم من الجلسة، والواجهة ما ترسل مساراً */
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
  /** يختبر المفتاح المحفوظ بطلب GET /v1/models (مجاني)؛ الرد claude-key-test */
  | { type: "test-claude-key" }
  /** خطأ حصل في الواجهة (window.onerror وunhandledrejection وErrorBoundary)؛ يسجَّل في الخادم بالمصدر ui */
  | { type: "client-log"; level: "warn" | "error"; origin: string; message: string; stack?: string };

/** أقصى عدد طرفيات مفتوحة لكل جلسة */
export const MAX_TERMINALS_PER_SESSION = 4;
/** حد رسالة الإدخال الواحدة للطرفية (لصق نص طويل يتقسّم في الواجهة) */
export const MAX_TERMINAL_INPUT_CHARS = 64 * 1024;
/** حدود حجم الطرفية (أعمدة وصفوف) */
export const TERMINAL_COLS = { min: 2, max: 500 } as const;
export const TERMINAL_ROWS = { min: 1, max: 300 } as const;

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

/** الأحداث اللي تنحفظ في سجل الجلسة وتُعاد للواجهة عند فتحها */
export type HistoryEvent = Extract<
  ServerEvent,
  { type: "user-text" | "assistant-text" | "assistant-thinking" | "tool-use" | "edit-request" | "tool-request" | "question-request" | "shell-changes" | "shell-undone" | "install-result" | "checks-result" | "review-result" | "approval-resolved" | "turn-done" | "error" | "notice" }
> & { sessionId: string };

export const HISTORY_EVENT_TYPES: readonly HistoryEvent["type"][] = [
  "user-text",
  "assistant-text",
  "assistant-thinking",
  "tool-use",
  "edit-request",
  "tool-request",
  "question-request",
  "shell-changes",
  "shell-undone",
  "install-result",
  "checks-result",
  "review-result",
  "approval-resolved",
  "turn-done",
  "error",
  "notice",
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
  if ((READ_REQUEST_TOOLS as readonly string[]).includes(tool)) return (tool !== "Read" && tool !== "NotebookRead") || !!path;
  // الأوامر والشبكة تسأل في الوصول الجزئي
  return false;
}

/** فرع جلسة Kecode: kecode/ ثم معرّف قصير (حروف hex صغيرة فقط) */
export const SESSION_BRANCH = /^kecode\/[0-9a-f]{8}$/;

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

/** الأصول المسموح لها تضمين الواجهة في iframe واستقبال رسائل الانتباه (OLUZA Shell على Tauri/ويندوز) */
export const ALLOWED_PARENT_ORIGINS = ["http://tauri.localhost", "https://tauri.localhost"] as const;

/** أصل أب إضافي للتطوير (KECODE_EXTRA_PARENT_ORIGIN): فقط http://127.0.0.1:<منفذ> أو http://localhost:<منفذ> بالضبط؛ أي قيمة ثانية تُتجاهل */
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
  type: "kecode:attention";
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
