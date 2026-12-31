import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { applyCorners, cornersKey, setCorners, storedCorners } from "../src/seework/corners";
import { applyDesign } from "../src/seework/design";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
afterEach(() => vi.unstubAllGlobals());

it("لكل تصميم حدّته: ARTK1 حادة والباقي زواياه، والاختيار ينحفظ وينكتب على الجذر، والتالف يرجع للأساسي", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  const vars = new Map<string, string>();
  const root = { dataset: {} as DOMStringMap, style: { setProperty: (k: string, v: string) => void vars.set(k, v) } as unknown as CSSStyleDeclaration };
  vi.stubGlobal("document", { documentElement: root });
  expect([storedCorners("artk1"), storedCorners("artk2"), storedCorners("artk3")]).toEqual([0, 100, 100]);
  setCorners("artk2", 40);
  expect([store.get("seework.artk2.corners"), vars.get("--corner")]).toEqual(["40", "0.4"]);
  applyDesign("artk1", root);
  expect(vars.get("--corner")).toBe("0");
  applyCorners("artk2", root);
  expect(vars.get("--corner")).toBe("0.4");
  for (const bad of ["", "x", "-5", "300"]) {
    store.set(cornersKey("artk1"), bad);
    expect(storedCorners("artk1"), bad).toBe(0);
  }
});

it("كل زاوية في ملفات CSS تتبع الشريط، إلا الدوائر ومفاتيح التشغيل", () => {
  const files = [src, path.join(src, "seework")].flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".css")).map((f) => path.join(d, f)));
  const fixed = files.flatMap((f) => {
    const css = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => !/\.sw-switch|input\[type="checkbox"\]|\.rounded-full/.test(m[1]!)).flatMap((m) => [...m[2]!.matchAll(/border(?:-[a-z]+)*-radius:\s*([^;]+)/g)].filter((r) => /[1-9]\d*px/.test(r[1]!) && !/var\(/.test(r[1]!)).map((r) => `${path.basename(f)} ${m[1]!.trim()}: ${r[1]}`));
  });
  expect(fixed).toEqual([]);
});
