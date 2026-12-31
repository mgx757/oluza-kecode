import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyGlass, glassActive, SOLID_QUERIES, type GlassEnv } from "../src/seework/glass";
import { PALETTES } from "../src/seework/palettes";
import { L } from "../src/seework/strings";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const css = readFileSync(path.join(src, "seework", "glass.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const env = (on: string[] = [], supported = ["(backdrop-filter: blur(1px))"]): GlassEnv => ({ matches: (q) => on.includes(q), supports: (c) => supported.includes(c) });

describe("تأثير الزجاج: الإعداد والرجوع للصلب", () => {
  it("مطفي افتراضياً، ويشتغل بالاختيار بس", () => {
    expect(glassActive(false, env())).toBe(false);
    expect(glassActive(true, env())).toBe(true);
    // Safari القديم: البادئة بس
    expect(glassActive(true, env([], ["(-webkit-backdrop-filter: blur(1px))"]))).toBe(true);
  });

  it("صلب مع أي تفضيل: شفافية أقل، تباين أعلى، ألوان إجبارية، أو متصفح بدون backdrop-filter", () => {
    expect([...SOLID_QUERIES]).toEqual(["(prefers-reduced-transparency: reduce)", "(prefers-contrast: more)", "(forced-colors: active)"]);
    for (const q of SOLID_QUERIES) expect(glassActive(true, env([q])), q).toBe(false);
    expect(glassActive(true, env([], []))).toBe(false);
  });

  it("data-glass ينكتب وينشال", () => {
    const root = { dataset: {} as DOMStringMap };
    applyGlass(true, env(), root);
    expect(root.dataset.glass).toBe("on");
    applyGlass(true, env([SOLID_QUERIES[2]]), root);
    expect(root.dataset.glass).toBeUndefined();
    applyGlass(true, env(), root);
    applyGlass(false, env(), root);
    expect(root.dataset.glass).toBeUndefined();
  });

  it("نصوص الإعداد موجودة", () => {
    for (const key of ["glassEffect", "glassOff", "glassOn"] as const) expect(L[key], key).toBeTruthy();
  });
});

const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1]!.trim()).filter((s) => !s.startsWith("@"));

describe("تأثير الزجاج: وش يلمس", () => {
  it("كل قاعدة مشروطة بـ data-glass (بدونه الواجهة ما تتغيّر)", () => {
    expect(selectors.length).toBeGreaterThan(10);
    for (const s of selectors) expect(s, s).toMatch(/^:root\[data-glass="on"\]/);
  });

  it("ما يستهدف بطاقات القرار، والكود، والطرفية، ومربع الكتابة، والقوائم، والنوافذ", () => {
    for (const s of selectors) expect(s, s).not.toMatch(/approval|card|diff|question|plan|delegation|term|composer|footer|popover|menu|modal|dialog|\bpre\b|\bcode\b/i);
  });

  it("الأسطح الزجاجية معروفة بالاسم: الملفات اللي فيها بطاقات قرار وقوائم ونوافذ ما فيها السمة", () => {
    const marked: string[] = [];
    for (const f of readdirSync(src, { recursive: true, encoding: "utf8" }).map((x) => x.replaceAll("\\", "/")).filter((x) => x.endsWith(".tsx"))) {
      const text = readFileSync(path.join(src, f), "utf8");
      if (!text.includes("data-sw-glass")) continue;
      marked.push(f);
      for (const [tag, kind] of [...text.matchAll(/<\w+[^<>]*?data-sw-glass="(\w+)"[^\n]*/g)].map((m) => [m[0], m[1]!] as const)) {
        expect(["bar", "tree", "panel", "tint"], `${f}: ${tag}`).toContain(kind);
        expect(tag, f).not.toMatch(/awaitingYou|role="(?:menu|dialog)"|shadow-lg|SW_CARD/);
      }
    }
    expect(marked.sort()).toEqual(["AboutPage", "ActivityPage", "Artk2Shell", "Artk3Shell", "ArtkShell", "ChatsPage", "EngineResults", "GitPage", "MobileShell", "Onboarding", "Overview", "ProjectGit", "ProjectPage", "Projects", "SettingsPage", "Shell", "TasksPage", "WorkspacePage"].map((n) => `seework/${n}.tsx`));
  });

  it("العناصر المتكررة (article) بدون blur، والـ blur على ::before بس", () => {
    for (const f of readdirSync(path.join(src, "seework")).filter((x) => x.endsWith(".tsx"))) {
      for (const m of readFileSync(path.join(src, "seework", f), "utf8").matchAll(/<(article|li|button)\b[^\n]*?data-sw-glass="(\w+)"/g)) expect(m[2], `${f} ${m[1]}`).toBe("tint");
    }
    expect(css).toMatch(/\[data-sw-glass="tint"\]::before \{[^}]*backdrop-filter: none/);
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*backdrop-filter:[^{}]*)\}/g)) expect(m[1]).toContain("::before");
    expect(css).not.toMatch(/animation|transition|@keyframes/);
  });
});

