/**
 * «نظرة عامة»: تجميع واحد من المخازن الموجودة (المشاريع، المهام، الجلسات، النشاط، التكلفة، الجدولة).
 * الخادم يبنيه بأمر overview-get ويبثه للمشتركين بعد أي تغيّر (مؤجَّل 300ms)؛ ما فيه أي استدعاء git.
 */
import type { ActivityRecord } from "./activity.js";
import type { ApprovalMode, Engine, ProjectSource, SessionStatus, TaskStatus } from "./index.js";

/** عدد أيام منحنى التكلفة */
export const OVERVIEW_COST_DAYS = 7;
/** أقصى عدد صفوف «يحتاج انتباهك» الظاهرة قبل «عرض الكل» */
export const OVERVIEW_ATTENTION_MAX = 8;
export const OVERVIEW_RECENT = 10;
export const OVERVIEW_PROJECTS = 5;
export const OVERVIEW_SCHEDULES = 5;
/** أقصى طول لآخر سطر ناتج */
export const OVERVIEW_LINE_MAX = 200;

export type OverviewAttentionKind = "approval" | "question" | "review" | "failed" | "stopped" | "blocked" | "missed";

export interface OverviewProjectRef {
  key: string;
  name: string;
}

/** صف في «يحتاج انتباهك» */
export interface OverviewAttention {
  /** ثابت بين التحديثات (للمفاتيح) */
  id: string;
  kind: OverviewAttentionKind;
  title: string;
  project: OverviewProjectRef;
  /** ms: متى بدأ ينتظر */
  at: number;
  sessionId?: string;
  taskId?: string;
}

export interface OverviewAgent {
  sessionId: string;
  engine: Engine;
  title: string;
  project: OverviewProjectRef;
  status: SessionStatus;
  mode: ApprovalMode;
  /** آخر سطر من ناتج المحرّك */
  lastLine?: string;
  isTask: boolean;
}

export interface OverviewProject {
  key: string;
  name: string;
  source: ProjectSource;
  branch?: string;
  /** عدد الملفات المتغيّرة من حالة git المخزّنة (undefined = ما انقرأت) */
  changed?: number;
  openTasks: number;
  /** ما ينتظرك في هذا المشروع (موافقات وأسئلة ومراجعات) */
  pending: number;
  /** آخر نشاط (ms) للترتيب */
  lastAt: number;
}

export interface OverviewSchedule {
  project: OverviewProjectRef;
  list: string;
  time: string;
  timeZone: string;
  nextRun: number;
}

export interface OverviewOnboarding {
  project: boolean;
  brain: boolean;
  task: boolean;
  /** مهمة وصلت المراجعة أو اكتملت */
  reviewed: boolean;
}

export interface Overview {
  at: number;
  /** موافقات (تعديلات وأدوات) وأسئلة AskUserQuestion معلّقة */
  pending: { approvals: number; questions: number };
  running: number;
  openTasks: number;
  review: number;
  cost: {
    /** تكلفة Claude بالدولار لآخر 7 أيام (الأقدم أولاً، واليوم آخر عنصر) */
    claudeDays: number[];
    claudeWeek: number;
    /** استُخدم Codex خلال الأسبوع: يظهر «ضمن اشتراكك» */
    codex: boolean;
  };
  attention: OverviewAttention[];
  agents: OverviewAgent[];
  projects: OverviewProject[];
  projectCount: number;
  schedules: OverviewSchedule[];
  recent: ActivityRecord[];
  /** مفتاح المشروع → اسمه (لأحداث النشاط) */
  names: Record<string, string>;
  onboarding: OverviewOnboarding;
  totalTasks: number;
  // DEMO: remove before release
  /** بيانات تجريبية (SEEWORK_DEMO=1): لا شي منها حقيقي ولا ينفَّذ */
  demo?: true;
}

/** حالات المهمة اللي تدخل «يحتاج انتباهك» */
export const ATTENTION_TASK_STATUSES: readonly TaskStatus[] = ["review", "failed", "stopped"];
