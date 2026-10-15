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

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** غير معرّف = المحرّك لا يبلّغ عن التكلفة (يختلف عن 0 اللي يعني مجاني فعلاً) */
  costUsd?: number;
}

/** المحرّك اللي يشغّل الجلسة */
export type Engine = "claude-code" | "codex" | "cursor";

export interface EngineInfo {
  id: Engine;
  label: string;
  /** له محوّل في الخادم */
  available: boolean;
  /** يبلّغ عن التكلفة بالدولار؛ غيره يعمل باشتراك المستخدم فتظهر التكلفة "ضمن اشتراكك" */
  reportsCost: boolean;
  /** ما يُختار إلا لما فحص المحرّكات يقول جاهز (مثلاً لأن بروتوكوله تجريبي ومرتبط بإصدار) */
  requiresReady?: boolean;
}

export const ENGINES: EngineInfo[] = [
  { id: "claude-code", label: "Claude Code", available: true, reportsCost: true },
  { id: "codex", label: "Codex", available: true, reportsCost: false, requiresReady: true },
  { id: "cursor", label: "Cursor", available: false, reportsCost: false },
];

/** حالة جاهزية المحرّك على هذا الجهاز؛ unsupported = مثبّت لكن إصداره أقدم من أقل إصدار مدعوم */
export type EngineState = "ready" | "not-installed" | "needs-login" | "unsupported" | "unknown" | "error";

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
}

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

export type SessionStatus = "idle" | "running" | "awaiting-approval" | "error";

export interface SessionInfo {
  id: string;
  cwd: string;
  engine: Engine;
  status: SessionStatus;
  usage: UsageTotals;
  /** بالملي ثانية */
  createdAt: number;
  /** آخر حدث في الجلسة بالملي ثانية؛ القائمة الجانبية مرتبة به */
  lastActivity: number;
  /** فشلت آخر كتابة للجلسة على القرص: الجلسة شغّالة لكن سجلها ما ينحفظ */
  unsaved?: boolean;
}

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
  | { type: "assistant-text"; sessionId: string; text: string }
  | { type: "tool-use"; sessionId: string; tool: string; summary: string }
  | { type: "edit-request"; sessionId: string; edit: PendingEdit }
  | { type: "tool-request"; sessionId: string; request: PendingTool }
  /** رسالة المستخدم كما وصلت للخادم (تُبث لكل النوافذ وتنحفظ في السجل) */
  | { type: "user-text"; sessionId: string; text: string; files?: FileRef[] }
  /** cancelled = أُلغي الطلب من جهة المحرّك أو بانتهاء الجلسة، لا أن المستخدم رفضه؛ restart = أُلغي لأن الخادم أُعيد تشغيله */
  | { type: "approval-resolved"; sessionId: string; id: string; approved: boolean; cancelled?: boolean; restart?: boolean }
  /** turnCostUsd غير معرّف إذا المحرّك لا يبلّغ عن التكلفة */
  | { type: "turn-done"; sessionId: string; usage: UsageTotals; turnCostUsd?: number }
  | { type: "error"; sessionId?: string; message: string }
  /** سطر توضيحي في سجل الجلسة (مثل: انقطع الدور بإعادة التشغيل، أو تعذّر استئناف ذاكرة المحرّك) */
  | { type: "notice"; sessionId: string; text: string }
  /** رد على load-history: سجل الجلسة كاملاً من القرص، والواجهة تبني منه المحادثة بدل ما عندها */
  | { type: "history"; sessionId: string; events: HistoryEvent[] }
  /** انحذفت الجلسة وملفاتها */
  | { type: "session-deleted"; sessionId: string }
  /** يُرسل مباشرة بعد حدث session لكل جلسة حيّة عند الاتصال؛ أي جلسة معروفة للواجهة وغائبة هنا ضاعت بإعادة تشغيل الخادم */
  | { type: "sync"; sessionIds: string[] }
  /** نتيجة فحص المحرّكات (عند الاتصال وبعد كل check-engines)؛ checkedAt بالملي ثانية */
  | { type: "engines-status"; statuses: EngineStatus[]; checkedAt: number }
  /** رد على list-dir؛ parent فارغ يعني أعلى مستوى (قائمة الأقراص في ويندوز) */
  | { type: "dir-listing"; path: string; parent: string | null; entries: DirEntry[]; error?: string };

/** رسائل الواجهة → الخادم */
export type ClientCommand =
  | { type: "start-session"; cwd: string; engine?: Engine }
  | { type: "prompt"; sessionId: string; text: string; attachments?: Attachment[] }
  /** بدون path = مجلد المستخدم الرئيسي؛ path = "" = أعلى مستوى (الأقراص في ويندوز، أو / في غيره) */
  | { type: "list-dir"; path?: string }
  | { type: "approve"; sessionId: string; id: string }
  | { type: "reject"; sessionId: string; id: string; reason?: string }
  | { type: "interrupt"; sessionId: string }
  /** يطلب سجل الجلسة المحفوظ؛ الرد حدث history للطالب فقط */
  | { type: "load-history"; sessionId: string }
  /** يحذف الجلسة وملفاتها من القرص؛ يُرفض إذا كانت الجلسة تعمل */
  | { type: "delete-session"; sessionId: string }
  /** يعيد فحص المحرّكات؛ الرد حدث engines-status يُبث للجميع */
  | { type: "check-engines" }
  /** خطأ حصل في الواجهة (window.onerror وunhandledrejection وErrorBoundary)؛ يسجَّل في الخادم بالمصدر ui */
  | { type: "client-log"; level: "warn" | "error"; origin: string; message: string; stack?: string };

/** الأحداث اللي تنحفظ في سجل الجلسة وتُعاد للواجهة عند فتحها */
export type HistoryEvent = Extract<
  ServerEvent,
  { type: "user-text" | "assistant-text" | "tool-use" | "edit-request" | "tool-request" | "approval-resolved" | "turn-done" | "error" | "notice" }
> & { sessionId: string };

export const HISTORY_EVENT_TYPES: readonly HistoryEvent["type"][] = [
  "user-text",
  "assistant-text",
  "tool-use",
  "edit-request",
  "tool-request",
  "approval-resolved",
  "turn-done",
  "error",
  "notice",
];

export const EDIT_TOOLS = ["Edit", "MultiEdit", "Write"] as const;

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
