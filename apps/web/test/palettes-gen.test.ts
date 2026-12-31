import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyPalette, hasPalettes, PALETTE_KEYS, PALETTES, setPalette, storedPalette } from "../src/seework/palettes";
import { DESIGNS } from "../src/seework/design";
import spec from "../src/seework/palettes.json";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(path.join(web, "src/seework/palettes.css"), "utf8");

afterEach(() => vi.unstubAllGlobals());

describe("palettes.css مولَّد من palettes.json", () => {
  it("الملف محدّث (gen:palettes --check)", () => {
    const out = execFileSync(process.execPath, [path.join(web, "scripts/gen-palettes.mjs"), "--check"], { encoding: "utf8" });
    expect(out).toContain("محدّث");
  });

  it("كل نمط في القوائم له كتلة في الملف لكل التصاميم، والأساسي الخاص بتصميم ما له", () => {
    for (const p of spec.palettes) expect(css).toContain(`:root:is([data-design="artk1"], [data-design="artk2"], [data-design="artk3"])[data-skin="seework"][data-palette="${p.id}"] {`);
    for (const own of ["seework", "purple"]) expect(css).not.toContain(`[data-palette="${own}"]`);
  });

  it("دائرة كل نمط نفس تدرّجه الداكن في الملف", () => {
    for (const p of PALETTES.artk2) {
      const grad = css.match(new RegExp(`\\[data-palette="${p.id}"\\] \\{ --a2-grad: linear-gradient\\(135deg, (#\\w+) 0%, (#\\w+) 50%, (#\\w+) 100%\\)`));
      expect(grad?.slice(1), p.id).toEqual([...p.swatch]);
    }
  });
});

describe("أنماط ARTK1", () => {
  it("التصاميم الثلاثة لها أنماط، وأول نمط في كل قائمة أصلي التصميم", () => {
    for (const d of DESIGNS) expect(hasPalettes(d), d).toBe(true);
    expect(hasPalettes(undefined)).toBe(false);
    expect(DESIGNS.map((d) => PALETTES[d][0]!.id)).toEqual(["seework", "ocean", "purple"]);
    // الأنماط المشتركة نفسها في الثلاثة وبنفس الترتيب
    const shared = (d: (typeof DESIGNS)[number]) => PALETTES[d].map((p) => p.id).filter((id) => id !== "seework" && id !== "purple");
    expect(shared("artk1")).toEqual(shared("artk2"));
    expect(shared("artk3")).toEqual(shared("artk2"));
  });

  it("ARTK1 بدون اختيار يبقى على ألوانه، واختياره ينحفظ لحاله", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    const root = { dataset: {} as DOMStringMap };
    vi.stubGlobal("document", { documentElement: root });
    expect(storedPalette("artk1")).toBe("seework");
    store.set(PALETTE_KEYS.artk1, "purple");
    expect(storedPalette("artk1"), "نمط ARTK3 الخاص ما ينفع لـ ARTK1").toBe("seework");
    setPalette("artk1", "amber");
    expect(store.get("seework.artk1.palette")).toBe("amber");
    expect(store.get("seework.artk2.palette")).toBeUndefined();
    applyPalette("artk1", root);
    expect(root.dataset.palette).toBe("amber");
  });
});
