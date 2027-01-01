import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ModelChoice } from "@seework/shared";
import { EngineModelPicker } from "../src/EngineModelPicker";
import { sourceModel, sourceOf, splitSources } from "../src/modelSources";
import { ChatHero } from "../src/seework/ChatHero";

const models: ModelChoice[] = [
  { value: "default", label: "الافتراضي" },
  { value: "lmstudio/qwen", label: "LM Studio / Qwen", local: true, light: true },
  { value: "ollama/llama", label: "Ollama / Llama", local: true },
  { value: "opencode/free-a", label: "OpenCode / Free A", free: true },
  { value: "openrouter/kimi:free", label: "OpenRouter / Kimi", free: true },
  { value: "groq/oss", label: "Groq / OSS" },
];
const engines = { statuses: [{ engine: "opencode", state: "ready" }, { engine: "codex", state: "ready" }] } as never;
const modelsOf = (e: string) => (e === "opencode" ? models : []);
const picker = (model: string) => renderToStaticMarkup(<EngineModelPicker engine="opencode" engines={engines} model={model} models={models} modelsOf={modelsOf} modelSupported open onOpenChange={() => {}} onPickEngine={() => {}} onPickModel={() => {}} />);

describe("شعار OpenRouter والنماذج المحلية", () => {
  it("كل نموذج تحت مصدره، والباقي يبقى لـ OpenCode", () => {
    const { own, sources } = splitSources("opencode", models);
    expect(own.map((m) => m.value)).toEqual(["default", "opencode/free-a", "groq/oss"]);
    expect(sources.map((s) => [s.source.id, s.models.length])).toEqual([["openrouter", 1], ["local-models", 2]]);
    expect(splitSources("codex", models).sources).toEqual([]);
    expect(splitSources("opencode", models.slice(3, 4)).sources).toEqual([]);
    expect(sourceOf("opencode", "openrouter/gone", models)?.id).toBe("openrouter");
    expect(sourceOf("opencode", "ollama/llama", models)?.id).toBe("local-models");
    expect(sourceOf("opencode", "default", models)).toBeNull();
    // أول واحد يصلح وكيلاً، مو الخفيف
    expect(sourceModel("local-models", sources[1]!.models)).toBe("ollama/llama");
  });

  it("القائمة: شعار لكل مصدر، والمختار يفتح على نماذجه بس", () => {
    const html = picker("openrouter/kimi:free");
    for (const id of ["opencode", "openrouter", "local-models", "codex"]) expect(html, id).toContain(`data-engine="${id}"`);
    expect(html).toContain("OpenRouter");
    const side = html.slice(html.indexOf('id="em-models"'));
    expect(side).toContain("Kimi");
    expect(side).not.toContain("Free A");
    expect(side).not.toContain("OpenRouter / Kimi");
    const own = picker("default");
    expect(own.slice(own.indexOf('id="em-models"'))).not.toContain("Kimi");
  });

  it("المحادثة الفاضية: شعارات المصادر في القوس، والمختار مصدر النموذج", () => {
    const html = renderToStaticMarkup(<ChatHero engine="opencode" engines={engines} model="ollama/llama" modelsOf={modelsOf} onPick={() => {}} />);
    expect(html.match(/hero-pick/g)).toHaveLength(4);
    expect(html).toMatch(/aria-pressed="true"[^>]*>\s*<i><span[^>]*data-engine="local-models"/);
    expect(renderToStaticMarkup(<ChatHero engine="opencode" engines={engines} onPick={() => {}} />).match(/hero-pick/g)).toHaveLength(2);
  });
});
