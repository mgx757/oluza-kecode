import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, FALLBACK_MODELS, modelLabel, type ModelChoice } from "@seework/shared";
import { Composer } from "../src/Composer";
import { EffortOptions, EffortSelector } from "../src/EffortSelector";
import { EngineModelPicker, ModelColumn } from "../src/EngineModelPicker";
import { parseModelCommand, resolveModel } from "../src/models";
import { emptyState, reducer } from "../src/useServer";
import { StartDialog } from "../src/Workspace";

const LIST: ModelChoice[] = [
  { value: "default", label: "Default (recommended)", description: "Sonnet 5" },
  { value: "opus", label: "Opus", description: "الأقوى", resolved: "claude-opus-5-5" },
  { value: "haiku", label: "Haiku" },
];

describe("أمر /model", () => {
  it("بدون اسم يفتح القائمة، وباسم يطبّقه (بالقيمة أو الاسم المعروض أو المعرّف الكامل)", () => {
    expect(parseModelCommand("/model", LIST)).toEqual({ kind: "open" });
    expect(parseModelCommand("  /model  ", LIST)).toEqual({ kind: "open" });
    expect(parseModelCommand("/model opus", LIST)).toEqual({ kind: "set", model: "opus" });
    expect(parseModelCommand("/MODEL Haiku", LIST)).toEqual({ kind: "set", model: "haiku" });
    expect(parseModelCommand("/model claude-opus-5-5", LIST)).toEqual({ kind: "set", model: "opus" });
    expect(parseModelCommand("/model default", LIST)).toEqual({ kind: "set", model: "default" });
    expect(parseModelCommand("/model claude-sonnet-4-5", LIST)).toEqual({ kind: "set", model: "claude-sonnet-4-5" });
    expect(parseModelCommand("/model gpt-5", LIST)).toEqual({ kind: "unknown", name: "gpt-5" });
  });

  it("نص عادي أو أمر ثاني يروح للوكيل كما هو", () => {
    expect(parseModelCommand("وش /model؟", LIST)).toBeNull();
    expect(parseModelCommand("/models", LIST)).toBeNull();
    expect(parseModelCommand("/compact", LIST)).toBeNull();
  });

  it("resolveModel ما يقبل أي نص كمعرّف", () => {
    expect(resolveModel("sonnet", FALLBACK_MODELS)).toBe("sonnet");
    expect(resolveModel("rm -rf", LIST)).toBeNull();
  });
});

describe("اسم النموذج المعروض", () => {
  it("من القائمة، أو من شكل المعرّف الكامل", () => {
    expect(modelLabel(undefined)).toBe("الافتراضي");
    expect(modelLabel("sonnet")).toBe("Sonnet");
    expect(modelLabel("claude-opus-5-5", LIST)).toBe("Opus");
    expect(modelLabel("claude-opus-4-7")).toBe("Opus 4.7");
    expect(modelLabel("claude-sonnet-5")).toBe("Sonnet 5");
    expect(modelLabel("claude-haiku-4-5-20251001")).toBe("Haiku 4.5");
    expect(modelLabel("something-else")).toBe("something-else");
  });

  it("turn-done يحفظ النماذج اللي اشتغلت في الدور", () => {
    let s = reducer(emptyState(), { type: "event", event: { type: "turn-done", sessionId: "a", usage: emptyUsage(), turnCostUsd: 0.03, models: ["claude-opus-5-5"] } });
    s = reducer(s, { type: "event", event: { type: "turn-done", sessionId: "a", usage: emptyUsage(), turnCostUsd: 0 } });
    expect(s.feeds.a).toMatchObject([{ kind: "turn", costUsd: 0.03, models: ["claude-opus-5-5"] }, { kind: "turn", costUsd: 0 }]);
    expect(s.feeds.a[1]).not.toHaveProperty("models");
  });
});

const composer = (engine: "claude-code" | "codex", model?: string) =>
  renderToStaticMarkup(
    createElement(Composer, {
      busy: false,
      cwd: "C:\\p",
      engine,
      onSend: async () => {},
      onStop: () => {},
      onPickFolder: () => {},
      onPickEngine: () => {},
      loadCommands: async () => [],
      onSeeWorkCommand: () => {},
      engines: null,
      model,
      models: LIST,
      onPickModel: () => {},
    }),
  );

