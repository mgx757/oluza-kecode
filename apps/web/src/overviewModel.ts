import { FALLBACK_MODELS_BY_ENGINE, OVERVIEW_ATTENTION_MAX, type Engine, type ModelChoice, type Overview, type OverviewAttention, type OverviewAttentionKind, type OverviewDecision, type OverviewDecisionKind, type OverviewPeriod, type OverviewStatId, type OverviewTip } from "@seework/shared";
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
const WAITING_ROUTE: Route = { page: "workspace", tab: "sessions" };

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
    { id: "cost", label: "تكلفة الأسبوع", value: money(o.cost.claudeWeek), tone: "neutral", sub: o.cost.codex ? "Codex: ضمن اشتراكك" : undefined, to: { page: "agents" } },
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
      return a.sessionId ? { openSession: a.sessionId } : { route: { page: "workspace", tab: "sessions" } };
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

// ───────────────────────────── v4: «الحين» والملخص والنصائح ─────────────────────────────

/** وكلاء: «وكيل يشتغل» / «N وكلاء يشتغلون» */
const agentsPhrase = (n: number) => (n === 1 ? "وكيل يشتغل" : n === 2 ? "وكيلان يشتغلان" : `${n} وكلاء يشتغلون`);
const decisionsPhrase = (n: number) => (n === 1 ? "قرار ينتظرك" : n === 2 ? "قراران ينتظرانك" : `${n} قرارات تنتظرك`);

/** عنوان شريط «الحين» من البيانات الحقيقية: أجزاء نصية والأرقام بارزة */
export function nowHeadline(agents: number, waiting: number): { parts: (string | { n: number })[]; calm: boolean } {
  const num = (n: number, phrase: string) => (n <= 2 ? [phrase] : [{ n }, phrase.replace(/^\d+ /, " ")]);
  if (!agents && !waiting) return { parts: ["كل شي هادي الحين"], calm: true };
  if (agents && !waiting) return { parts: [...num(agents, agentsPhrase(agents)), "، وما فيه شي ينتظرك"], calm: true };
  if (!agents) return { parts: [...num(waiting, decisionsPhrase(waiting))], calm: false };
  return { parts: [...num(agents, agentsPhrase(agents)), "، و", ...num(waiting, decisionsPhrase(waiting))], calm: false };
}

