/**
 * مزوّدو النماذج: من وين تجي النماذج، بمعزل عن المحرّك اللي يشغّلها.
 *   cloud  = خدمة نعرف عنوانها، تحتاج مفتاحاً بس
 *   local  = خادم نماذج على هذا الجهاز، ينكتشف لحاله
 *   custom = أي خادم متوافق مع واجهة OpenAI، عنوانه من المستخدم
 */
export type ProviderKind = "cloud" | "local" | "custom";

export interface ProviderModel {
  id: string;
  name: string;
  /** طول السياق بالتوكن: المحمّل به فعلاً لو معروف، وإلا أقصى ما يدعمه النموذج */
  context?: number;
  /** false = محفوظ على الجهاز وما هو محمّل؛ undefined = الخادم ما يقول */
  loaded?: boolean;
  /** يستخدم الأدوات؛ undefined = الخادم ما يقول */
  tools?: boolean;
  /** يرى الصور؛ undefined = الخادم ما يقول */
  vision?: boolean;
  free?: true;
}

export interface ModelProvider {
  id: string;
  name: string;
  kind: ProviderKind;
  /** عنوان المخصص؛ لغيره عنوان الخادم المحلي للعرض */
  baseUrl?: string;
  keySaved: boolean;
  /** off = ما هو مفعّل (بدون مفتاح، أو خادمه المحلي مقفول)؛ checking = ما وصل رده بعد */
  state: "off" | "checking" | "ok" | "error";
  error?: string;
  models: ProviderModel[];
}

/** المخصص: يبدأ بهذا حتى ما يصادم اسم مزوّد يعرفه المحرّك */
export const CUSTOM_PROVIDER_PREFIX = "sw-";
export const MAX_CUSTOM_PROVIDERS = 12;
export const MAX_PROVIDER_NAME = 40;

/** أقل سياق يكفي وكيل برمجة: تعليمات المحرّك وأدواته لحالها تاخذ آلاف التوكنات قبل أول ملف */
export const MIN_AGENT_CONTEXT = 16_000;

/** هل يصلح النموذج وكيلاً كاملاً؟ light = للمهام الخفيفة بس؛ null = الخادم ما أعطى ما يكفي للحكم */
export function modelFit(m: Pick<ProviderModel, "context" | "tools">): "agent" | "light" | null {
  if (m.tools === false || (m.context !== undefined && m.context < MIN_AGENT_CONTEXT)) return "light";
  return m.tools && m.context ? "agent" : null;
}