/* ===== التباين: WCAG AA على كل سطح زجاجي، فوق أي نقطة في الخلفية ===== */
type Rgb = [number, number, number];
type Color = { rgb: Rgb; a: number };
function tokens(selector: string, sheet = css): Record<string, Color> {
  const body = sheet.split(`${selector} {`)[1]!.split("}")[0]!;
  return Object.fromEntries([...body.matchAll(/--([\w-]+): rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)/g)].map((m) => [m[1], { rgb: [+m[2]!, +m[3]!, +m[4]!] as Rgb, a: m[5] ? +m[5] : 1 }]));
}
const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const over = (top: Color, below: Rgb): Rgb => top.rgb.map((c, i) => c * top.a + below[i]! * (1 - top.a)) as Rgb;
const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = ([r, g, b]: Rgb) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a: Rgb, b: Rgb) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
/** مصفوفة saturate() من مواصفة filter-effects */
const saturate = ([r, g, b]: Rgb, s: number): Rgb =>
  ([[0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s], [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s], [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]] as const)
    .map(([x, y, z]) => Math.min(255, Math.max(0, x * r + y * g + z * b))) as Rgb;

const GLOWS = [...css.matchAll(/radial-gradient\((\d+)vmax (\d+)vmax at (-?\d+)% (-?\d+)%, var\(--(sw-glow-\w)\), transparent (\d+)%\)/g)].map((m) => ({ rx: +m[1]!, ry: +m[2]!, x: +m[3]!, y: +m[4]!, name: m[5]!, end: +m[6]! / 100 }));

/** أفتح وأغمق نقطة في الخلفية المرسومة، على شاشات مختلفة */
function canvasExtremes(t: Record<string, Color>): Rgb[] {
  let lo: Rgb = t["sw-canvas"]!.rgb;
  let hi = lo;
  for (const [w, h] of [[390, 844], [844, 390], [768, 1024], [1440, 900], [2560, 1440], [3440, 1440]] as const) {
    const vmax = Math.max(w, h) / 100;
    for (let i = 0; i <= 60; i++) for (let j = 0; j <= 60; j++) {
      const [px, py] = [(w * i) / 60, (h * j) / 60];
      // أول تدرّج في القائمة هو الأعلى: نركّب من الأخير
      const at = GLOWS.reduceRight<Rgb>((below, g) => {
        const d = Math.hypot((px - (w * g.x) / 100) / (g.rx * vmax), (py - (h * g.y) / 100) / (g.ry * vmax));
        const c = t[g.name]!;
        return over({ rgb: c.rgb, a: c.a * Math.max(0, 1 - d / g.end) }, below);
      }, t["sw-canvas"]!.rgb);
      if (lum(at) < lum(lo)) lo = at;
      if (lum(at) > lum(hi)) hi = at;
    }
  }
  return [lo, hi];
}

