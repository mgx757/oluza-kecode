import { DEFAULT_MODEL, engineCaps, FALLBACK_MODELS, MODEL_ID, type Engine, type ModelChoice } from "@seework/shared";
import { agentDefaults } from "./agentDefaults";
import { lsGet, lsSet } from "./sessionUi";
import { composerText as tx } from "./composerLocale";

const LAST_MODEL_KEY = "seework.model";

/**
 * مفتاح آخر نموذج لكل محرّك: Claude على المفتاح القديم، والباقي seework.model.<محرّك> (اسم Claude ما ينرسل لـ OpenCode).
 * الاسم هنا توافق تخزين مع نسخ قديمة، مو قدرة، فيبقى بالاسم.
 */
const keyFor = (engine?: Engine) => (!engine || engine === "claude-code" ? LAST_MODEL_KEY : `${LAST_MODEL_KEY}.${engine}`);

/** نموذج المحادثة الجديدة: المحدد في إعدادات الوكيل، وإلا آخر نموذج اختاره المستخدم له (الافتراضي لنافذة «جلسة جديدة») */
export const lastModel = (engine?: Engine) => {
  const fixed = agentDefaults(engine ?? "claude-code").model;
  if (fixed) return fixed;
  const m = lsGet(keyFor(engine));
  return m && MODEL_ID.test(m) ? m : DEFAULT_MODEL;
};
export const rememberModel = (m: string, engine?: Engine) => lsSet(keyFor(engine), m);

/** محرّك نماذجه تنعرف من تشغيله (OpenCode: من مزوّديه) وقبل كذا: الافتراضي بس */
export const DEFAULT_ONLY_MODELS: ModelChoice[] = [{ value: DEFAULT_MODEL, label: "الافتراضي", description: "النموذج الافتراضي في إعدادات المحرّك" }];

/** قائمة نماذج المحرّك: آخر قائمة وصلت من الخادم، أو الاحتياطية */
export function modelsFor(engine: Engine, byEngine: Partial<Record<Engine, ModelChoice[]>>): ModelChoice[] {
  const got = byEngine[engine];
  if (got?.length) return got;
  return engineCaps(engine).fallbackModels ? FALLBACK_MODELS : DEFAULT_ONLY_MODELS;
}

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

/** اسم «الافتراضي» ووصفه بلغة الواجهة (القوائم من الخادم والمشترك عربية) */
export function localModel(m: ModelChoice): ModelChoice {
  if (m.value !== DEFAULT_MODEL) return m;
  return { ...m, label: tx(m.label, "Default"), description: m.description && tx(m.description, "The engine's default model") };
}

/** اسم النموذج المعروض بلغة الواجهة */
export const localModelLabel = (value: string, label: string) => (value === DEFAULT_MODEL || !value ? tx(label, "Default") : label);
