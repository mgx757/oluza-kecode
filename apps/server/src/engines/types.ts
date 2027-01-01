import type { Engine, EngineCommand, ModelChoice, PlanLimit, ReasoningEffort } from "@seework/shared";
import type { ScopedLogger } from "../log.js";
import type { HookDef } from "../projectHooks.js";

/** نهاية أداة كما يبلّغ عنها المحرّك: حالة الخروج بس (المخرجات ما تنحفظ) */
export interface ToolResult {
  exitCode?: number;
  failed?: boolean;
  /** آخر جزء من مخرجات أداة فشلت (لكشف الأخطاء المعروفة)؛ ما ينحفظ ولا ينكتب في السجل */
  output?: string;
}

/** مرفق انحفظ على القرص بواسطة Session (الحفظ منطق مشترك، والمحوّل يقرر كيف يعرّف المحرّك به) */
export interface SavedAttachment {
  name: string;
  mime: string;
  /** User-selected text supplied inline to a planning turn without filesystem tools. */
  text?: string;
  /** المسار الكامل للملف المحفوظ */
  path: string;
}

/**
 * تغيير ملف واحد كما يقترحه محرّك يعطي التغييرات بصيغة موحّدة (مثل Codex و Cursor ACP).
 * Session يقرأ المحتوى الحالي بنفسه ويحسب منه المحتوى بعد التعديل، ما يعتمد على المحرّك في before.
 */
export type EditProposal = {
  /** مسار الملف، نسبي لمجلد المشروع أو مطلق داخله */
  filePath: string;
  /** لو التغيير ينقل الملف: المسار الجديد (يُتحقق منه بنفس حماية المسارات) */
  movePath?: string;
} & (
  | { /** المحتوى كاملاً بعد التعديل */ change: "content"; after: string }
  | { /** unified diff يُطبَّق على المحتوى الحالي؛ لو ما انطبق يُعرض خاماً */ change: "patch"; diff: string }
  | { change: "delete" }
);

/**
 * طلب إذن يرسله المحوّل قبل تنفيذ أي أداة تكتب أو تشغّل شيئاً.
 * في الحالتين Session هو الذي يتحقق من المسار ويبني الـ diff، لا المحوّل.
 */
export interface CloseOptions {
  /** موعد نهائي (Date.now()) للإغلاق الهادئ؛ يشترك فيه كل الجلسات عند إطفاء الخادم */
  deadline?: number;
}

export type ApprovalRequest = { origin?: { sessionId?: string; subagentId?: string } } & (
  | {
      kind: "tool";
      /** اسم الأداة كما يسميها المحرّك؛ أدوات التعديل بصيغة Claude (EDIT_TOOLS) تظهر كطلب تعديل مع diff */
      tool: string;
      input: Record<string, unknown>;
      /** كتابة في طرفية شغّالة، مو أمر جديد */
      stdin?: true;
      /** بطاقة دايماً، حتى في الوصول الكامل (حذف ما يرجع من التطبيق نفسه) */
      always?: true;
      /**
       * معرّف استدعاء الأداة عند المحرّك (tool_use_id في Claude، itemId في Codex).
       * نفس المعرّف يرجع في host.onToolDone لما تنتهي الأداة، فيربط Session الموافقة بنهاية التنفيذ
       * (مثلاً لقطة الملفات قبل أمر shell وبعده).
       */
      callId?: string;
      /** يُطلق عند إلغاء الطلب من جهة المحرّك (مثلاً إيقاف الدور) */
      signal: AbortSignal;
    }
  | {
      /**
       * تعديل ملف أو أكثر كوحدة وحدة: بطاقة وحدة في الواجهة، والقرار يشمل كل الملفات.
       * لو أي ملف خارج مجلد المشروع يُرفض الطلب كاملاً تلقائياً.
       */
      kind: "edit";
      files: EditProposal[];
      signal: AbortSignal;
    });

/** قرار المستخدم. لو أعطى سبباً للرفض يرجع للوكيل. */
export type ApprovalDecision =
  | { approved: true; /** المدخلات النهائية للأداة (يقدر المستخدم يعدّلها مستقبلاً) */ input: Record<string, unknown> }
  | { approved: false; reason?: string };

