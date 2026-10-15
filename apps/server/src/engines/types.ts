import type { Engine, UsageTotals } from "@kecode/shared";

/** مرفق انحفظ على القرص بواسطة Session (الحفظ منطق مشترك، والمحوّل يقرر كيف يعرّف المحرّك به) */
export interface SavedAttachment {
  name: string;
  mime: string;
  /** المسار الكامل للملف المحفوظ */
  path: string;
}

/** طلب إذن يرسله المحوّل قبل تنفيذ أي أداة تكتب أو تشغّل شيئاً */
export interface ApprovalRequest {
  /** اسم الأداة كما يسميها المحرّك؛ أدوات التعديل (EDIT_TOOLS) تظهر كطلب تعديل مع diff */
  tool: string;
  input: Record<string, unknown>;
  /** يُطلق عند إلغاء الطلب من جهة المحرّك (مثلاً إيقاف الدور) */
  signal: AbortSignal;
}

/** قرار المستخدم. الرفض يحمل سبباً يعود للوكيل ليعدّل مساره */
export type ApprovalDecision =
  | { approved: true; /** المدخلات النهائية للأداة (يقدر المستخدم يعدّلها مستقبلاً) */ input: Record<string, unknown> }
  | { approved: false; reason: string };

/** نتيجة دور واحد؛ usage تراكمي على مستوى الجلسة، و Session يحسب منه تكلفة الدور */
export interface TurnResult {
  usage: UsageTotals;
  /** الدور انتهى بخطأ من المحرّك (لا تنهار الجلسة، فقط يُبلَّغ المستخدم) */
  isError: boolean;
}

/**
 * ما يقدمه Session للمحوّل. المحوّل يحوّل أحداث محرّكه إلى هذه الاستدعاءات فقط،
 * وSession هو الذي يبني ServerEvent ويدير الحالة والموافقات.
 */
export interface EngineHost {
  onText(text: string): void;
  onToolUse(tool: string, summary: string): void;
  /**
   * يعلّق المحرّك حتى يقرر المستخدم. Session هو الذي يتحقق من المسار ويبني الـ diff
   * ويرسل الطلب للواجهة؛ المحوّل لا يكتب أي شيء قبل أن تُحل هذه الوعدة بالموافقة.
   */
  requestApproval(req: ApprovalRequest): Promise<ApprovalDecision>;
  onTurnDone(result: TurnResult): void;
  /** خطأ يوقف الجلسة (انقطاع المحرّك مثلاً) */
  onError(message: string): void;
  /** انتهى تشغيل المحرّك (طبيعياً أو بخطأ)؛ ترفض الجلسة أي موافقات معلّقة */
  onEnded(): void;
}

export interface EngineStartOptions {
  /** مجلد المشروع الذي يعمل المحرّك داخله */
  cwd: string;
  /** مجلد المرفقات (خارج المشروع)؛ يلزم السماح للمحرّك بقراءته */
  uploadsDir: string;
}

/** الواجهة الموحّدة لكل المحرّكات (Claude Code، Codex، Cursor) */
export interface EngineAdapter {
  readonly id: Engine;
  /** يجهّز المحرّك لمجلد المشروع؛ يجوز تأجيل التشغيل الفعلي إلى أول رسالة */
  start(options: EngineStartOptions, host: EngineHost): void;
  /** يرسل رسالة المستخدم (ومعها المرفقات المحفوظة) ويبدأ دوراً جديداً */
  send(text: string, attachments: SavedAttachment[]): void;
  /** يوقف الدور الحالي دون إنهاء الجلسة */
  interrupt(): Promise<void>;
  /** ينهي المحرّك ويحرر موارده */
  close(): void;
}
