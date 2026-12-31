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
export const MODEL_FALLBACK_TEXT = "فأُكملت المحادثة بـ";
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