/**
 * استخدام الجلسة كما يبلّغ عنه المحرّك، تراكمياً منذ start() على هذا المحوّل
 * (إذا أعاد المحوّل تشغيل عمليته يجمع ما قبلها بنفسه). Session يضيف عليه ما انحفظ قبل إعادة تشغيل الخادم.
 * كل الحقول اختيارية: بعض المحرّكات ما تعطي التكلفة أو بعض أنواع التوكنات.
 */
export interface EngineUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  costUsd?: number;
}

/** نتيجة دور واحد؛ Session يحسب منها تكلفة الدور ويحدّث مجاميع الجلسة */
export interface TurnResult {
  /** Completed proposal only, never a progress checklist or interrupted response. */
  plan?: string;
  /** غير موجود = المحرّك ما بلّغ عن استخدام لهذا الدور، فتبقى المجاميع كما هي */
  usage?: EngineUsage;
  /** الدور انتهى بخطأ من المحرّك (لا تنهار الجلسة، فقط يُبلَّغ المستخدم) */
  isError: boolean;
  /** Original engine error for diagnostics and presentation. */
  errorMessage?: string;
  errorCode?: string;
  /** المحوّل متأكد إن الخطأ من الاتصال (true) أو مو منه (false)؛ بدونه ينعرف من نص الخطأ */
  network?: boolean;
  /** النماذج اللي اشتغلت فعلاً في هذا الدور (معرّفاتها الكاملة)، لو المحرّك يبلّغ عنها */
  models?: string[];
}

/** صورة أو فيديو من المحرّك نفسه: بياناته base64، أو ملف حفظه المحرّك برا المشروع */
export type EngineMedia = { data: string } | { path: string };

/**
 * ما يقدمه Session للمحوّل. المحوّل يحوّل أحداث محرّكه إلى هذه الاستدعاءات فقط،
 * وSession هو الذي يبني ServerEvent ويدير الحالة والموافقات.
 */
export interface EngineHost {
  onText(text: string, errorCode?: string): void;
  /**
   * جزء من نص ينكتب الحين، قبل ما يوصل كاملاً في onText. first = أول جزء من نص جديد.
   * للعرض بس: محوّل ما يناديها يشتغل كما هو، والمحفوظ دائماً نص onText
   */
  onTextDelta?(delta: string, first: boolean): void;
  /** تفكير النموذج أو ملخّص استدلاله، لو المحرّك يرسله */
  onThinking?(text: string): void;
  onToolUse(tool: string, summary: string): void;
  /** المحرّك ولّد صورة، أو أداة MCP رجّعتها: تنعرض في المحادثة. الصور اللي يقرأها الوكيل من ملف ما تنرسل هنا */
  onMedia?(media: EngineMedia): void;
  /** الأداة callId تقرأ هذا الملف كامل (مو جزء منه)؛ تنحسب لما تخلص بنجاح */
  onFileRead?(callId: string, file: string): void;
  /**
   * يعلّق المحرّك حتى يقرر المستخدم. Session هو الذي يتحقق من المسار ويبني الـ diff
   * ويرسل الطلب للواجهة؛ المحوّل لا يكتب أي شيء قبل أن تُحل هذه الوعدة بالموافقة.
   */
  requestApproval(req: ApprovalRequest): Promise<ApprovalDecision>;
  /**
   * انتهى تنفيذ أداة (نجحت أو فشلت أو انرفضت). callId نفس المعرّف في ApprovalRequest.callId،
   * ويُستدعى من الحدث الرسمي للمحرّك (tool_result في Claude، item/completed في Codex). معرّف ما نعرفه يُتجاهل.
   */
  onToolDone(callId: string, result?: ToolResult): void;
  onTurnDone(result: TurnResult): void;
  /** استخدام المحرّك وسط الدور (تراكمي مثل TurnResult.usage)، لو يبلّغ عنه قبل النهاية: لسقف التكلفة */
  onUsage?(usage: EngineUsage): void;
  /** المحرّك يعيد الاتصال بنفسه وسط الدور (true)، أو رجع (false) */
  onNetwork?(waiting: boolean): void;
  /** خطأ يوقف الجلسة: انقطاع الاتصال بالمحرّك، أو طيحان عمليته الجانبية */
  onError(message: string): void;
  /** انتهى تشغيل المحرّك (طبيعياً أو بخطأ)؛ ترفض الجلسة أي موافقات معلّقة */
  onEnded(): void;
  /**
   * معرّف جلسة المحرّك نفسه (session_id في Claude، thread/session في Codex وCursor).
   * المحوّل يبلّغ عنه أول ما يعرفه وكل ما تغيّر؛ Session يحفظه ويرجّعه كـ resumeId بعد إعادة تشغيل الخادم.
   */
  onEngineSessionId(id: string): void;
  /**
   * تعذّر استئناف resumeId (المحرّك ما لقى جلسته)، فبدأ المحوّل جلسة جديدة في نفس المجلد
   * وأعاد إرسال الرسالة المعلّقة. Session يكتب سطراً توضيحياً في السجل: ذاكرة المحرّك ضاعت لكن السجل باقٍ.
   */
  onResumeFailed(reason: string): void;
  /** سطر تنبيه في المحادثة (مو كلام الوكيل)، مثل إعدادات مشروع يقرأها المحرّك بنفسه. نفس النص ما يتكرر في الجلسة */
  onNotice?(text: string): void;
  /** المحرّك لخّص المحادثة (بطلب المستخدم أو لحاله)؛ الأرقام توكن، لو انعرفت */
  onCompacted?(before?: number, after?: number): void;
  /** قائمة نماذج المحرّك لما تنعرف (Claude: supportedModels بعد أول تشغيل) */
  onModels?(models: ModelChoice[]): void;
  /** النموذج المختار ما يشتغل بالاتصال الحالي، فكمّل المحوّل بغيره؛ text = السطر اللي ينعرض في المحادثة */
  onModelReplaced?(model: string, text: string): void;
  /** حجم السياق بعد آخر نداء للنموذج، وأقصى حجم له (لو انعرف)، بالتوكن */
  onContext?(used: number, window?: number): void;
  onEffortOptionsChanged?(): void;
  /** تغيّرت أوامر المحرّك أثناء الجلسة (سكل جديد، أو لما توصل رسالة init بقائمة أدق) */
  onCommands?(commands: EngineCommand[]): void;
}

