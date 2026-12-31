import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyPalette, hasPalettes, PALETTES, setPalette, storedPalette } from "../src/seework/palettes";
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

  it("كل نمط في القوائم له كتلة في الملف لكل التصاميم", () => {
    for (const p of spec.palettes) expect(css).toContain(`:root:is([data-design="artk1"], [data-design="artk2"], [data-design="artk3"])[data-skin="seework"][data-palette="${p.id}"] {`);
  });

  it("دائرة كل نمط نفس تدرّجه الداكن في الملف، إلا اللي تدرّجه أبيض له دائرته", () => {
    expect(PALETTES.find((p) => p.id === "black")?.swatch[0]).toBe("#000000");
    for (const p of PALETTES.filter((x) => !["black", "clay", "seework", "purple"].includes(x.id))) {
      const grad = css.match(new RegExp(`\\[data-palette="${p.id}"\\] \\{ --a2-grad: linear-gradient\\(135deg, (#\\w+) 0%, (#\\w+) 50%, (#\\w+) 100%\\)`));
      expect(grad?.slice(1), p.id).toEqual([...p.swatch]);
    }
  });
});

describe("قائمة الألوان", () => {
  it("كل التصاميم لها ألوان، والأساسي Warm Clay، وما يتكرر لون", () => {
    for (const d of DESIGNS) expect(hasPalettes(d), d).toBe(true);
    expect(hasPalettes(undefined)).toBe(false);
    expect(PALETTES[0]!.id).toBe("clay");
    expect(new Set(PALETTES.map((p) => p.id)).size).toBe(PALETTES.length);
    expect(PALETTES.map((p) => p.id)).toEqual(expect.arrayContaining(["seework", "purple", "black", "ocean"]));
  });
});
