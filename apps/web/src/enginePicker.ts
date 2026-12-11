import { ENGINES, type Engine, type EngineStatus } from "@kecode/shared";
import type { EnginesInfo } from "./useServer";

/** محرّك في قائمة المحرّكات مع حالته؛ selectable = يقدر المستخدم يختاره الحين */
export interface PickerEntry {
  id: Engine;
  /** غير موجودة = الفحص ما رجع بعد */
  status?: EngineStatus;
  ready: boolean;
  selectable: boolean;
}

/**
 * كل المحرّكات المتاحة في Kecode مع حالتها: اللي تنختار أولاً (الشغّالة والحالي) ثم الباقي، كلها بترتيب ENGINES.
 * غير الشغّال يظهر معطّلاً بسببه بدل ما يختفي، والمحرّك الحالي يقدر ينختار دائماً حتى لو تعطّل.
 */
export function pickerEntries(engines: EnginesInfo | null, current: Engine): PickerEntry[] {
  const entries = ENGINES.filter((e) => e.available || e.id === current).map((e): PickerEntry => {
    const status = engines?.statuses.find((s) => s.engine === e.id);
    const ready = status?.state === "ready";
    return { id: e.id, status, ready, selectable: ready || e.id === current };
  });
  return [...entries.filter((e) => e.selectable), ...entries.filter((e) => !e.selectable)];
}

/** المحرّكات اللي تنختار (الشغّالة والحالي)، بنفس ترتيب القائمة */
export function pickerEngines(engines: EnginesInfo | null, current: Engine): Engine[] {
  return pickerEntries(engines, current).filter((e) => e.selectable).map((e) => e.id);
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