const DARK = ':root[data-glass="on"]';
const LIGHT = ':root[data-glass="on"][data-theme="light"]';
const skin = readFileSync(path.join(src, "skin-seework.css"), "utf8");
const skinVar = (selector: string, name: string) => hex(new RegExp(`${name}: (#[0-9a-f]{6})`).exec(skin.split(`${selector} {`)[1]!.split("}")[0]!)![1]!);
const VARS = ["--ink", "--muted", "--success", "--signal", "--danger"];
const THEMES = [
  { name: "الداكن", tokens: tokens(DARK), skin: ':root[data-skin="seework"]', text: { ink: hex("#eae8e6"), muted: hex("#a8a29e") } },
  { name: "الفاتح", tokens: tokens(LIGHT), skin: ':root[data-skin="seework"][data-theme="light"]', text: { ink: hex("#2c2a28"), muted: hex("#57534e") } },
].map((t) => ({ ...t, vars: Object.fromEntries(VARS.map((v) => [v, skinVar(t.skin, v)])) }));

/** ARTK3 والأنماط المشتركة مع ARTK2 يغيّرون ألوان الزجاج والنص في ملفاتهم: نفس الفحص بألوانهم */
const DESIGN_THEMES = ["artk3", ...PALETTES.artk2.map((p) => `palettes:${p.id}`)].flatMap((design) => {
  const [base, pal] = design.split(":");
  const sheet = readFileSync(path.join(src, "seework", `${base}.css`), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const root = pal ? `:root:is([data-design="artk1"], [data-design="artk2"], [data-design="artk3"])[data-skin="seework"][data-palette="${pal}"]` : `:root[data-design="${base}"][data-skin="seework"]`;
  return ([["الداكن", root, "dark"], ["الفاتح", `${root}[data-theme="light"]`, "light"]] as const).map(([name, selector, mode]) => {
    const value = (re: string) => {
      const m = sheet.split("}").filter((b) => b.includes(`${selector} {`)).map((b) => new RegExp(re).exec(b.split(`${selector} {`)[1]!)).find(Boolean);
      if (!m) throw new Error(`${design} ${mode}: ${re}`);
      return m[1]!;
    };
    const rgb = (token: string) => value(`--sw-${mode}-${token}: (\\d+ \\d+ \\d+)`).split(" ").map(Number) as Rgb;
    return { name: `${design} ${name}`, tokens: tokens(`${selector}[data-glass="on"]`, sheet), text: { ink: rgb("on-surface"), muted: rgb("on-surface-variant") }, vars: Object.fromEntries(VARS.map((v) => [v, hex(value(`${v}: (#[0-9a-f]{6})`))])) };
  });
});

describe.each([...THEMES, ...DESIGN_THEMES])("تأثير الزجاج: التباين في $name", ({ tokens: t, vars, text }) => {
  const sat = Number(/saturate\(([\d.]+)\)/.exec(css)![1]);
  const extremes = canvasExtremes(t);
  const colors: Record<string, Rgb> = {
    ...text,
    success: t["sw-glass-success"]!.rgb,
    warning: t["sw-glass-warning"]!.rgb,
    error: t["sw-glass-error"]!.rgb,
    added: t["sw-glass-added"]!.rgb,
    // مكوّنات الإعدادات تكتب بمتغيّرات الثيم
    ...vars,
  };

  it("التدرّجات انقرت من الملف", () => {
    expect(GLOWS.map((g) => g.name)).toEqual(["sw-glow-a", "sw-glow-b", "sw-glow-c"]);
    expect(lum(extremes[1]!)).toBeGreaterThan(lum(extremes[0]!));
  });

  it.each(["sw-glass-bar", "sw-glass-tree", "sw-glass-panel"])("كل ألوان النص ≥ 4.5 على %s", (surface) => {
    for (const bg of extremes) for (const back of [bg, saturate(bg, sat)]) {
      const behind = over(t[surface]!, back);
      for (const [name, ink] of Object.entries(colors)) expect(ratio(ink, behind), `${name} على ${behind.map(Math.round)}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("النص المكتوب على الخلفية مباشرة (رد الوكيل، وعناوين الصفحات) ≥ 4.5", () => {
    for (const bg of extremes) for (const name of ["ink", "muted", "--signal", "--danger", "--success"]) expect(ratio(colors[name]!, bg), `${name} على ${bg.map(Math.round)}`).toBeGreaterThanOrEqual(4.5);
  });
});