/** الوقت المنقضي: «45 ث» / «12 د» / «2 س 5 د» */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} ث`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} د`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} س ${m % 60} د` : `${h} س`;
}

/** الساعة HH:MM بأرقام لاتينية */
export const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export const PERIOD_LABEL: Record<OverviewPeriod, string> = { day: "اليوم", week: "الأسبوع", month: "الشهر" };
const PERIOD_NOUN: Record<OverviewPeriod, string> = { day: "اليوم", week: "الأسبوع", month: "الشهر" };
export const isPeriod = (v: unknown): v is OverviewPeriod => v === "day" || v === "week" || v === "month";

export function statLabel(id: OverviewStatId, p: OverviewPeriod): string {
  switch (id) {
    case "sessions":
      return `جلسات ${PERIOD_NOUN[p]}`;
    case "time":
      return "وقت عمل الوكلاء";
    case "cost":
      return `تكلفة ${PERIOD_NOUN[p]}`;
    case "tasks":
      return "مهام مكتملة";
  }
}

/** قيمة الرقم: الوقت بالساعات، التكلفة بالدولار، الباقي عدد */
export function statValue(id: OverviewStatId, v: number): string {
  if (id === "cost") return money(v);
  if (id === "time") {
    const h = v / 3_600_000;
    if (h >= 1) return `${h >= 10 ? Math.round(h) : h.toFixed(1)} س`;
    return `${Math.round(v / 60_000)} د`;
  }
  return String(Math.round(v));
}

/** الفرق عن الفترة السابقة */
export function statDelta(value: number, prev: number): { text: string; dir: "up" | "dn" | "eq" } {
  if (!prev) return value > 0 ? { text: "جديد", dir: "up" } : { text: "0%", dir: "eq" };
  const pct = Math.round(((value - prev) / prev) * 100);
  if (!pct) return { text: "0%", dir: "eq" };
  return pct > 0 ? { text: `+${pct}%`, dir: "up" } : { text: `−${Math.abs(pct)}%`, dir: "dn" };
}

/** اسم اليوم (أو «اليوم») لعمود نشاط الأسبوع */
export function dayLabel(at: number, isToday: boolean): string {
  if (isToday) return "اليوم";
  try {
    return new Date(at).toLocaleDateString("ar", { weekday: "long" });
  } catch {
    return "";
  }
}

export const DECISION_KIND: Record<OverviewDecisionKind, { label: string; pill?: { text: string; tone: "r" | "w" | "n" } }> = {
  edit: { label: "تعديل" },
  outside: { label: "خارج المشروع", pill: { text: "خارج المشروع", tone: "w" } },
  danger: { label: "خطر", pill: { text: "خطر", tone: "r" } },
  tool: { label: "أمر", pill: { text: "أمر", tone: "n" } },
};

/** «موافقة على غير الخطرة»: كل المعلّق إلا الخطر */
export const bulkSafe = (ds: OverviewDecision[]) => ds.filter((d) => d.kind !== "danger");

/** المعرّفات المخفية (نصائح ونماذج) من الإعداد */
export const parseDismissed = (v: unknown): string[] => (typeof v === "string" ? v.split("\n").map((x) => x.trim()).filter(Boolean) : []);
/** نضيف ونقص الأقدم حتى ما يكبر الإعداد عن حدّه */
export function addDismissed(list: string[], ids: string[], max = 60): string {
  const next = [...list.filter((x) => !ids.includes(x)), ...ids];
  return next.slice(-max).join("\n");
}

export interface TipView {
  id: string;
  /** كل المعرّفات اللي تنحفظ مع الإخفاء */
  ids: string[];
  title: string;
  sub: string;
  action: string;
  run: { route?: Route; newSession?: true };
}

const ENGINE_LABEL: Partial<Record<Engine, string>> = { "claude-code": "Claude", codex: "Codex", cursor: "Cursor" };

/** نصائح من الحالة الحقيقية: جلسات ما انراجعت، مشاريع بدون قواعد، ونماذج جديدة عند المحرّكات */
/** النماذج اللي شفناها (مفتاح engine:value → وقت أول ظهور). أول تشغيل يسجّل الموجود بوقت 0 عشان ما يطلع كـ«جديد» */
export function trackSeenModels(models: Partial<Record<Engine, ModelChoice[]>>, seen: Record<string, number> | null, now: number): { seen: Record<string, number>; changed: boolean } {
  const first = seen === null;
  const out: Record<string, number> = { ...(seen ?? {}) };
  let changed = first;
  for (const engine of Object.keys(models) as Engine[]) {
    for (const m of models[engine] ?? []) {
      const k = `${engine}:${m.value}`;
      if (out[k] === undefined) {
        out[k] = first ? 0 : now;
        changed = true;
      }
    }
  }
  return { seen: out, changed };
}

/** نماذج ظهرت أول مرة خلال آخر 7 أيام */
export const freshModelKeys = (seen: Record<string, number>, now: number, days = 7) => new Set(Object.keys(seen).filter((k) => seen[k] > 0 && now - seen[k] < days * 86_400_000));

export function tipsFor(tips: OverviewTip[], models: Partial<Record<Engine, ModelChoice[]>>, dismissed: string[], fresh?: Set<string>): TipView[] {
  const out: TipView[] = [];
  for (const t of tips) {
    if (dismissed.includes(t.id)) continue;
    if (t.kind === "unreviewed" && t.count) {
      out.push({
        id: t.id,
        ids: [t.id],
        title: t.count === 1 ? "جلسة خلصت وما راجعتها" : `${t.count} جلسات خلصت وما راجعتها`,
        sub: (t.titles ?? []).join("، "),
        action: "راجعها",
        run: { route: t.sessionId ? { page: "review", session: t.sessionId } : { page: "review" } },
      });
    } else if (t.kind === "brain" && t.project) {
      out.push({ id: t.id, ids: [t.id], title: `مشروع ${t.project.name} بدون قواعد في عقل المشروع`, sub: "القواعد تخلي الوكيل يمشي على أسلوبك", action: "أضف قواعد", run: { route: { page: "brain" } } });
    }
  }
  for (const engine of Object.keys(models) as Engine[]) {
    const known = new Set((FALLBACK_MODELS_BY_ENGINE[engine] ?? []).map((m) => m.value));
    // مع سجل المشاهدة: «جديد» = ظهر أول مرة قريب؛ بدونه نرجع للمقارنة بالقائمة الاحتياطية
    const isNew = (v: string) => (fresh ? fresh.has(`${engine}:${v}`) : !known.has(v));
    const freshList = (models[engine] ?? []).filter((m) => isNew(m.value) && !dismissed.includes(`model:${engine}:${m.value}`));
    if (!freshList.length) continue;
    const name = ENGINE_LABEL[engine] ?? engine;
    out.push({
      id: `model:${engine}`,
      ids: freshList.map((m) => `model:${engine}:${m.value}`),
      title: `${name} عنده نماذج جديدة`,
      sub: `${freshList.slice(0, 2).map((m) => m.label).join("، ")} متاح الحين`,
      action: "جرّبه",
      run: { newSession: true },
    });
  }
  return out;
}

/** لون صورة العضو من معرّفه (ثابت) */
export function avatarColor(id: string): string {
  const colors = ["#7C5CFF", "#FF7A1A", "#22C55E", "#E5484D", "#0EA5E9", "#D946EF"];
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}
