import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ENGINES } from "@seework/shared";
import { planEngines } from "../src/enginePicker";
import { popoverShift } from "../src/ComposerPopover";
import { barModel } from "../src/EngineModelPicker";
import { EffortPicker } from "../src/EffortSelector";
import { policy, DefaultPolicy } from "../src/seework/DefaultPolicy";
import { DesignRow } from "../src/seework/DesignRow";
import type { EnginesInfo } from "../src/useServer";

const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const info = (states: Record<string, string>) =>
  ({ statuses: Object.entries(states).map(([engine, state]) => ({ engine, state })) }) as unknown as EnginesInfo;

describe("حدود الخطة في صفحة الاستهلاك", () => {
  it("الشغّالة بس، والأشهر أول", () => {
    const all = Object.fromEntries(ENGINES.map((e) => [e.id, "not-installed"]));
    expect(planEngines(info({ ...all, opencode: "ready", codex: "ready", "claude-code": "needs-login", cursor: "needs-api-key" }))).toEqual(["codex", "opencode"]);
    expect(planEngines(info({ ...all, codex: "ready", "claude-code": "ready" }))).toEqual(["claude-code", "codex"]);
  });
  it("ما فيه شغّال، أو الفحص ما خلص: فاضية", () => {
    expect(planEngines(info({ codex: "error", opencode: "unknown" }))).toEqual([]);
    expect(planEngines(null)).toEqual([]);
  });
});

describe("سياسة الصلاحيات الافتراضية", () => {
  it("الجزئي يعدّل نسخة المحادثة بس، والكامل ما يسأل عن شي", () => {
    expect(policy("partial").map((p) => p.auto)).toEqual([true, true, false, false, false]);
    expect(policy("full").map((p) => p.auto)).toEqual([true, true, true, true, true]);
  });
  it("في الإعدادات، مو في صفحة الوكلاء", () => {
    expect(renderToStaticMarkup(h(DefaultPolicy, { mode: "partial" }))).toContain("set-policy");
    expect(src("seework/SettingsPage.tsx")).toContain("<DefaultPolicy ");
    expect(src("seework/AgentsPage.tsx")).not.toContain("defaultPolicy");
  });
});

it("«التصميم» في القائمة زر واحد، والأرقام والألوان ما تطلع قبل الضغط", () => {
  const html = renderToStaticMarkup(h(DesignRow, { design: "artk2", onDesign: () => {} }));
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("ARTK2");
  expect(html).not.toContain("menuitemradio");
});

describe("قوائم مربع الكتابة", () => {
  const box = { left: 100, right: 700 };
  it("تبقى داخل عرض المربع", () => {
    expect(popoverShift({ left: 300, right: 560 }, box)).toBe(0);
    expect(popoverShift({ left: 40, right: 300 }, box)).toBe(60);
    expect(popoverShift({ left: 500, right: 760 }, box)).toBe(-60);
  });
  it("أعرض من المربع: تبدأ من طرفه وما تطلع من الجهة الثانية", () => {
    expect(popoverShift({ left: 90, right: 800 }, box)).toBe(10);
    expect(popoverShift({ left: 110, right: 820 }, box)).toBe(-10);
  });
  it("الاستدلال له زره وقائمته، ويختفي لو المحرّك ما يدعمه", () => {
    const props = { value: null, disabled: false, onLoad: () => {}, onPick: () => {} };
    expect(renderToStaticMarkup(h(EffortPicker, { ...props, levels: undefined }))).toContain('aria-haspopup="menu"');
    expect(renderToStaticMarkup(h(EffortPicker, { ...props, levels: [] }))).toBe("");
  });
  it("اسم النموذج في الشريط بدون «(الافتراضي)»، إلا لو ما فيه اسم غيرها", () => {
    expect(barModel("النموذج: GPT-6 (الافتراضي)")).toBe("النموذج: GPT-6");
    expect(barModel("Model: GPT-6 (Default)")).toBe("Model: GPT-6");
    expect(barModel("النموذج: الافتراضي")).toBe("النموذج: الافتراضي");
  });
  it("الجذر ما يطلع إلا لمحادثة لها مشروع، وما حول المربع شفاف", () => {
    expect(src("Composer.tsx")).toMatch(/\{sw && selectedProject !== null && \([\s\S]{0,400}composer-sw-info/);
    expect(src("seework/seework.css")).toMatch(/footer\.composer \{[^}]*background: transparent/);
  });
});
