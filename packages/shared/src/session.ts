import type { UsageTotals } from "./chat.ts";
import type { Engine, ReasoningEffort } from "./engines.ts";
import type { PrAutoFix, PrStatus } from "./pr.ts";
import type { InstallInfo, SessionProblem } from "./project.ts";
import type { ChecksRunning, DelegationRunning } from "./delegation.ts";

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
  /** محادثة المساعد العائم (سريعة دائماً): وكيلها ياخذ دور إدارة التطبيق */
  assistant?: true;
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
 * partial = يقرأ ويبحث لحاله، ويعدّل لحاله في نسخة المحادثة بس. في مجلد المشروع نفسه كل تعديل يسأل، والأوامر تسأل دائماً؛
 * full = كل شي بدون سؤال.
 */
export type ApprovalMode = "partial" | "full";

export const APPROVAL_MODES: readonly { id: ApprovalMode; label: string; hint: string }[] = [
  { id: "partial", label: "وصول جزئي", hint: "يقرأ تلقائياً، ويعدّل تلقائياً في نسخة المحادثة. إذا كان يعمل في مجلد مشروعك نفسه فيسألك قبل كل تعديل. والأوامر والملفات الحساسة تحتاج إلى موافقتك." },
  { id: "full", label: "وصول كامل", hint: "تمر كل التعديلات والأوامر والشبكة بدون سؤال، حتى خارج المجلد. مثل الوصول الكامل في Claude وCodex." },
];

export const DEFAULT_APPROVAL_MODE: ApprovalMode = "partial";

export const isApprovalMode = (v: unknown): v is ApprovalMode => v === "partial" || v === "full";

/** قيمة محفوظة أو من واجهة أقدم. «ask» (يسأل دائماً) انشال وصار جزئي؛ null = قيمة ما نعرفها */
export const toApprovalMode = (v: unknown): ApprovalMode | null => (v === "ask" ? "partial" : isApprovalMode(v) ? v : null);

/** مرفق كما يُحفظ في سجل الجلسة: الاسم والمسار فقط، والملف نفسه يبقى في مجلد المرفقات */
export interface FileRef {
  name: string;
  path: string;
  /** الملف ما عاد موجوداً على القرص (يحددها الخادم عند تحميل السجل) */
  missing?: boolean;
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

/** محادثة Claude Code أو Codex أو OpenCode من خارج SeeWork، تنفع للاستيراد */
export interface ImportableChat {
  engine: Extract<Engine, "claude-code" | "codex" | "opencode">;
  id: string;
  title: string;
  cwd: string;
  /** مجلدها موجود على الجهاز */
  folder: boolean;
  /** آخر تعديل */
  at: number;
  bytes: number;
  /** موجودة في SeeWork من قبل */
  imported?: true;
}
export const MAX_IMPORT_CHATS = 50;

export const emptyUsage = (): UsageTotals => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
});

/** رسالة انتباه من الواجهة للإطار الأب: أعداد فقط، بدون أسماء ملفات أو مسارات أو محتوى */
export interface AttentionMessage {
  type: "seework:attention";
  pending: number;
  working: boolean;
}
