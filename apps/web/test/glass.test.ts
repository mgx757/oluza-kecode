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
    expect(s.m.get("seework.glass")).toBe("off");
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
    const selectors = ruleSelectors();
    expect(selectors.length).toBeGreaterThan(10);
    for (const sel of selectors) for (const part of splitTop(sel)) expect(part, part).toMatch(/^:root(\.glass-reduced|\[data-theme="light"\])?\[data-glass="on"\]/);
    expect(main.indexOf('import "./glass.css"')).toBeGreaterThan(main.indexOf('import "./shell/shell-vx.css"'));
  });

  it("فيه الاحتياطان: بلا backdrop-filter، وتقليل الشفافية", () => {
    expect(glass).toContain("@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))");
    expect(glass).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(glass).toContain(":root.glass-reduced");
    // كل ضبابية معها بادئة webkit
    expect(glass.match(/(?<!-webkit-)backdrop-filter:/g)!.length).toBe(glass.match(/-webkit-backdrop-filter:/g)!.length);
    // تقليل الشفافية يصلّب tokens الطبقات كلها
    const reduced = glass.split("@media (prefers-reduced-transparency: reduce)")[1];
    for (const t of ["--glass-b-bg", "--glass-c-bg", "--glass-ctl-bg", "--glass-dialog-bg"]) expect(reduced).toContain(`${t}:`);
  });

  it("الطبقات تغطي الأسطح: B للحاويات، C لأسطح القراءة، والأزرار الأساسية صلبة", () => {
    const tierB = blurredBy("--glass-b-blur");
    const tierC = blurredBy("--glass-c-blur");
    for (const c of [".card", ".ov-panel", ".ov-tile", ".sk-detail", ".task-details", ".rv-pane", ".tabs", ".act-filters", ".tasks-toolbar", ".empty", ".ed-explorer"]) expect(tierB, c).toContain(c);
    for (const c of [".ed-center", ".diff-body", ".term-panel", ".chat-scroll", ".brain-text", ".tasks-table-wrap", ".act-timeline"]) expect(tierC, c).toContain(c);
    // صفوف الشبكات الطويلة ما تتضبّب
    for (const c of [".sk-card", ".pane-card", ".pj-card"]) expect([...tierB, ...tierC], c).not.toContain(c);
    expect(glass).toContain(".btn:not(.primary, .danger-solid, .merge)");
    for (const s of [".cm-editor .cm-gutters", ".cm-editor .cm-activeLine", ".cm-selectionBackground"]) expect(glass).toContain(s);
  });

  it("ما فيه ضبابية فوق ضبابية: كل عنصر مضبّب من B/C تشمله قاعدة «داخل مضبّب ← بلا ضبابية»", () => {
    const nested = ruleSelectors()
      .filter((s) => /\)\s+:is\(/.test(s) && !s.includes(":has(") && ruleBody(s).includes("backdrop-filter: none"))
      .sort((a, b) => b.length - a.length)[0];
    expect(nested).toBeTruthy();
    const inner = classes(nested!.slice(nested!.lastIndexOf(":is(")));
    for (const c of [...blurredBy("--glass-b-blur"), ...blurredBy("--glass-c-blur")]) expect(inner, c).toContain(c);
  });
});

