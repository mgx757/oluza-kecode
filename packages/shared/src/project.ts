import type { Engine } from "./engines.ts";
import type { CopyInfo, MergeGuardInfo } from "./merge.ts";

export interface ProjectPolicy {
  /** تشتغل بدون سؤال في الوصول الجزئي */
  allow: string[];
  /** تسأل دائماً، حتى في الوصول الكامل */
  ask: string[];
  /** ترفض في كل الأوضاع */
  deny: string[];
  /** ملفات ما تتعدّل في كل الأوضاع */
  protect: string[];
  /** مواقع يفتحها الوكيل بدون سؤال في الوصول الجزئي (example.com أو *.example.com) */
  sites: string[];
  /** المواقع برا القائمة: تسأل دائماً، أو ترفض. ما له أثر والقائمة فاضية و"ask" */
  otherSites: "ask" | "block";
}
export const EMPTY_POLICY: ProjectPolicy = { allow: [], ask: [], deny: [], protect: [], sites: [], otherSites: "ask" };

/** ليش سمح SeeWork بدون سؤال: وضع الموافقات، أو عنوان معاينة وافقت عليه، أو فحص من إعداد الفحوص، أو سياسة المشروع */
export const AUDIT_WHY = ["partial", "full", "address", "check", "policy"] as const;
export type AuditWhy = (typeof AUDIT_WHY)[number];
/** سطر في سجل السماح التلقائي (audit-log) */
export interface AuditEntry {
  at: number;
  engine: Engine;
  tool: string;
  /** الأمر أو الملفات أو المدخلات، مقصوص وبدون أسرار */
  what: string;
  why: AuditWhy;
  sessionId: string;
  /** مجلد المشروع؛ غير موجود = محادثة سريعة */
  dir?: string;
  /** من وكيل فرعي */
  sub?: true;
}

/** سر في مشروع: متغيّر بيئة قيمته في مخزن كلمات المرور وما ترجع للواجهة. agent = الوكيل وأوامره تشوفه */
export interface ProjectSecret {
  name: string;
  agent: boolean;
}
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const MAX_PROJECT_SECRETS = 50;
/** مخزن ويندوز ياخذ 2560 بايت للقيمة (1280 حرف) */
export const MAX_SECRET_CHARS = 1200;

/** ملف تغيّر (في لوحة التغييرات أو بعد أمر shell) */
/** نوع مدخل ذاكرة المشروع: summary يكتبه SeeWork (ملخص جلسة)، والباقي يكتبها المستخدم */
export const MEMORY_KINDS = ["decision", "convention", "note", "summary"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
/** الأنواع اللي يقدر الوكيل يقترحها (الملخص يكتبه SeeWork بنفسه) */
export const MEMORY_PROPOSAL_KINDS = ["decision", "convention", "note"] as const;
export type MemoryProposalKind = (typeof MEMORY_PROPOSAL_KINDS)[number];
/** الذاكرة العامة: عن المستخدم نفسه (أسلوبه وتفضيلاته وقراراته)، توصل لكل المحادثات. ما فيها ملخصات جلسات */
export const GENERAL_MEMORY = "general";
/** وش يقترح الوكيل: إضافة، أو تعديل مدخل موجود، أو حذفه */
export const MEMORY_ACTIONS = ["add", "edit", "delete"] as const;
export type MemoryAction = (typeof MEMORY_ACTIONS)[number];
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
  /** ملخص كتبه الوكيل بطلب المستخدم، وكم رسالة للمستخدم كانت وقتها: التلقائي يضيف تحته اللي بعدها */
  agent?: { text: string; messages: number };
}

/** فحص مجلد قبل بدء جلسة فيه (رد على inspect-folder) */
/** سقف العمل من آخر رسالة للمستخدم؛ حقل غير موجود = بدون حد */
export interface WorkLimits {
  costUsd?: number;
  minutes?: number;
}
export const MAX_LIMIT_USD = 1000;
export const MAX_LIMIT_MINUTES = 1440;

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
  /** إعداد فحص ما قبل الدمج للمستودع */
  mergeGuard?: MergeGuardInfo;
  /** سقف التكلفة والوقت لشغل المشروع؛ error = سبب رفض آخر حفظ */
  limits?: WorkLimits & { error?: string };
  /** بعد كل دمج، المحرّك يقترح ملاحظات للذاكرة (مطفّي من البداية) */
  mergeNotes?: boolean;
  /** وش نسوي بحزم النسخ الجديدة */
  packages?: PackagesChoice;
  /** سياسة المشروع؛ error = سبب رفض آخر حفظ، broken = الملف ما ينقرأ (كل شي يسأل لين ينحفظ من جديد) */
  policy?: ProjectPolicy & { error?: string; broken?: true };
  /** أسماء أسرار المشروع بدون قيمها */
  secrets?: { list: ProjectSecret[]; error?: string };
  /** إعدادات Claude في المجلد (سكلز ووكلاء وأوامر وخوادم MCP) وقرار الثقة فيه */
  trust?: ProjectTrustInfo;
  openCodeTrust?: ProjectTrustInfo;
}

