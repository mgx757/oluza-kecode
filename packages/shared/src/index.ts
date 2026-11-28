// البروتوكول المشترك بين الواجهة والخادم.
// أي تغيير هنا يظهر فوراً كخطأ type في الطرفين.

import type { ActivityCounts, ActivityFilter, ActivityRecord } from "./activity.js";
export * from "./activity.js";
export * from "./settings.js";
export * from "./team.js";
import type { TeamCommand, TeamEvent } from "./team.js";
import type { SettingValue } from "./settings.js";
export * from "./overview.js";
export * from "./skills.js";
export * from "./onboarding.js";
export * from "./githubLink.js";
import type { GithubLinkInfo } from "./githubLink.js";
import type { OnboardingCommand, OnboardingEvent } from "./onboarding.js";
import type { SkillDetail, SkillEntry, SkillRoot } from "./skills.js";
import type { Overview } from "./overview.js";
export * from "./constants.js";
export * from "./commandBar.js";
import type { CommandAction, CommandBarEvent } from "./commandBar.js";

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
}

/** أوامر ينفّذها SeeWork بنفسه (الواجهة تنفّذها، ولا تنرسل للمحرّك). أوامر المحرّك بنفس الأسماء تُخفى من قائمته */
export type SeeWorkCommandName = "clear" | "model" | "usage" | "settings" | "help";

export const SEEWORK_COMMANDS: readonly { name: SeeWorkCommandName; description: string; aliases?: string[] }[] = [
  { name: "clear", description: "جلسة جديدة بنفس المجلد (ونفس النسخة)، والقديمة تبقى في القائمة", aliases: ["new", "reset"] },
  { name: "model", description: "اختيار النموذج للرسائل الجاية" },
  { name: "usage", description: "التكلفة: الجلسة والمشروع واليوم والأسبوع", aliases: ["cost", "stats"] },
  { name: "settings", description: "فتح الإعدادات" },
  { name: "help", description: "كل الأوامر مع وصفها" },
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
  label: string;
  /** 0-100 */
  utilization: number | null;
  resetsAt: string | null;
}

export interface ModelChoice {
  /** القيمة اللي تنرسل للمحرّك (اسم مختصر مثل sonnet، أو معرّف كامل) */
  value: string;
  label: string;
  description?: string;
  /** المعرّف الكامل اللي تشير له القيمة (مثل claude-sonnet-5)، لربط اسم النموذج في التكلفة بالاسم المعروض */
  resolved?: string;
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

/** القائمة الاحتياطية لكل محرّك (Codex: أسماء نماذجه تنعرف من model/list بعد أول تشغيل) */
export const FALLBACK_MODELS_BY_ENGINE: Record<Engine, ModelChoice[]> = {
  "claude-code": FALLBACK_MODELS,
  codex: [{ value: DEFAULT_MODEL, label: "الافتراضي" }],
  cursor: [],
};

/** شكل معرّف النموذج المقبول (اسم مختصر أو معرّف كامل مثل claude-opus-4-7 أو sonnet[1m]) */
export const MODEL_ID = /^[A-Za-z0-9][\w.:\-[\]]{0,99}$/;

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
 * طريقة اتصال SeeWork بـ Claude:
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
  /** بريد الحساب المسجّل إن عرفناه من أمر الحالة الرسمي (يبقى على الجهاز؛ ما يُكتب في السجل) */
  account?: string;
  /** Codex: طريقة الدخول من «codex login status» (حساب ChatGPT أو مفتاح API) إن ذكرها */
  loginVia?: "account" | "apiKey";
  /** المسار المطلق للأداة كما انحلّ بـ PATH حديث (يُستخدم لكل تشغيل لاحق) */
  path?: string;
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

/** بروتوكول فرعي ثابت يختاره الخادم؛ والرمز نفسه يُرسل كبروتوكول ثاني بهذه البادئة */
export const WS_PROTOCOL = "seework.v1";
export const WS_TOKEN_PREFIX = "seework.token.";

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
  /** worktree فقط: فرع الجلسة seework/<معرّف قصير> */
  branch?: string;
  /** worktree فقط: الـ commit اللي بدأت منه الجلسة */
  baseCommit?: string;
  /** worktree فقط: الفرع اللي كان مفتوح في المجلد الأصلي (null = HEAD منفصل، ما يُدمج) */
  baseBranch?: string | null;
  /** active = النسخة شغّالة؛ merged = حُفظت ودُمجت (حذف الجلسة يحذف النسخة معها، فما فيه حالة «محذوفة») */
  state?: "active" | "merged" | "cleaned";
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
  /** عنوان اختاره المستخدم (إعادة التسمية)؛ بدونه تُشتق الواجهة العنوان من أول رسالة */
  title?: string;
  /** المجلد اللي يشتغل فيه المحرّك فعلياً (مسار الـ worktree، أو المجلد نفسه في direct) */
  cwd: string;
  workspace: WorkspaceInfo;
  /** زر «تثبيت الحزم»: فقط لنسخة شغّالة فيها ملف lock */
  install?: InstallInfo;
  engine: Engine;
  /** النموذج المختار للرسائل الجاية؛ بدون قيمة = الافتراضي */
  model?: string;
  status: SessionStatus;
  usage: UsageTotals;
  /** بالملي ثانية */
  createdAt: number;
  /** آخر حدث في الجلسة بالملي ثانية؛ القائمة الجانبية مرتبة به */
  lastActivity: number;
  /** فشلت آخر كتابة للجلسة على القرص: الجلسة شغّالة لكن سجلها ما ينحفظ */
  unsaved?: boolean;
  /** الدمج أو PR أو حذف النسخة أو حذف الجلسة شغّال: الجلسة ما تقبل رسائل ولا ردود حتى يخلص */
  workspaceOp?: WorkspaceOp;
  /** ملفها الوصفي كان تالفاً فأُعيد بناؤها من سجلها (علامة «مستعادة» في الواجهة) */
  restored?: boolean;
  /** وضع الموافقة: يدوي (الأصل، وبدون قيمة) أو محمي */
  approvalMode?: ApprovalMode;
  /** الجلسة تشغّل مهمة (رابط من بطاقة الجلسة للمهمة) */
  task?: { id: string; title: string };
  /** دردشة منفصلة انتقلت إلى مشروع: الجلسة اللي كمّلتها واسم مشروعها (الدردشة تبقى كما هي) */
  movedTo?: MovedTo;
}

export interface MovedTo {
  sessionId: string;
  project: string;
}

export type WorkspaceOp = "merging" | "deleting" | "pr" | "cleaning";

/** مرفق كما يُحفظ في سجل الجلسة: الاسم والمسار فقط، والملف نفسه يبقى في مجلد المرفقات */
export interface FileRef {
  name: string;
  path: string;
  /** الملف ما عاد موجوداً على القرص (يحددها الخادم عند تحميل السجل) */
  missing?: boolean;
}

/** مصدر المشروع: GitHub لو origin على github.com، Git لأي remote ثاني، محلي بدون remote */
export type ProjectSource = "github" | "git" | "local";

/** حالة git لمشروع (قراءة محلية فقط؛ fetch بطلب الصفحة) */
export interface ProjectGitInfo {
  /** false = «ليس مستودع Git» */
  isRepo: boolean;
  branch?: string;
  detached?: boolean;
  /** عدد الملفات المتغيّرة (0 = نظيف) */
  changed?: number;
  hasUpstream?: boolean;
  ahead?: number;
  behind?: number;
  /** وقت آخر commit بالملي ثانية */
  lastCommitAt?: number;
  /** رابط origin الخام (قد يحتوي بيانات دخول؛ لا يُرسل للواجهة) */
  remote?: string;
  /** timeout أو رسالة الخطأ لو تعذّرت القراءة */
  error?: string;
  checkedAt: number;
}

/** مشروع في السجل كما تراه الواجهة */
export interface ProjectEntry {
  key: string;
  dir: string;
  name: string;
  addedAt: number;
  source: ProjectSource;
  /** رابط ويب آمن لـ origin (بدون بيانات دخول)؛ ما يجي لو ما فيه remote */
  remoteUrl?: string;
  /** null = ما انقرأت حالته بعد */
  git: ProjectGitInfo | null;
  /** جديدة + قيد التنفيذ + في الانتظار + بانتظار المراجعة */
  openTasks: number;
  /** المجلد موجود على القرص */
  exists: boolean;
  /** المستودع المطابق على GitHub (لو gh مسجّل دخول وorigin يطابق) */
  github?: ProjectGithubMeta;
  /** نسخة مُدارة (SeeWork نسخها في مجلد بياناته لمشروع عن بعد) */
  managed?: ManagedInfo;
}

/** بيانات النسخة المُدارة على بطاقة المشروع */
export interface ManagedInfo {
  /** owner/repo */
  repo: string;
  /** حجم المجلد بالبايت (لو انحسب) */
  sizeBytes?: number;
  lastUsedAt: number;
  /** ما عندك صلاحية دفع على المستودع: الـ PR يطلع عبر fork */
  readOnly?: boolean;
  /** ليش ما انحذفت تلقائياً (آخر محاولة) */
  blockers?: string[];
}

/** تقدّم نسخ مُدار: confirm = المستودع أكبر من 1 غيغابايت ويحتاج تأكيد */
export interface ManagedCloneState {
  repo: string;
  state: "confirm" | "running" | "done" | "failed" | "cancelled";
  percent?: number;
  dir?: string;
  error?: string;
  sizeBytes?: number;
}

/** مستودع GitHub في قائمة الاستيراد (حقول محددة من gh؛ ما فيه توكن أبداً) */
export interface GithubRepo {
  nameWithOwner: string;
  isPrivate: boolean;
  defaultBranch?: string;
  /** بالملي ثانية */
  updatedAt: number;
  description?: string;
  /** مشروع محلي مسجّل له نفس origin */
  localDir?: string;
}

/** مستودع GitHub في القائمة التلقائية (حقول محددة من GitHub API عبر gh؛ ما فيه توكن أبداً) */
export interface GithubRemoteRepo {
  /** معرّف GitHub الثابت (node_id) */
  id: string;
  /** هوية المشروع: مفتاح أول commit لو انربط بنسخة محلية، وإلا بصمة node id */
  key: string;
  nameWithOwner: string;
  owner: string;
  name: string;
  isPrivate: boolean;
  defaultBranch?: string;
  /** آخر push بالملي ثانية */
  pushedAt: number;
  description?: string;
  htmlUrl: string;
  /** صلاحية الدفع لحسابك (undefined = ما نعرف) */
  canPush?: boolean;
  /** undefined = ما انحسبت بعد */
  openPrs?: number;
  openIssues?: number;
}

/** حالة القائمة التلقائية لمستودعات GitHub */
export interface GithubRemoteState {
  /** المستودعات اللي ما لها نسخة محلية مسجّلة (بدون المخفية) */
  repos: GithubRemoteRepo[];
  /** كل الملّاك المعروفين (المستخدم + منظماته + ملّاك مستودعات المشاركة) */
  owners: string[];
  excludedOwners: string[];
  /** المخفية: معرّف واسم للعرض في الإعدادات */
  hidden: { id: string; nameWithOwner: string }[];
  /** حذف النسخ المُدارة غير المستخدمة بعد N يوم (0 = أبداً) */
  cleanupDays: number;
  fetchedAt: number;
  refreshing: boolean;
  /** gh غير جاهز أو تعذّر الجلب (منها حد الطلبات) */
  error?: string;
  /** gh ما سجّل دخول: القائمة فاضية بدون خطأ */
  signedOut?: boolean;
}

/** نتيجة تصفح مستودع عن بعد (قراءة فقط) */
export type GithubBrowseResult =
  | { what: "branches"; branches: { name: string; sha: string; protected: boolean }[]; truncated: boolean }
  | { what: "tree"; sha: string; entries: { name: string; type: "blob" | "tree" | "commit"; sha: string; size?: number }[]; truncated: boolean }
  | { what: "blob"; sha: string; size: number; text?: string; binary?: boolean; tooLarge?: boolean }
  | { what: "commits"; sha: string; commits: { sha: string; message: string; author: string; date: number; url: string }[] }
  | { what: "pulls"; pulls: { number: number; title: string; author: string; url: string; draft: boolean; updatedAt: number; head: string }[] };
export type GithubBrowseWhat = GithubBrowseResult["what"];

/** بيانات GitHub لمشروع محلي انطابق مع مستودع */
export type ProjectGithubMeta = Pick<GithubRemoteRepo, "id" | "owner" | "isPrivate" | "pushedAt" | "defaultBranch" | "openPrs" | "openIssues" | "description" | "canPush">;

/** مهمة مفتوحة: جديدة (ومنها في الانتظار) أو قيد التنفيذ أو بانتظار المراجعة */
export const isOpenTask = (t: { status: string }) => t.status === "new" || t.status === "queued" || t.status === "blocked" || t.status === "running" || t.status === "review";

