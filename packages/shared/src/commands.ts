import type { VisualEdit } from "./visual.ts";
import type { AutomationInput } from "./automation.ts";
import type { TeamStartStep } from "./team.ts";
import type { ClaudeAuthMode, CodexAuthMode, Engine, LoginEngine, ReasoningEffort } from "./engines.ts";
import type { AppConnectorId, McpDraft, ToolkitDraft, VoiceModel, InstructionFile } from "./toolkit.ts";
import type { MemoryKind, PackagesChoice, ProjectPolicy, TrustDecision, TrustEngine, WorkLimits } from "./project.ts";
import type { Attachment } from "./media.ts";
import type { ApprovalMode, ImportableChat, Isolation, ReportKind, ReportLang } from "./session.ts";
import type { MergeGuardSettings } from "./merge.ts";
import type { ScheduleInput, TaskAfter } from "./tasks.ts";
import type { DelegationMode, ReviewScope } from "./delegation.ts";
import type { Preferences } from "./app.ts";
import type { BrowserAct, BrowserSize, SearchEngine } from "./browser.ts";
import type { PushCommand, RemoteCommand } from "./remote.ts";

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
      /** مع scratch: محادثة المساعد العائم */
      assistant?: true;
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
      task?: { id: string; lang?: "ar" | "en"; attempt?: boolean; /** بدأت بالخلفية: تنتظر دورها لو المحرّك عنده العدد كامل */ wait?: boolean };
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
  /** ملفات تعليمات المشروع في جذره؛ الرد instructions */
  | { type: "read-instructions"; dir: string }
  | { type: "save-instructions"; dir: string; name: InstructionFile["name"]; text: string; hash?: string }
  /** الثلاثة ردهم toolkit-saved */
  | { type: "add-mcp"; draft: McpDraft }
  | { type: "set-mcp"; name: string; on: boolean }
  | { type: "remove-mcp"; name: string }
  | { type: "voice-state" }
  /** بعد موافقة المستخدم: ينزّل البرنامج والنموذج ويستخدمه. نموذج نازل من قبل: يتبدّل له على طول */
  | { type: "voice-install"; model?: VoiceModel }
  /** يحذف نموذج مو مستخدم الحين */
  | { type: "voice-remove"; model: VoiceModel }
  | { type: "voice-install-cancel" }
  /** wav = ملف WAV ‏base64؛ الرد voice-text بنفس id */
  | { type: "voice-transcribe"; id: string; wav: string }
  | { type: "voice-transcribe-cancel"; id: string }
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
  /** فريق وكلاء: المشرف يقترح خطوات (قراءة بس)؛ الرد team-plan */
  | { type: "team-plan"; sessionId: string; goal: string; engine: Engine; model?: string; lang?: "ar" | "en" }
  /** يوقف التخطيط أو يشيل الخطة المقترحة */
  | { type: "team-plan-cancel"; sessionId: string }
  /** وافق المستخدم على الخطة: خطواتها تصير مهام وتبدأ */
  | { type: "team-start"; sessionId: string; goal: string; steps: TeamStartStep[]; lang?: "ar" | "en" }
  | { type: "add-tasks"; sessionId: string; general?: true; tasks: { title: string; detail?: string; criteria?: string[] }[] }
  | { type: "update-task"; sessionId: string; general?: true; id: string; title?: string; detail?: string; criteria?: string[]; done?: boolean }
  /** الـ Issues المفتوحة في مستودع مشروع الجلسة، وتحويل المختار منها لمهام في لوحته */
  | { type: "list-issues"; sessionId: string; search?: string }
  /** محادثات Claude Code وCodex الموجودة على الجهاز، واستيراد المختار منها */
  | { type: "list-import-chats" }
  | { type: "import-chats"; chats: { engine: ImportableChat["engine"]; id: string }[] }
  | { type: "add-issues"; sessionId: string; numbers: number[] }
  /** سقف المهمة؛ بدون قيم = يرجع سقف المشروع */
  | { type: "limit-task"; sessionId: string; general?: true; id: string; limits: WorkLimits }
  | { type: "delete-task"; sessionId: string; general?: true; id: string }
  /** مهمة تنتظر دورها: تبدأ الحين، أو تطلع من الانتظار */
  | { type: "task-queue"; action: "start" | "cancel"; scope: string; id: string }
  /** يربط مهمة تبدأ لحالها بعد مهمة ثانية؛ after = null يلغي الربط */
  | { type: "link-task"; sessionId: string; general?: true; id: string; after: Omit<TaskAfter, "failed"> | null }
  /** المهام المجدولة: إضافة أو تعديل، وحذف، و«شغّلها الحين»؛ الرد schedules */
  | { type: "save-schedule"; sessionId: string; general?: true; schedule: ScheduleInput }
  | { type: "delete-schedule" | "run-schedule"; sessionId: string; general?: true; id: string }
  /** ربط مشروع الجلسة بمشروع ثانٍ (dir = جديد)، أو تعديل وصف ربط (id)؛ الرد links */
  | { type: "save-link"; sessionId: string; id?: string; dir?: string; note?: string }
  | { type: "delete-link"; sessionId: string; id: string }
  /** قواعد الأحداث لمشروع الجلسة؛ الرد automations */
  | { type: "save-automation"; sessionId: string; rule: AutomationInput }
  | { type: "delete-automation" | "run-automation"; sessionId: string; id: string }
  /** يفحص المجلد قبل نافذة بدء الجلسة؛ الرد folder-info */
  | { type: "inspect-folder"; path: string }
  /** يطلب لوحة التغييرات؛ الرد workspace-changes */
  | { type: "get-changes"; sessionId: string }
  /** تبويب Git لمشروع الجلسة: الفرع والتغييرات والسجل (fetch = يجلب من GitHub أول)، ومحتوى التغييرات، وطلبات الدمج. الرد بنفس الاسم */
  | { type: "git-overview"; sessionId: string; skip?: number; fetch?: true }
  /** أسماء ملفات مجلد المحادثة، لصفحة «الملفات» */
  | { type: "session-files"; sessionId: string }
  | { type: "git-files"; sessionId: string; commit?: string }
  | { type: "git-pulls"; sessionId: string; all?: true }
  /** تشغيلات GitHub Actions في مستودع المشروع، و«أصلحه» لواحد فشل: مهمة تبدأ بنسختها */
  | { type: "git-runs"; sessionId: string }
  /** عمليات النشر والمنتظر موافقة؛ الرد git-deploys */
  | { type: "git-deploys"; sessionId: string }
  /** قرار المستخدم على نشر ينتظر. sha = الـ commit اللي انعرض له */
  | { type: "deploy-decide"; sessionId: string; run: number; environment: number; sha: string; approve: boolean; note?: string }
  /** الخريطة المعمارية لمشروع الجلسة: تنقرأ من الكود من جديد */
  | { type: "arch-map"; sessionId: string }
  /** صفحة الأمان: آخر فحص، وفحص جديد، وتجاهل ملاحظة بسبب (بدونه ترجع)، ومهمة تصلح ملاحظات بنسختها */
  | { type: "safety"; sessionId: string }
  /** أخطاء البرامج الشغّالة في المحادثة؛ الرد run-errors */
  | { type: "run-errors"; sessionId: string }
  /** mute = تجاهله لو تكرر */
  | { type: "run-error-drop"; sessionId: string; id: string; mute?: boolean }
  /** اختبارات المتصفح المحفوظة للمشروع؛ الرد page-tests */
  | { type: "page-tests"; sessionId: string }
  /** يبدأ تسجيل الخطوات في لوحة المتصفح أو يوقفه؛ الرد page-test-draft */
  | { type: "page-test-record"; sessionId: string; on: boolean }
  /** بدون id: اختبار جديد من آخر تسجيل. معه: الاسم والنصوص المتوقعة بس */
  | { type: "page-test-save"; sessionId: string; id?: string; name: string; expect: string[] }
  /** يرمي التسجيل بدون حفظ */
  | { type: "page-test-drop"; sessionId: string }
  /** بدون ids: كلها */
  | { type: "page-test-run"; sessionId: string; ids?: string[] }
  | { type: "page-test-stop"; sessionId: string }
  | { type: "page-test-delete"; sessionId: string; id: string }
  | { type: "scan-safety"; sessionId: string }
  | { type: "ignore-safety"; sessionId: string; id: string; reason?: string }
  | { type: "fix-safety"; sessionId: string; ids: string[]; engine: Engine; model?: string; lang?: "ar" | "en" }
  /** إرسال أسماء حزم غير npm وإصداراتها لقاعدة OSV، لكل المشاريع */
  | { type: "safety-osv"; sessionId: string; on: boolean }
  | { type: "fix-run"; sessionId: string; run: number; engine: Engine; model?: string; lang?: "ar" | "en" }
  /** جزء من صورة أو فيديو في مجلد الجلسة، من offset؛ الرد media-chunk */
  | { type: "read-media"; sessionId: string; path: string; offset: number }
  /** يفتح مجلد نسخة الجلسة في مستكشف الملفات */
  | { type: "open-folder"; sessionId: string; /** مجلد المشروع الأصلي بدل نسخة المحادثة */ project?: true }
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
  /** general = الذاكرة العامة بدل ذاكرة مشروع الجلسة */
  | { type: "get-memory"; sessionId: string; general?: true }
  | { type: "add-memory"; sessionId: string; general?: true; kind: MemoryKind; text: string }
  | { type: "update-memory"; sessionId: string; general?: true; id: string; text?: string; kind?: MemoryKind }
  | { type: "delete-memory"; sessionId: string; general?: true; id: string }
  /** بطاقة «الوكيل يقترح ملاحظة للذاكرة» (أداة memory_propose): accept = يتنفذ (إضافة أو تعديل أو حذف)، وإلا ينتجاهل */
  | { type: "resolve-memory-proposal"; sessionId: string; id: string; accept: boolean }
  | { type: "save-summary"; sessionId: string }
  /** الوكيل يقرأ المحادثة ويكتب ملخصها. الحالة summary-run، والملخص مع memory */
  | { type: "write-summary"; sessionId: string }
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
  /** تنزيل التحديث تلقائياً، واستقبال الإصدارات التجريبية (تغييرها يعيد التحقق)؛ الناقص ما يتغيّر */
  | { type: "set-update-options"; autoDownload?: boolean; beta?: boolean }
  /** يغيّر إعداداً عاماً (Preferences)؛ الخادم يبث preferences للجميع */
  | { type: "set-preference"; key: keyof Preferences; value: boolean | number | string }
  /** يفتح طرفية في مجلد عمل الجلسة؛ المسار يحدده الخادم من الجلسة، والواجهة ما ترسل مساراً */
  | ({
      type: "browser-open";
      sessionId: string;
      /** عنوان، أو كلام ينبحث عنه */
      url: string;
      search?: SearchEngine;
      /** true = نافذة متصفح حقيقية، false = اللوحة، بدونها = مثل ما هي مفتوحة */
      window?: boolean;
    } & BrowserSize)
  /** ملف العنصر المختار من مشروع المحادثة؛ file = واحد من النتائج اللي وصلت. الرد browser-source */
  | { type: "browser-source"; sessionId: string; file?: string; /** يرجع مع الرد، عشان رد طلب قديم ما ينعرض */ req?: number }
  /** hash = بصمة الملف وقت ما انفتح: لو تغيّر بعدها ما نكتب فوقه */
  | { type: "browser-source-save"; sessionId: string; file: string; hash: string; text: string; req?: number }
  /** المحرر البصري: وين ينحفظ التعديل؛ save = احفظه في هذي الأماكن (targetsKey اللي انعرضت)؛ undo = تراجع عن آخر حفظ */
  | { type: "browser-visual"; sessionId: string; edit?: VisualEdit; save?: string; undo?: true; req?: number }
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
  /** مزوّدو النماذج: قراءة حالتهم ونماذجهم من جديد؛ الرد providers */
  | { type: "providers-check" }
  /** مفتاح خدمة معروفة (id وkey)، أو مزوّد مخصص (بدون id = جديد). key بدون قيمة = يبقى، وفاضي = ينحذف */
  | { type: "provider-save"; id?: string; name?: string; baseUrl?: string; key?: string }
  | { type: "provider-delete"; id: string }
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
  if (extra.length) return "طلب الإعداد فيه حقول غير مقبولة؛ لا ترسل الواجهة أمراً ولا مساراً.";
  if (typeof cmd.engine !== "string" || !cmd.engine || cmd.engine.length > 100) return "محرّك غير معروف.";
  if (!(ENGINE_SETUP_ACTIONS as readonly unknown[]).includes(cmd.action)) return "إجراء إعداد غير معروف.";
  return null;
}