/** أداة من خادم MCP حق المستخدم كما يعلنها */
export interface McpBridgeTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}
/** خوادم MCP عبر وسيط SeeWork (mcpGate.ts) لمحرّك داخل العملية: المفاتيح تبقى عنده، وكل استدعاء له بطاقة موافقة */
export interface McpBridge {
  names(): string[];
  /** ما يرمي: خادم ما اتصل = بدون أدوات، والمستخدم يوصله السبب */
  tools(name: string): Promise<McpBridgeTool[]>;
  call(name: string, tool: string, args: unknown, signal: AbortSignal): Promise<{ content: unknown[]; isError?: boolean; structuredContent?: unknown }>;
}

export interface EngineStartOptions {
  planMode?: boolean;
  /** مجلد المشروع الذي يعمل المحرّك داخله */
  cwd: string;
  /** مجلد المرفقات (خارج المشروع)؛ يلزم السماح للمحرّك بقراءته */
  uploadsDir: string;
  /** مسجّل مربوط بمصدر المحرّك (engine:…) وبمعرّف الجلسة؛ سجّل به كل خطأ ومخرجات stderr */
  log: ScopedLogger;
  /**
   * معرّف جلسة محرّك سابقة (من onEngineSessionId) نطلب استئنافها بذاكرتها عند أول تشغيل فعلي.
   * إذا فشل الاستئناف يبدأ المحوّل جلسة جديدة ويستدعي host.onResumeFailed بدل ما يطيح.
   */
  resumeId?: string;
  /** resumeId محادثة مستوردة من خارج SeeWork: نكمل على تفريعة منها، والأصل ما ينكتب فيه */
  fork?: boolean;
  /** النموذج المختار عند التشغيل؛ بدون قيمة = افتراضي المحرّك */
  model?: string;
  effort?: ReasoningEffort | null;
  /**
   * إعدادات المشروع (مجلد موثوق): تُستدعى عند كل تشغيل لعملية المحرّك، فتغيّر الثقة يطبّق من التشغيل الجاي.
   * null = بدون إعدادات المشروع. المحرّكات اللي ما تدعمها تتجاهلها
   */
  project?: () => ProjectLaunch | null;
  /**
   * المجلد موثوق (قرار الثقة في projectTrust.ts)؛ يُستدعى عند كل تشغيل لعملية المحرّك.
   * OpenCode بدونه أو بـ false يشتغل بدون إعدادات المشروع وإضافاته وخوادم MCP حقته
   */
  projectTrusted?: () => boolean;
  /**
   * ذاكرة المشروع من SeeWork (projectMemory.ts): نص جاهز ينضاف لتعليمات المحرّك عند تشغيل جلسة؛ "" = ما فيه.
   * من مجلد بيانات SeeWork (مو من المستودع)، فما يحتاج قرار الثقة
   */
  memory?: () => string;
  /**
   * نقل سياق المحادثة بعد تبديل المحرّك: المحوّل يناديها لما يبني الرسالة اللي ينرسلها للمحرّك (بعد ما يعرف هل انستأنفت
   * جلسته) ويحط النص قبل رسالة المستخدم. ترجع النص مرة وحدة بس، وبعدها "" (آمن تناديها مع كل رسالة)
   */
  handoff?: () => string;
  /**
   * أدوات SeeWork للوكيل (خادم MCP اسمه seework): delegate وrun_checks وupdate_plan وأدوات العمليات. تُستدعى عند كل تشغيل
   * لعملية المحرّك (الإعداد العام يطبّق من التشغيل الجاي). null أو غيابها = بدون الخادم.
   * وضع التخطيط ما يعرضها أبداً (القراءة فقط)، والوكيل الفرعي ما ياخذها (عمق واحد)
   */
  seeworkTools?: () => SeeWorkTools | null;
  /** خوادم MCP اللي أضافها المستخدم (mcpServers.ts)؛ مو في التخطيط. Claude وCodex بس، والباقين عبر الوسيط (DelegateStdio.gates) */
  mcpServers?: () => McpLaunch[];
  /**
   * فحوص المشروع لمحرّك HUOM، يتحقق بها قبل ما ينهي رده. ready = المستخدم اعتمد أوامرها؛
   * looped = الفحص والإصلاح بعد الدور شغّالين للمشروع، فما نكررها داخله. null = ما فيه مشروع (محادثة سريعة)
   */
  projectChecks?: () => { ready: boolean; looped: boolean } | null;
  /** نفس الخوادم لمحرّك HUOM، بدون ما توصله مفاتيحها */
  mcpBridge?: McpBridge;
  /** محادثة المساعد العائم: محرّك HUOM يعرض فيها أدوات إدارة التطبيق بس، بدون ملفات ولا أوامر */
  appOnly?: boolean;
  /** أسرار المشروع اللي المستخدم سمح للوكيل فيها: تنضاف لبيئة عملية المحرّك عند كل تشغيل */
  projectEnv?: () => Record<string, string>;
  /** أقصى سياق اختاره المستخدم بالتوكنز؛ 0 = حد النموذج */
  contextLimit?: () => number;
  /**
   * القراءة اللي المحرّك يسمح بها لنفسه بدون طلب: لو تذكر ملف أسرار أو مفتاح (isSensitiveRead) لازم تمر على requestApproval.
   * false = وضع الوصول الكامل بس؛ غيابها = true. المحرّكات اللي ما تقدر تعترض قراءتها تتجاهلها
   */
  askSensitiveReads?: () => boolean;
  /** قائمة المواقع في سياسة المشروع شغّالة: Claude يفتح مواقع توثيق معروفة بدون طلب، فنخليه يسأل عنها كلها */
  askWebFetch?: () => boolean;
}

