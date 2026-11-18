import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

/** يقرأ متغيرات كتلة (الداكن :root، أو الفاتح) كخريطة اسم → قيمة */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  const body = css.slice(start, css.indexOf("\n}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const dark = block(":root");
const light = { ...dark, ...block(':root[data-theme="light"]') };

describe("tokens: نظام تصميم KeyCode", () => {
  it("فيه tokens المرجع: الأسطح والنص والأكسنت والـ diff والخطوط والمسافات", () => {
    for (const k of ["bg-0", "bg-3", "border-strong", "text-1", "text-disabled", "accent", "accent-text", "diff-add-bg", "diff-del-bg", "diff-hunk-bg", "font-ui", "font-mono", "space-12", "radius-lg", "sidebar-w", "topbar-h"]) {
      expect(dark[k], k).toBeTruthy();
    }
    expect(dark["bg-0"]).toBe("#0a0c0f");
    expect(dark["accent"]).toBe("#168dcd");
  });

  for (const [name, t] of [["الداكن", dark], ["الفاتح", light]] as const) {
    it(`التباين ≥ 4.5:1 في الوضع ${name}`, () => {
      const pairs: [string, string][] = [];
      for (const fg of ["text-1", "text-2", "text-3"]) for (const bg of ["bg-0", "bg-1", "bg-2"]) pairs.push([fg, bg]);
      pairs.push(["accent-text", "bg-1"], ["on-accent", "accent"], ["success", "bg-1"], ["warning", "bg-1"], ["danger", "bg-1"], ["info", "bg-1"], ["violet", "bg-1"], ["diff-hunk-text", "diff-hunk-bg"], ["text-1", "diff-add-bg"], ["text-1", "diff-del-bg"]);
      const bad = pairs.filter(([f, b]) => ratio(t[f], t[b]) < 4.5).map(([f, b]) => `${f}/${b}=${ratio(t[f], t[b]).toFixed(2)}`);
      expect(bad).toEqual([]);
    });
  }

  it("الخطوط محلية: Inter وPlex Arabic وJetBrains Mono من @fontsource، بلا Google Fonts", () => {
    expect(main).toMatch(/@fontsource\/inter\//);
    expect(main).toMatch(/@fontsource\/ibm-plex-sans-arabic\/arabic-400/);
    expect(main).toMatch(/@fontsource\/jetbrains-mono\//);
    expect(main).toContain('import "./tokens.css"');
    expect(html).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    expect(css).not.toMatch(/https?:\/\//);
  });

  it("الواجهة عربية RTL", () => {
    expect(html).toMatch(/<html[^>]*lang="ar"[^>]*dir="rtl"/);
  });
});
