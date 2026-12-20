import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyDesign, DESIGN_KEY, storedDesign } from "../src/seework/design";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

function storage(saved?: string) {
  const values = new Map(saved ? [[DESIGN_KEY, saved]] : []);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

afterEach(() => vi.unstubAllGlobals());

describe("ARTK1: اختيار التصميم", () => {
  it.each([[undefined, "seework"], ["seework", "seework"], ["artk1", "artk1"], ["v2", "seework"]] as const)("المحفوظ %s يفتح %s (SeeWork الافتراضي)", (saved, expected) => {
    storage(saved);
    expect(storedDesign()).toBe(expected);
  });

  it("يشتغل لو التخزين ممنوع", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(storedDesign()).toBe("seework");
  });

  it("يكتب data-design على الجذر", () => {
    const root = { dataset: {} as DOMStringMap };
    applyDesign("artk1", root);
    expect(root.dataset.design).toBe("artk1");
    applyDesign("seework", root);
    expect(root.dataset.design).toBe("seework");
  });
});

describe("ARTK1: ما يغيّر SeeWork", () => {
  it("كل قواعد artk1.css مشروطة بـ data-design=artk1", () => {
    const css = readFileSync(path.join(src, "seework/artk1.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1]!.split(/,(?![^(]*\))/)).map((s) => s.trim()).filter(Boolean);
    expect(selectors.length).toBeGreaterThan(10);
    for (const s of selectors) expect(s, s).toMatch(/^:root\[data-design="artk1"\]/);
  });

  it("الهيكل يختار ARTK1 بس لما design=artk1", () => {
    const shell = readFileSync(path.join(src, "seework/Shell.tsx"), "utf8");
    expect(shell).toContain('props.design === "artk1" ? <ArtkShell {...props} /> : <ClassicShell {...props} />');
  });
});
