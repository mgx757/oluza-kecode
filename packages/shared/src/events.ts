import type { ArchMap } from "./arch.ts";
import type { SafetyState } from "./safety.ts";
import type { DeployView } from "./deployments.ts";
import type { RunError } from "./runErrors.ts";
import type { PageTest, PageTestDraft } from "./pageTests.ts";
import type { ProjectLink } from "./links.ts";
import type { VisualTarget } from "./visual.ts";
import type { AutomationRule, CiRun } from "./automation.ts";
import type { TeamPlan } from "./team.ts";
import type { AskQuestion, PendingEdit, PendingTool, UsageTotals } from "./chat.ts";
import type { ClaudeAuthInfo, ClaudeKeyTest, CodexAuthInfo, CustomAcpAgentInfo, Engine, EngineCommand, EngineLoginState, EnginePlan, EngineState, EngineStats, EngineStatus, LoginEngine, ModelChoice, PlanLimit, ProjectUsage, UsageWindow } from "./engines.ts";
import type { AppConnectorState, InstructionFile, ToolkitFile, ToolkitItem, VoiceState } from "./toolkit.ts";
import type { ModelProvider } from "./providers.ts";
import type { PrFailure } from "./pr.ts";
import type { GitOverview, GitPull } from "./gitView.ts";
import type { AuditEntry, FolderInfo, MemoryAction, MemoryEntry, MemoryProposalKind, TrustEntry } from "./project.ts";
import type { GitStatus, UpdateInfo } from "./updates.ts";
import type { MediaChunk } from "./media.ts";
import type { AgentSender, ChangedFile, DirEntry, FileRef, ImportableChat, LineEndingsOnly, ReportKind, ReportLang, SessionInfo } from "./session.ts";
import type { CodeFinding, MergeReview, PackageFinding, SecretFinding } from "./merge.ts";
import type { AgentPlanStep, CheckRun } from "./checks.ts";
import type { GithubIssue, ProjectTask, QueuedTask, Reminder, TaskSchedule } from "./tasks.ts";
import type { DelegationMode, DelegationSource, ReviewScope } from "./delegation.ts";
import type { AppControlAction, Preferences } from "./app.ts";
import type { EngineSetupAction } from "./commands.ts";
import type { BrowserConsoleEntry, BrowserElement, BrowserRequest, BrowserShot, BrowserState, SourceMatch } from "./browser.ts";
import type { RemoteEvent } from "./remote.ts";
import type { TaskKind } from "./taskKind.ts";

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
  | { type: "memory-proposal"; sessionId: string; id: string; kind: MemoryProposalKind; text: string; reason?: string; /** للذاكرة العامة */ general?: true; /** محادثة بدون مشروع: لذاكرة هذي المحادثة بس */ chat?: true; /** بدونه: إضافة */ action?: Exclude<MemoryAction, "add">; /** نوع المدخل وقت الاقتراح */ was?: MemoryProposalKind; /** بصمة المدخل وقت الاقتراح: before بدون أسرار، فما يبين منه كل تغيير */ rev?: string; /** المدخل اللي يتعدّل أو ينحذف، ونصه وقت الاقتراح */ entry?: string; before?: string }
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
  /** رد list-import-chats (chats) أو import-chats (done = الجلسات الجديدة، failed = كم ما نفع)، للنافذة اللي طلبت */
  | { type: "import-chats"; chats?: ImportableChat[]; done?: { sessionId: string; title: string }[]; failed?: number; error?: string }
  /** تبويب Git، للنافذة اللي طلبت. fetchError = البيانات صحيحة بس الجلب من GitHub فشل */
  | { type: "git-overview"; sessionId: string; skip: number; overview?: GitOverview; fetchError?: string; error?: string }
  /** رد session-files. more = أكثر من MAX_SESSION_FILES */
  | { type: "session-files"; sessionId: string; files?: string[]; more?: boolean; error?: string }
  | { type: "git-files"; sessionId: string; commit?: string; files?: ChangedFile[]; error?: string }
  | { type: "git-pulls"; sessionId: string; all: boolean; pulls?: GitPull[]; error?: string }
  | { type: "git-runs"; sessionId: string; runs?: CiRun[]; error?: string }
  /** decided = القرار وصل GitHub، والقائمة بعده */
  | { type: "git-deploys"; sessionId: string; view?: DeployView; decided?: { run: number; environment: number; approve: boolean }; error?: string }
  /** started: مهمة الإصلاح بدأت أو تنتظر دورها */
  | { type: "run-errors"; sessionId: string; errors: RunError[] }
  /** اختبارات المشروع. running = الشغّال الحين؛ done = اللي خلص للتو وصورة صفحته */
  | { type: "page-tests"; sessionId: string; scope: string; tests: PageTest[]; running?: string; done?: { id: string; image?: string }; error?: string }
  /** تسجيل الخطوات؛ null = ما فيه */
  | { type: "page-test-draft"; sessionId: string; draft: PageTestDraft | null; error?: string }
  | { type: "safety"; sessionId: string; scope: string; dir: string; state: SafetyState; error?: string; started?: true }
  | { type: "arch-map"; sessionId: string; scope: string; map?: ArchMap; error?: string }
  /** «أصلحه»: بدأت المهمة (أو تنتظر دورها)، أو سبب إنها ما بدأت */
  | { type: "fix-run"; sessionId: string; run: number; error?: string }
  /** رد list-issues (issues) أو add-issues (added = كم مهمة انضافت)، للنافذة اللي طلبت */
  | { type: "issues"; sessionId: string; repo?: string; issues?: GithubIssue[]; added?: number; error?: string }
  /** المهام المجدولة للمشروع (مع كل get-tasks، ومع أي تغيير)؛ error = سبب رفض آخر أمر */
  | { type: "schedules"; sessionId: string; scope: string; dir: string; schedules: TaskSchedule[]; error?: string }
  | { type: "links"; sessionId: string; scope: string; dir: string; links: ProjectLink[]; error?: string }
  | { type: "automations"; sessionId: string; scope: string; dir: string; rules: AutomationRule[]; error?: string }
  /** كل المهام اللي تنتظر دورها (عند الاتصال، ومع كل تغيير) */
  | { type: "task-queue"; waiting: QueuedTask[] }
  /** الحَكَم بدأ يقارن محاولات مهمة أو خلص؛ رأيه يوصل مع tasks، وerror = سبب الفشل */
  | { type: "judge"; scope: string; taskId: string; running: boolean; error?: string }
  /** خطة الفريق لمشروع: جاري التخطيط، أو الخطة المقترحة، أو ما فيه (بدونهما). started = فريق بدأ الحين */
  | { type: "team-plan"; sessionId: string; scope: string; running: boolean; plan?: TeamPlan; started?: string; error?: string }
  /** الوكيل بدأ يكتب ملخص المحادثة أو خلص؛ الملخص يوصل مع memory */
  | { type: "summary-run"; sessionId: string; running: boolean; error?: string }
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
  /** ملفات تعليمات المشروع؛ saved = انحفظ هذا الحين */
  | { type: "instructions"; dir: string; files?: InstructionFile[]; saved?: InstructionFile["name"]; error?: string }
  | { type: "apps"; apps: AppConnectorState[] }
  | { type: "voice-state"; voice: VoiceState }
  | { type: "voice-text"; id: string; text?: string; error?: string }
  /** رد على get-changes: كل ما تغيّر في نسخة الجلسة مقارنة بنقطة البداية */
  | { type: "workspace-changes"; sessionId: string; files: ChangedFile[]; error?: string }
  /** جزء من صورة أو فيديو (رد read-media)، للاتصال اللي طلبه بس */
  | { type: "media-chunk"; sessionId: string; path: string; chunk: MediaChunk }
  /**
   * ذاكرة مشروع الجلسة (ردّاً على get-memory، وتُبث لكل النوافذ بعد أي تغيير). scope = مفتاح المشروع، أو GENERAL_MEMORY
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
  /** ملف العنصر المختار: matches فاضية = ما لقيناه. saved = انحفظ، وhash بصمته الجديدة */
  /** saved = انحفظت الأماكن اللي لها ملف؛ undone = رجعت الملفات */
  | { type: "browser-visual"; sessionId: string; req?: number; targets?: VisualTarget[]; saved?: true; undone?: true; error?: string }
  | { type: "browser-source"; sessionId: string; req?: number; matches?: SourceMatch[]; open?: SourceMatch & { text: string; hash: string }; saved?: { file: string; hash: string }; error?: string }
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
  /** المزوّدون بدون مفاتيحهم؛ savedId أو error لصاحب الطلب بس */
  | { type: "providers"; providers: ModelProvider[]; savedId?: string; error?: string }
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