/** محرّكات لها قرار ثقة بالمجلد (caps.trust) */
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

/** أمر يشتغل لحاله مع شغل Claude، من .claude/settings.json حق المشروع. كل أمر يحتاج موافقة لحاله */
export interface ProjectHook {
  /** بصمة الأمر ومحتوى سكربته: الموافقة عليها */
  key: string;
  event: string;
  /** الأدوات اللي يشتغل معها */
  matcher?: string;
  command: string;
  /** ملفات المشروع اللي يشغّلها */
  files: string[];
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
  hooks?: ProjectHook[];
  /** hooks بنوع ما يشغّله SeeWork */
  unsupportedHooks?: number;
}

/** قرار ثقة محفوظ (لقائمة «المجلدات الموثوقة» في الإعدادات) */
export interface TrustEntry {
  engine?: TrustEngine;
  root: string;
  decision: TrustDecision;
  decidedAt: number;
  /** خوادم .mcp.json الحالية في المجلد مع حالتها */
  mcp: ProjectMcpServer[];
  hooks?: ProjectHook[];
  /** المجلد ما عاد موجوداً */
  missing?: boolean;
}

/** نافذة الثقة لازم تطلع قبل بدء الجلسة: ما انسأل وفيه شي ينحمّل، أو موثوق وفيه خادم MCP جديد أو تغيّر أمره */
export function needsTrustPrompt(t: ProjectTrustInfo | undefined): boolean {
  if (!t) return false;
  if (t.engine === "opencode") return t.decision === null;
  if (t.decision === null) return t.skills + t.agents + t.commands + t.mcp.length + (t.hooks?.length ?? 0) > 0;
  return t.decision === "trusted" && [...t.mcp, ...(t.hooks ?? [])].some((m) => m.state === "new" || m.state === "changed");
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
  /** النسخة ما فيها الحزم */
  missing?: boolean;
  /** نقدر نربطها من المشروع الأصلي (نفس ملف lock وحزمه موجودة) */
  linkable?: boolean;
  /** الأصل ناقصه الحزم: الأمر اللي يثبّتها فيه مرة وحدة، وبعدها ترتبط بها النسخ */
  shareCommand?: string;
  /** node_modules رابط لمجلد المشروع الأصلي */
  linked?: boolean;
}

/** برنامج ماسك ملف مقفول. ours = شغّله SeeWork (سيرفر تجربة مثلاً) فنقدر نوقفه بضغطة */
export interface FileHolder {
  pid: number;
  name: string;
  ours?: true;
  startedAt?: number;
}

/** خطأ معروف في مخرجات أمر فشل، نعرضه ببطاقة تشرحه */
export type SessionProblem =
  | {
      id: string;
      kind: "native";
      /** إصدار Node اللي انبنت له المكتبة، واللي شغّلها */
      built?: string;
      running?: string;
      /** أمر الحل (إعادة بناء، أو تثبيت لو الحزم مربوطة)؛ ناقص = ما لقينا ملف lock */
      command?: string;
      linked?: true;
    }
  | {
      id: string;
      kind: "locked";
      path: string;
      /** جاري البحث عن البرنامج */
      checking?: true;
      holders?: FileHolder[];
      /** الملف ما عاد موجوداً */
      gone?: true;
    };

/** حزم النسخ الجديدة لكل مشروع: ask = بطاقة تسأل، link = اربط من الأصلي، main = ولو ناقصه ثبّتها فيه مرة واربط، install = ثبّت في النسخة، never = لا تسأل */
export const PACKAGES_CHOICES = ["ask", "link", "main", "install", "never"] as const;
export type PackagesChoice = (typeof PACKAGES_CHOICES)[number];
