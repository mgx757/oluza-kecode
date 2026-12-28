import type { ApprovalMode, AskQuestion, AutoApprovalRequest, Engine, ReasoningEffort, ServerEvent, WorkspaceInfo } from "@seework/shared";
import type { ReplayPool } from "./replay.js";
import type { ApprovalDecision, ProjectLaunch } from "./engines/types.js";
import type { DelegationDeps } from "./delegation.js";
import type { ScopedLogger } from "./log.js";
import type { Session } from "./session.js";
import type { SessionMeta, SessionStore } from "./store.js";

export type Emit = (event: ServerEvent) => void;
export type EngineState = NonNullable<SessionMeta["otherEngines"]>[Engine];
export interface Waiter {
  resolve: (decision: ApprovalDecision) => void;
  input: Record<string, unknown>;
  /** للسجل فقط: اسم الأداة والملف، بدون أي مدخلات أخرى (قد تحوي أوامر أو محتوى) */
  tool: string;
  file?: string;
  /** معرّف استدعاء الأداة عند المحرّك (يرجع في onToolDone) */
  callId?: string;
  /** طلب AskUserQuestion: ما ينحل إلا بجواب (answer)، مو بموافقة */
  questions?: AskQuestion[];
  /** جواب فيه مرفقات يُحفظ الحين: يمنع جواباً ثانياً على نفس السؤال */
  saving?: boolean;
  signal: AbortSignal;
  auto?: AutoApprovalRequest;
  /** كتابة في طرفية شغّالة (Codex)، مو أمر جديد */
  stdin?: true;
  /** المحرّك اللي طلب (محرّك الجلسة، أو محرّك وكيل فرعي) */
  engine: Engine;
  /** الطالب بوضع التخطيط وقت القرار */
  planning: () => boolean;
  /** معرّف التفويض لو الطلب من وكيل فرعي */
  sub?: string;
}

export interface SessionOptions {
  /** نقل سياق المحادثة لما يتبدّل المحرّك (الإعداد العام)؛ بدونه = مفعّل */
  handoffEnabled?: () => boolean;
  /** تنبيه قراءة الملفات الكبيرة مفعّل */
  warnLargeReads?: () => boolean;
  /** النسبة اللي يبدأ عندها ضغط السياق التلقائي، و0 = مطفّي (الإعداد العام) */
  autoCompact?: () => number;
  contextLimit?: () => number;
  /** تعليمات أسلوب الرد (outputStyle.ts)؛ "" = بدون */
  outputStyle?: () => string;
  /** مخزن الحفظ على القرص؛ بدونه الجلسة في الذاكرة فقط */
  store?: SessionStore;
  /** مخزن الإعادة بعد الانقطاع (مشترك بين جلسات الخادم بحد إجمالي)؛ بدونه مخزن خاص بالجلسة */
  replay?: ReplayPool;
  /** جلسة محفوظة نستعيدها: نفس المعرّف والتكلفة ومعرّف جلسة المحرّك، وحالتها idle */
  restore?: SessionMeta;
  /** معرّف الجلسة الجديدة (لو انحجز قبلها، مثلاً لتسمية فرع النسخة) */
  id?: string;
  /** أين تشتغل الجلسة الجديدة؛ بدونه: مباشرة في cwd بدون لقطات git */
  workspace?: WorkspaceInfo;
  /** سطر توضيحي يُكتب في سجل الجلسة الجديدة عند إنشائها (مثل: الملفات اللي نُسخت للنسخة) */
  notice?: string;
  /** نموذج الجلسة الجديدة (بدونه أو default = الافتراضي) */
  model?: string;
  effort?: ReasoningEffort | null;
  /** وضع الموافقات للجلسة الجديدة (بدونه = ask) */
  approvalMode?: ApprovalMode;
  planMode?: boolean;
  /** الجلسات الثانية الموجودة (الخادم يعطينا قائمتها): نعرف منها مين يشاركنا نفس النسخة بعد /clear */
  siblings?: (self: Session) => Session[];
  /**
   * يجهّز إعدادات المشروع عند كل تشغيل لعملية المحرّك (prepareProjectLaunch في projectTrust.ts، لـ Claude بس).
   * بدونه ما ينحمّل شي من المشروع
   */
  projectLaunch?: ProjectLaunchFn;
  /** التفويض لمحرّك ثاني (القفل والتحقق من المحرّكات)؛ بدونه بدون قفل ولا أداة */
  delegation?: DelegationDeps;
  /** المجلد الأصلي موثوق؟ (OpenCode: بدونها يشتغل بدون إعدادات المشروع وإضافاته وخوادم MCP) */
  projectTrusted?: (originalDir: string) => boolean;
}

export type ProjectLaunchFn = (opts: { sessionId: string; cwd: string; originalDir: string; log: ScopedLogger }) => { launch: ProjectLaunch | null; notices: string[] };