/** رسائل الخادم → الواجهة */
export type ServerEvent =
  /** الإعداد الأول: الحالة والملف الشخصي (محلي فقط) */
  | OnboardingEvent
  /** سجل المشاريع (يُبث للجميع بعد أي تغيير)؛ error = سبب رفض آخر أمر (للطالب فقط) */
  | { type: "projects"; projects: ProjectEntry[]; error?: string }
  /** رد activity-get: صفحة من سجل النشاط (الأحدث أولاً)؛ next = مؤشر الصفحة الأقدم أو null؛ projects = أسماء المشاريع بمفاتيحها */
  | { type: "activity-page"; reqId: string; events: { id: string; rec: ActivityRecord }[]; next: string | null; projects: Record<string, { name: string; dir: string }>; archives: { month: string; bytes: number }[]; keepDays: number; counts?: ActivityCounts }
  /**
   * الإعدادات الحالية (كل مفاتيح المخطط)؛ fresh = ما انحفظ ملف إعدادات قبل (للهجرة من الواجهة)،
   * shells = الصدفات المتوفرة للطرفية، error/key = سبب رفض آخر تغيير (للطالب فقط)
   */
  | { type: "settings"; values: Record<string, SettingValue>; fresh?: boolean; shells: string[]; dataDir: string; logsDir: string; error?: string; key?: string }
  /** رد diagnostics-get: نص JSON بعد حجب المفاتيح والتوكنز والبريد */
  | { type: "diagnostics"; content: string }
  /** حدث نشاط جديد انكتب الحين (يُبث للجميع؛ الواجهة تطبّق مرشّحاتها) */
  | { type: "activity-event"; rec: ActivityRecord }
  /** رد activity-export: محتوى التصدير؛ truncated = انقطع عند السقف */
  | { type: "activity-export"; reqId: string; format: "json" | "csv"; content: string; count: number; truncated: boolean }
  /** رد activity-settings-set/get: مدة الاحتفاظ وما أُرشف في هذه العملية (rotated) أو error لو القيمة مرفوضة */
  | { type: "activity-settings"; keepDays: number; archives: { month: string; bytes: number }[]; rotated?: number; error?: string }
  /** حالة GitHub CLI: missing = غير مثبّت، logged-out = ما سجّلت دخول؛ defaultParent = آخر مجلد أب استُخدم للنسخ */
  | { type: "github-status"; state: "missing" | "logged-out" | "ready"; login?: string; orgs?: string[]; scopes?: string[]; path?: string; defaultParent?: string; error?: string }
  /** رد github-repos: مستودعات المالك (owner فاضي = المستخدم) */
  | { type: "github-repos"; owner: string; repos: GithubRepo[]; error?: string }
  /** تقدّم نسخ مستودع (يُبث للجميع)؛ رفض التحقق يرجع بحالة failed */
  | { type: "github-clone"; id: string; repo: string; state: "running" | "done" | "failed" | "cancelled"; percent?: number; dir?: string; error?: string }
  /** القائمة التلقائية لمستودعات GitHub (تُبث للجميع بعد أي جلب أو تغيير إعداد) */
  | ({ type: "github-remote" } & GithubRemoteState)
  /** رد github-browse (قراءة فقط) */
  | { type: "github-browse"; reqId: string; repo: string; result?: GithubBrowseResult; error?: string }
  /** تقدّم النسخة المُدارة (يُبث للجميع) */
  | ({ type: "github-managed" } & ManagedCloneState)
  /** رد github-link-resolve: بيانات المستودع (أو الخطأ) */
  | { type: "github-link"; reqId: string; repo?: GithubLinkInfo; error?: string }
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
  /**
   * نتيجة أمر shell وافق عليه المستخدم: رمز الخروج (null = غير معروف) والمدة وآخر 8 كيلوبايت من المخرجات المدمجة (stdout+stderr).
   * failed = المحرّك بلّغ بفشل بدون رمز. truncated = المخرجات مقطوعة (الحد أو سقف الجلسة)
   */
  | { type: "command-result"; sessionId: string; id: string; tool: string; command: string; exitCode: number | null; failed?: boolean; durationMs: number; output: string; truncated?: boolean }
  /** نتيجة زر «تثبيت الحزم»: المخرجات مقطوعة (آخر جزء منها) */
  | { type: "install-result"; sessionId: string; command: string; ok: boolean; code?: number; output: string; message?: string }
  /** رسالة المستخدم كما وصلت للخادم (تُبث لكل النوافذ وتنحفظ في السجل) */
  | { type: "user-text"; sessionId: string; text: string; files?: FileRef[] }
  /**
   * cancelled = أُلغي الطلب من جهة المحرّك أو بانتهاء الجلسة، لا أن المستخدم رفضه؛ restart = أُلغي لأن الخادم أُعيد تشغيله.
   * answers = جواب سؤال (نص السؤال ← الجواب)، موجود فقط لما يجاوب المستخدم على question-request
   */
  | { type: "approval-resolved"; sessionId: string; id: string; approved: boolean; cancelled?: boolean; restart?: boolean; answers?: Record<string, string>; /** وافق عليه وضع «محمي» تلقائياً */ auto?: true }
  /** انتهى تنفيذ تعديل وافق عليه المستخدم (id = معرّف طلب التعديل): الملف نزل على القرص (أو فشلت الأداة). حي فقط، ما ينحفظ في السجل */
  | { type: "edit-done"; sessionId: string; id: string }
  /** turnCostUsd غير معرّف إذا المحرّك لا يبلّغ عن التكلفة؛ models = النماذج اللي اشتغلت فعلاً في هذا الدور (معرّفاتها الكاملة) */
  | { type: "turn-done"; sessionId: string; usage: UsageTotals; turnCostUsd?: number; models?: string[] }
  /** قائمة نماذج المحرّك كما يرجعها (تُرسل لما تنعرف أول مرة، ولكل اتصال جديد) */
  | { type: "models"; engine: Engine; models: ModelChoice[] }
  /** أوامر المحرّك وسكلزه لهذي الجلسة (رد على get-commands للطالب، ويُبث لو تغيّرت أثناء الجلسة) */
  | { type: "commands"; sessionId: string; commands: EngineCommand[]; error?: string }
  /** رد get-usage للطالب: الاستهلاك اليوم والأسبوع (كل الجلسات الموجودة) وحدود الخطة لو المحرّك يعطيها */
  | { type: "usage-report"; sessionId: string; today: UsageWindow; week: UsageWindow; plan?: { subscription: string | null; limits: PlanLimit[] }; planError?: string }
  /** clientId: الخطأ رفضٌ لرسالة prompt بهذا المعرّف (الواجهة تبقي النص في مربع الكتابة) */
  | { type: "error"; sessionId?: string; message: string; clientId?: string }
  /** الخادم استلم رسالة prompt (للمرسل فقط)؛ بعدها تمسح الواجهة النص من مربع الكتابة */
  | { type: "prompt-ack"; sessionId: string; clientId: string }
  /** سطر توضيحي في سجل الجلسة (مثل: انقطع الدور بإعادة التشغيل، أو تعذّر استئناف ذاكرة المحرّك) */
  | { type: "notice"; sessionId: string; text: string }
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
      /** مجلد «الدردشات المنفصلة» (جلسات بدون مشروع)؛ ما يجي لو تعذّر إنشاؤه */
      chatsDir?: string;
      /** الطرفيات الحيّة (بعد إعادة إرسالها)؛ أي طرفية تعرفها الواجهة وغائبة هنا انتهت (مثلاً بإعادة تشغيل الخادم) */
      terminalIds?: string[];
    }
  /** نتيجة فحص المحرّكات (عند الاتصال وبعد كل check-engines)؛ checkedAt بالملي ثانية */
  | { type: "engines-status"; statuses: EngineStatus[]; checkedAt: number; git?: GitStatus }
  /** رد على list-dir؛ parent فارغ يعني أعلى مستوى (قائمة الأقراص في ويندوز) */
  | { type: "dir-listing"; path: string; parent: string | null; entries: DirEntry[]; error?: string }
  /** رد على pick-folder-native (للطالب فقط): path = اختار، cancelled = ألغى، unavailable = النافذة الأصلية ما اشتغلت (السبب) فنرجع للمتصفح الداخلي */
  | { type: "native-folder"; reqId: string; path?: string; cancelled?: boolean; unavailable?: string }
  /** رد على inspect-folder (للطالب فقط) */
  | { type: "folder-info"; info: FolderInfo }
  /** عقل المشروع (للطالب فقط): القواعد العامة، ووثائق المشروع لو طُلب path، والمطبّق بترتيب الحقن؛ error لرفض الحفظ */
  | {
      type: "brain";
      path?: string;
      global: BrainDoc[];
      project: BrainDoc[];
      applied: BrainApplied[];
      budget?: BrainBudget;
      /** نص الحقن كما يشوفه الوكيل بالضبط (للمعاينة)؛ فاضي لو ما فيه شي */
      injection?: string;
      /** عدد وثائق كل مشروع طُلب في counts (المفتاح = النص المرسل) */
      counts?: Record<string, number>;
      /** ملفات تعليمات في جذر المشروع (CLAUDE.md / AGENTS.md) للاستيراد للقراءة فقط */
      imports?: BrainImport[];
      error?: string;
    }
  /**
   * مهام مشروع (يُبث للجميع بعد أي تغيير، وللطالب رداً على tasks-get)؛ concurrency = سقف المهام المتزامنة،
   * error = سبب رفض آخر أمر (للطالب فقط)
   */
  | {
      type: "tasks";
      path: string;
      lists: TaskList[];
      tasks: Task[];
      concurrency: number;
      /** على مستوى الخادم كله (السقف مشترك بين المشاريع): المهام اللي تشغل مكاناً، واللي في الطابور — لمعاينة «تشغيل القائمة» */
      active?: number;
      queued?: number;
      error?: string;
    }
  /** جدول المشروع (يُبث للجميع بعد أي تغيير أو موعد، وللطالب رداً على schedule-get)؛ null = ما فيه جدول، error = سبب رفض الحفظ (للطالب فقط) */
  | { type: "schedule"; path: string; schedule: ProjectSchedule | null; error?: string }
  /** مهمة مجدولة وقفت تنتظر قرارك (موافقة)؛ الواجهة تعرض إشعار المتصفح الموجود */
  | { type: "task-attention"; path: string; taskId: string; title: string; sessionId: string; reason: "approval" }
  /** حالة «إنشاء خطة» (للطالب فقط): tasks للمسودة الصالحة، raw نص المخطّط لما ما ينفع، error السبب */
  | { type: "plan"; path: string; planId: string; state: PlanState; tasks?: PlanDraftTask[]; raw?: string; error?: string }
  /** رد على get-changes: كل ما تغيّر في نسخة الجلسة مقارنة بنقطة البداية */
  | { type: "workspace-changes"; sessionId: string; files: ChangedFile[]; error?: string }
  /**
   * مراجعة جلسة (رد review-get وبعد كل قرار أو فحص يُبث للجميع): الـ diff وبصمته، والقرار، والفحوص ونتائجها،
   * والجلسات الثانية النشطة في نفس المشروع بملفاتها، وسجل أدوات الجلسة وأوامرها. error = سبب رفض آخر أمر (للطالب فقط)
   */
  | {
      type: "review";
      sessionId: string;
      /** مجلد المشروع */
      path: string;
      diffHash: string | null;
      status: ReviewStatus;
      decision?: ReviewDecision;
      files: ChangedFile[];
      checks: CheckCommand[];
      runs: CheckRun[];
      /** الفحوص الشغّالة الحين (معرّفاتها) */
      running?: string[];
      peers: ReviewPeer[];
      /** جلسات ثانية على نفس النسخة تعمل أو عندها أداة معلّقة: تمنع الدمج وPR */
      blockers?: ReviewBlocker[];
      history: ReviewHistoryItem[];
      /** دمج معلّق بتعارضات */
      mergeState?: MergeProgress;
      /** آخر دمج تم من المراجعة */
      merged?: MergeDone;
      /** آخر PR انفتح من المراجعة */
      pr?: { url: string; base: string; at: number };
      error?: string;
    }
  /** رد merge-plan (للطالب فقط) */
  | { type: "merge-plan"; sessionId: string; plan: MergePlan; error?: string }
  /** نتيجة أمر دمج (للطالب فقط): merged = تم (commit)، conflicts = وقف بتعارضات، aborted = أُلغي؛ ok:false = رُفض والسبب في message */
  | { type: "merge-result"; sessionId: string; action: "start" | "resolve" | "approve" | "complete" | "abort" | "cleanup"; ok: boolean; message: string; commit?: string; conflicts?: string[] }
  /** فحوص المشروع (رد review-checks-get، ويُبث بعد الحفظ)؛ error = سبب رفض الحفظ (للطالب فقط) */
  | { type: "review-checks"; path: string; checks: CheckCommand[]; error?: string }
  /** رد review-patch: الـ diff كـ patch لملف (للطالب فقط) */
  | { type: "review-patch"; sessionId: string; fileName: string; patch: string; error?: string }
  /**
   * الإجراء يحتاج تأكيداً ثانياً صريحاً: فيه files ملف تغيّر وما اندمج. الواجهة تعيد الأمر نفسه مع confirmFiles = files.
   * action: delete = حذف الجلسة مع نسختها
   */
  | { type: "workspace-confirm"; sessionId: string; action: "delete"; files: number }
  /** نتيجة review-pr (للطالب فقط)؛ url = رابط الـ PR */
  | { type: "pr-result"; sessionId: string; ok: boolean; message: string; url?: string }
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
  | { type: "claude-key-test"; result: ClaudeKeyTest; message: string }
  /** نتيجة طلب شريط الأوامر (للطالب فقط) */
  | CommandBarEvent
  /** نموذج شريط الأوامر (عند الاتصال وبعد التغيير يُبث للجميع) */
  | { type: "command-bar-settings"; model: string }
  /** رد engine-usage-get: لكل محرّك أيامه (الأقدم أولاً، واليوم آخر عنصر) ومجاميعه وأعلى المشاريع */
  | { type: "engine-usage"; days: number; engines: Partial<Record<Engine, EngineUsage>> }
  /** رد plan-usage-get: حدود خطة اشتراك Claude بدون جلسة. plan = null لما ما تنطبق (مفتاح API) أو تعذّرت (error) */
  | { type: "plan-usage"; plan: { subscription: string | null; limits: PlanLimit[] } | null; error?: string; at: number }
  /** نظرة عامة (رد overview-get ثم بث حي للمشتركين) */
  | { type: "overview"; overview: Overview }
  /** المهارات المكتشفة (رد skills-get) */
  | { type: "skills"; skills: SkillEntry[]; roots: SkillRoot[]; at: number }
  /** تفاصيل مهارة (رد skill-get)؛ error لو انحذفت أو رُفضت */
  | { type: "skill-detail"; id: string; detail?: SkillDetail; error?: string }
  /** نتيجة skill-open-folder */
  | { type: "skill-folder"; id: string; ok: boolean; error?: string }
  /** ردود ملفات مساحة العمل (للطالب فقط، بنفس reqId) */
  | FsEvent
  /** «الفريق»: دردشة بين الناس */
  | TeamEvent;

