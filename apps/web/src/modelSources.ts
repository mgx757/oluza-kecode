import { DEFAULT_MODEL, type Engine, type ModelChoice } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { lsGet, lsSet } from "./sessionUi";

/**
 * مصادر نماذج لها شعارها في قوائم الاختيار، مع إن اللي يشغّلها OpenCode: المستخدم ربطها بنفسه، فيدوّر عليها باسمها هي.
 * الشعار والقائمة هنا بس؛ المحادثة نفسها محرّكها opencode.
 */
export type SourceId = "openrouter" | "local-models";
export interface ModelSource {
  id: SourceId;
  engine: Engine;
  name: () => string;
  /** سطر تحت الاسم */
  note: () => string;
  has: (m: Pick<ModelChoice, "value" | "local">) => boolean;
}

export const MODEL_SOURCES: readonly ModelSource[] = [
  { id: "openrouter", engine: "opencode", name: () => "OpenRouter", note: () => tx("بمفتاحك، ويشغّلها OpenCode", "With your key, run by OpenCode"), has: (m) => m.value.startsWith("openrouter/") },
  { id: "local-models", engine: "opencode", name: () => tx("نماذج جهازك", "Models on this computer"), note: () => tx("Ollama وLM Studio، ويشغّلها OpenCode", "Ollama and LM Studio, run by OpenCode"), has: (m) => m.local === true },
];

/** مصدر النموذج المختار؛ null = من نماذج المحرّك نفسه */
export function sourceOf(engine: Engine, model: string, models: readonly ModelChoice[]): ModelSource | null {
  const m = models.find((x) => x.value === model) ?? { value: model };
  return MODEL_SOURCES.find((s) => s.engine === engine && s.has(m)) ?? null;
}

/** نماذج المحرّك بدون اللي لها شعارها، ونماذج كل مصدر فيه شي */
export function splitSources(engine: Engine, models: readonly ModelChoice[]): { own: ModelChoice[]; sources: { source: ModelSource; models: ModelChoice[] }[] } {
  const mine = MODEL_SOURCES.filter((s) => s.engine === engine);
  return {
    own: models.filter((m) => !mine.some((s) => s.has(m))),
    sources: mine.map((source) => ({ source, models: models.filter((m) => source.has(m)) })).filter((x) => x.models.length),
  };
}

const KEY = "seework.source.";
export const rememberSourceModel = (id: SourceId, model: string): void => lsSet(KEY + id, model);
/** ضغطة على الشعار بدون نموذج: آخر واحد استُخدم منه، وإلا أول واحد يصلح وكيلاً كاملاً */
export function sourceModel(id: SourceId, models: readonly ModelChoice[]): string {
  const last = lsGet(KEY + id);
  return models.find((m) => m.value === last)?.value ?? models.find((m) => !m.light)?.value ?? models[0]?.value ?? DEFAULT_MODEL;
}