/** مخطط مدخلات أداة (JSON Schema): كائن بخصائص بسيطة (نص، رقم، منطقي، قائمة، enum) */
export interface SeeWorkToolSchema {
  type: "object";
  properties: Record<string, SeeWorkToolProp>;
  required?: readonly string[];
  additionalProperties: false;
}
export type SeeWorkToolProp =
  | { type: "string"; description: string; enum?: readonly string[] }
  | { type: "number"; description: string }
  | { type: "integer"; description: string }
  | { type: "boolean"; description: string }
  | { type: "array"; description: string; items: SeeWorkToolProp }
  | { type: "object"; description: string; properties: Record<string, SeeWorkToolProp>; required: readonly string[]; additionalProperties: false };

/** أداة من أدوات SeeWork كما تنعرض للنموذج */
/** نتيجة أداة: نص، وصور اختيارية (base64، مثل لقطة preview_screenshot) */
export interface SeeWorkToolResult {
  text: string;
  isError: boolean;
  images?: { data: string; mimeType: "image/png" | "image/jpeg" }[];
}

export interface SeeWorkToolSpec {
  /** اسمها داخل خادم seework (عند Claude: mcp__seework__<name>) */
  name: string;
  description: string;
  inputSchema: SeeWorkToolSchema;
}

/**
 * أدوات SeeWork كما يعرضها المحوّل لوكيله: خادم MCP اسمه seework. كل استدعاء يتنفّذ في SeeWork نفسه، وأي شي يحتاج موافقة
 * (تفويض، تشغيل أمر) يطلع بطاقته من الجلسة، فالمحوّل يسمح للأداة تلقائياً بدون بطاقة ثانية
 */