/**
 * جذر ملفات مساحة العمل: مجلد مشروع مسجّل، أو نسخة (worktree) جلسة. الخادم يحدد المسار الفعلي،
 * وكل مسار من الواجهة نسبي للجذر ويُرفض لو طلع منه (.. أو رابط رمزي أو مسار مطلق).
 */
/** merge = مجلد الدمج المعلّق لجلسة (مجلد المشروع أو النسخة المؤقتة للفرع الهدف) */
export type FsRoot = { kind: "project"; path: string } | { kind: "session"; sessionId: string } | { kind: "merge"; sessionId: string };

/** علامة git لملف في المستكشف */
export type GitMark = "added" | "modified" | "deleted" | "untracked";

export interface FsEntry {
  name: string;
  dir: boolean;
}

/** حد قراءة ملف في المحرر */
export const MAX_EDITOR_FILE_BYTES = 256 * 1024;
/** حد حفظ ملف من المحرر (أكبر من حد القراءة: الملف ممكن يكبر وقت التعديل) */
export const MAX_EDITOR_WRITE_BYTES = 1024 * 1024;

/** سبب رفض قراءة ملف: كبير، ثنائي، غير موجود، أو مسار مرفوض */
export type FsReadProblem = "too-large" | "binary" | "missing" | "invalid";

export type FsEvent =
  | { type: "fs-list"; reqId: string; dir: string; entries: FsEntry[]; error?: string }
  /** hash = sha256 للبايتات كما على القرص؛ يرجع مع الحفظ لكشف التعارض */
  | { type: "fs-file"; reqId: string; file: string; content?: string; hash?: string; mtimeMs?: number; size?: number; readOnly?: boolean; problem?: FsReadProblem; error?: string }
  /** conflict = الملف تغيّر على القرص من بعد ما انفتح (الواجهة تسأل: استبدال أو إعادة تحميل) */
  | { type: "fs-saved"; reqId: string; file: string; ok: boolean; hash?: string; mtimeMs?: number; conflict?: boolean; readOnly?: boolean; error?: string }
  /** git = الجذر داخل مستودع git؛ files = المسارات المتغيّرة نسبةً للجذر */
  | { type: "fs-status"; reqId: string; git: boolean; files: Record<string, GitMark>; readOnly: boolean; truncated?: boolean; error?: string };

export type FsCommand =
  | { type: "fs-list"; reqId: string; root: FsRoot; dir: string }
  | { type: "fs-read"; reqId: string; root: FsRoot; file: string }
  /** baseHash = hash الملف وقت فتحه (null = ملف جديد)؛ force = «استبدال» بعد تعارض */
  | { type: "fs-write"; reqId: string; root: FsRoot; file: string; content: string; baseHash: string | null; force?: boolean }
  | { type: "fs-status"; reqId: string; root: FsRoot };

/** رسائل الواجهة → الخادم */
export type ClientCommand =
  /**
   * isolation بدون قيمة = worktree لو المجلد مستودع git، وإلا direct.
   * copyFiles: المشروع ما له إعداد والمستخدم وافق على نسخ هذه الملفات؛ تنحفظ كإعداد للمشروع قبل إنشاء النسخة
   */
  | { type: "start-session"; cwd: string; engine?: Engine; isolation?: Isolation; copyFiles?: string[]; /** بدون قيمة أو default = الافتراضي */ model?: string; /** بدون قيمة = يدوي */ approvalMode?: ApprovalMode; /** رسالة أولى تُرسل للجلسة بعد ما تبدأ (من شريط الأوامر بعد «تنفيذ») */ prompt?: string }
  /** يغيّر وضع موافقة الجلسة (محمي يُطبَّق فوراً على الطلبات المعلّقة الآمنة) */
  | { type: "set-approval-mode"; sessionId: string; mode: ApprovalMode }
  /** يعيد تسمية الجلسة (1–SESSION_TITLE_MAX حرفاً)؛ يتحفظ ويُبث للجميع، ويُسجَّل في النشاط */
  | { type: "rename-session"; sessionId: string; title: string; /** العنوان المعروض قبل التسمية (للسجل) */ from?: string }
  /** يعلّم دردشة منفصلة إنها انتقلت إلى جلسة في مشروع (to)؛ يتحفظ ويُبث للجميع */
  | { type: "mark-session-moved"; sessionId: string; to: string }
  /** يفحص gh وتسجيل الدخول؛ الرد github-status */
  | { type: "github-status-get" }
  /** مستودعات مالك (بدون owner = المستخدم)؛ الرد github-repos */
  | { type: "github-repos-get"; owner?: string }
  /** ينسخ owner/repo إلى <parent>/<repo> ويسجّله مشروعاً؛ التقدّم github-clone */
  | { type: "github-clone"; repo: string; parent: string }
  | { type: "github-clone-cancel"; id: string }
  /** القائمة التلقائية؛ تتحدّث من GitHub مرة كل 5 دقائق كحد أقصى. الرد github-remote */
  | { type: "github-remote-get"; refresh?: boolean }
  /** «إضافة من رابط GitHub»: يتحقق من الرابط ويجلب بيانات المستودع وصلاحيتك؛ الرد github-link */
  | { type: "github-link-resolve"; reqId: string; input: string }
  /** إعداد القائمة: الملّاك المستبعدون، إخفاء/إظهار مستودع (node id) */
  | { type: "github-remote-settings"; excludedOwners?: string[]; hide?: string; unhide?: string; cleanupDays?: number }
  /** تصفح مستودع عن بعد بدون نسخ؛ sha = commit (tree/commits) أو tree أو blob. الرد github-browse */
  | { type: "github-browse"; reqId: string; repo: string; what: GithubBrowseWhat; sha?: string }
  /** ينسخ مشروعاً عن بعد كنسخة مُدارة (أول تشغيل وكيل/مساحة عمل)؛ confirmLarge = وافق على مستودع أكبر من 1 غيغابايت. التقدّم github-managed */
  | { type: "github-managed-clone"; repo: string; confirmLarge?: boolean }
  | { type: "github-managed-cancel"; repo: string }
  /** «نقل لمجلد على جهازي»: النسخة المُدارة تنتقل لـ <parent>/<repo> بنفس المفتاح (العقل والمهام تبقى) */
  | { type: "managed-move"; path: string; parent: string }
  /** «حذف النسخة المحلية» لنسخة مُدارة (ممنوع وفيها شغل ما اندفع أو جلسات)؛ المنع يرجع في projects.error */
  | { type: "managed-delete"; path: string }
  /** سجل المشاريع؛ الرد projects */
  | { type: "projects-get" }
  /** يضيف مجلداً محلياً للسجل */
  | { type: "project-add"; path: string }
  /** يشيل مشروعاً من القائمة فقط (ما يمسح ملفات) */
  | { type: "project-remove"; path: string }
  /** يفتح مجلد مشروع مسجّل في مدير ملفات النظام */
  | { type: "project-open-folder"; path: string }
  /** يحدّث حالة git: مشروع واحد (path) أو الكل؛ fetch = فحص الشبكة (زر الصفحة فقط) */
  | { type: "projects-refresh"; path?: string; fetch?: boolean }
  /** مهام المشروع؛ الرد tasks */
  | { type: "tasks-get"; path: string }
  /** جدول المشروع اليومي؛ الرد schedule */
  | { type: "schedule-get"; path: string }
  /** يحفظ الجدول (قائمة + HH:MM + منطقة زمنية + تفعيل)؛ الرد schedule للجميع، أو error للطالب */
  | { type: "schedule-save"; path: string; schedule: { listId: string; time: string; timeZone?: string; enabled: boolean; repeat?: ScheduleRepeat } }
  /**
   * إنشاء مهمة (بدون id) أو تعديلها (فقط وهي جديدة أو فشلت أو توقفت)؛ الحالة ما تتغير من هنا.
   * newList = اسم قائمة جديدة تنشأ وتنحط فيها المهمة (بدل listId). dependsOn = مهام نفس المشروع؛ الحلقة تنرفض
   */
  | { type: "task-save"; path: string; task: { id?: string; listId: string; newList?: string; title: string; description: string; acceptance?: string; engine: TaskEngine; approvalMode: ApprovalMode; dependsOn?: string[] } }
  /** حذف مهمة (مو قيد التنفيذ) */
  | { type: "task-delete"; path: string; taskId: string }
  /** إنشاء قائمة (بدون id) أو إعادة تسميتها */
  | { type: "task-list-save"; path: string; list: { id?: string; name: string } }
  /** حذف قائمة مع مهامها (ما فيها مهمة قيد التنفيذ) */
  | { type: "task-list-delete"; path: string; listId: string }
  /** تشغيل مهمة واحدة جديدة (طابور، أو انتظار لو اعتمادياتها ما اكتملت) */
  | { type: "task-run"; path: string; taskId: string }
  /** «تشغيل القائمة» بعد المعاينة: المهام الجديدة المؤكدة؛ الزائد عن السقف يدخل الطابور واللي تنتظر اعتمادية تنتظر */
  | { type: "task-run-many"; path: string; taskIds: string[] }
  /** يشيل مهمة من الطابور أو الانتظار (ترجع جديدة) */
  | { type: "task-dequeue"; path: string; taskId: string }
  /** اعتماد مهمة بانتظار المراجعة (مكتملة)؛ يفك انتظار المعتمدة عليها */
  | { type: "task-approve"; path: string; taskId: string }
  /** مهمة فاشلة أو متوقفة ترجع جديدة */
  | { type: "task-reset"; path: string; taskId: string }
  /** «إعادة المحاولة»: فاشلة أو متوقفة تدخل الطابور من جديد (أو الانتظار لو اعتمادياتها ما اكتملت) */
  | { type: "task-retry"; path: string; taskId: string }
  /** سقف المهام المتزامنة؛ الرد tasks للمشروع path */
  | { type: "tasks-set-concurrency"; path: string; value: number }
  /**
   * «إنشاء خطة»: يشغّل المخطّط (قراءة فقط، مع عقل المشروع) على الهدف؛ planId يختاره العميل.
   * الرد plan (للطالب فقط): running ثم ready أو invalid أو failed
   */
  | { type: "plan-create"; path: string; planId: string; goal: string; plannerEngine: TaskEngine; defaultEngine: TaskEngine }
  /** يوقف مخطّطاً شغّالاً؛ الرد plan بحالة cancelled */
  | { type: "plan-cancel"; planId: string }
  /** «اعتماد الخطة»: المسودة (بعد التعديل) تنضاف مهاماً «جديدة» في listId أو قائمة جديدة newList؛ الرد plan (approved أو approve-failed) */
  | { type: "plan-approve"; path: string; planId: string; listId: string; newList?: string; approvalMode?: ApprovalMode; tasks: PlanDraftTask[] }
  /** ترك المسودة (للسجل فقط؛ يوقف المخطّط لو لسا شغّال) */
  | { type: "plan-discard"; path: string; planId: string; tasks: number }
  /** يغيّر نموذج الجلسة؛ يطبّق من الرسالة الجاية بدون إعادة تشغيل (default = الافتراضي) */
  | { type: "set-model"; sessionId: string; model: string }
  /** يطلب أوامر المحرّك وسكلزه لهذي الجلسة؛ الرد commands (قد يشغّل عملية المحرّك الخاملة إذا ما اشتغلت بعد) */
  | { type: "get-commands"; sessionId: string }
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
  /** يطلب عقل المشروع (path بدونه = العامة فقط)؛ الرد brain */
  | {
      type: "brain-get";
      path?: string;
      /** مجلدات مشاريع نبي عدد وثائقها (لشريط النطاق)؛ الرد فيه counts بنفس النصوص */
      counts?: string[];
    }
  /**
   * ينقل وثيقة محفوظة (أو ينسخها مع copy) من مخزن لمخزن (العامة أو مشروع)؛ الرد brain للمسار path (العرض الحالي)
   */
  | { type: "brain-move"; id: string; from: { scope: BrainScope; path?: string }; to: { scope: BrainScope; path?: string }; copy?: boolean; path?: string }
  /** صفحة من سجل النشاط (50)؛ cursor من next السابق؛ archive = شهر أرشيف YYYY-MM بدل السجل الحالي؛ الرد activity-page بنفس reqId */
  | { type: "activity-get"; reqId: string; filter?: ActivityFilter; cursor?: string; archive?: string; /** يطلب عدّادات الفترة (للشريط والملخص) مع أول صفحة */ counts?: boolean }
  /** يصدّر العرض المصفّى كله (سقف 20000)؛ الرد activity-export */
  | { type: "activity-export"; reqId: string; format: "json" | "csv"; filter?: ActivityFilter; archive?: string }
  /** مدة الاحتفاظ (أيام) والأرشيفات؛ keepDays يحفظ ويؤرشف الأقدم فوراً؛ الرد activity-settings */
  | { type: "activity-settings-get" }
  /** الإعدادات (المخطط في settings.ts)؛ الرد settings، والتغيير يُبث للجميع */
  | { type: "settings-get" }
  | { type: "settings-set"; key: string; value: SettingValue }
  | { type: "settings-reset"; key: string }
  /** يستبدل قيماً كثيرة مرة وحدة (استيراد أو هجرة من الواجهة)؛ كلها تتحقق قبل ما يتغيّر شي */
  | { type: "settings-import"; values: Record<string, SettingValue> }
  /** يفتح مجلد البيانات أو السجلات في مدير الملفات */
  | { type: "open-data-folder"; which: "data" | "logs" }
  /** «حزمة تشخيص»: السجلات الأخيرة والإصدارات والإعدادات بعد حجب الأسرار؛ الرد diagnostics */
  | { type: "diagnostics-get"; /** إصدار الواجهة (يدخل الحزمة) */ version?: string }
  | { type: "activity-settings-set"; keepDays: number }
  /** يحفظ قائمة الوثائق كاملة (تستبدل القديمة) للعامة أو للمشروع (path مطلوب)؛ الرد brain */
  | { type: "brain-save"; scope: BrainScope; path?: string; docs: BrainDoc[] }
  /** يفحص المجلد قبل نافذة بدء الجلسة؛ الرد folder-info */
  | { type: "inspect-folder"; path: string }
  /** يطلب لوحة التغييرات؛ الرد workspace-changes */
  | { type: "get-changes"; sessionId: string }
  /** صفحة المراجعة لجلسة؛ الرد review */
  | { type: "review-get"; sessionId: string }
  /**
   * قرار المراجعة. diffHash = بصمة الـ diff اللي شافه المستخدم (لو تغيّر من بعدها يُرفض القرار).
   * changes-requested يرسل الملاحظة لنفس الجلسة (والملاحظة مطلوبة)
   */
  | { type: "review-decide"; sessionId: string; decision: ReviewDecisionKind; note: string; diffHash: string }
  /** «تشغيل الفحوص» في نسخة الجلسة (بضغطة المستخدم فقط)؛ النتائج تُبث كحدث review */
  | { type: "review-run-checks"; sessionId: string }
  /** فحوص المشروع؛ الرد review-checks */
  | { type: "review-checks-get"; path: string }
  | { type: "review-checks-save"; path: string; checks: CheckCommand[] }
  /** «تنزيل patch»؛ الرد review-patch */
  | { type: "review-patch"; sessionId: string }
  /** لوحة الدمج: الفروع والـ commits ووين بيصير الدمج لهدف (بدونه = فرع البداية)؛ الرد merge-plan */
  | { type: "merge-plan"; sessionId: string; target?: string }
  /** «دمج» (--no-ff). targetHead وdiffHash = اللي شافه المستخدم؛ الرد merge-result ويُبث review */
  | { type: "merge-start"; sessionId: string; target: string; targetHead: string; diffHash: string }
  /** حل ملف متعارض: ours = «اعتماد نسختي» (الهدف)، theirs = «نسخة الوكيل»، manual = حللته بنفسي في المحرر */
  | { type: "merge-resolve"; sessionId: string; file: string; side: "ours" | "theirs" | "manual" }
  /** تشغيل فحوص المشروع على نتيجة الدمج المعلّق */
  | { type: "merge-run-checks"; sessionId: string }
  /** اعتماد نتيجة الدمج (resultHash = اللي شافه المستخدم) */
  | { type: "merge-approve"; sessionId: string; resultHash: string }
  /** «إكمال الدمج» بعد الحل والفحوص والاعتماد */
  | { type: "merge-complete"; sessionId: string; resultHash: string }
  /** «إلغاء الدمج» (merge --abort) */
  | { type: "merge-abort"; sessionId: string }
  /** «حذف النسخة والفرع» بعد دمج أو PR ناجح (يرفض لو فيه دمج معلّق أو شغل ما انحفظ)؛ الرد merge-result بـ action = cleanup */
  | { type: "review-cleanup"; sessionId: string }
  /** «رفع الفرع وفتح PR» على base بعنوان ونص من المهمة وملاحظة المراجعة؛ الرد pr-result */
  | { type: "review-pr"; sessionId: string; base: string; diffHash: string }
  /**
   * يرجّع الملفات لحالتها قبل أمر shell (id = معرّف بطاقة shell-changes).
   * بدون acknowledged: الخادم ما يتراجع، يرد shell-undo-confirm بالملفات اللي تغيّرت بعد الأمر.
   * مع acknowledged (الملفات اللي شافها المستخدم في التأكيد): يتراجع، ولو تغيّر ملف ثاني من بعدها يرد تأكيد جديد.
   */
  | { type: "undo-shell"; sessionId: string; id: string; acknowledged?: string[] }
  /** clientId: الخادم يرد prompt-ack بنفس المعرّف بعد ما يستلم الرسالة، أو error فيه clientId لو رفضها */
  | { type: "prompt"; sessionId: string; text: string; attachments?: Attachment[]; clientId?: string }
  /** بدون path = مجلد المستخدم الرئيسي؛ path = "" = أعلى مستوى (الأقراص في ويندوز، أو / في غيره) */
  | { type: "list-dir"; path?: string }
  /** نافذة اختيار المجلد الأصلية للنظام (على جهاز الخادم)؛ الرد native-folder */
  | { type: "pick-folder-native"; reqId: string; initialPath?: string }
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
  /** يفتح مجلد برنامج المحرّك (من المسار اللي انحل في آخر فحص) في مدير الملفات؛ الرفض يرجع error */
  | { type: "engine-open-folder"; engine: Engine }
  /** يفتح طرفية في مجلد عمل الجلسة؛ المسار يحدده الخادم من الجلسة، والواجهة ما ترسل مساراً */
  | { type: "terminal-open"; sessionId?: string; /** مجلد مشروع مسجّل (مساحة «المجلد المحلي» في المحرر)؛ يتحقق منه الخادم، وليس مساراً حراً */ projectPath?: string; cols: number; rows: number }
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
  /** طلب لشريط الأوامر؛ page = الصفحة الحالية. الرد command-bar بنفس reqId (running ثم النتيجة) */
  | { type: "command-bar-ask"; reqId: string; text: string; page: string }
  /** يوقف طلباً شغّالاً */
  | { type: "command-bar-cancel"; reqId: string }
  /** للسجل فقط: المستخدم نفّذ إجراءً مقترحاً (بالقيم بعد التعديل) أو ألغاه؛ التنفيذ نفسه بأوامر التطبيق الموجودة */
  | { type: "command-bar-outcome"; reqId: string; outcome: "executed" | "cancelled"; action: CommandAction }
  /** نموذج شريط الأوامر */
  | { type: "command-bar-settings-set"; model: string }
  /** نظرة عامة: يرد overview فوراً ويشترك الاتصال بالتحديثات الحية */
  | { type: "overview-get" }
  /** استخدام كل محرّك لآخر days يوم (صفحة الوكلاء)؛ الرد engine-usage */
  | { type: "engine-usage-get"; days: 7 | 30 }
  /** حدود خطة اشتراك Claude بدون جلسة (كاش 60 ثانية في الخادم)؛ الرد plan-usage */
  | { type: "plan-usage-get" }
  /** المهارات (قراءة فقط): refresh = إعادة الفحص بدل الكاش؛ الرد skills */
  | { type: "skills-get"; refresh?: boolean }
  /** تفاصيل مهارة بمعرّفها؛ الرد skill-detail */
  | { type: "skill-get"; id: string }
  /** يفتح مجلد المهارة في مدير الملفات؛ الرد skill-folder */
  | { type: "skill-open-folder"; id: string }
  /** خطأ حصل في الواجهة (window.onerror وunhandledrejection وErrorBoundary)؛ يسجَّل في الخادم بالمصدر ui */
  | { type: "client-log"; level: "warn" | "error"; origin: string; message: string; stack?: string }
  /** ملفات مساحة العمل (المستكشف والمحرر) */
  | FsCommand
  | TeamCommand
  /** الإعداد الأول (#/welcome) */
  | OnboardingCommand;

