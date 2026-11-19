import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyGlass, loadGlass, prefersReducedTransparency, REDUCED_TRANSPARENCY, saveGlass } from "../src/theme";

const tokens = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");
const glass = readFileSync(new URL("../src/glass.css", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");

function memStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

function fakeRoot() {
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  return {
    attrs,
    classes,
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    classList: { toggle: (c: string, on?: boolean) => (on ? classes.add(c) : classes.delete(c), !!on) } as unknown as DOMTokenList,
  };
}

describe("المظهر الزجاجي: التفضيل", () => {
  it("مفعّل افتراضياً، والإيقاف يُحفظ ويُقرأ", () => {
    const s = memStore();
    expect(loadGlass(s)).toBe(true);
    saveGlass(false, s);
    expect(s.m.get("kecode.glass")).toBe("off");
    expect(loadGlass(s)).toBe(false);
    saveGlass(true, s);
    expect(loadGlass(s)).toBe(true);
  });

  it("التخزين الممنوع ما يكسر شي (يرجع للافتراضي)", () => {
    const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(loadGlass(bad)).toBe(true);
    expect(() => saveGlass(false, bad)).not.toThrow();
    expect(loadGlass(undefined)).toBe(true);
  });

  it("data-glass يتبع الاختيار", () => {
    const r = fakeRoot();
    applyGlass(true, r, false);
    expect(r.attrs.get("data-glass")).toBe("on");
    expect(r.classes.has("glass-reduced")).toBe(false);
    applyGlass(false, r, false);
    expect(r.attrs.get("data-glass")).toBe("off");
  });

  it("تقليل الشفافية: الصنف .glass-reduced والأسطح صلبة حتى لو الاختيار مفعّل", () => {
    const mm = (q: string) => ({ matches: q === REDUCED_TRANSPARENCY });
    expect(prefersReducedTransparency(mm)).toBe(true);
    expect(prefersReducedTransparency(() => ({ matches: false }))).toBe(false);
    expect(prefersReducedTransparency(undefined)).toBe(false);
    const r = fakeRoot();
    applyGlass(true, r, prefersReducedTransparency(mm));
    expect(r.attrs.get("data-glass")).toBe("off");
    expect(r.classes.has("glass-reduced")).toBe(true);
    applyGlass(true, r, false);
    expect(r.classes.has("glass-reduced")).toBe(false);
  });
});

describe("المظهر الزجاجي: الأنماط", () => {
  it("كل قواعد glass.css مقيّدة بـ data-glass=\"on\" فالإيقاف = الشكل الصلب الحالي", () => {
    const body = glass.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...body.matchAll(/(^|[}{])\s*([^{}@]+?)\s*\{/g)].map((m) => m[2].trim()).filter((s) => !s.startsWith("@") && !/^\(/.test(s));
    expect(selectors.length).toBeGreaterThan(10);
    for (const sel of selectors) for (const part of sel.split(/,(?![^(]*\))/)) expect(part.trim(), part).toMatch(/^:root(\.glass-reduced|\[data-theme="light"\])?\[data-glass="on"\]/);
    expect(main.indexOf('import "./glass.css"')).toBeGreaterThan(main.indexOf('import "./shell/shell-vx.css"'));
  });

  it("فيه الاحتياطان: بلا backdrop-filter، وتقليل الشفافية", () => {
    expect(glass).toContain("@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))");
    expect(glass).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(glass).toContain(":root.glass-reduced");
    // كل ضبابية معها بادئة webkit
    expect(glass.match(/(?<!-webkit-)backdrop-filter:/g)!.length).toBe(glass.match(/-webkit-backdrop-filter:/g)!.length);
  });

  it("المحرّر والـ diff والطرفية ما يدخلون الزجاج", () => {
    for (const cls of [".cm-", ".diff-body", ".term-panel", ".ed-bottom", ".brain-text"]) expect(glass).not.toContain(cls);
  });
});

/* التباين ≥ 4.5:1 على الزجاج فوق أسوأ نقطة من التوهّج (مركزه: --bg-0 ممزوج بالأكسنت بنسبة التوهّج) */
type RGB = [number, number, number];
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const over = (top: RGB, a: number, under: RGB): RGB => top.map((c, i) => c * a + under[i] * (1 - a)) as RGB;
const lum = (c: RGB) => {
  const l = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
};
const ratio = (a: RGB, b: RGB) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
function block(selector: string): Record<string, string> {
  const start = tokens.indexOf(`${selector} {`);
  const body = tokens.slice(start, tokens.indexOf("\n}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const pct = (v: string) => Number(/(\d+)%/.exec(v)![1]) / 100;

describe("المظهر الزجاجي: التباين", () => {
  const dark = block(":root");
  const light = { ...dark, ...block(':root[data-theme="light"]') };
  for (const [name, t, base] of [["الداكن", dark, dark["bg-1"]], ["الفاتح", light, "#ffffff"]] as const) {
    it(`النص ≥ 4.5:1 على كل سطح زجاجي في الوضع ${name}`, () => {
      const glow = over(hex(t["accent"]), pct(t["glass-glow"]), hex(t["bg-0"]));
      const bad: string[] = [];
      for (const surface of ["glass-bg", "glass-bg-strong"]) {
        const bg = over(hex(base), pct(t[surface]), glow);
        for (const fg of ["text-1", "text-2", "text-3", "accent-text", "success", "warning", "danger", "info"]) {
          const r = ratio(hex(t[fg]), bg);
          if (r < 4.5) bad.push(`${fg}/${surface}=${r.toFixed(2)}`);
        }
      }
      expect(bad).toEqual([]);
    });
  }
});
