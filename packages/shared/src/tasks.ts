import type { AutomationSource } from "./automation.ts";
import type { TaskTeam } from "./team.ts";
import type { Engine } from "./engines.ts";
import type { WorkLimits } from "./project.ts";

/** مهمة في لوحة مهام المشروع (من خطة أو يضيفها المستخدم)؛ حالتها تنحسب من الجلسة المربوطة */
/** أقصى محاولات متوازية لمهمة وحدة */
export const MAX_TASK_ATTEMPTS = 4;

/** نتيجة آخر موعد لمهمة مجدولة. skipped: شغل المرة السابقة ما انراجع. missed: SeeWork ما كان شغّال وقتها */
export interface Reminder {
  id: string;
  title: string;
  detail?: string;
  lang: "ar" | "en";
  /** موعده الأصلي */
  at: number;
  /** فات وقته والتطبيق مقفول، وانعرض أول ما انفتح */
  late?: true;
}

export interface ScheduleRun {
  at: number;
  result: "started" | "failed" | "skipped" | "missed" | "reminded";
  message?: string;
  /** جلسة هذي المرة، أو الجلسة السابقة اللي تنتظر المراجعة (skipped) */
  sessionId?: string;
  /** عدد المحادثات القديمة اللي انحذفت بعد هذي المرة (keep) */
  cleaned?: number;
}

/** أكثر عدد محادثات تحتفظ فيه مهمة مجدولة لو فيها تنظيف */
export const MAX_SCHEDULE_KEEP = 100;

/** مهمة تتكرر في وقت وأيام محددة بتوقيت الجهاز. كل موعد يضيف مهمة في اللوحة ويبدأ جلستها */
export interface TaskSchedule {
  id: string;
  title: string;
  detail?: string;
  /** تذكير: إشعار بالعنوان والتفاصيل في وقته، بدون وكيل ولا محادثة. المحرّك والموافقات ما تُستخدم */
  remind?: true;
  engine: Engine;
  model?: string;
  /** بدون «الوصول الكامل»: المهمة تبدأ وما فيه أحد يتابعها */
  approvalMode: "partial";
  lang: "ar" | "en";
  /** HH:MM */
  time: string;
  /** 0 = الأحد … 6 = السبت؛ فاضية لو date موجود */
  days: number[];
  /** YYYY-MM-DD: مرة وحدة في هذا اليوم، وبعدها تنحذف الجدولة */
  date?: string;
  /** لو فات الموعد (الجهاز مقفول)، تشتغل أول ما يفتح SeeWork */
  catchUp?: true;
  /** سقف كل مرة تشتغل فيها؛ الحقل غير الموجود يمشي على سقف المشروع */
  limits?: WorkLimits;
  /** تبقى آخر keep محادثة، والأقدم تنحذف لحالها؛ بدونه تبقى كلها */
  keep?: number;
  paused?: true;
  createdAt: number;
  last?: ScheduleRun;
  /** الموعد الجاي (يحسبه الخادم) */
  next?: number;
}

export type ScheduleInput = Omit<TaskSchedule, "id" | "createdAt" | "last" | "next"> & { /** بدونه: جدولة جديدة */ id?: string };

/** Issue مفتوح في مستودع المشروع، مثل ما يرجعه gh */
export interface GithubIssue {
  number: number;
  title: string;
  labels: string[];
  author: string;
  updatedAt: string;
}

/** شروط «متى تعتبر خلصت؟» لكل مهمة، وطول الشرط */
export const MAX_CRITERIA = 12;
export const MAX_CRITERION = 300;

/** بلاغ الوكيل عن شروط المهمة، بترتيبها. فاضي = ذكّرناه وما بلّغ */
export interface TaskReport {
  at: number;
  /** كم رسالة في المحادثة وقت البلاغ: رسالة بعده يعني شغل جديد ما تأكد منه الوكيل */
  turn?: number;
  results: { met: boolean; how: string }[];
}