/** خادم MCP جاهز للتشغيل، ومعه مفاتيحه: ما ينكتب في السجل */
export type McpLaunch = { name: string } & ({ url: string; headers: Record<string, string> } | { command: string; args: string[]; env: Record<string, string> });

export interface SeeWorkTools {
  tools: SeeWorkToolSpec[];
  /** ينفّذ الأداة ويرجع النص للوكيل؛ ما يرمي. signal = الوكيل ترك الانتظار أو انقطع */
  call(name: string, args: unknown, signal: AbortSignal): Promise<SeeWorkToolResult>;
  /** خادم MCP محلي (stdio) للمحرّكات اللي تشغّل خوادمها بنفسها (Codex ووكلاء ACP)؛ null = ما يتوفر */
  stdio?(): DelegateStdio | null;
}

/** أمر تشغيل خادم MCP المحلي (seework-mcp.mjs) ومتغيّراته: العنوان والرمز بس */
export interface DelegateStdio {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** مهلة نتيجة الأداة بالثواني (مهلة التفويض + هامش) */
  timeoutSec: number;
  /** خوادم MCP حقت المستخدم وتطبيقاته، بأسمائها بس: نفس الأمر مع SEEWORK_MCP_SERVER، وSeeWork هو اللي يتصل فيها (mcpGate.ts) */
  gates?: string[];
}

/** تشغيل Claude بإعدادات مشروع موثوق (projectTrust.ts) */
export interface ProjectLaunch {
  /** المجلد النظيف: .claude/{skills,agents,commands} منقّاة، بدون أي settings.json ولا .mcp.json */
  configRoot: string;
  /** خوادم .mcp.json الموافَق عليها بأمرها الحالي (بصيغة mcpServers في SDK) */
  mcpServers: Record<string, Record<string, unknown>>;
  /** hooks المشروع الموافَق عليها (projectHooks.ts) */
  hooks?: HookDef[];
  /** CLAUDE.md اللي يحمّلها Claude بنفسه مع "project": نستبعدها لأن SeeWork يقرأ CLAUDE.md بنفسه */
  claudeMdExcludes: string[];
}

/**
 * الواجهة الموحّدة لكل المحرّكات (Claude، Codex، Cursor).
 * تناسب مكتبة داخل نفس العملية (Agent SDK) أو عملية جانبية تتكلم JSON-RPC:
 * المحوّل يملك العملية، ويبلّغ عن طيحانها عبر host.onError ثم host.onEnded.
 */
