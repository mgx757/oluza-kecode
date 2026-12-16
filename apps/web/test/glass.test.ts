import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyGlassAttribute } from "../src/seework/glass";
import { L } from "../src/seework/strings";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.join(here, "..", "..", "desktop");
const glass = require("../../desktop/glass.cjs") as {
  resolve: (o: Record<string, unknown>) => { material: string; effective: boolean; fallback: string | null; supported: boolean; reason: string | null };
  windowsBuild: (r: string) => number;
  support: (p: string, r: string) => { supported: boolean; reason: string | null };
};

describe("شفافية النافذة: الدعم والرجوع للصلب", () => {
  const win11 = { platform: "win32", release: "10.0.26200" };
  it("ويندوز 11 22H2+ بس", () => {
    expect(glass.windowsBuild("10.0.22631")).toBe(22631);
    expect(glass.support("win32", "10.0.22621").supported).toBe(true);
    expect(glass.support("win32", "10.0.22000")).toEqual({ supported: false, reason: "windows10" }); // ويندوز 11 21H2
    expect(glass.support("win32", "10.0.19045")).toEqual({ supported: false, reason: "windows10" });
    expect(glass.support("linux", "6.1.0")).toEqual({ supported: false, reason: "platform" });
    expect(glass.support("darwin", "24.0.0")).toEqual({ supported: false, reason: "platform" });
  });

  it("الإيقاف افتراضي: صلب", () => {
    expect(glass.resolve({ ...win11, mode: undefined })).toMatchObject({ effective: false, material: "none", fallback: null });
    expect(glass.resolve({ ...win11, mode: "bogus" })).toMatchObject({ effective: false, material: "none" });
  });

  it("Mica وAcrylic يشتغلون على ويندوز 11", () => {
    expect(glass.resolve({ ...win11, mode: "mica" })).toMatchObject({ effective: true, material: "mica", fallback: null });
    expect(glass.resolve({ ...win11, mode: "acrylic" })).toMatchObject({ effective: true, material: "acrylic" });
  });

  it("يرجع صلب تلقائياً: نظام غير مدعوم، تأثيرات الشفافية مطفية، تباين عالي", () => {
    expect(glass.resolve({ platform: "win32", release: "10.0.19045", mode: "mica" })).toMatchObject({ effective: false, material: "none", fallback: "unsupported" });
    expect(glass.resolve({ platform: "linux", release: "6", mode: "acrylic" })).toMatchObject({ effective: false, fallback: "unsupported" });
    expect(glass.resolve({ ...win11, mode: "mica", reducedTransparency: true })).toMatchObject({ effective: false, material: "none", fallback: "reduced-transparency" });
    expect(glass.resolve({ ...win11, mode: "mica", forcedColors: true })).toMatchObject({ effective: false, fallback: "forced-colors" });
    expect(glass.resolve({ ...win11, mode: "mica", frameless: false })).toMatchObject({ effective: false, fallback: "unsupported" });
  });

  it("الواجهة تكتب data-glass بس لما تكون فعّالة", () => {
    const root = { dataset: {} as DOMStringMap };
    applyGlassAttribute({ effective: true, material: "acrylic" }, root);
    expect(root.dataset.glass).toBe("acrylic");
    applyGlassAttribute({ effective: false, material: "none" }, root);
    expect(root.dataset.glass).toBeUndefined();
    applyGlassAttribute({ effective: true, material: "mica" }, root);
    applyGlassAttribute(null, root);
    expect(root.dataset.glass).toBeUndefined();
  });

  it("نصوص الإعداد بلغتين", () => {
    for (const key of ["windowTransparency", "windowTransparencySub", "transparencyOff", "transparencyNeedsWin11", "transparencyWindowsOnly", "transparencyReduced", "transparencyForced"] as const) expect(L[key], key).toBeTruthy();
  });
});