/** مهمة تنتظر دورها: محرّكها عنده أقصى عدد مهام شغّالة (maxParallelTasks) */
export interface QueuedTask {
  scope: string;
  id: string;
  engine: Engine;
  at: number;
}

/** الـ Issue اللي جات منه المهمة */
export interface TaskIssue {
  /** owner/name */
  repo: string;
  number: number;
  url: string;
  author?: string;
}

export interface ProjectTask {
  id: string;
  title: string;
  detail?: string;
  /** «متى تعتبر خلصت؟»: ما تكتمل لحالها إلا لو بلّغ الوكيل إنها تحققت كلها */
  criteria?: string[];
  /** بلاغ كل محادثة اشتغلت عليها، بمعرّفها */
  reports?: Record<string, TaskReport>;
  /** جات من GitHub: تفاصيلها كتبها صاحب الـ Issue، مو المستخدم */
  issue?: TaskIssue;
  /** بدأت بسبب حدث على GitHub: رابطه ونصه للعرض (كتبه أي أحد، وما يدخل في تعليمات الوكيل)، وقاعدته لو بدأت منها */
  source?: AutomationSource & { rule?: string };
  /** الخطة اللي انقسمت منها (سياق لجلسة المهمة) */
  plan?: string;
  createdAt: number;
  /** الجلسة اللي بدأت لهذي المهمة (أول محاولة) */
  sessionId?: string;
  /** محاولات متوازية لنفس المهمة (كل وحدة جلسة بنسختها المستقلة، غالباً بمحرّكات مختلفة)؛ فيها sessionId */
  attempts?: string[];
  /** علّمها المستخدم «تمت» */
  doneAt?: number;
  /** تبدأ لحالها بعد ما تخلص مهمة ثانية؛ ينشال لما تبدأ */
  after?: TaskAfter;
  /** الجدولة اللي أضافت المهمة */
  schedule?: string;
  /** خطوة من فريق وكلاء */
  team?: TaskTeam;
  /** آخر رأي للحَكَم في محاولاتها */
  verdict?: TaskVerdict;
  /** سقف لهذي المهمة لحالها، لكل محاولة؛ الحقل غير الموجود يمشي على سقف المشروع */
  limits?: WorkLimits;
}

/** رأي الحَكَم (محرّك يقارن المحاولات المتوازية): ترشيح بس، والدمج بيد المستخدم */
export interface TaskVerdict {
  at: number;
  engine: Engine;
  /** جلسات المحاولات اللي قارنها، بترتيب أرقامها في كلامه */
  attempts: string[];
  /** الجلسة المرشّحة؛ بدونها = ما رشّح وحدة */
  pick?: string;
  reason: string;
  /** ملاحظة لكل محاولة، بمعرّف جلستها */
  notes: Record<string, string>;
}

/** متى تبدأ المهمة المربوطة لو مو بعد الدمج: نجحت اللي قبلها (بدون انتظار الدمج) أو فشلت */
export type TaskCondition = "passed" | "failed";

/** بدء تلقائي بعد مهمة ثانية (اندمجت أو انعلّمت «تمت»، أو حسب when)، بالمحرّك اللي اختاره المستخدم */
export interface TaskAfter {
  /** معرّف المهمة اللي ننتظرها */
  task: string;
  /** مهام ثانية ننتظرها معها؛ اللي تخلص تنشال، وتبدأ المهمة لما تخلص آخر وحدة */
  also?: string[];
  /** بدونه: بعد الدمج أو «تمت» */
  when?: TaskCondition;
  engine: Engine;
  model?: string;
  /** بدون «الوصول الكامل»: المهمة تبدأ والمستخدم ممكن يكون مو موجود */
  approvalMode: "partial";
  lang: "ar" | "en";
  /** سبب فشل البدء التلقائي (المهمة تبقى تنتظر بدء يدوي) */
  failed?: string;
}
