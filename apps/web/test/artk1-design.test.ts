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
  it.each([[undefined, "artk1"], ["seework", "artk1"], ["artk1", "artk1"], ["artk2", "artk2"], ["artk3", "artk3"], ["artk4", "artk3"], ["artk5", "artk1"], ["v2", "artk1"]] as const)("المحفوظ %s يفتح %s (ARTK1 الأساسي)", (saved, expected) => {
    storage(saved);
    expect(storedDesign()).toBe(expected);
  });

  it("معرّف ARTK3 القديم (artk4) يتبدّل بالجديد في التخزين، والباقي ما يتغيّر", () => {
    const values = storage("artk4");
    expect(storedDesign()).toBe("artk3");
    expect(values.get(DESIGN_KEY)).toBe("artk3");
    for (const kept of ["artk2", "artk5"]) {
      const other = storage(kept);
      storedDesign();
      expect(other.get(DESIGN_KEY), kept).toBe(kept);
    }
  });

  it("يشتغل لو التخزين ممنوع", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(storedDesign()).toBe("artk1");
  });

  it("يكتب data-design على الجذر", () => {
    const root = { dataset: {} as DOMStringMap };
    applyDesign("artk1", root);
    expect(root.dataset.design).toBe("artk1");
    applyDesign("artk3", root);
    expect(root.dataset.design).toBe("artk3");
  });
});

describe("ARTK1: ما يغيّر SeeWork", () => {
  it("كل قواعد artk1.css مشروطة بـ data-design=artk1", () => {
    const css = readFileSync(path.join(src, "seework/artk1.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1]!.split(/,(?![^(]*\))/)).map((s) => s.trim()).filter(Boolean);
    expect(selectors.length).toBeGreaterThan(4);
    for (const s of selectors) expect(s, s).toMatch(/^:root\[data-design="artk1"\]/);
  });

  it("كل تصميم له هيكله، والأساسي ARTK1", () => {
    const shell = readFileSync(path.join(src, "seework/Shell.tsx"), "utf8");
    for (const [design, name] of [["artk2", "Artk2Shell"], ["artk3", "Artk3Shell"]]) expect(shell).toContain(`case "${design}": return <${name} {...props} />;`);
    expect(shell).toContain("default: return <ArtkShell {...props} />;");
  });
});
