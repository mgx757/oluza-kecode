import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelChoice } from "@seework/shared";
import { EngineModelPicker } from "../src/EngineModelPicker";
import { moveSourcesToHuom, sourceModel, sourceOf, splitSources } from "../src/modelSources";
import { ChatHero } from "../src/seework/ChatHero";

const models: ModelChoice[] = [
  { value: "default", label: "الافتراضي" },
  { value: "lmstudio/qwen", label: "LM Studio / Qwen", local: true, light: true },
  { value: "ollama/llama", label: "Ollama / Llama", local: true },
  { value: "custom/free-a", label: "Mine / Free A", free: true },
  { value: "openrouter/kimi:free", label: "OpenRouter / Kimi", free: true },
  { value: "groq/oss", label: "Groq / OSS" },
];
const engines = { statuses: [{ engine: "huom", state: "ready" }, { engine: "opencode", state: "ready" }, { engine: "codex", state: "ready" }] } as never;
const modelsOf = (e: string) => (e === "huom" || e === "opencode" ? models : []);
const picker = (model: string) => renderToStaticMarkup(<EngineModelPicker engine="huom" engines={engines} model={model} models={models} modelsOf={modelsOf} modelSupported open onOpenChange={() => {}} onPickEngine={() => {}} onPickModel={() => {}} />);

describe("شعار OpenRouter والنماذج المحلية", () => {
  it("كل نموذج تحت مصدره، والباقي يبقى لمحرّك HUOM، وقائمة OpenCode فيها الكل", () => {
    const { own, sources } = splitSources("huom", models);
    expect(own.map((m) => m.value)).toEqual(["default", "custom/free-a", "groq/oss"]);
    expect(splitSources("opencode", models)).toEqual({ own: models, sources: [] });
    expect(sources.map((s) => [s.source.id, s.models.length])).toEqual([["openrouter", 1], ["local-models", 2]]);
    expect(splitSources("codex", models).sources).toEqual([]);
    expect(splitSources("huom", models.slice(3, 4)).sources).toEqual([]);
    expect(sourceOf("huom", "openrouter/gone", models)?.id).toBe("openrouter");
    expect(sourceOf("huom", "ollama/llama", models)?.id).toBe("local-models");
    expect(sourceOf("huom", "default", models)).toBeNull();
    expect(sourceOf("opencode", "openrouter/kimi:free", models)).toBeNull();
    // أول واحد يصلح وكيلاً، مو الخفيف
    expect(sourceModel("local-models", sources[1]!.models)).toBe("ollama/llama");
  });

  it("القائمة: شعار لكل مصدر، والمختار يفتح على نماذجه بس", () => {
    const html = picker("openrouter/kimi:free");
    for (const id of ["huom", "opencode", "openrouter", "local-models", "codex"]) expect(html, id).toContain(`data-engine="${id}"`);
    expect(html).toContain("OpenRouter");
    const side = html.slice(html.indexOf('id="em-models"'));
    expect(side).toContain("Kimi");
    expect(side).not.toContain("Free A");
    expect(side).not.toContain("OpenRouter / Kimi");
    const own = picker("default");
    expect(own.slice(own.indexOf('id="em-models"'))).not.toContain("Kimi");
  });

  it("المحادثة الفاضية: شعارات المصادر في القوس، والمختار مصدر النموذج", () => {
    const html = renderToStaticMarkup(<ChatHero engine="huom" engines={engines} model="ollama/llama" modelsOf={modelsOf} onPick={() => {}} />);
    expect(html.match(/hero-pick/g)).toHaveLength(5);
    expect(html).toMatch(/aria-pressed="true"[^>]*>\s*<i><span[^>]*data-engine="local-models"/);
    expect(renderToStaticMarkup(<ChatHero engine="opencode" engines={engines} onPick={() => {}} />).match(/hero-pick/g)).toHaveLength(3);
  });
});

describe("الانتقال لمحرّك HUOM مرة وحدة", () => {
  let saved: Map<string, string>;
  beforeEach(() => {
    saved = new Map();
    vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) });
    return () => vi.unstubAllGlobals();
  });
  it("آخر اختيار من OpenRouter عن طريق OpenCode ينتقل بنموذجه، والرجوع بيده يبقى", () => {
    saved.set("seework.engine", "opencode").set("seework.model.opencode", "openrouter/kimi:free");
    moveSourcesToHuom();
    expect([saved.get("seework.engine"), saved.get("seework.model.huom")]).toEqual(["huom", "openrouter/kimi:free"]);
    saved.set("seework.engine", "opencode");
    moveSourcesToHuom();
    expect(saved.get("seework.engine")).toBe("opencode");
  });
  it("نماذج OpenCode نفسه ومحرّك ثاني ما يتغيّرون", () => {
    saved.set("seework.engine", "opencode").set("seework.model.opencode", "opencode/big-pickle");
    moveSourcesToHuom();
    expect(saved.get("seework.engine")).toBe("opencode");
  });
});
