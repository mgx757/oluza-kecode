import { DEFAULT_MODEL, type Engine, type ModelChoice } from "@seework/shared";
import { lsGet, lsSet } from "../sessionUi";

/**
 * من يشغّل المساعد. auto = محرّك HUOM بنموذج بدون تكلفة لو فيه، وإلا آخر وكيل.
 * agent = آخر وكيل استخدمه المستخدم (Claude أو Codex…). غيرها = نموذج بعينه عند محرّك HUOM
 */
const KEY = "seework.assistant.brain";
export const savedBrain = (): string => lsGet(KEY) || "auto";
export const saveBrain = (v: string) => lsSet(KEY, v);

/** null = آخر وكيل */
export function brainStart(brain: string, models: readonly ModelChoice[]): { engine: Engine; model: string } | null {
  if (brain === "agent") return null;
  if (brain === "auto") return models.some((m) => m.value === DEFAULT_MODEL) ? { engine: "huom", model: DEFAULT_MODEL } : null;
  // نموذج اختاره وما هو في القائمة الحين: الخادم يشرح السبب بدل ما نبدّله من وراه
  return { engine: "huom", model: brain };
}

/** نماذج القائمة: «تلقائي» له سطره، و«الخفيف» ما يقدر يستخدم أدوات التطبيق */
export function brainModels(models: readonly ModelChoice[], query: string): ModelChoice[] {
  const q = query.trim().toLowerCase();
  return models.filter((m) => m.value !== DEFAULT_MODEL && !m.light && (!q || m.label.toLowerCase().includes(q)));
}