/* ── أدوات قراءة CSS ── */
function stripComments(s: string) {
  return s.replace(/\/\*[\s\S]*?\*\//g, "");
}
function ruleSelectors(): string[] {
  return [...stripComments(glass).matchAll(/(^|[}{])\s*([^{}@]+?)\s*\{/g)].map((m) => m[2].trim()).filter((s) => !s.startsWith("@") && !/^\(/.test(s));
}
/** يقسم قائمة محدِّدات على الفواصل اللي برا الأقواس */
function splitTop(sel: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of sel) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}
function ruleBody(sel: string): string {
  const css = stripComments(glass);
  const i = css.indexOf(sel);
  return css.slice(css.indexOf("{", i), css.indexOf("}", i));
}
function classes(s: string): string[] {
  return [...s.matchAll(/\.[a-z][\w-]*/g)].map((m) => m[0]);
}
/** الأصناف اللي تأخذ backdrop-filter بمتغيّر ضبابية معيّن */
function blurredBy(blurVar: string): string[] {
  const out: string[] = [];
  for (const sel of ruleSelectors()) {
    if (!ruleBody(sel).includes(`blur(var(${blurVar}))`)) continue;
    for (const part of splitTop(sel)) out.push(...classes(part.replace(/:not\([^)]*\)/g, "")));
  }
  return out;
}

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
type Paint = { c: RGB; a: number };
/** متغيّرات كل الكتل بنفس المحدِّد بالضبط (ممكن تتكرر) */
function vars(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  const src = stripComments(css);
  let from = 0;
  for (;;) {
    const start = src.indexOf(`\n${selector} {`, from);
    if (start < 0) break;
    const end = src.indexOf("}", start);
    for (const m of src.slice(start, end).matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
    from = end;
  }
  return out;
}
/** يحلّ قيمة token: #hex، rgb(r g b / a%)، var(--x)، color-mix(in srgb, X p%, transparent) */
function paint(t: Record<string, string>, v: string): Paint {
  v = v.trim();
  const ref = /^var\(--([\w-]+)\)$/.exec(v);
  if (ref) return paint(t, t[ref[1]]);
  if (v.startsWith("#")) return { c: hex(v), a: 1 };
  const rgb = /^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/.exec(v);
  if (rgb) return { c: [+rgb[1], +rgb[2], +rgb[3]], a: +rgb[4] / 100 };
  const mix = /^color-mix\(in srgb, (.+) (\d+)%, transparent\)$/.exec(v);
  if (mix) {
    const p = paint(t, mix[1]);
    return { c: p.c, a: p.a * (+mix[2] / 100) };
  }
  throw new Error(`ما أعرف أحلّ ${v}`);
}
const on = (t: Record<string, string>, token: string, under: RGB): RGB => {
  const p = paint(t, t[token]);
  return over(p.c, p.a, under);
};

describe("المظهر الزجاجي: التباين", () => {
  const darkTok = vars(tokens, ":root");
  const lightTok = { ...darkTok, ...vars(tokens, ':root[data-theme="light"]') };
  const darkGlass = { ...darkTok, ...vars(glass, ':root[data-glass="on"]') };
  const lightGlass = { ...lightTok, ...vars(glass, ':root[data-glass="on"]'), ...vars(glass, ':root[data-theme="light"][data-glass="on"]') };
  const TEXT = ["text-1", "text-2", "text-3", "accent-text", "success", "warning", "danger", "info", "violet"];
  /* ألوان التلوين النحوي في CodeEditor.tsx */
  const SYNTAX = ["violet", "success", "warning", "text-3", "info", "accent-text", "danger", "diff-hunk-text"];

  for (const [name, t] of [["الداكن", darkGlass], ["الفاتح", lightGlass]] as const) {
    const glow = over(hex(t["accent"]), paint(t, t["glass-glow"]).a, hex(t["bg-0"]));
    const surfaces: Record<string, RGB> = {
      A: on(t, "glass-bg-strong", glow),
      dialog: on(t, "glass-dialog-bg", glow),
      B: on(t, "glass-b-bg", glow),
      C: on(t, "glass-c-bg", glow),
      "ctl/glow": on(t, "glass-ctl-bg", glow),
      "ctl/B": on(t, "glass-ctl-bg", on(t, "glass-b-bg", glow)),
    };

    it(`النص ≥ 4.5:1 على الطبقات A وB وC والعناصر التفاعلية (${name})`, () => {
      const bad: string[] = [];
      for (const [s, bg] of Object.entries(surfaces))
        for (const fg of TEXT) {
          const r = ratio(hex(t[fg]), bg);
          if (r < 4.5) bad.push(`${fg}/${s}=${r.toFixed(2)}`);
        }
      expect(bad).toEqual([]);
    });

    it(`الكود والـ diff على الطبقة C (${name})`, () => {
      const C = surfaces.C;
      const add = on(t, "diff-add-bg", C);
      const del = on(t, "diff-del-bg", C);
      const hunk = on(t, "diff-hunk-bg", C);
      const active = over(hex(t["accent"]), 0.07, C);
      const bad: string[] = [];
      const need = (label: string, fg: RGB, bg: RGB, min: number) => {
        const r = ratio(fg, bg);
        if (r < min) bad.push(`${label}=${r.toFixed(2)}<${min}`);
      };
      for (const s of SYNTAX) {
        need(`${s}/C`, hex(t[s]), C, 4.5);
        need(`${s}/activeLine`, hex(t[s]), active, 4.5);
      }
      for (const [k, bg] of Object.entries({ add, del, hunk })) need(`text-1/${k}`, hex(t["text-1"]), bg, 4.5);
      need("hunk-text/hunk", hex(t["diff-hunk-text"]), hunk, 4.5);
      // زخارف غير نصية ≥ 3:1: أرقام الأسطر، علامات +/− على هامشها، المؤشّر
      need("line-num/C", hex(t["diff-line-num"]), C, 3);
      need("sign+/gutter", hex(t["success"]), on(t, "diff-add-gutter", C), 3);
      need("sign−/gutter", hex(t["danger"]), on(t, "diff-del-gutter", C), 3);
      need("cursor/C", hex(t["accent"]), C, 3);
      expect(bad).toEqual([]);
      // الأسطر المضافة والمحذوفة تتميّز بوضوح عن السياق: فرق قناة اللون ≥ 10 من 255
      const dist = (x: RGB, y: RGB) => Math.max(...x.map((v, i) => Math.abs(v - y[i])));
      expect(dist(add, C)).toBeGreaterThanOrEqual(10);
      expect(dist(del, C)).toBeGreaterThanOrEqual(10);
      expect(dist(add, del)).toBeGreaterThanOrEqual(10);
    });
  }
});
