import type { Engine } from "./engines.ts";
import type { WorkLimits } from "./project.ts";

/**
 * قواعد الأحداث: لما يصير شي على GitHub تبدأ مهمة لحالها.
 *   pr   = طلب دمج جديد من شخص ← وكيل يراجعه
 *   deps = طلب دمج من أداة تحديث الاعتماديات (Dependabot وRenovate) ← وكيل يقول هل التحديث آمن
 *   ci   = آخر تشغيل على الفرع الأساسي فشل ← وكيل يصلحه في نسخته
 *   vuln = ثغرة جديدة معروفة في حزم المشروع (فحص يومي، بدون GitHub) ← وكيل يحدّث الحزمة في نسخته
 * ما يرفع الوكيل ولا يدمج ولا يعلّق على GitHub: النتيجة في محادثته، والقرار للمستخدم.
 */
export const AUTOMATION_EVENTS = ["pr", "deps", "ci", "vuln"] as const;
export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number];

export const MAX_AUTOMATIONS = 10;
/** أكثر مهام تبدأها القاعدة في اليوم: طلبات كثيرة مع بعض ما تصرف الاشتراك كله */
export const AUTOMATION_PER_DAY = { min: 1, max: 20, usual: 5 } as const;

/** الشي اللي بدأت بسببه المهمة. النص من GitHub أو قاعدة ثغرات، يكتبه أي أحد */
export interface AutomationSource {
  text: string;
  url: string;
}

export interface AutomationRun {
  at: number;
  /**
   * waiting = مهمة سابقة من نفس القاعدة ما خلصت؛ behind = مجلد المشروع ما فيه الـ commit اللي فشل؛
   * limit = وصلت حد اليوم. الثلاثة تنعاد لحالها لما يزول السبب
   */
  result: "started" | "failed" | "waiting" | "behind" | "limit";
  message?: string;
  sessionId?: string;
  source?: AutomationSource;
}

export interface AutomationRule {
  id: string;
  event: AutomationEvent;
  /** تعليمات المستخدم الإضافية للوكيل */
  detail?: string;
  engine: Engine;
  model?: string;
  /** بدون «الوصول الكامل»: المهمة تبدأ وما فيه أحد يتابعها */
  approvalMode: "partial";
  lang: "ar" | "en";
  /** طلبات من نسخ ناس ثانين من المستودع (forks)؛ بدونها تنتخطى */
  forks?: true;
  perDay: number;
  limits?: WorkLimits;
  paused?: true;
  createdAt: number;
  last?: AutomationRun;
  /** آخر فحص لـ GitHub فشل، وسببه */
  error?: string;
}

export type AutomationInput = Pick<AutomationRule, "event" | "engine" | "approvalMode" | "lang" | "perDay"> & Partial<Pick<AutomationRule, "detail" | "model" | "forks" | "limits" | "paused">> & { /** بدونه: قاعدة جديدة */ id?: string };

/** تشغيل GitHub Actions كما يعرضه تبويب Git */
export interface CiRun {
  id: number;
  workflow: string;
  title: string;
  branch: string;
  url: string;
  at: string;
  state: "passed" | "failed" | "running" | "cancelled";
}
