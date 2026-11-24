import { DEFAULT_MODEL, MODEL_ID, type ModelChoice } from "@seework/shared";
import { lsGet, lsSet } from "./sessionUi";

const LAST_MODEL_KEY = "seework.model";

/** آخر نموذج اختاره المستخدم (الافتراضي لنافذة «جلسة جديدة») */
export const lastModel = () => {
  const m = lsGet(LAST_MODEL_KEY);
  return m && MODEL_ID.test(m) ? m : DEFAULT_MODEL;
};
export const rememberModel = (m: string) => lsSet(LAST_MODEL_KEY, m);

/** القيمة من القائمة لاسم كتبه المستخدم (بالقيمة أو الاسم المعروض أو المعرّف الكامل، بدون حساسية للحروف) */
export function resolveModel(name: string, list: ModelChoice[]): string | null {
  const n = name.trim().toLowerCase();
  if (!n) return null;
  const hit = list.find((c) => c.value.toLowerCase() === n || c.label.toLowerCase() === n || c.resolved?.toLowerCase() === n);
  if (hit) return hit.value;
  if (n === DEFAULT_MODEL) return DEFAULT_MODEL;
  // معرّف كامل ما هو في القائمة (مثل claude-opus-4-7): نقبله كما هو
  const raw = name.trim();
  return /^claude-/i.test(raw) && MODEL_ID.test(raw) ? raw : null;
}

/**
 * أمر /model في مربع الكتابة: ما ينرسل للوكيل.
 * بدون اسم = افتح القائمة، باسم معروف = طبّقه، باسم غلط = رسالة. null = النص مو أمر /model.
 */
export function parseModelCommand(text: string, list: ModelChoice[]): null | { kind: "open" } | { kind: "set"; model: string } | { kind: "unknown"; name: string } {
  const m = text.trim().match(/^\/model(?:\s+(.+))?$/i);
  if (!m) return null;
  const name = m[1]?.trim();
  if (!name) return { kind: "open" };
  const model = resolveModel(name, list);
  return model ? { kind: "set", model } : { kind: "unknown", name };
}