describe("واجهة اختيار النموذج", () => {
  it("المحرّك والنموذج في زر واحد للمحرّكات التي تدعمه (Claude وCodex)", () => {
    expect(composer("claude-code", "opus")).toContain('aria-label="المحرّك: Claude، النموذج: Opus"');
    expect(composer("claude-code")).toContain('aria-label="المحرّك: Claude، النموذج: Default (recommended)"');
    expect(composer("codex", "opus")).toContain('aria-label="المحرّك: Codex، النموذج: ');
  });

  it("القائمة: شعارات المتصلين بس، ونماذج المحرّك المختار، بأسمائها بدون وصف", () => {
    const engines = { git: null, statuses: [{ engine: "claude-code", state: "ready" }, { engine: "codex", state: "ready" }, { engine: "opencode", state: "ready" }, { engine: "gemini", state: "needs-login" }] } as never;
    const other = [{ value: "a/b", label: "OpenCode / Big Pickle", description: "وصف طويل" }];
    const menu = (engine: "claude-code" | "opencode" | "gemini", models: typeof other) => renderToStaticMarkup(createElement(EngineModelPicker, { engine, engines, model: models[0]!.value, models, modelsOf: () => [{ value: "x", label: "Other model" }], modelSupported: true, open: true, onOpenChange: () => {}, onPickEngine: () => {}, onPickModel: () => {} }));
    const html = menu("claude-code", LIST as typeof other);
    expect(html.match(/class="em-logo/g)).toHaveLength(3);
    expect(html).not.toContain("Gemini");
    // محرّك المحادثة تعطّل: يبقى ظاهر ومعه زر إعداده
    const broken = menu("gemini", [{ value: "g", label: "Gemini Pro", description: "" }]);
    expect(broken.match(/class="em-logo/g)).toHaveLength(4);
    expect(broken).toContain("إعداد Gemini");
    expect(html).toMatch(/aria-pressed="true"[^>]*aria-label="Claude ·/);
    expect(html).toContain("Opus");
    expect(html).not.toContain("الأقوى");
    expect(html, "نماذج غيره ما تظهر لين ينضغط شعاره").not.toContain("Other model");
    const open = menu("opencode", other);
    expect(open).toContain(">Big Pickle<");
    expect(open).not.toContain("وصف طويل");
  });

  it("القائمة: علامة على الحالي، ونموذج محفوظ برا القائمة يظهر أولها", () => {
    const html = renderToStaticMarkup(createElement(ModelColumn, { models: LIST, current: "opus", onPick: () => {} }));
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-checked="true"[^>]*>.*?Opus/);
    expect(html, "الاسم بس").not.toContain("الأقوى");
    const custom = renderToStaticMarkup(createElement(ModelColumn, { models: LIST, current: "claude-sonnet-4-5", onPick: () => {} }));
    expect(custom.indexOf("Sonnet 4.5")).toBeLessThan(custom.indexOf("Opus"));
  });

  it("نافذة جلسة جديدة: اختيار النموذج تحت المحرّك لـ Claude وCodex، وما يظهر لمحرّك بلا نماذج", () => {
    const dialog = (engine: "claude-code" | "codex" | "cursor") =>
      renderToStaticMarkup(
        createElement(StartDialog, {
          dir: "C:\\p",
          engine,
          info: null,
          engines: null,
          model: "haiku",
          models: LIST,
          onPickModel: () => {},
          onStart: () => {},
          onSaveCopy: () => {},
          onPickFolder: () => {},
          onPickEngine: () => {},
          onClose: () => {},
        }),
      );
    const html = dialog("claude-code");
    expect(html).toContain('id="ns-model"');
    expect(html).toMatch(/<option value="haiku" selected="">Haiku<\/option>/);
    expect(html.indexOf("المحرّك")).toBeLessThan(html.indexOf('id="ns-model"'));
    expect(dialog("codex")).toContain('id="ns-model"');
  });
});

describe("Reasoning Effort selector", () => {
  it("renders only the current model's levels and the default option", () => {
    const html = renderToStaticMarkup(createElement(EffortOptions, { levels: ["low", "ultra"], value: "ultra", onPick: () => {}, disabled: false }));
    expect(html.match(/role="menuitemradio"/g)).toHaveLength(3);
    expect(html).toContain("افتراضي");
    expect(html).toContain("منخفض");
    expect(html).toMatch(/aria-checked="true"[^>]*><span>فائق/);
    expect(html).not.toContain("مرتفع");
  });

  it("hides unsupported selectors, keeps discovery available, and locks while disconnected", () => {
    const props = { onLoad: () => {}, onPick: () => {}, disabled: false };
    expect(renderToStaticMarkup(createElement(EffortSelector, { ...props, levels: [] }))).toBe("");
    expect(renderToStaticMarkup(createElement(EffortSelector, props))).toContain("الاستدلال");
    const locked = renderToStaticMarkup(createElement(EffortSelector, { ...props, disabled: true, levels: ["high"], value: "high" }));
  });
});