/* ===== التباين: النص فوق الزجاج يحقق WCAG AA على أسوأ خلفية ===== */
const css = readFileSync(path.join(here, "..", "src", "seework", "glass.css"), "utf8");
const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: number[]) => 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
const ratio = (a: number[], b: number[]) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const over = (fg: number[], alpha: number, backdrop: number[]) => fg.map((c, i) => c * alpha + backdrop[i]! * (1 - alpha));
/** قيمة --glass-<name> من الكتلة (dark: الأولى، light: الثانية، acrylic: تجاوز) */
function token(block: string, name: string): { rgb: number[]; alpha: number } | undefined {
  const body = css.split(block)[1]?.split("}")[0] ?? "";
  const m = new RegExp(`--glass-${name}: rgb\\((\\d+) (\\d+) (\\d+) / ([\\d.]+)\\)`).exec(body);
  return m ? { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) } : undefined;
}
const muted = (block: string) => hex(new RegExp("--glass-muted: (#[0-9a-f]{6})").exec(css.split(block)[1]?.split("}")[0] ?? "")![1]!);

describe("شفافية النافذة: التباين (WCAG AA) فوق أسوأ خلفية", () => {
  const themes = [
    { name: "dark", block: ':root[data-glass] {', worst: [255, 255, 255], ink: hex("#eae8e6"), muted: () => muted(':root[data-glass] {') },
    { name: "light", block: ':root[data-glass][data-theme="light"] {', worst: [0, 0, 0], ink: hex("#2c2a28"), muted: () => muted(':root[data-glass][data-theme="light"] {') },
  ];
  for (const t of themes) {
    it(`${t.name}: النص العادي والثانوي ≥ 4.5 على الصفحة والشريط والشجرة`, () => {
      for (const region of ["page", "bar", "tree"]) {
        const tok = token(t.block, region);
        expect(tok, `${t.name} ${region}`).toBeDefined();
        const surface = over(tok!.rgb, tok!.alpha, t.worst);
        expect(ratio(t.ink, surface), `${t.name} ${region} ink`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(t.muted(), surface), `${t.name} ${region} muted`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`${t.name}: أيقونات شريط الأقسام ≥ 3 (مكوّنات الواجهة)`, () => {
      const tok = token(t.block, "rail")!;
      expect(tok).toBeDefined();
      expect(ratio(t.muted(), over(tok.rgb, tok.alpha, t.worst))).toBeGreaterThanOrEqual(3);
    });
  }

  it("الزجاج كله تحت :root[data-glass] (بدونه الواجهة صلبة)، وتحت شرط تقليل الشفافية", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...rules.matchAll(/([^{}]+)\{/g)].map((m) => m[1]!.trim()).filter((s) => !s.startsWith("@media"));
    for (const s of selectors) expect(s, s).toMatch(/:root\[data-glass/);
    expect(rules).toContain("@media not (prefers-reduced-transparency: reduce)");
  });

  it("البطاقات والكود والطرفية والمربع والقوائم ما تنلمس (ما يطلع لها selector)", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toMatch(/approval|edit-card|diff|question|plan|delegation|term|command-composer|composer-popover|\.modal|\.card|code-block|\bpre\b/);
  });
});

/* ===== تجهيز تطبيق سطح المكتب: كل ملف يطلبه main.cjs ينتقل ===== */
describe("تجهيز سطح المكتب: ما فيه قائمة ملفات تنحفظ يدوياً", () => {
  const prepare = readFileSync(path.join(desktopDir, "prepare.cjs"), "utf8");
  const files = readdirSync(desktopDir).filter((f) => f.endsWith(".cjs") && f !== "prepare.cjs");

  it("prepare ينسخ كل .cjs في apps/desktop، وقائمة electron-builder منها", () => {
    expect(prepare).toMatch(/readdirSync\(__dirname\)\.filter\(\(file\) => file\.endsWith\("\.cjs"\)/);
    expect(prepare).not.toMatch(/\["main\.cjs", "preload\.cjs"/);
    expect(prepare).toContain("files: [...desktopFiles");
  });

  it("كل require محلي في ملفات سطح المكتب له ملف جنبه (glass.cjs مثلاً)", () => {
    expect(files).toContain("glass.cjs");
    for (const f of files) {
      for (const m of readFileSync(path.join(desktopDir, f), "utf8").matchAll(/require\(\s*["'](\.\/[^"']+)["']\s*\)/g)) {
        const target = m[1]!.replace(/^\.\//, "");
        expect(files, `${f} requires ${target}`).toContain(target.endsWith(".cjs") ? target : `${target}.cjs`);
      }
    }
  });
});