/** أقصى عدد طرفيات مفتوحة لكل جلسة */
export const MAX_TERMINALS_PER_SESSION = 5;
/** مالك طرفيات مجلد مشروع (بدون جلسة): project:<المسار> */
export const PROJECT_TERMINAL_PREFIX = "project:";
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
      if ((cmd.sessionId === undefined) === (cmd.projectPath === undefined)) return "حدّد جلسة أو مجلد مشروع، واحداً فقط.";
      if (cmd.sessionId !== undefined && !isId(cmd.sessionId)) return "معرّف الجلسة غير صالح.";
      if (cmd.projectPath !== undefined && (typeof cmd.projectPath !== "string" || !cmd.projectPath || cmd.projectPath.length > 1000)) return "مجلد المشروع غير صالح.";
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
  { type: "user-text" | "assistant-text" | "tool-use" | "edit-request" | "tool-request" | "question-request" | "shell-changes" | "shell-undone" | "command-result" | "install-result" | "approval-resolved" | "turn-done" | "error" | "notice" }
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
  "command-result",
  "install-result",
  "approval-resolved",
  "turn-done",
  "error",
  "notice",
];

/** آخر كم بايت من مخرجات كل أمر نحفظها، وسقف مجموع المخرجات المحفوظة للجلسة الواحدة */
export const COMMAND_OUTPUT_TAIL_BYTES = 8 * 1024;
export const COMMAND_OUTPUT_SESSION_CAP_BYTES = 512 * 1024;

/** آخر `max` بايت من النص (بدون قطع حرف في نصه) */
export function tailBytes(text: string, max: number): { text: string; truncated: boolean } {
  const buf = new TextEncoder().encode(text);
  if (buf.length <= max) return { text, truncated: false };
  let start = buf.length - max;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++; // لا نبدأ في نص حرف متعدد البايتات
  return { text: new TextDecoder().decode(buf.slice(start)), truncated: true };
}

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
export const requestCommand = (r: Pick<PendingTool, "input"> & Partial<PendingTool>): string | null => (typeof r.input.command === "string" ? r.input.command : null);

