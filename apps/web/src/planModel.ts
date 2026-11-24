import { checkPlanDraft, findDraftCycle, type PlanDraftTask } from "@seework/shared";

/**
 * مسودة «إنشاء خطة» في الواجهة: تعديل وحذف وترتيب واعتماديات، كلها دوال صافية ترجّع مسودة جديدة.
 * ما ينحفظ شي على الخادم إلا بـ «اعتماد الخطة» (plan-approve)، والخادم يتحقق من جديد.
 */

export type Draft = PlanDraftTask[];

/** معرّف طلب خطة جديد (يرسله العميل مع plan-create) */
export const newPlanId = () => `plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const updateDraftTask = (d: Draft, key: string, patch: Partial<Omit<PlanDraftTask, "key">>): Draft => d.map((t) => (t.key === key ? { ...t, ...patch } : t));

/** حذف مهمة يشيلها من اعتماديات الباقي */
export const removeDraftTask = (d: Draft, key: string): Draft => d.filter((t) => t.key !== key).map((t) => (t.dependsOn.includes(key) ? { ...t, dependsOn: t.dependsOn.filter((x) => x !== key) } : t));

/** تحريك مهمة خطوة لفوق (-1) أو لتحت (+1)؛ خارج الحدود = بدون تغيير */
export function moveDraftTask(d: Draft, key: string, by: -1 | 1): Draft {
  const i = d.findIndex((t) => t.key === key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= d.length) return d;
  const out = [...d];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** يشغّل/يطفي اعتمادية؛ لو تصنع حلقة ما يتغيّر شي */
export function toggleDraftDep(d: Draft, key: string, dep: string): Draft {
  const t = d.find((x) => x.key === key);
  if (!t || key === dep) return d;
  const deps = t.dependsOn.includes(dep) ? t.dependsOn.filter((x) => x !== dep) : [...t.dependsOn, dep];
  const next = updateDraftTask(d, key, { dependsOn: deps });
  return findDraftCycle(next) ? d : next;
}

/** المهام اللي يمدي key يعتمد عليها: غيرها وما تصنع حلقة (المختارة حالياً تبقى ظاهرة) */
export function draftDepOptions(d: Draft, key: string): PlanDraftTask[] {
  const t = d.find((x) => x.key === key);
  if (!t) return [];
  return d.filter((o) => o.key !== key && (t.dependsOn.includes(o.key) || !findDraftCycle(updateDraftTask(d, key, { dependsOn: [...t.dependsOn, o.key] }))));
}

/** رقم المهمة في المسودة (من 1) لعرض الاعتماديات */
export const draftIndex = (d: Draft, key: string) => d.findIndex((t) => t.key === key) + 1;

/** معايير القبول من نص (سطر لكل معيار، و«- » في أوله ينشال) */
export const criteriaFromText = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean);

export const criteriaToText = (c: readonly string[]) => c.join("\n");

/** سبب يمنع الاعتماد (نفس تحقق الخادم) أو null */
export function draftProblem(d: Draft): string | null {
  const r = checkPlanDraft(d);
  return r.ok ? null : r.error;
}
