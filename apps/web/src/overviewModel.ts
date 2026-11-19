import { OVERVIEW_ATTENTION_MAX, type Overview, type OverviewAttention, type OverviewAttentionKind } from "@kecode/shared";
import type { NavIconName } from "./icons";
import type { Route } from "./nav";
import type { Tone } from "./tasksModel";

/** التحية حسب ساعة الجهاز */
export function greeting(date: Date = new Date()): string {
  const h = date.getHours();
  return h >= 5 && h < 12 ? "صباح الخير" : "مساء الخير";
}

/** التحية مع الاسم الأول من الملف الشخصي (محلي)، لو موجود */
export function greetingFor(name: string | undefined, date: Date = new Date()): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${greeting(date)}، ${first}` : greeting(date);
}

/** مرشّح «تنتظرك» في الجلسات المتوازية: ما فيه مرشّح حالة هناك، فنفتح صفحة الجلسات نفسها */
const WAITING_ROUTE: Route = { page: "workspace", tab: "parallel" };

export interface KpiTile {
  id: "waiting" | "agents" | "open" | "review" | "cost";
  label: string;
  value: string;
  tone: "neutral" | "warning";
  sub?: string;
  /** الصفحة المرشّحة اللي يفتحها الضغط */
  to: Route;
}

/** تكلفة بالدولار بخانتين؛ الأقل من سنت تظهر 3 خانات عشان ما تبان صفراً */
export function money(n: number): string {
  if (n > 0 && n < 0.01) return "$" + n.toFixed(3);
  return "$" + n.toFixed(2);
}

export function kpiTiles(o: Overview): KpiTile[] {
  const waiting = o.pending.approvals + o.pending.questions;
  return [
    { id: "waiting", label: "تنتظرك", value: String(waiting), tone: waiting > 0 ? "warning" : "neutral", sub: waiting ? `${o.pending.approvals} موافقة · ${o.pending.questions} سؤال` : "موافقات وأسئلة", to: WAITING_ROUTE },
    { id: "agents", label: "وكلاء شغالين", value: String(o.running), tone: "neutral", to: WAITING_ROUTE },
    { id: "open", label: "مهام مفتوحة", value: String(o.openTasks), tone: "neutral", to: { page: "tasks", tasks: { status: "open" } } },
    { id: "review", label: "بانتظار المراجعة", value: String(o.review), tone: "neutral", to: { page: "tasks", tasks: { status: "review" } } },
    { id: "cost", label: "تكلفة الأسبوع", value: money(o.cost.claudeWeek), tone: "neutral", sub: o.cost.codex ? "Codex: ضمن اشتراكك" : "Claude", to: { page: "settings" } },
  ];
}

/** مسار خط منحنى التكلفة (viewBox 0 0 w h)؛ كل الأصفار = خط أفقي مسطّح */
export function sparkline(values: number[], w = 96, h = 28, pad = 3): { line: string; area: string } {
  const max = Math.max(...values, 0);
  const step = values.length > 1 ? (w - pad * 2) / (values.length - 1) : 0;
  const pts = values.map((v, i) => [pad + i * step, max > 0 ? h - pad - (v / max) * (h - pad * 2) : h - pad] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const last = pts.at(-1);
  const first = pts[0];
  return { line, area: last && first ? `${line} L${last[0].toFixed(1)} ${h} L${first[0].toFixed(1)} ${h} Z` : "" };
}

export interface AttentionView {
  icon: NavIconName;
  tone: Tone;
  verb: string;
  /** حقل الإجراء الأساسي */
  action: "open" | "review" | "retry" | "resume";
  actionLabel: string;
}

export const ATTENTION_VIEW: Record<OverviewAttentionKind, AttentionView> = {
  question: { icon: "question", tone: "warning", verb: "سؤال ينتظر جوابك", action: "open", actionLabel: "فتح" },
  approval: { icon: "alert", tone: "warning", verb: "طلب موافقة", action: "open", actionLabel: "فتح" },
  review: { icon: "review", tone: "accent", verb: "بانتظار مراجعتك", action: "review", actionLabel: "مراجعة" },
  failed: { icon: "alert", tone: "danger", verb: "فشلت", action: "retry", actionLabel: "إعادة المحاولة" },
  stopped: { icon: "alert", tone: "warning", verb: "توقفت", action: "resume", actionLabel: "استئناف" },
  blocked: { icon: "alert", tone: "warning", verb: "معلّقة: اعتماديتها فشلت", action: "open", actionLabel: "فتح" },
  missed: { icon: "soon", tone: "warning", verb: "جدولة فاتت", action: "open", actionLabel: "فتح" },
};

/** الجزء الظاهر (حد أقصى 8) وعدد الباقي لـ «عرض الكل» */
export function attentionSlice(all: OverviewAttention[], expanded: boolean): { shown: OverviewAttention[]; hidden: number } {
  if (expanded) return { shown: all, hidden: 0 };
  return { shown: all.slice(0, OVERVIEW_ATTENTION_MAX), hidden: Math.max(0, all.length - OVERVIEW_ATTENTION_MAX) };
}

/** المسار اللي يفتحه زر الصف الرئيسي (وللمهام الأمر يُرسل بدل التنقل: retryCommand) */
export function attentionTarget(a: OverviewAttention): { route?: Route; openSession?: string; command?: "task-retry" } {
  switch (a.kind) {
    case "question":
    case "approval":
      return a.sessionId ? { openSession: a.sessionId } : { route: { page: "workspace", tab: "parallel" } };
    case "review":
      return { route: a.sessionId ? { page: "review", session: a.sessionId } : { page: "tasks", tasks: { project: a.project.key, status: "review" } } };
    case "failed":
    case "stopped":
      return { command: "task-retry", route: { page: "tasks", tasks: { project: a.project.key, status: a.kind === "failed" ? "failed" : "stopped" } } };
    case "blocked":
      return { route: { page: "tasks", tasks: { project: a.project.key, status: "blocked" } } };
    case "missed":
      return { route: { page: "tasks", tasks: { project: a.project.key } } };
  }
}

export interface OnboardingStep {
  id: "project" | "brain" | "task" | "reviewed";
  label: string;
  hint: string;
  done: boolean;
  to: Route;
}

export function onboardingSteps(o: Overview): OnboardingStep[] {
  const ob = o.onboarding;
  return [
    { id: "project", label: "إضافة مشروع", hint: "مجلد محلي أو استيراد من GitHub.", done: ob.project, to: { page: "projects" } },
    { id: "brain", label: "كتابة قواعد في عقل المشروع", hint: "تعليمات تنحقن في كل جلسة ومهمة.", done: ob.brain, to: { page: "brain" } },
    { id: "task", label: "إنشاء أول مهمة", hint: "وصف واضح ومعايير قبول.", done: ob.task, to: { page: "tasks", tasks: { new: true } } },
    { id: "reviewed", label: "تشغيلها ومراجعتها", hint: "شغّل المهمة وراجع تعديلاتها قبل الدمج.", done: ob.reviewed, to: { page: "tasks" } },
  ];
}

/** الإعداد الأولي يظهر لما ما فيه مشاريع، أو فيه مشاريع بدون ولا مهمة */
export const showOnboarding = (o: Overview) => o.projectCount === 0 || o.totalTasks === 0;

/** رابط أي صف يخص مشروعاً (الاسم أو الشريحة) */
export const projectRoute = (key: string): Route => ({ page: "tasks", tasks: { project: key } });
