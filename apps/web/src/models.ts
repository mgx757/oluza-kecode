import { DEFAULT_MODEL, MODEL_ID, type Engine, type ModelChoice } from "@seework/shared";
import { lsGet, lsSet } from "./sessionUi";

/** لكل محرّك نموذجه الأخير؛ مفتاح Claude يبقى بدون لاحقة (القيمة المحفوظة قديماً) */
const lastModelKey = (e: Engine) => (e === "claude-code" ? "seework.model" : `seework.model.${e}`);

/** آخر نموذج اختاره المستخدم (الافتراضي لنافذة «جلسة جديدة») */
export const lastModel = (engine: Engine = "claude-code") => {
  const m = lsGet(lastModelKey(engine));
  return m && MODEL_ID.test(m) ? m : DEFAULT_MODEL;
};
export const rememberModel = (m: string, engine: Engine = "claude-code") => lsSet(lastModelKey(engine), m);

/** القيمة من القائمة لاسم كتبه المستخدم (بالقيمة أو الاسم المعروض أو المعرّف الكامل، بدون حساسية للحروف) */
export function resolveModel(name: string, list: ModelChoice[], engine: Engine = "claude-code"): string | null {
  const n = name.trim().toLowerCase();
  if (!n) return null;
  const hit = list.find((c) => c.value.toLowerCase() === n || c.label.toLowerCase() === n || c.resolved?.toLowerCase() === n);
  if (hit) return hit.value;
  if (n === DEFAULT_MODEL) return DEFAULT_MODEL;
  // معرّف كامل ما هو في القائمة (مثل claude-opus-4-7): نقبله كما هو
  const raw = name.trim();
  return engine === "claude-code" && /^claude-/i.test(raw) && MODEL_ID.test(raw) ? raw : null;
}

/**
 * أمر /model في مربع الكتابة: ما ينرسل للوكيل.
 * بدون اسم = افتح القائمة، باسم معروف = طبّقه، باسم غلط = رسالة. null = النص مو أمر /model.
 */
export function parseModelCommand(text: string, list: ModelChoice[], engine: Engine = "claude-code"): null | { kind: "open" } | { kind: "set"; model: string } | { kind: "unknown"; name: string } {
  const m = text.trim().match(/^\/model(?:\s+(.+))?$/i);
  if (!m) return null;
  const name = m[1]?.trim();
  if (!name) return { kind: "open" };
  const model = resolveModel(name, list, engine);
  return model ? { kind: "set", model } : { kind: "unknown", name };
}