/** المسار المستهدف في مدخلات أداة ملفات (Read/Grep/Glob/LS/NotebookEdit…) */
export function requestPath(r: Pick<PendingTool, "input"> & Partial<PendingTool>): string | null {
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
export function requestRisks(r: Pick<PendingTool, "tool" | "input"> & Partial<PendingTool>, cwd: string): CommandRisk[] {
  const command = requestCommand(r);
  const risks = command ? commandRisks(command, cwd) : [];
  const p = requestPath(r);
  if (p && cwd && !isInside(p, cwd) && !risks.some((x) => x.kind === "outside")) {
    const read = (READ_REQUEST_TOOLS as readonly string[]).includes(r.tool);
    risks.push({ kind: "outside", level: read ? "outside" : "danger", label: `مسار برا مجلد الجلسة: ${p}`, path: p });
  }
  return risks;
}

// ---------------------------------------------------------------- وضع الموافقة

/** manual = كل طلب ينتظر المستخدم (الأصل)؛ protected = موافقة تلقائية على الطلبات الآمنة داخل نسخة الجلسة فقط */
export type ApprovalMode = "manual" | "protected";
export const APPROVAL_MODES: readonly ApprovalMode[] = ["manual", "protected"];
export const APPROVAL_MODE_LABEL: Record<ApprovalMode, string> = { manual: "يدوي", protected: "محمي" };

/** سبب عدم الموافقة التلقائية في «محمي»: الطلب ينتظر المستخدم دائماً */
export type ProtectedHold = "danger" | "outside" | "install" | "unknown";
export type ProtectedVerdict = { auto: true } | { auto: false; hold: ProtectedHold };

/** تثبيت حزم أو تنزيل أداة وتشغيلها (npm i، pnpm add، pip install، npx…): ما يُوافق عليه تلقائياً أبداً */
const INSTALL_PATTERNS: RegExp[] = [
  /^(npm|pnpm|yarn|bun|cnpm)\s+(i|in|ins|inst|insta|instal|install|isntall|add|ci|update|up|upgrade|link|dlx|x|create|init)\b/,
  /^yarn$/,
  /^(npx|pnpx|bunx)\b/,
  /^(pip|pip3|pipx|uv|poetry|pdm|conda|mamba)\b.*\b(install|add|sync|update|upgrade)\b/,
  /^python[\d.]*\s+-m\s+(pip|ensurepip)\b/,
  /^(cargo|go|gem|composer|dotnet|nuget|mvn|gradle|brew|apt|apt-get|yum|dnf|pacman|apk|choco|winget|scoop|snap|port)\b.*\b(install|add|get|require|update|upgrade|restore)\b/,
  /^(install-package|install-module)\b/,
  /^(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod)\b/,
];

/** أوامر KNOWN_SAFE كما تنعرض في «وش يوافق عليه محمي تلقائياً؟» (لازم تطابق القائمة تحت) */
export const PROTECTED_SAFE_COMMANDS: readonly string[] = ["git add", "git mv", "git stash list", "git stash show", "git switch -c", "git checkout -b", "mkdir", "md", "New-Item", "ni", "touch"];

/** الأمر (أو أي جزء منه) يثبّت حزماً أو ينزّل من الشبكة */
export function isInstallCommand(command: string): boolean {
  return segments(command).some((seg) => {
    const s = seg.replace(/^(?:[A-Za-z_][\w]*=\S*\s+)+/, "").trim().toLowerCase();
    return INSTALL_PATTERNS.some((re) => re.test(s));
  });
}

/**
 * أوامر معروفة ما تشغّل كود من المشروع (git محلي بدون hooks، وإنشاء مجلدات وملفات فاضية).
 * الاختبارات والبناء وnpm run وgit commit مو هنا عمداً: تشغّل سكربتات أو hooks ممكن الوكيل عدّلها للتو، فالمصنّف ما يقدر يحكم عليها.
 */
const KNOWN_SAFE: RegExp[] = [/^git\s+(add|mv|stash\s+(list|show)|switch\s+-c|checkout\s+-b)\b/, /^(mkdir|md|new-item|ni|touch)\b/];

/** مسار داخل مجلد git نفسه (أو ملف .git في النسخة): تعديله يغيّر سلوك git، فما يُعتبر آمناً */
const GIT_INTERNAL = /(^|\/)\.git(\/|$)/i;

/**
 * فلتر «محمي» قبل بطاقة الموافقة: يوافق تلقائياً فقط على الطلب الآمن داخل نسخة الجلسة (worktree).
 * ما يُوافق تلقائياً أبداً على: خطر (أحمر)، خارج المشروع (أصفر)، تثبيت حزم، أو أي شي ما يعرف المصنّف يحكم عليه.
 * المصنّف نفسه (commandRisks وrequestRisks) ما يتغير: هذا فلتر فوقه، والقرار الافتراضي «اسأل المستخدم».
 */
export function protectedVerdict(req: { kind: "tool"; tool: string; input: Record<string, unknown> } | { kind: "edit"; files: readonly EditFile[] }, cwd: string): ProtectedVerdict {
  if (!cwd) return { auto: false, hold: "unknown" };
  if (req.kind === "edit") {
    if (!req.files.length) return { auto: false, hold: "unknown" };
    for (const f of req.files) {
      // حذف ملف = خطر؛ تغيير ما انحسب (raw) = ما نعرف وش بيصير
      if (f.tool === "Delete") return { auto: false, hold: "danger" };
      if (f.raw !== undefined) return { auto: false, hold: "unknown" };
      for (const p of [f.filePath, f.movePath]) {
        if (p === undefined) continue;
        if (!p || !isInside(p, cwd) || GIT_INTERNAL.test(normalizePath(p, cwd))) return { auto: false, hold: "danger" };
      }
    }
    return { auto: true };
  }
  const { tool, input } = req;
  if (tool === ASK_TOOL) return { auto: false, hold: "unknown" };
  // مجلد تشغيل مختلف (Codex يرسل cwd مع الأمر) برا النسخة = خارج المشروع
  if (typeof input.cwd === "string" && input.cwd && !isInside(input.cwd, cwd)) return { auto: false, hold: "outside" };
  const risks = requestRisks({ tool, input }, cwd);
  const level = riskLevel(risks);
  if (level === "danger") return { auto: false, hold: "danger" };
  if (level === "outside") return { auto: false, hold: "outside" };
  if ((SHELL_TOOLS as readonly string[]).includes(tool)) {
    const command = requestCommand({ input });
    if (!command?.trim()) return { auto: false, hold: "unknown" };
    if (isInstallCommand(command)) return { auto: false, hold: "install" };
    if (isReadOnlyCommand(command)) return { auto: true };
    // تنفيذ أمر داخل أمر أو تحويل: المصنّف ما يقدر يحكم عليه
    if (/`|\$\(|<\(|>/.test(command.replace(NULL_REDIRECT, " "))) return { auto: false, hold: "unknown" };
    const known = segments(command).every((seg) => KNOWN_SAFE.some((re) => re.test(seg.toLowerCase())));
    return known ? { auto: true } : { auto: false, hold: "unknown" };
  }
  // أداة قراءة بمسار داخل النسخة (أو بدون مسار = مجلد الجلسة)
  if ((READ_REQUEST_TOOLS as readonly string[]).includes(tool)) return { auto: true };
  // أدوات التعديل بصيغة Claude (لو وصلت كطلب أداة): داخل النسخة وبرا .git فقط
  if ((EDIT_TOOLS as readonly string[]).includes(tool)) {
    const p = requestPath({ input });
    return p && !GIT_INTERNAL.test(normalizePath(p, cwd)) ? { auto: true } : { auto: false, hold: p ? "danger" : "unknown" };
  }
  return { auto: false, hold: "unknown" };
}

// ---------------------------------------------------------------- المهام

/**
 * حالات المهمة:
 *   new      جديدة (ما طُلب تشغيلها)
 *   queued   في الطابور: طُلب تشغيلها واعتمادياتها مكتملة، تنتظر مكاناً تحت سقف التزامن
 *   blocked  بانتظار مهمة أخرى: طُلب تشغيلها وفيه اعتمادية ما اكتملت (اعتُمدت في المراجعة) بعد
 *   running  قيد التنفيذ
 *   review   بانتظار المراجعة (انتهت جلستها)
 *   done     مكتملة (اعتُمدت أو اندمجت)
 *   failed   فشلت
 *   stopped  توقفت (أوقفها المستخدم أو انحذفت جلستها)
 */
export type TaskStatus = "new" | "queued" | "blocked" | "running" | "review" | "done" | "failed" | "stopped";
export const TASK_STATUSES: readonly TaskStatus[] = ["new", "queued", "blocked", "running", "review", "done", "failed", "stopped"];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  new: "جديدة",
  queued: "في الطابور",
  blocked: "بانتظار مهمة أخرى",
  running: "قيد التنفيذ",
  review: "بانتظار المراجعة",
  done: "مكتملة",
  failed: "فشلت",
  stopped: "توقفت",
};

/** محرّكات المهام */
export type TaskEngine = Extract<Engine, "claude-code" | "codex">;
export const TASK_ENGINES: readonly TaskEngine[] = ["claude-code", "codex"];

/**
 * الانتقالات المسموحة: جديدة → (في الطابور | بانتظار مهمة) → قيد التنفيذ → بانتظار المراجعة → مكتملة.
 * الطابور والانتظار يرجعون جديدة (إلغاء)، والانتظار يصير طابوراً لما تكتمل الاعتماديات.
 * التنفيذ ينتهي بمراجعة أو فشل أو توقف؛ والفاشلة والمتوقفة تُعاد (طابور أو انتظار) أو ترجع جديدة.
 */
export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  new: ["queued", "blocked"],
  queued: ["running", "new"],
  blocked: ["queued", "new"],
  running: ["review", "failed", "stopped"],
  // review → running: «طلب تعديل» من المراجعة يستأنف نفس الجلسة
  review: ["done", "failed", "running"],
  done: [],
  failed: ["queued", "blocked", "new"],
  stopped: ["queued", "blocked", "new"],
};
export const canTransition = (from: TaskStatus, to: TaskStatus) => TASK_TRANSITIONS[from].includes(to);

/** تعديل المهمة (ومنه تغيير المحرّك والقائمة والاعتماديات) مسموح فقط في هذي الحالات */
export const TASK_EDITABLE: readonly TaskStatus[] = ["new", "failed", "stopped"];
export const canEditTask = (t: { status: TaskStatus }) => TASK_EDITABLE.includes(t.status);
/** إعادة المحاولة: الفاشلة والمتوقفة */
export const canRetryTask = (t: { status: TaskStatus }) => t.status === "failed" || t.status === "stopped";
/** المهمة تشغل مكاناً أو تنتظر دورها (ما تنحذف قائمتها ولا تنعدّل) */
export const isPendingTask = (t: { status: TaskStatus }) => t.status === "queued" || t.status === "blocked" || t.status === "running";

/** الاعتماديات اللي ما اكتملت بعد (بترتيبها)؛ المحذوفة تُتجاهل */
export function unmetDeps<T extends { id: string; status: TaskStatus; dependsOn?: string[] }>(task: { dependsOn?: string[] }, tasks: readonly T[]): T[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return (task.dependsOn ?? []).map((id) => byId.get(id)).filter((d): d is T => !!d && d.status !== "done");
}

/** سبب الانتظار كما يظهر: «بانتظار: أ، ب»، ولو فيه اعتمادية فشلت أو توقفت يُذكر */
export function blockedReason(task: { dependsOn?: string[] }, tasks: readonly { id: string; title: string; status: TaskStatus; dependsOn?: string[] }[]): string | null {
  const unmet = unmetDeps(task, tasks);
  if (!unmet.length) return null;
  const broken = unmet.filter((d) => d.status === "failed" || d.status === "stopped");
  const names = unmet.map((d) => `«${d.title}»`).join("، ");
  if (!broken.length) return `بانتظار: ${names}`;
  return `بانتظار: ${names} — ${broken.map((d) => `«${d.title}» ${TASK_STATUS_LABEL[d.status]}`).join("، ")}؛ أعد محاولتها أو شِلها من الاعتماديات`;
}

/**
 * يكشف الحلقة لو صارت اعتماديات taskId = deps: يرجّع مسار الحلقة (معرّفات تبدأ وتنتهي بنفس المهمة) أو null.
 * المهمة الجديدة (بدون معرّف بعد) ما يمدي أحد يعتمد عليها، فما فيها حلقة إلا لو اعتمدت على نفسها.
 */
export function findDependencyCycle(tasks: readonly { id: string; dependsOn?: string[] }[], taskId: string, deps: readonly string[]): string[] | null {
  const edges = new Map(tasks.map((t) => [t.id, t.dependsOn ?? []] as const));
  edges.set(taskId, [...deps]);
  // بحث بالعمق من deps: لو وصلنا taskId فيه حلقة
  const seen = new Set<string>();
  const walk = (id: string, trail: string[]): string[] | null => {
    if (id === taskId) return [taskId, ...trail, taskId];
    if (seen.has(id)) return null;
    seen.add(id);
    for (const next of edges.get(id) ?? []) {
      const found = walk(next, [...trail, id]);
      if (found) return found;
    }
    return null;
  };
  for (const d of deps) {
    const found = walk(d, []);
    if (found) return found;
  }
  return null;
}

/**
 * معاينة «تشغيل القائمة»: من المهام المطلوبة (الجديدة فقط تُحسب)، وش يبدأ الحين ووش يدخل الطابور ووش ينتظر اعتمادية.
 * free = الأماكن الفاضية تحت السقف بعد الشغّال والطابور الحالي.
 * الاعتمادية داخل نفس الدفعة ما تكتمل بالتشغيل وحده (تحتاج اعتماداً)، فالمعتمدة عليها تنتظر.
 */
export function planTaskRun<T extends { id: string; status: TaskStatus; dependsOn?: string[] }>(tasks: readonly T[], ids: readonly string[], free: number): { start: T[]; queue: T[]; wait: { task: T; on: T[] }[] } {
  const want = new Set(ids);
  const picked = tasks.filter((t) => want.has(t.id) && t.status === "new");
  const out = { start: [] as T[], queue: [] as T[], wait: [] as { task: T; on: T[] }[] };
  let room = Math.max(0, free);
  for (const t of picked) {
    const on = unmetDeps(t, tasks);
    if (on.length) out.wait.push({ task: t, on });
    else if (room > 0) {
      out.start.push(t);
      room--;
    } else out.queue.push(t);
  }
  return out;
}

export const TASK_MAX_TITLE = 200;
export const SESSION_TITLE_MAX = 80;
export const TASK_MAX_TEXT = 20_000;
export const TASK_MAX_TASKS = 500;
export const TASK_MAX_LISTS = 50;
/** سقف المهام المتزامنة: الافتراضي والحدود */
export const TASK_CONCURRENCY = { default: 3, min: 1, max: 8 } as const;

export interface TaskList {
  id: string;
  name: string;
  createdAt: number;
}

export const TASK_MAX_DEPS = 20;
/** أقصى عدد تشغيلات محفوظة لكل مهمة (الأقدم ينشال) */
export const TASK_MAX_RUNS = 20;

/** أمر shell فشل في آخر تشغيل (لسبب الفشل) */
export interface TaskFailedCommand {
  command: string;
  exitCode: number | null;
  /** آخر المخرجات (مقصوصة) */
  output?: string;
}

/** تشغيل واحد للمهمة (جلسة) */
export interface TaskRun {
  sessionId: string;
  engine: TaskEngine;
  startedAt: number;
  endedAt?: number;
  /** بدون قيمة = لسا شغّال */
  result?: "review" | "done" | "failed" | "stopped";
  error?: string;
  failedCommand?: TaskFailedCommand;
}

export interface Task {
  id: string;
  listId: string;
  title: string;
  description: string;
  /** معايير القبول (اختيارية) */
  acceptance?: string;
  engine: TaskEngine;
  /** وضع موافقة جلسة المهمة (الافتراضي محمي) */
  approvalMode: ApprovalMode;
  status: TaskStatus;
  /** مهام في نفس المشروع لازم تكتمل (تُعتمد) قبل ما تبدأ هذي */
  dependsOn?: string[];
  /** جلسة آخر تشغيل */
  sessionId?: string;
  /** سبب الفشل أو التوقف (بالعربي) */
  error?: string;
  /** أمر shell فشل في آخر تشغيل فاشل */
  failedCommand?: TaskFailedCommand;
  /** التشغيلات، الأقدم أولاً */
  runs?: TaskRun[];
  createdAt: number;
  updatedAt: number;
}

/** فرع جلسة SeeWork: seework/ ثم معرّف قصير (حروف hex صغيرة فقط) */
export const SESSION_BRANCH = /^seework\/[0-9a-f]{8}$/;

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

// ---------------------------------------------------------------- المراجعة

/** حدود فحوص المشروع وملاحظة القرار */
export const REVIEW_MAX_CHECKS = 10;
export const REVIEW_MAX_COMMAND = 500;
export const REVIEW_MAX_NOTE = 4_000;
/** آخر كم بايت من مخرجات الفحص نحفظها، ومهلة الفحص الواحد */
export const CHECK_OUTPUT_TAIL_BYTES = 8 * 1024;
export const CHECK_TIMEOUT_MS = 10 * 60_000;

/** أمر فحص في إعدادات المشروع (مثل pnpm test)؛ required = لازم ينجح قبل الاعتماد */
export interface CheckCommand {
  id: string;
  command: string;
  required: boolean;
}

/** نتيجة تشغيل فحص من SeeWork (بضغطة المستخدم) في نسخة الجلسة */
export interface CheckRun {
  checkId: string;
  command: string;
  required: boolean;
  /** null = ما انعرف (انقتل أو ما اشتغل) */
  exitCode: number | null;
  durationMs: number;
  /** آخر المخرجات (stdout+stderr) */
  output: string;
  truncated?: boolean;
  timedOut?: boolean;
  /** سبب تعذّر التشغيل (بالعربي) */
  error?: string;
  at: number;
  /** الـ diff اللي انفحص (لو تغيّر بعدها النتيجة «قديمة») */
  diffHash: string | null;
}

export type ReviewDecisionKind = "approved" | "changes-requested" | "rejected";
export const REVIEW_DECISIONS: readonly ReviewDecisionKind[] = ["approved", "changes-requested", "rejected"];

/** قرار المراجعة؛ diffHash = بصمة الـ diff اللي انراجع */
export interface ReviewDecision {
  kind: ReviewDecisionKind;
  note: string;
  diffHash: string;
  at: number;
}

/** حالة المراجعة كما تنعرض: بانتظار المراجعة، أو آخر قرار لو الـ diff ما تغيّر بعده */
export type ReviewStatus = "pending" | ReviewDecisionKind;
export const REVIEW_STATUS_LABEL: Record<ReviewStatus, string> = {
  pending: "بانتظار المراجعة",
  approved: "معتمدة",
  "changes-requested": "طُلب تعديل",
  rejected: "مرفوضة",
};
/** سبب فشل المهمة لما تنرفض في المراجعة */
export const REVIEW_REJECT_REASON = "رُفضت في المراجعة";

/** القرار يسري ما دام الـ diff نفسه؛ أي تغيير بعده = بانتظار المراجعة. currentHash null = ما انحسب (القرار يبقى) */
export function reviewStatus(decision: ReviewDecision | undefined, currentHash: string | null): ReviewStatus {
  if (!decision) return "pending";
  if (currentHash !== null && decision.diffHash !== currentHash) return "pending";
  return decision.kind;
}

/** يتحقق من قائمة فحوص المشروع (من الواجهة): أوامر غير فاضية، بدون تكرار، ضمن الحدود */
export function checkCheckCommands(v: unknown): { ok: true; checks: CheckCommand[] } | { ok: false; error: string } {
  if (!Array.isArray(v)) return { ok: false, error: "الفحوص لازم تكون قائمة." };
  if (v.length > REVIEW_MAX_CHECKS) return { ok: false, error: `الحد الأقصى ${REVIEW_MAX_CHECKS} فحوص للمشروع.` };
  const out: CheckCommand[] = [];
  const ids = new Set<string>();
  const cmds = new Set<string>();
  for (const [i, raw] of v.entries()) {
    const c = raw as Partial<CheckCommand> | null;
    const at = `الفحص ${i + 1}`;
    if (!c || typeof c !== "object" || typeof c.id !== "string" || !c.id || c.id.length > 100 || ids.has(c.id)) return { ok: false, error: `${at}: معرّفه ناقص أو مكرر.` };
    const command = typeof c.command === "string" ? c.command.trim() : "";
    if (!command) return { ok: false, error: `${at}: الأمر مطلوب.` };
    if (command.length > REVIEW_MAX_COMMAND || /[\r\n\0]/.test(command)) return { ok: false, error: `${at}: الأمر لازم يكون سطراً واحداً أقصر من ${REVIEW_MAX_COMMAND} حرف.` };
    if (cmds.has(command)) return { ok: false, error: `${at}: الأمر مكرر.` };
    if (typeof c.required !== "boolean") return { ok: false, error: `${at}: حدّد إذا الفحص إلزامي أو اختياري.` };
    ids.add(c.id);
    cmds.add(command);
    out.push({ id: c.id, command, required: c.required });
  }
  return { ok: true, checks: out };
}

/** حالة فحص واحد: نجح، فشل، يحتاج تشغيل (ما اشتغل)، قديم (الـ diff تغيّر بعده)، شغّال */
export type CheckState = "passed" | "failed" | "never-run" | "stale" | "running";
export const CHECK_STATE_LABEL: Record<CheckState, string> = {
  passed: "نجح",
  failed: "فشل",
  "never-run": "يحتاج تشغيل",
  stale: "قديم (تغيّر الـ diff)",
  running: "يشتغل…",
};

export interface CheckSummary {
  rows: { check: CheckCommand; state: CheckState; run?: CheckRun }[];
  required: Record<"passed" | "failed" | "pending", number>;
  optional: Record<"passed" | "failed" | "pending", number>;
  /**
   * failed = إلزامي فشل؛ needs-run = إلزامي ما اشتغل (أو قديم أو شغّال)؛ passed = كل الإلزامي نجح
   * (الاختياري ما يأثّر)؛ none = المشروع ما له فحوص
   */
  overall: "passed" | "failed" | "needs-run" | "none";
}

/** ملخص الفحوص: آخر تشغيل لكل فحص بنفس الأمر، مقارنةً بالـ diff الحالي */
export function summarizeChecks(checks: readonly CheckCommand[], runs: readonly CheckRun[], currentHash: string | null, running: readonly string[] = []): CheckSummary {
  const rows = checks.map((check) => {
    const run = [...runs].reverse().find((r) => r.checkId === check.id && r.command === check.command);
    const state: CheckState = running.includes(check.id)
      ? "running"
      : !run
        ? "never-run"
        : currentHash !== null && run.diffHash !== currentHash
          ? "stale"
          : run.exitCode === 0 && !run.timedOut && !run.error
            ? "passed"
            : "failed";
    return { check, state, ...(run ? { run } : {}) };
  });
  const count = (req: boolean) => {
    const own = rows.filter((r) => r.check.required === req);
    return { passed: own.filter((r) => r.state === "passed").length, failed: own.filter((r) => r.state === "failed").length, pending: own.filter((r) => r.state !== "passed" && r.state !== "failed").length };
  };
  const required = count(true);
  const optional = count(false);
  const overall = !checks.length ? "none" : required.failed ? "failed" : required.pending ? "needs-run" : "passed";
  return { rows, required, optional, overall };
}

const TEST_COMMAND = /(^|[\s;&|/])(test|tests|vitest|jest|mocha|ava|pytest|tox|typecheck|tsc|lint|eslint|biome|ruff|mypy|rspec|phpunit|cargo\s+(test|check|clippy)|go\s+(test|vet)|dotnet\s+test|mvn\w*\s+(test|verify)|gradlew?\s+(test|check)|(npm|pnpm|yarn|bun)\s+(run\s+)?(test|typecheck|lint|check)\S*)(?=$|[\s;&|:])/i;
const NOT_A_TEST = /^\s*(git|echo|cat|ls|dir|cd|grep|rg|find|type|head|tail|sed|awk|printf|mkdir|rm|cp|mv)\b/i;
/** أمر شغّله الوكيل ويبان إنه فحص (اختبارات أو typecheck أو lint) */
export const isTestCommand = (command: string) => command.split(/&&|\|\||[;|]/).some((part) => !NOT_A_TEST.test(part) && TEST_COMMAND.test(part));

/** ملفات جلسة (مسارات نسبية لمجلد المشروع) لكشف الملفات اللي تعدّلها أكثر من جلسة */
export interface SessionFiles {
  sessionId: string;
  engine: Engine;
  files: readonly { path: string; status: ChangedFile["status"] }[];
}

/** الملفات اللي تغيّرت في أكثر من جلسة نشطة: المسار ← الجلسات (بترتيب القائمة) */
export function sharedFiles(list: readonly SessionFiles[]): Record<string, { sessionId: string; engine: Engine; status: ChangedFile["status"] }[]> {
  const by = new Map<string, { sessionId: string; engine: Engine; status: ChangedFile["status"] }[]>();
  for (const s of list) {
    for (const f of s.files) {
      const at = by.get(f.path) ?? [];
      if (!at.some((x) => x.sessionId === s.sessionId)) at.push({ sessionId: s.sessionId, engine: s.engine, status: f.status });
      by.set(f.path, at);
    }
  }
  return Object.fromEntries([...by].filter(([, v]) => v.length > 1));
}

/** جلسة ثانية على نفس النسخة تعمل أو ينتظر فيها أداة (إذن أو سؤال) */
export interface ReviewBlocker {
  sessionId: string;
  title?: string;
  status: "running" | "awaiting-approval" | "awaiting-answer";
}

/** جلسة ثانية نشطة في نفس المشروع وملفاتها (للمراجعة) */
export interface ReviewPeer {
  sessionId: string;
  engine: Engine;
  title?: string;
  files: { path: string; status: ChangedFile["status"] }[];
}

/** سطر في سجل أدوات الجلسة وأوامرها (للمراجعة) */
export type ReviewHistoryItem =
  | { kind: "tool"; tool: string; summary: string }
  | { kind: "command"; tool: string; command: string; exitCode: number | null; failed?: boolean; durationMs: number; output: string; truncated?: boolean; test: boolean };

// ---------------------------------------------------------------- الدمج من المراجعة

/** فرع محلي يصلح هدفاً للدمج (فروع الجلسات seework/ مستبعدة) */
export interface MergeTarget {
  name: string;
  head: string;
  /** مفتوح (checked out) في مجلد المشروع نفسه */
  inProject?: boolean;
  /** مفتوح في مجلد ثاني (worktree ثاني): ما ندمج فيه */
  elsewhere?: string;
  /** commits فرع الجلسة اللي مو في هذا الهدف (اللي بتندمج) */
  ahead?: number;
  /** commits في الهدف مو في فرع الجلسة */
  behind?: number;
}

export interface MergeCommit {
  sha: string;
  subject: string;
  author: string;
  at: number;
}

/** وين يصير الدمج: مجلد المشروع (الفرع الهدف مفتوح فيه) أو نسخة مؤقتة للفرع الهدف */
export type MergeWhere = "project" | "temp";
export const MERGE_WHERE_LABEL: Record<MergeWhere, string> = { project: "في مجلد المشروع", temp: "في نسخة مؤقتة للفرع الهدف" };

/** خطة الدمج لفرع هدف: الفروع، والـ commits اللي بتندمج، ووين، وحالة الهدف */
export interface MergePlan {
  target: string | null;
  /** آخر commit للهدف كما شافه المستخدم؛ «دمج» يرسله والخادم يرفض لو تغيّر */
  targetHead: string | null;
  targets: MergeTarget[];
  /** commits فرع الجلسة اللي مو في الهدف */
  commits: MergeCommit[];
  /** ملفات في النسخة ما انحفظت بعد (تنحفظ commit في فرع الجلسة قبل الدمج) */
  uncommitted: number;
  where: MergeWhere | null;
  /** ملفات مجلد المشروع غير النظيفة (لو الهدف مفتوح فيه) */
  dirty: string[];
  /** سبب إن الهدف ما يصلح الحين (بالعربي) */
  targetProblem?: string;
  /** المستودع على GitHub: owner/repo وحالة gh */
  github?: { slug: string; gh: "missing" | "logged-out" | "ready"; /** false = ما عندك صلاحية دفع: «fork وفتح PR» */ canPush?: boolean };
  /** المشروع نسخة مُدارة من GitHub: الدمج المحلي مخفي، و«رفع الفرع وفتح PR» هو الإجراء */
  managed?: boolean;
}

/** دمج معلّق بتعارضات: الملفات، ونتيجة الدمج الحالية (بصمتها)، وفحوصها واعتمادها */
export interface MergeProgress {
  target: string;
  where: MergeWhere;
  /** مجلد الدمج: مجلد المشروع أو النسخة المؤقتة (يفتح في مساحة العمل) */
  dir: string;
  targetHead: string;
  branchHead: string;
  startedAt: number;
  /** كل الملفات اللي تعارضت عند البدء */
  files: string[];
  /** الملفات اللي ما انحلّت بعد */
  conflicted: string[];
  /** بصمة نتيجة الدمج الحالية (tree للمجلد كله)؛ null = ما انحسبت */
  resultHash: string | null;
  /** فحوص على نتيجة الدمج (diffHash فيها = بصمة النتيجة) */
  runs: CheckRun[];
  running?: string[];
  /** اعتماد نتيجة الدمج ببصمتها */
  approval?: { hash: string; at: number };
}

/** آخر دمج أو PR للجلسة (للعرض) */
export interface MergeDone {
  target: string;
  commit: string;
  where: MergeWhere;
  at: number;
}

export interface MergeGate {
  ok: boolean;
  reasons: string[];
}

/**
 * شروط «دمج»: القرار «معتمدة» على نفس الـ diff الحالي، وكل الفحوص الإلزامية نجحت على نفس الـ diff،
 * والفرع الهدف تحقّقنا منه (موجود، ما تغيّر عن اللي شافه المستخدم، ومكانه صالح).
 */
export function mergeGate(input: {
  decision?: ReviewDecision;
  diffHash: string | null;
  checks: readonly CheckCommand[];
  runs: readonly CheckRun[];
  running?: readonly string[];
  plan?: Pick<MergePlan, "target" | "targetHead" | "where" | "targetProblem" | "commits" | "uncommitted"> | null;
  /** آخر commit للهدف الحين (من الخادم)؛ لازم يساوي plan.targetHead */
  currentTargetHead?: string | null;
}): MergeGate {
  const reasons: string[] = [];
  const { decision, diffHash } = input;
  if (!diffHash) reasons.push("الـ diff ما انحسب بعد.");
  else if (!decision || decision.kind !== "approved") reasons.push("الـ diff ما اعتُمد في المراجعة.");
  else if (decision.diffHash !== diffHash) reasons.push("الـ diff تغيّر بعد الاعتماد؛ راجعه واعتمده من جديد.");
  const s = summarizeChecks(input.checks, input.runs, diffHash, input.running ?? []);
  if (s.overall === "failed") reasons.push("فيه فحص إلزامي فشل على هذا الـ diff.");
  else if (s.overall === "needs-run") reasons.push("الفحوص الإلزامية ما اشتغلت كلها على هذا الـ diff.");
  // plan undefined = شروط المراجعة فقط (لفتح PR)
  if (input.plan === undefined) return { ok: !reasons.length, reasons };
  const p = input.plan;
  if (!p || !p.target) reasons.push("اختر الفرع الهدف.");
  else if (p.targetProblem) reasons.push(p.targetProblem);
  else if (!p.targetHead || !p.where) reasons.push("ما تحقّقنا من حالة الفرع الهدف.");
  else if (input.currentTargetHead !== undefined && input.currentTargetHead !== p.targetHead) reasons.push("الفرع الهدف تغيّر من بعد ما فتحت الخطة؛ حدّثها.");
  else if (!p.commits.length && !p.uncommitted) reasons.push("ما فيه شي يندمج: الهدف فيه كل تغييرات الجلسة.");
  return { ok: !reasons.length, reasons };
}

/** شروط «إكمال الدمج» بعد التعارضات: كل الملفات انحلّت، والفحوص الإلزامية نجحت على النتيجة، والنتيجة نفسها معتمدة */
export function completeGate(p: Pick<MergeProgress, "conflicted" | "resultHash" | "runs" | "running" | "approval">, checks: readonly CheckCommand[]): MergeGate {
  const reasons: string[] = [];
  if (p.conflicted.length) reasons.push(`باقي ${p.conflicted.length} ${p.conflicted.length === 1 ? "ملف فيه تعارض" : "ملفات فيها تعارض"}.`);
  if (!p.resultHash) reasons.push("نتيجة الدمج ما انحسبت.");
  const s = summarizeChecks(checks, p.runs, p.resultHash, p.running ?? []);
  if (s.overall === "failed") reasons.push("فيه فحص إلزامي فشل على نتيجة الدمج.");
  else if (s.overall === "needs-run") reasons.push("شغّل الفحوص الإلزامية على نتيجة الدمج.");
  if (!p.approval) reasons.push("اعتمد نتيجة الدمج.");
  else if (p.approval.hash !== p.resultHash) reasons.push("نتيجة الدمج تغيّرت بعد الاعتماد؛ اعتمدها من جديد.");
  return { ok: !reasons.length, reasons };
}

/** حدود عنوان الـ PR ونصّه */
export const PR_MAX_TITLE = 250;
export const PR_MAX_BODY = 20_000;

/** عنوان ونص الـ PR من المهمة وملاحظة المراجعة */
export function prText(input: { title?: string; description?: string; note?: string; branch: string }): { title: string; body: string } {
  const title = (input.title?.replace(/[\r\n\0]+/g, " ").trim() || `SeeWork: ${input.branch}`).slice(0, PR_MAX_TITLE);
  const parts: string[] = [];
  const d = input.description?.trim();
  if (d) parts.push(d);
  const n = input.note?.trim();
  if (n) parts.push(`## ملاحظة المراجعة\n\n${n}`);
  parts.push(`أُنشئ من SeeWork (الفرع \`${input.branch}\`).`);
  return { title, body: parts.join("\n\n").replace(/\0/g, "").slice(0, PR_MAX_BODY) };
}

// ---------------------------------------------------------------- عقل المشروع

/** حدود كل مخزن (القواعد العامة، أو وثائق مشروع واحد) */
export const BRAIN_MAX_DOCS = 50;
export const BRAIN_MAX_BYTES = 100 * 1024;
export const BRAIN_MAX_TITLE = 100;
/** سقف مشترك (عامة + مشروع) للمحقون في تعليمات الجلسة؛ فوقه تبدأ الجلسة وتُحقن الوثائق لحد السقف فقط */
export const BRAIN_INJECT_MAX_BYTES = 32 * 1024;

/** وثيقة في عقل المشروع: عنوان ومحتوى markdown؛ order = ترتيب الحقن داخل مخزنها (يُحفظ مع الوثيقة) */
export interface BrainDoc {
  id: string;
  title: string;
  content: string;
  updatedAt: number;
  order?: number;
}

/** ملف تعليمات موجود في جذر المشروع يقدر المستخدم يستورده لوثيقة جديدة (ما نعدّل المستودع أبداً) */
export interface BrainImport {
  name: "CLAUDE.md" | "AGENTS.md";
  content: string;
}
/** أكبر ملف تعليمات نعرضه للاستيراد */
export const BRAIN_IMPORT_MAX_BYTES = 64 * 1024;

export type BrainScope = "global" | "project";

/** سطر في «القواعد المطبّقة»: وثيقة ومصدرها (عامة أو المشروع) */
export interface BrainApplied {
  id: string;
  title: string;
  source: BrainScope;
  /** تعدّت السقف فما انحقنت في الجلسة */
  dropped?: true;
}

/** ميزانية الحقن لمشروع: المحقون فعلاً، وتقدير التوكنز (أحرف/4)، وما أُسقط لتعدّي السقف */
export interface BrainBudget {
  capBytes: number;
  injectedBytes: number;
  /** الإجمالي لو انحقن كل شي */
  totalBytes: number;
  /** تقدير توكنز المحقون (عدد الأحرف / 4) */
  tokens: number;
  over: boolean;
  dropped: { id: string; title: string; source: BrainScope }[];
  /** المحقون فعلاً من كل مصدر (بايت، بدون المقدّمة) */
  bySource?: Record<BrainScope, number>;
}

// ---------------------------------------------------------------- «إنشاء خطة»

/** أقصى عدد مهام في خطة واحدة */
export const PLAN_MAX_TASKS = 30;
export const PLAN_MAX_GOAL = 4_000;
/** أقصى عدد معايير قبول للمهمة الواحدة في الخطة */
export const PLAN_MAX_CRITERIA = 20;

/**
 * مهمة في مسودة الخطة (قبل «اعتماد الخطة»). key معرّف محلي داخل المسودة فقط،
 * وdependsOn مفاتيح مهام ثانية في نفس المسودة (تتحوّل لمعرّفات المهام عند الاعتماد).
 */
export interface PlanDraftTask {
  key: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  engine: TaskEngine;
  dependsOn: string[];
}

export type PlanCheck = { ok: true; tasks: PlanDraftTask[] } | { ok: false; error: string };

/**
 * حالة طلب «إنشاء خطة» كما تصل للواجهة:
 *   running المخطّط شغّال؛ ready رجّع خطة صالحة (tasks)؛ invalid رجّع نصاً ما ينفع (raw + error)؛
 *   failed تعذّر التشغيل؛ cancelled أُلغي؛ approved اعتُمدت وانضافت المهام؛ approve-failed رُفض الاعتماد (error)
 */
export type PlanState = "running" | "ready" | "invalid" | "failed" | "cancelled" | "approved" | "approve-failed";

/** حلقة في اعتماديات المسودة: مسار مفاتيح يبدأ وينتهي بنفس المهمة، أو null */
export function findDraftCycle(tasks: readonly { key: string; dependsOn: readonly string[] }[]): string[] | null {
  const edges = new Map(tasks.map((t) => [t.key, t.dependsOn] as const));
  // 1 = في المسار الحالي، 2 = انتهى فحصها
  const mark = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const walk = (k: string): string[] | null => {
    if (mark.get(k) === 2) return null;
    if (mark.get(k) === 1) return [...stack.slice(stack.indexOf(k)), k];
    mark.set(k, 1);
    stack.push(k);
    for (const d of edges.get(k) ?? []) {
      if (!edges.has(d)) continue;
      const found = walk(d);
      if (found) return found;
    }
    stack.pop();
    mark.set(k, 2);
    return null;
  };
  for (const t of tasks) {
    const found = walk(t.key);
    if (found) return found;
  }
  return null;
}

const ENGINE_ALIASES: Record<string, TaskEngine> = { "claude-code": "claude-code", claude: "claude-code", "claude code": "claude-code", codex: "codex" };

/** معايير القبول كنص المهمة: سطر «- » لكل معيار */
export const acceptanceText = (criteria: readonly string[]) => criteria.map((c) => `- ${c}`).join("\n");

/**
 * يتحقق من مسودة (من الواجهة عند الاعتماد، أو بعد تحويل رد المخطّط): العدد 1..PLAN_MAX_TASKS، المفاتيح فريدة،
 * العنوان والنصوص ضمن الحدود، المحرّك معروف، الاعتماديات مفاتيح موجودة بدون النفس وبدون حلقة.
 */
export function checkPlanDraft(v: unknown): PlanCheck {
  if (!Array.isArray(v)) return { ok: false, error: "الخطة لازم تكون قائمة مهام." };
  if (!v.length) return { ok: false, error: "الخطة فاضية: ما فيها ولا مهمة." };
  if (v.length > PLAN_MAX_TASKS) return { ok: false, error: `الخطة فيها ${v.length} مهمة، والحد الأقصى ${PLAN_MAX_TASKS}.` };
  const keys = new Set<string>();
  const out: PlanDraftTask[] = [];
  for (const [i, raw] of v.entries()) {
    const at = `المهمة ${i + 1}`;
    const t = raw as Partial<PlanDraftTask> | null;
    if (!t || typeof t !== "object") return { ok: false, error: `${at}: صيغتها غير صالحة.` };
    if (typeof t.key !== "string" || !t.key || keys.has(t.key)) return { ok: false, error: `${at}: معرّفها مكرر أو ناقص.` };
    keys.add(t.key);
    const title = typeof t.title === "string" ? t.title.trim() : "";
    if (!title) return { ok: false, error: `${at}: العنوان مطلوب.` };
    if (title.length > TASK_MAX_TITLE) return { ok: false, error: `${at}: العنوان أطول من ${TASK_MAX_TITLE} حرف.` };
    if (typeof t.description !== "string") return { ok: false, error: `${at}: الوصف لازم يكون نصاً.` };
    if (t.description.length > TASK_MAX_TEXT) return { ok: false, error: `${at}: الوصف أطول من الحد.` };
    if (!Array.isArray(t.acceptanceCriteria) || t.acceptanceCriteria.some((c) => typeof c !== "string")) return { ok: false, error: `${at}: معايير القبول لازم تكون قائمة نصوص.` };
    const criteria = t.acceptanceCriteria.map((c) => c.trim()).filter(Boolean);
    if (criteria.length > PLAN_MAX_CRITERIA) return { ok: false, error: `${at}: أكثر من ${PLAN_MAX_CRITERIA} معيار قبول.` };
    if (acceptanceText(criteria).length > TASK_MAX_TEXT) return { ok: false, error: `${at}: معايير القبول أطول من الحد.` };
    if (!(TASK_ENGINES as readonly unknown[]).includes(t.engine)) return { ok: false, error: `${at}: المحرّك غير معروف.` };
    if (!Array.isArray(t.dependsOn) || t.dependsOn.some((d) => typeof d !== "string")) return { ok: false, error: `${at}: الاعتماديات غير صالحة.` };
    const deps = [...new Set(t.dependsOn)];
    if (deps.length > TASK_MAX_DEPS) return { ok: false, error: `${at}: أكثر من ${TASK_MAX_DEPS} اعتمادية.` };
    out.push({ key: t.key, title, description: t.description, acceptanceCriteria: criteria, engine: t.engine as TaskEngine, dependsOn: deps });
  }
  const titleOf = new Map(out.map((t) => [t.key, t.title]));
  for (const [i, t] of out.entries()) {
    if (t.dependsOn.includes(t.key)) return { ok: false, error: `المهمة ${i + 1}: ما تعتمد على نفسها.` };
    if (t.dependsOn.some((d) => !keys.has(d))) return { ok: false, error: `المهمة ${i + 1}: تعتمد على مهمة مو في الخطة.` };
  }
  const cycle = findDraftCycle(out);
  if (cycle) return { ok: false, error: `الاعتماديات تصنع حلقة: ${cycle.map((k) => `«${titleOf.get(k)}»`).join(" ← ")}.` };
  return { ok: true, tasks: out };
}

/**
 * يحوّل رد المخطّط ({ tasks: [{ title, description, acceptanceCriteria[], engine, dependsOn[] }] }) لمسودة ويتحقق منها.
 * dependsOn أرقام المهام في نفس القائمة (من 1) أو عناوينها بالضبط؛ المحرّك الناقص = defaultEngine.
 */
export function validatePlan(raw: unknown, defaultEngine: TaskEngine): PlanCheck {
  const r = raw as { tasks?: unknown } | null;
  if (!r || typeof r !== "object" || Array.isArray(r) || !Array.isArray(r.tasks)) return { ok: false, error: "الرد لازم يكون كائن JSON فيه tasks (قائمة)." };
  const list = r.tasks as unknown[];
  if (list.length > PLAN_MAX_TASKS) return { ok: false, error: `الخطة فيها ${list.length} مهمة، والحد الأقصى ${PLAN_MAX_TASKS}.` };
  const keyOf = (i: number) => `t${i + 1}`;
  const titles = list.map((t) => (t && typeof t === "object" && typeof (t as { title?: unknown }).title === "string" ? (t as { title: string }).title.trim() : ""));
  const draft: unknown[] = [];
  for (const [i, item] of list.entries()) {
    const at = `المهمة ${i + 1}`;
    const t = item as Record<string, unknown> | null;
    if (!t || typeof t !== "object" || Array.isArray(t)) return { ok: false, error: `${at}: لازم تكون كائناً.` };
    if (t.description !== undefined && typeof t.description !== "string") return { ok: false, error: `${at}: الوصف لازم يكون نصاً.` };
    let engine: unknown = defaultEngine;
    if (t.engine !== undefined && t.engine !== null && t.engine !== "") {
      engine = typeof t.engine === "string" ? ENGINE_ALIASES[t.engine.trim().toLowerCase()] : undefined;
      if (!engine) return { ok: false, error: `${at}: المحرّك «${String(t.engine)}» غير معروف (المسموح: ${TASK_ENGINES.join("، ")}).` };
    }
    const crit = t.acceptanceCriteria ?? [];
    if (!Array.isArray(crit)) return { ok: false, error: `${at}: acceptanceCriteria لازم تكون قائمة.` };
    const depsRaw = t.dependsOn ?? [];
    if (!Array.isArray(depsRaw)) return { ok: false, error: `${at}: dependsOn لازم تكون قائمة.` };
    const deps: string[] = [];
    for (const d of depsRaw) {
      const n = typeof d === "number" ? d : typeof d === "string" && /^\d+$/.test(d.trim()) ? Number(d.trim()) : NaN;
      if (Number.isInteger(n) && n >= 1 && n <= list.length) deps.push(keyOf(n - 1));
      else if (typeof d === "string" && d.trim() && titles.filter((x) => x === d.trim()).length === 1) deps.push(keyOf(titles.indexOf(d.trim())));
      else return { ok: false, error: `${at}: اعتمادية غير معروفة (${JSON.stringify(d)}).` };
    }
    draft.push({ key: keyOf(i), title: t.title, description: t.description ?? "", acceptanceCriteria: crit, engine, dependsOn: deps });
  }
  return checkPlanDraft(draft);
}

/** كائنات JSON المتوازنة في النص (مع مراعاة النصوص بين علامتي التنصيص)، بالترتيب */
function jsonObjects(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"' && depth > 0) inStr = true;
    else if (c === "{") {
      if (depth++ === 0) start = i;
    } else if (c === "}" && depth > 0 && --depth === 0) out.push(text.slice(start, i + 1));
  }
  return out;
}

/**
 * يطلع خطة من نص المخطّط: كتل ```json (الأخيرة أولاً)، وإلا آخر كائن JSON فيه tasks، ثم يتحقق منها.
 * فشل التحويل أو التحقق يرجّع السبب (والواجهة تعرض النص الخام وتسمح بإعادة المحاولة).
 */
export function parsePlanOutput(text: string, defaultEngine: TaskEngine): PlanCheck {
  const fenced = [...text.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi)].map((m) => m[1].trim());
  const candidates = [...fenced.reverse(), ...jsonObjects(text).reverse()];
  for (const c of candidates) {
    let v: unknown;
    try {
      v = JSON.parse(c);
    } catch {
      continue;
    }
    if (v && typeof v === "object" && "tasks" in v) return validatePlan(v, defaultEngine);
  }
  return { ok: false, error: text.trim() ? "ما لقيت في الرد JSON صالحاً فيه tasks." : "المخطّط ما رجّع أي نص." };
}
/**
 * «الجدولة»: جدول يومي واحد لكل مشروع (قائمة + وقت HH:MM + منطقة زمنية).
 * الحساب هنا بدالة نقية (بدون ساعة النظام) عشان ينختبر؛ الخادم هو اللي ينفّذ.
 */

export const SCHEDULE_DEFAULT_TZ = "Asia/Riyadh";

/** نتيجة آخر تشغيل مجدول: بدأ / تخطّى (مع السبب) / فشل (مع السبب) / فات (الخادم كان مطفي وقته؛ ما يُشغَّل تلقائياً) */
export type ScheduleResult = "started" | "skipped" | "failed" | "missed";

export const SCHEDULE_RESULT_LABEL: Record<ScheduleResult, string> = { started: "بدأت", skipped: "تخطّت", failed: "فشلت", missed: "فات" };

export interface ScheduleLastRun {
  /** وقت الموعد المجدول (مو وقت التنفيذ) */
  at: number;
  result: ScheduleResult;
  reason?: string;
  /** عدد المهام اللي دخلت الطابور أو الانتظار (لنتيجة «بدأت») */
  tasks?: number;
}

/** التكرار: مرة واحدة (تاريخ YYYY-MM-DD)، يومياً، أيام العمل (الأحد–الخميس)، أسبوعياً (أيام 0=الأحد…6=السبت)، شهرياً (يوم 1–31؛ الشهر الأقصر ينزل لآخر يوم فيه) */
export type ScheduleRepeat = { kind: "once"; date: string } | { kind: "daily" } | { kind: "weekdays" } | { kind: "weekly"; days: number[] } | { kind: "monthly"; day: number };
export const SCHEDULE_DAILY: ScheduleRepeat = { kind: "daily" };

/** الجدول كما تراه الواجهة */
export interface ProjectSchedule {
  listId: string;
  /** القديم بلا تكرار = يومياً */
  repeat?: ScheduleRepeat;
  /** HH:MM بتوقيت المنطقة */
  time: string;
  timeZone: string;
  enabled: boolean;
  /** الموعد الجاي (null لو معطّل) */
  nextRun: number | null;
  lastRun?: ScheduleLastRun;
}

export const isValidTime = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

export function isValidTimeZone(v: unknown): v is string {
  if (typeof v !== "string" || !v || v.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function parts(utcMs: number, tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    fmtCache.set(tz, f);
  }
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(utcMs))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** فرق المنطقة عن UTC بالملي ثانية في لحظة معيّنة */
export function tzOffsetMs(utcMs: number, tz: string): number {
  const p = parts(utcMs, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000;
}

/** لحظة UTC لوقت محلي في منطقة. وقت يتكرر (نهاية التوقيت الصيفي) = أوله؛ وقت ما يوجد (بدايته) = بعد الفجوة */
export function zonedTimeToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const DAY = 86_400_000;
  const offs = [...new Set([tzOffsetMs(guess - DAY, tz), tzOffsetMs(guess + DAY, tz)])];
  const valid = offs.map((o) => guess - o).filter((c) => tzOffsetMs(c, tz) === guess - c);
  if (valid.length) return Math.min(...valid);
  return guess - Math.min(...offs);
}

/** موعد اليوم المحلي (حسب تاريخ `ref` في المنطقة) مزاحاً بـ dayShift أيام */
function slotOn(ref: number, dayShift: number, time: string, tz: string): number {
  const p = parts(ref, tz);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day + dayShift));
  const [h, m] = time.split(":").map(Number);
  return zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, m, tz);
}

