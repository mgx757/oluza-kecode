import type { Engine } from "./engines.ts";
import type { ProjectTask } from "./tasks.ts";

/**
 * فريق وكلاء: هدف واحد يقسّمه «المشرف» لخطوات بأدوار، وكل خطوة مهمة في اللوحة بوكيلها ونسختها.
 * ترتيب الخطوات ومنع التعارض حساب هنا، مو كلام النموذج: خطوتان تعدّلان نفس الملف ما تشتغلان مع بعض.
 */
export const TEAM_ROLES = ["build", "ui", "test", "security", "docs", "review"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];
export const isTeamRole = (x: unknown): x is TeamRole => (TEAM_ROLES as readonly unknown[]).includes(x);

export const MIN_TEAM_STEPS = 2;
export const MAX_TEAM_STEPS = 8;
export const MAX_TEAM_GOAL = 2000;
export const MAX_TEAM_FILES = 20;

export interface TeamStep {
  title: string;
  detail?: string;
  criteria?: string[];
  role: TeamRole;
  /** اسم مشروع مربوط تنفّذ فيه؛ بدونه = المشروع نفسه */
  project?: string;
  /** ملفات أو مجلدات تعدّلها الخطوة؛ فاضية = ما نعرف، فتنحسب إنها تعدّل كل شي (إلا المراجعة) */
  files: string[];
  /** أرقام الخطوات اللي قبلها (من صفر، وأصغر من رقمها) */
  after: number[];
  /** انتظار أضافه SeeWork لأن الخطوتين تعدّلان نفس المكان */
  shared?: { step: number; file: string }[];
  /** الخطوات اللي طلبتها الخطة، لو بعضها انشال من after لأن غيره يغني عنه: حذف خطوة يحتاجها */
  asked?: number[];
}

export interface TeamPlan {
  goal: string;
  steps: TeamStep[];
  /** ملاحظة المشرف على الخطة كلها */
  note?: string;
}

/** الخطوة كما وافق عليها المستخدم، ومعها وكيلها */
export type TeamStartStep = Omit<TeamStep, "shared"> & { engine: Engine; model?: string };

/** وش يخص الفريق في المهمة نفسها */
export interface TaskTeam {
  id: string;
  goal: string;
  role: TeamRole;
  files?: string[];
  /** لوحات الفريق لو خطواته في أكثر من مشروع */
  boards?: { scope: string; dir: string }[];
}

/** المهام اللي تنتظرها هذي المهمة */
export const waitsFor = (t: Pick<ProjectTask, "after">): string[] => (t.after ? [t.after.task, ...(t.after.also ?? [])] : []);

/** المكان بدون علامات البحث: ‎"src/auth/**"‎ و‎"./src/auth/"‎ ← ‎"src/auth"‎، والمشروع كله ← "" */
function basePath(file: string): string {
  const parts: string[] = [];
  for (const p of file.trim().replace(/\\/g, "/").split("/")) {
    if (!p || p === ".") continue;
    if (/[*?[{]/.test(p)) break;
    parts.push(p);
  }
  // ويندوز وماك ما يفرقون بين الأحرف الكبيرة والصغيرة
  return parts.join("/").toLowerCase();
}

/** أول مكان تعدّله الخطوتان، أو null */
export function sharedFile(a: Pick<TeamStep, "role" | "files" | "project">, b: Pick<TeamStep, "role" | "files" | "project">): string | null {
  // مستودعان مختلفان: نفس اسم الملف مو نفس الملف
  if (a.project !== b.project) return null;
  if (a.role === "review" || b.role === "review") return null;
  if (!a.files.length || !b.files.length) return a.files[0] ?? b.files[0] ?? "";
  for (const x of a.files) for (const y of b.files) {
    const [p, q] = [basePath(x), basePath(y)];
    if (p === q || !p || !q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`)) return p.length >= q.length ? x : y;
  }
  return null;
}

/** يضيف انتظاراً بين كل خطوتين ممكن تشتغلان مع بعض وتعدّلان نفس المكان، ويشيل الانتظار المكرر (أ ← ب ← ج يكفي عن أ ← ج) */
export function orderTeam(steps: readonly TeamStep[]): TeamStep[] {
  const before: Set<number>[] = [];
  return steps.map((s, i) => {
    const wants = new Set(s.after.filter((n) => Number.isInteger(n) && n >= 0 && n < i));
    const asked = [...wants];
    const all = new Set([...wants].flatMap((n) => [n, ...before[n]!]));
    const shared: { step: number; file: string }[] = [];
    // من الأقرب: انتظارها يغني عن اللي قبلها في نفس السلسلة
    for (let n = i - 1; n >= 0; n--) {
      if (all.has(n)) continue;
      const file = sharedFile(steps[n]!, s);
      if (file === null) continue;
      wants.add(n);
      shared.unshift({ step: n, file });
      for (const x of [n, ...before[n]!]) all.add(x);
    }
    before.push(all);
    const after = [...wants].filter((n) => ![...wants].some((m) => m !== n && before[m]!.has(n))).sort((a, b) => a - b);
    const { shared: _, asked: __, ...rest } = s;
    return { ...rest, after, ...(shared.length ? { shared } : {}), ...(asked.some((n) => !after.includes(n)) ? { asked } : {}) };
  });
}

/** يشيل خطوة من الخطة: اللي كانت تنتظرها تنتظر اللي قبلها */
export function dropStep(steps: readonly TeamStep[], index: number): TeamStep[] {
  const gone = steps[index];
  if (!gone) return [...steps];
  const move = (n: number) => (n > index ? n - 1 : n);
  // انتظار أضفناه نحن ينحسب من جديد في orderTeam
  const own = (s: TeamStep) => s.asked ?? s.after.filter((n) => !s.shared?.some((x) => x.step === n));
  return orderTeam(steps.flatMap((s, i) => (i === index ? [] : [{ ...s, after: [...new Set(own(s).flatMap((n) => (n === index ? own(gone) : [n])))].map(move) }])));
}
