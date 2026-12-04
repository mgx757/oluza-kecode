import { ENGINES, type Engine } from "@kecode/shared";
import type { EnginesInfo } from "./useServer";

/**
 * المحرّكات اللي تظهر في عمود المحرّكات: الجاهزة فقط (حسب الفحص)، بترتيب ENGINES.
 * المحرّك الحالي يبقى دائماً حتى لو تعطّل، عشان العمود الثاني (نماذجه) وتمييز الحالي يظلّون منطقيين.
 */
export function pickerEngines(engines: EnginesInfo | null, current: Engine): Engine[] {
  return ENGINES.filter((e) => e.id === current || (e.available && engines?.statuses.find((s) => s.engine === e.id)?.state === "ready")).map((e) => e.id);
}

/** الخطوة التالية داخل عمود (بدون لفّ): -1 للأعلى، +1 للأسفل */
export function stepIndex(index: number, count: number, dir: -1 | 1): number {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, index + dir));
}

/** الاختيار من العمودين: نفس المحرّك = لا شي، غيره = تبديل محرّك (جلسة جديدة بذاك المحرّك) */
export type PickerAction = { kind: "engine"; engine: Engine } | { kind: "model"; model: string } | null;
export const engineAction = (current: Engine, picked: Engine): PickerAction => (picked === current ? null : { kind: "engine", engine: picked });
export const modelAction = (currentModel: string, picked: string): PickerAction => (picked === currentModel ? null : { kind: "model", model: picked });