/** أول موعد بعد `after` (صارم) */
export function nextRun(time: string, tz: string, after: number): number {
  for (let k = -1; k <= 2; k++) {
    const t = slotOn(after, k, time, tz);
    if (t > after) return t;
  }
  throw new Error("تعذّر حساب الموعد الجاي");
}

/** آخر موعد قبل `at` أو عنده */
export function lastSlot(time: string, tz: string, at: number): number {
  for (let k = 1; k >= -2; k--) {
    const t = slotOn(at, k, time, tz);
    if (t <= at) return t;
  }
  throw new Error("تعذّر حساب آخر موعد");
}

const pad2 = (n: number) => String(n).padStart(2, "0");

type Recurring = { time: string; timeZone: string; repeat?: ScheduleRepeat };

/** هل اليوم المحلي (y-mo-d) يطابق التكرار */
function dayMatches(r: ScheduleRepeat, y: number, mo: number, d: number): boolean {
  const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  switch (r.kind) {
    case "daily":
      return true;
    case "weekdays":
      return dow <= 4;
    case "weekly":
      return r.days.includes(dow);
    case "monthly":
      return d === Math.min(r.day, new Date(Date.UTC(y, mo, 0)).getUTCDate());
    case "once":
      return r.date === `${y}-${pad2(mo)}-${pad2(d)}`;
  }
}

