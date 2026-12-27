import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ENGINES, FALLBACK_MODELS, MODEL_ID, type EngineStatus, type ModelChoice } from "@seework/shared";
import { Composer } from "../src/Composer";
import { engineErrorText } from "../src/EngineErrorMessage";
import { EngineCards, hintFor } from "../src/EngineUi";
import { pickerEngines } from "../src/enginePicker";
import { EngineIcon } from "../src/icons";
import { DEFAULT_ONLY_MODELS, modelsFor } from "../src/models";
import type { EnginesInfo } from "../src/useServer";

const status = (s: Partial<EngineStatus> & Pick<EngineStatus, "engine" | "state">) => s as EngineStatus;
const info = (...statuses: EngineStatus[]): EnginesInfo => ({ statuses, checkedAt: 0, git: undefined as never });

const OC_MODELS: ModelChoice[] = [
  { value: "default", label: "الافتراضي" },
  { value: "prov/m1", label: "Provider / Model One" },
  { value: "router/vendor/m2", label: "Router / Model Two" },
];

describe("OpenCode في منتقي المحرّك", () => {
  it("محرّك ثالث متاح باسم OpenCode ويحتاج يكون جاهز", () => {
    expect(ENGINES.find((e) => e.id === "opencode")).toMatchObject({ label: "OpenCode", available: true, requiresReady: true, models: true });
  });

  it("يظهر في المنتقي لما يكون جاهز فقط، بعد Claude وCodex", () => {
    const ready = info(status({ engine: "claude-code", state: "ready" }), status({ engine: "codex", state: "ready" }), status({ engine: "opencode", state: "ready" }));
    expect(pickerEngines(ready, "claude-code")).toEqual(["claude-code", "codex", "opencode"]);
    expect(pickerEngines(info(status({ engine: "claude-code", state: "ready" }), status({ engine: "opencode", state: "needs-login" })), "claude-code")).toEqual(["claude-code"]);
    expect(pickerEngines(info(status({ engine: "claude-code", state: "ready" }), status({ engine: "opencode", state: "unsupported" })), "claude-code")).toEqual(["claude-code"]);
  });

  it("الشعار الرسمي بنسختين (داكن وفاتح) بدون تعديل", () => {
    const html = renderToStaticMarkup(createElement(EngineIcon, { engine: "opencode" }));
    expect(html.match(/<img/g)).toHaveLength(2);
    expect(html).toContain('class="eng-on-dark"');
    expect(html).toContain('class="eng-on-light"');
    const readme = readFileSync(new URL("../src/assets/engines/README.md", import.meta.url), "utf8");
    expect(readme).toContain("https://opencode.ai/brand");
    expect(readme).toContain("opencode-logo-dark-square.svg");
  });

  it("المحرّك والنموذج في شريط الكتابة بصيغة مزوّد / نموذج", () => {
    const html = renderToStaticMarkup(
      createElement(Composer, {
        busy: false,
        cwd: "C:\\p",
        engine: "opencode",
        onSend: async () => {},
        onStop: () => {},
        onPickFolder: () => {},
        onPickEngine: () => {},
        loadCommands: async () => [],
        onSeeWorkCommand: () => {},
        engines: null,
        model: "router/vendor/m2",
        models: OC_MODELS,
        onPickModel: () => {},
      }),
    );
    expect(html).toContain('aria-label="المحرّك: OpenCode"');
    expect(html).toContain('aria-label="النموذج: Router / Model Two"');
  });
});

describe("حالة محرّك OpenCode", () => {
  it("غير مثبّت: أمر التثبيت الرسمي", () => {
    expect(hintFor(status({ engine: "opencode", state: "not-installed", installCommand: "npm install -g @opencode/cli" }))).toEqual({ title: engineErrorText("missing_dependency"), command: "npm install -g @opencode/cli" });
  });

  it("بدون مزوّد: يحتاج تسجيل دخول بأمر opencode auth login", () => {
    expect(hintFor(status({ engine: "opencode", state: "needs-login", loginCommand: "opencode auth login" }))?.command).toBe("opencode auth login");
  });

  it("إصدار قديم: رسالة الإصدار غير المدعوم وأمر التحديث", () => {
    const hint = hintFor(status({ engine: "opencode", state: "unsupported", message: "أقل إصدار مدعوم 2.4.4.", installCommand: "opencode upgrade" }));
    expect(hint).toMatchObject({ command: "opencode upgrade" });
    expect(hint?.title).toBe(engineErrorText("unsupported_version"));
  });

  it("بطاقة OpenCode في شاشة المحرّكات بالحالة والإصدار", () => {
    const html = renderToStaticMarkup(createElement(EngineCards, { engines: info(status({ engine: "opencode", state: "needs-login", version: "2.4.4", loginCommand: "opencode auth login" })) }));
    expect(html).toContain("OpenCode");
    expect(html).toContain("2.4.4");
    expect(html).toContain("opencode auth login");
  });
});

describe("نماذج كل محرّك", () => {
  it("كل محرّك بقائمته: Claude الاحتياطية، وOpenCode الافتراضي بس لين توصل قائمته", () => {
    expect(modelsFor("claude-code", {})).toBe(FALLBACK_MODELS);
    expect(modelsFor("opencode", {})).toBe(DEFAULT_ONLY_MODELS);
    expect(modelsFor("opencode", { opencode: OC_MODELS, "claude-code": FALLBACK_MODELS })).toBe(OC_MODELS);
  });

  it("معرّف مزوّد/نموذج مقبول، والرموز الخطرة لا", () => {
    for (const ok of ["prov/m1", "router/vendor/m2", "openrouter/anthropic/claude@v1"]) expect(MODEL_ID.test(ok)).toBe(true);
    for (const bad of ["/abs", "a b", "a;b", "a\nb", "../x"]) expect(MODEL_ID.test(bad)).toBe(false);
  });
});