export interface EngineAdapter {
  loadModels?(): Promise<void>;
  /** Discard the previous process and its tool configuration before changing modes. */
  setPlanMode?(enabled: boolean): Promise<void>;
  readonly id: Engine;
  /** المحرّك يبلّغ عن التكلفة؛ إذا false تبقى التكلفة غير متوفرة في الواجهة بدل ما تظهر 0 */
  readonly reportsCost: boolean;
  /** يجهّز المحرّك لمجلد المشروع؛ يجوز تأجيل التشغيل الفعلي إلى أول رسالة */
  start(options: EngineStartOptions, host: EngineHost): void;
  /** يرسل رسالة المستخدم (ومعها المرفقات المحفوظة) ويبدأ دوراً جديداً */
  send(text: string, attachments: SavedAttachment[]): void;
  /**
   * توجيه: يدخل الرسالة في الدور الشغّال (caps.steer). true = المحرّك أكّد استلامها داخل الدور؛
   * false أو خطأ = ما وصلت، والجلسة ترجعها لقائمة الانتظار. ما يبدأ دوراً جديداً ولا يحفظها عنده لدور بعده
   */
  steer?(text: string, attachments: SavedAttachment[]): Promise<boolean>;
  /**
   * سبب يمنع تشغيل المحرّك الحين (مثلاً Claude بطريقة المفتاح وما فيه مفتاح محفوظ)؛ null = جاهز.
   * الجلسة تسأله قبل ما تقبل الرسالة، فترفضها برسالة واضحة بدل ما تنكتب وما تشتغل
   */
  blocked?(): string | null;
  /**
   * سبب رفض رسالة بعينها قبل ما تنكتب في السجل (مثل أمر يحتاج طرفية المحرّك نفسها)؛ null = مقبولة.
   * الواجهة تفحص نفس الشي، والخادم يعيده لأن أي عميل معه الرمز يقدر يرسل نصاً مباشرة
   */
  rejectInput?(text: string, attachments: number): string | null;
  /** مثل blocked بس يحتاج فحص غير متزامن (مثلاً قراءة إعدادات المحرّك)؛ الجلسة تنتظره قبل ما تقبل الرسالة */
  preflight?(): Promise<string | null>;
  /** يوقف الدور الحالي دون إنهاء الجلسة */
  interrupt(): Promise<void>;
  /**
   * ينهي المحرّك ويحرر موارده (ويقتل العملية الجانبية إن وجدت). محوّل يعطي العملية فرصة تخرج بهدوء
   * يرجع وعداً ينتهي بعد خروجها أو قتلها؛ من يحتاج العملية ميتة (حذف مجلدها) ينتظره.
   */
  close(opts?: CloseOptions): void | Promise<void>;
  /**
   * يغيّر النموذج للرسائل الجاية بدون إعادة تشغيل الجلسة (undefined = الافتراضي).
   * غير موجود = المحرّك ما يدعم تغيير النموذج بعد.
   */
  setModel?(model: string | undefined): void;
  /** Changes apply before the next new turn. */
  setEffort?(effort: ReasoningEffort | null): void;
  effortOptions?(): readonly ReasoningEffort[] | undefined;
  loadEffortOptions?(): Promise<void>;
  /**
   * أوامر المحرّك وسكلزه الصالحة للإرسال كنص من الواجهة (بدون أوامر الطرفية). قد تشغّل عملية المحرّك الخاملة
   * إن ما اشتغلت (بدون ما ترسل شي للنموذج). غير موجودة = المحرّك ما يعطي قائمة.
   */
  commands?(): Promise<EngineCommand[]>;
  /** عملية المحرّك شغّالة الحين (تغيّر إعدادات المشروع ما يطبّق عليها إلا بإعادة التشغيل) */
  engineRunning?(): boolean;
  /**
   * يقفل عملية المحرّك الحالية بدون إنهاء الجلسة: الرسالة الجاية تشغّل عملية جديدة (بالإعدادات الجديدة)
   * وتستأنف نفس المحادثة. الجلسة ما تناديها والدور شغّال
   */
  restart?(): Promise<void>;
  /** تغيّر مفتاح المحرّك المحفوظ في SeeWork */
  credentialsChanged?(): Promise<void>;
  /** قائمة النماذج بدون محادثة ولا رسالة (خادم مؤقت ينقفل بعدها)؛ null = ما وصلت */
  probeModels?(log: ScopedLogger, signal: AbortSignal): Promise<ModelChoice[] | null>;
  /** حدود خطة الاشتراك (null = ما تنطبق، مثل مفتاح API). غير موجودة = المحرّك ما يعطيها */
  planUsage?(): Promise<{ subscription: string | null; limits: PlanLimit[] } | null>;
}