/** موعد يوم (ref + shift) بتوقيت المنطقة لو اليوم يطابق التكرار */
function repeatSlot(ref: number, shift: number, time: string, tz: string, r: ScheduleRepeat): number | null {
  const p = parts(ref, tz);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day + shift));
  if (!dayMatches(r, day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate())) return null;
  const [h, m] = time.split(":").map(Number);
  return zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, m, tz);
}

const onceAt = (s: Recurring & { repeat: { kind: "once"; date: string } }) => {
  const [y, mo, d] = s.repeat.date.split("-").map(Number);
  const [h, m] = s.time.split(":").map(Number);
  return zonedTimeToUtc(y, mo, d, h, m, s.timeZone);
};

const REPEAT_SPAN = 400;

/** أول موعد بعد `after` حسب التكرار؛ null لو ما بقي (مرة واحدة مضت) */
export function nextRunOf(s: Recurring, after: number): number | null {
  const r = s.repeat ?? SCHEDULE_DAILY;
  if (r.kind === "once") {
    const t = onceAt({ ...s, repeat: r });
    return t > after ? t : null;
  }
  for (let k = -1; k <= REPEAT_SPAN; k++) {
    const t = repeatSlot(after, k, s.time, s.timeZone, r);
    if (t !== null && t > after) return t;
  }
  return null;
}

