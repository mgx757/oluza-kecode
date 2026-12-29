import type { Engine } from "./engines.ts";

/** مفتاح لوحة المهام اللي ما لها مشروع. مفاتيح المشاريع بصمات، فما تتطابق معه */
export const GENERAL_BOARD = "general";

export const APP_PAGES = ["chats", "projects", "tasks", "agents", "toolkit", "usage", "settings", "activity", "about"] as const;
export type AppPage = (typeof APP_PAGES)[number];

/** أشياء محفوظة في الواجهة (مو الخادم) يقدر الوكيل يغيّرها بأداة seework_app */
export type AppControlAction =
  | { kind: "project"; dir: string; name?: string; pinned?: boolean }
  /** إخفاء من القائمة مثل زر «إزالة»: الملفات والمحادثات تبقى */
  | { kind: "hide-project"; dir: string; chats: string[] }
  | { kind: "chat"; id: string; name?: string; pinned?: boolean }
  | { kind: "page"; page: AppPage }
  | { kind: "theme"; theme: "light" | "dark" };

/** إعدادات عامة على مستوى SeeWork كله (مو لمشروع ولا جلسة) */
export interface Preferences {
  /** يضغط سياق المحادثة لحاله لما يقرب من حد النموذج */
  autoCompact: boolean;
  /** النسبة اللي يبدأ عندها الضغط التلقائي (AUTO_COMPACT_RANGE) */
  autoCompactAt: number;
  /** أقصى سياق للمحادثة بالتوكنز (CONTEXT_LIMITS)؛ 0 = حد النموذج. ما يكبّر النموذج، بس يصغّره */
  contextLimit: number;
  /** نقل سياق المحادثة للمحرّك الجديد لما يتبدّل المحرّك (مفعّل افتراضياً) */
  handoff: boolean;
  /** وكيل الجلسة يقدر يفوّض مهمة لمحرّك ثاني بأداة seework_delegate (كل طلب ببطاقة). يطبّق من تشغيل المحرّك الجاي */
  allowAgentDelegation: boolean;
  /** وكيل الجلسة يقدر يقرأ قائمة مشاريع المستخدم ومهامها بأداة list_projects (قراءة بس). يطبّق من تشغيل المحرّك الجاي، والإطفاء فوراً */
  agentListsProjects: boolean;
  /** وكيل المحادثة يقرأ محادثات مشروعه الثانية ويراسلها (أدوات project_chats وmessage_chat) */
  agentChats: boolean;
  /** الوكيل يدير التطبيق لما يطلب المستخدم: مهام ومواعيد ومشاريع ومحادثات (أداة seework_app). الحذف دايماً ببطاقة */
  agentApp: boolean;
  /** ينسخ سكلز المستخدم ووكلاءه وأوامره وCLAUDE.md من ~/.claude لمجلد Claude الخاص بـ SeeWork. يطبّق من تشغيل المحرّك الجاي */
  shareClaudeExtras: boolean;
  /** مهلة التفويض بالدقائق (DELEGATION_TIMEOUT_RANGE) */
  delegationTimeoutMin: number;
  /** الواجهة تختار محرّك المحادثة الجديدة من نتائج المحرّكات (مطفّي من البداية) */
  autoEngine: boolean;
  /** أقصى مهام شغّالة مع بعض لكل محرّك؛ الزايد من مهام اللوحة ينتظر دوره. 0 = بدون حد */
  maxParallelTasks: number;
  /** «الحَكَم»: المحرّك اللي يقارن المحاولات المتوازية لما يطلب المستخدم؛ فاضي = مطفّي */
  judgeEngine: Engine | "";
  /** تنبيه لما الوكيل يقرأ ملفاً كبيراً كامل، وتوجيه للوكيل يقرأ جزء منه (مفعّل من البداية) */
  warnLargeReads: boolean;
  /** أسلوب ردود الوكيل في كل المحادثات (outputStyle.ts) */
  outputStyle: OutputStyle;
  /** نص الأسلوب المخصّص؛ يبقى محفوظ لو اختار المستخدم غيره */
  outputStyleText: string;
}
export const OUTPUT_STYLES = ["default", "concise", "explain", "custom"] as const;
export type OutputStyle = (typeof OUTPUT_STYLES)[number];
export const MAX_OUTPUT_STYLE_TEXT = 2000;
/** الضغط التلقائي يبدأ لما يوصل السياق نسبة من حجم النموذج يختارها المستخدم */
export const AUTO_COMPACT_RANGE = { min: 50, max: 95 } as const;
export const PARALLEL_LIMITS = [0, 1, 2, 3, 4, 5, 6, 8, 10] as const;
export const CONTEXT_LIMITS = [0, 300_000, 500_000, 1_000_000] as const;

export const DEFAULT_PREFERENCES: Preferences = { autoCompact: true, autoCompactAt: 85, contextLimit: 0, handoff: true, allowAgentDelegation: true, agentListsProjects: true, agentChats: true, agentApp: true, shareClaudeExtras: true, delegationTimeoutMin: 30, autoEngine: false, maxParallelTasks: 3, judgeEngine: "", warnLargeReads: true, outputStyle: "default", outputStyleText: "" };
