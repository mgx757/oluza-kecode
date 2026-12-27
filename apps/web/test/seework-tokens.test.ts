import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const css = readFileSync(path.join(src, "skin-seework.css"), "utf8");

/** يقرا كتلة متغيّرات بالمحدّد الحرفي ويرجّع { --name: value } */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, `ما لقيت الكتلة ${selector}`).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const dark = block(':root[data-skin="seework"]');
const light = block(':root[data-skin="seework"][data-theme="light"]');

function luminance(hex: string): number {
  const v = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** نص عادي: 4.5 (WCAG AA). حدود عناصر التحكم: 3 (WCAG 1.4.11) */
const TEXT_PAIRS: Array<[string, string]> = [
  ...["--ink", "--muted", "--seework", "--success", "--signal", "--danger"].flatMap((fg) =>
    ["--surface", "--canvas-inset", "--panel", "--raised"].map((bg) => [fg, bg] as [string, string]),
  ),
  ["--ink", "--hover"],
  ["--muted", "--hover"],
  ["--ink", "--soft"],
  ["--on-seework", "--seework"],
  ["--on-danger", "--danger"],
  ["--ink", "--add-bg"],
  ["--ink", "--del-bg"],
  ["--success", "--add-bg"],
  ["--danger", "--del-bg"],
];
const CONTROL_PAIRS: Array<[string, string]> = [
  ["--control-line", "--surface"],
  ["--control-line", "--panel"],
  ["--control-line", "--raised"],
];

describe("متغيّرات ثيم SeeWork", () => {
  it.each([
    ["dark", dark],
    ["light", light],
  ] as const)("الوضع %s: كل الألوان hex صريح، ونفس المتغيّرات في الوضعين", (_name, tokens) => {
    for (const [name, value] of Object.entries(tokens)) {
      if (/^(--scrim|--shadow-ink|--edge|--clear)$/.test(name)) continue;
      expect(value, name).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(Object.keys(tokens).sort()).toEqual(Object.keys(dark).sort());
  });

  it.each([
    ["dark", dark],
    ["light", light],
  ] as const)("الوضع %s: تباين النص AA (4.5) وحدود عناصر التحكم (3)", (_name, tokens) => {
    const failures: string[] = [];
    for (const [fg, bg] of TEXT_PAIRS) {
      const ratio = contrast(tokens[fg], tokens[bg]);
      if (ratio < 4.5) failures.push(`${fg} على ${bg}: ${ratio.toFixed(2)}`);
    }
    for (const [fg, bg] of CONTROL_PAIRS) {
      const ratio = contrast(tokens[fg], tokens[bg]);
      if (ratio < 3) failures.push(`${fg} على ${bg}: ${ratio.toFixed(2)}`);
    }
    expect(failures).toEqual([]);
  });

  it("بدون زجاج: نفس قيم الأسطح الصلبة في الوضعين", () => {
    expect(css).toContain('--glass-blur: none;');
    expect(css).toContain('--glass-backdrop: none;');
  });
});

describe("بدون روابط خارجية في مصادر الواجهة", () => {
  it("ملفات CSS وindex.html ما فيها خوادم خطوط ولا CDN", () => {
    const files = ["styles.css", "skin-v2.css", "skin-seework.css", "mobile.css", "commandComposer.css", "remote.css", "icons.css", "design-preview.css"].map((f) =>
      readFileSync(path.join(src, f), "utf8"),
    );
    files.push(readFileSync(path.join(src, "..", "index.html"), "utf8"));
    for (const text of files) expect(text).not.toMatch(/fonts\.googleapis|fonts\.gstatic|cdn\.tailwindcss|cdn\.jsdelivr|unpkg\.com/);
  });
});
