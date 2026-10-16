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
  /** active = النسخة شغّالة؛ merged = حُفظت ودُمجت؛ discarded = حُذفت */
  state?: "active" | "merged" | "discarded";
  /** النسخة انحذفت من برا (عند التحميل)؛ الجلسة تنعرض وما تشتغل */
  missing?: boolean;
}

/** ملف تغيّر (في لوحة التغييرات أو بعد أمر shell) */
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

export interface SessionInfo {
  id: string;
  /** المجلد اللي يشتغل فيه المحرّك فعلياً (مسار الـ worktree، أو المجلد نفسه في direct) */
  cwd: string;
  workspace: WorkspaceInfo;
  /** زر «تثبيت الحزم»: فقط لنسخة شغّالة فيها ملف lock */
  install?: InstallInfo;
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
  /** رسالة المستخدم كما وصلت للخادم (تُبث لكل النوافذ وتنحفظ في السجل) */
  | { type: "user-text"; sessionId: string; text: string; files?: FileRef[] }
  /**
   * cancelled = أُلغي الطلب من جهة المحرّك أو بانتهاء الجلسة، لا أن المستخدم رفضه؛ restart = أُلغي لأن الخادم أُعيد تشغيله.
   * answers = جواب سؤال (نص السؤال ← الجواب)، موجود فقط لما يجاوب المستخدم على question-request
   */
  | { type: "approval-resolved"; sessionId: string; id: string; approved: boolean; cancelled?: boolean; restart?: boolean; answers?: Record<string, string> }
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
  | { type: "sync"; sessionIds: string[]; /** اسم مستخدم النظام لعرضه في القائمة الجانبية */ username?: string }
  /** نتيجة فحص المحرّكات (عند الاتصال وبعد كل check-engines)؛ checkedAt بالملي ثانية */
  | { type: "engines-status"; statuses: EngineStatus[]; checkedAt: number; git?: GitStatus }
  /** رد على list-dir؛ parent فارغ يعني أعلى مستوى (قائمة الأقراص في ويندوز) */
  | { type: "dir-listing"; path: string; parent: string | null; entries: DirEntry[]; error?: string }
  /** رد على inspect-folder (للطالب فقط) */
  | { type: "folder-info"; info: FolderInfo }
  /** رد على get-changes: كل ما تغيّر في نسخة الجلسة مقارنة بنقطة البداية */
  | { type: "workspace-changes"; sessionId: string; files: ChangedFile[]; error?: string }
  /**
   * الإجراء يحتاج تأكيداً ثانياً صريحاً: فيه files ملف تغيّر وما اندمج. الواجهة تعيد الأمر نفسه مع confirmFiles = files.
   * action: discard = «حذف النسخة»، delete = حذف الجلسة مع نسختها
   */
  | { type: "workspace-confirm"; sessionId: string; action: "discard" | "delete"; files: number }
  /** نتيجة «حفظ ودمج» أو «حذف النسخة» (للطالب فقط؛ حالة الجلسة نفسها تجي بحدث session) */
  | { type: "workspace-result"; sessionId: string; action: "merge" | "discard"; ok: boolean; message: string; files?: string[] };

/** رسائل الواجهة → الخادم */
export type ClientCommand =
  /**
   * isolation بدون قيمة = worktree لو المجلد مستودع git، وإلا direct.
   * copyFiles: المشروع ما له إعداد والمستخدم وافق على نسخ هذه الملفات؛ تنحفظ كإعداد للمشروع قبل إنشاء النسخة
   */
  | { type: "start-session"; cwd: string; engine?: Engine; isolation?: Isolation; copyFiles?: string[] }
  /** يحفظ أنماط الملفات اللي تنسخ للنسخة لمشروع المجلد؛ الرد folder-info (فيه copy.error لو رُفضت الأنماط) */
  | { type: "set-project-config"; path: string; copyFiles: string[] }
  /** يثبّت الحزم داخل نسخة الجلسة (فقط بضغطة المستخدم)؛ الرد install-result */
  | { type: "install-packages"; sessionId: string }
  /** يوقف تثبيت الحزم الشغّال (العملية وأبناءها) */
  | { type: "stop-install"; sessionId: string }
  /** يفحص المجلد قبل نافذة بدء الجلسة؛ الرد folder-info */
  | { type: "inspect-folder"; path: string }
  /** يطلب لوحة التغييرات؛ الرد workspace-changes */
  | { type: "get-changes"; sessionId: string }
  /** «حفظ ودمج»: commit في النسخة برسالة المستخدم ثم دمج في الفرع الأصلي */
  | { type: "merge-workspace"; sessionId: string; message: string }
  /** «حذف النسخة»؛ confirmFiles = عدد الملفات غير المدموجة اللي أكّدها المستخدم (بعد workspace-confirm) */
  | { type: "discard-workspace"; sessionId: string; confirmFiles?: number }
  /**
   * يرجّع الملفات لحالتها قبل أمر shell (id = معرّف بطاقة shell-changes).
   * بدون acknowledged: الخادم ما يتراجع، يرد shell-undo-confirm بالملفات اللي تغيّرت بعد الأمر.
   * مع acknowledged (الملفات اللي شافها المستخدم في التأكيد): يتراجع، ولو تغيّر ملف ثاني من بعدها يرد تأكيد جديد.
   */
  | { type: "undo-shell"; sessionId: string; id: string; acknowledged?: string[] }
  | { type: "prompt"; sessionId: string; text: string; attachments?: Attachment[] }
  /** بدون path = مجلد المستخدم الرئيسي؛ path = "" = أعلى مستوى (الأقراص في ويندوز، أو / في غيره) */
  | { type: "list-dir"; path?: string }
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
   * يحذف الجلسة وملفاتها من القرص؛ يُرفض إذا كانت الجلسة تعمل.
   * لو نسختها (worktree) لسا موجودة لازم worktree: keep = تبقى النسخة وفرعها، discard = تنحذف (بنفس تأكيد «حذف النسخة»)
   */
  | { type: "delete-session"; sessionId: string; worktree?: "keep" | "discard"; confirmFiles?: number }
  /** يعيد فحص المحرّكات؛ الرد حدث engines-status يُبث للجميع */
  | { type: "check-engines" }
  /** خطأ حصل في الواجهة (window.onerror وunhandledrejection وErrorBoundary)؛ يسجَّل في الخادم بالمصدر ui */
  | { type: "client-log"; level: "warn" | "error"; origin: string; message: string; stack?: string };

/** الأحداث اللي تنحفظ في سجل الجلسة وتُعاد للواجهة عند فتحها */
export type HistoryEvent = Extract<
  ServerEvent,
  { type: "user-text" | "assistant-text" | "tool-use" | "edit-request" | "tool-request" | "question-request" | "shell-changes" | "shell-undone" | "install-result" | "approval-resolved" | "turn-done" | "error" | "notice" }
> & { sessionId: string };

export const HISTORY_EVENT_TYPES: readonly HistoryEvent["type"][] = [
  "user-text",
  "assistant-text",
  "tool-use",
  "edit-request",
  "tool-request",
  "question-request",
  "shell-changes",
  "shell-undone",
  "install-result",
  "approval-resolved",
  "turn-done",
  "error",
  "notice",
];

export const EDIT_TOOLS = ["Edit", "MultiEdit", "Write"] as const;

/** أدوات تشغّل أوامر shell (Claude: Bash وPowerShell، وCodex: Shell)؛ نأخذ لقطة قبلها وبعدها */
export const SHELL_TOOLS = ["Bash", "PowerShell", "Shell"] as const;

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
