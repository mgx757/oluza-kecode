import { DEFAULT_MODEL, ENGINES, MODEL_ID, type ClientCommand, type Engine, type ModelChoice } from "@seework/shared";
import { lsGet, lsSet } from "./sessionUi";
import { serverText } from "./composerLocale";

/** مين ينفّذ الخطة: محرّك ونموذج. محرّك الجلسة نفسه = نفس المحادثة بنموذج ثاني، وغيره = تفويض في نفس المجلد */
export interface PlanRunner {
  engine: Engine;
  model: string;
}

const engineInfo = (id: Engine) => ENGINES.find((e) => e.id === id);
/** الاختيار ينحفظ لكل محرّك تخطيط لحاله: اللي يخطط بـ Claude ممكن ينفّذ بغير اللي يخطط بـ Codex */
const keyFor = (planner: Engine) => `seework.plan-runner.${planner}`;

/** المحرّكات اللي تقدر تنفّذ: محرّك الجلسة لو فيه أكثر من نموذج، ثم الباقي الجاهزة */
export function planRunners(planner: Engine | undefined, others: readonly Engine[], modelsOf: (e: Engine) => ModelChoice[]): Engine[] {
  const same = planner && engineInfo(planner)?.models && modelsOf(planner).length > 1 ? [planner] : [];
  return [...same, ...others.filter((e) => e !== planner)];
}

/** آخر اختيار لمحرّك التخطيط هذا، لو المحرّك ما زال من المتاحين */
export function savedRunner(planner: Engine | undefined, runners: readonly Engine[]): PlanRunner | null {
  if (!planner) return null;
  try {
    const v = JSON.parse(lsGet(keyFor(planner)) ?? "null") as Partial<PlanRunner> | null;
    if (!v || !runners.includes(v.engine as Engine)) return null;
    return { engine: v.engine as Engine, model: typeof v.model === "string" && MODEL_ID.test(v.model) ? v.model : DEFAULT_MODEL };
  } catch {
    return null;
  }
}

export const saveRunner = (planner: Engine | undefined, r: PlanRunner) => {
  if (planner) lsSet(keyFor(planner), JSON.stringify(r));
};

/** «Codex · GPT-5 mini»؛ الافتراضي بدون اسم نموذج */
export function runnerLabel(r: PlanRunner, modelsOf: (e: Engine) => ModelChoice[]): string {
  const name = engineInfo(r.engine)?.label ?? r.engine;
  if (r.model === DEFAULT_MODEL) return name;
  const m = modelsOf(r.engine).find((x) => x.value === r.model);
  return `${name} · ${m ? serverText(m.label) : r.model}`;
}

export function runPlanCommand(planner: Engine | undefined, r: PlanRunner, target: { sessionId: string; planId: string }, lang: "ar" | "en"): ClientCommand {
  if (r.engine === planner) return { type: "execute-plan", ...target, model: r.model };
  return { type: "delegate", ...target, engine: r.engine, mode: "execute", lang, ...(r.model !== DEFAULT_MODEL ? { model: r.model } : {}) };
}