/** آخر موعد قبل `at` أو عنده حسب التكرار؛ null لو ما فيه */
export function lastSlotOf(s: Recurring, at: number): number | null {
  const r = s.repeat ?? SCHEDULE_DAILY;
  if (r.kind === "once") {
    const t = onceAt({ ...s, repeat: r });
    return t <= at ? t : null;
  }
  for (let k = 1; k >= -REPEAT_SPAN; k--) {
    const t = repeatSlot(at, k, s.time, s.timeZone, r);
    if (t !== null && t <= at) return t;
  }
  return null;
}

/** المواعيد الجاية (حتى n) */
export function nextRunsOf(s: Recurring, after: number, n: number): number[] {
  const out: number[] = [];
  let t = after;
  while (out.length < n) {
    const x = nextRunOf(s, t);
    if (x === null) break;
    out.push(x);
    t = x;
  }
  return out;
}

/**
 * موعد فات والخادم مطفي: آخر موعد (≤ now) أحدث من المحسوب `handledUntil` والجدول مفعّل.
 * يرجّع وقته، أو null لو ما فات شي.
 */
export function missedSlot(s: Recurring & { enabled: boolean; handledUntil: number }, now: number): number | null {
  if (!s.enabled) return null;
  const slot = lastSlotOf(s, now);
  return slot !== null && slot > s.handledUntil ? slot : null;
}

/** تحقق من تكرار مدخل (القديم بلا تكرار = يومياً)؛ null = غير صالح */
export function checkRepeat(v: unknown): ScheduleRepeat | null {
  if (v === undefined || v === null) return SCHEDULE_DAILY;
  if (typeof v !== "object") return null;
  const r = v as { kind?: unknown; date?: unknown; days?: unknown; day?: unknown };
  if (r.kind === "daily" || r.kind === "weekdays") return { kind: r.kind };
  if (r.kind === "once") {
    if (typeof r.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return null;
    const [y, m, d] = r.date.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? { kind: "once", date: r.date } : null;
  }
  if (r.kind === "weekly") {
    if (!Array.isArray(r.days) || !r.days.length || !r.days.every((x) => Number.isInteger(x) && x >= 0 && x <= 6)) return null;
    return { kind: "weekly", days: [...new Set(r.days as number[])].sort((a, b) => a - b) };
  }
  if (r.kind === "monthly") return Number.isInteger(r.day) && (r.day as number) >= 1 && (r.day as number) <= 31 ? { kind: "monthly", day: r.day as number } : null;
  return null;
}

export type ScheduleCheck = { ok: true; listId: string; time: string; timeZone: string; enabled: boolean; repeat: ScheduleRepeat } | { ok: false; error: string };

/** تحقق من مدخلات الحفظ */
export function checkScheduleInput(v: unknown, listIds: readonly string[]): ScheduleCheck {
  const x = v as { listId?: unknown; time?: unknown; timeZone?: unknown; enabled?: unknown; repeat?: unknown } | null;
  if (!x || typeof x !== "object") return { ok: false, error: "صيغة الجدول غير صالحة." };
  if (typeof x.listId !== "string" || !listIds.includes(x.listId)) return { ok: false, error: "القائمة غير موجودة." };
  if (!isValidTime(x.time)) return { ok: false, error: "الوقت لازم يكون بصيغة HH:MM (مثل 09:30)." };
  const timeZone = x.timeZone === undefined || x.timeZone === "" ? SCHEDULE_DEFAULT_TZ : x.timeZone;
  if (!isValidTimeZone(timeZone)) return { ok: false, error: "المنطقة الزمنية غير معروفة." };
  if (typeof x.enabled !== "boolean") return { ok: false, error: "حالة التفعيل غير صالحة." };
  const repeat = checkRepeat(x.repeat);
  if (!repeat) return { ok: false, error: "التكرار غير صالح." };
  return { ok: true, listId: x.listId, time: x.time, timeZone, enabled: x.enabled, repeat };
}

/** يوم في «الاستخدام» (بداية اليوم بتوقيت الجهاز): التكلفة (Claude فقط) والتوكنز */
export interface EngineUsageDay {
  day: number;
  costUsd?: number;
  input: number;
  output: number;
}

/** استخدام محرّك لفترة: الأيام والمجاميع وأعلى المشاريع (حصّتها من التكلفة، أو من التوكنز لو ما فيه تكلفة) */
export interface EngineUsage {
  days: EngineUsageDay[];
  totals: { costUsd?: number; input: number; output: number; sessions: number };
  projects: { name: string; share: number }[];
}
