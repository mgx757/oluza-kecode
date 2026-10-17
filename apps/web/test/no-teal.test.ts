import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "src");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const TEAL = ["#2EE6C8", "#19D3B5", "#007A6A", "#123F39", "#DDF5F0", "#0F2E2A", "#04211D"];
const OLD_VARS = /--(on-)?oluza\b|--oluza-(soft|bright)\b|--brand-(ring|dot)\b|var\(--soft\)/;

describe("لون التفاعل أزرق", () => {
  const files = walk(SRC).filter((f) => /\.(css|tsx?)$/.test(f));
  const texts = files.map((f) => [f, readFileSync(f, "utf8")] as const);

  it("ما بقي أي لون فيروزي قديم في apps/web/src", () => {
    for (const [f, t] of texts) {
      for (const c of TEAL) expect(t.toUpperCase().includes(c), `${f} فيه ${c}`).toBe(false);
    }
  });

  it("ما بقي اسم متغيّر قديم", () => {
    for (const [f, t] of texts) expect(OLD_VARS.test(t), `${f} فيه متغيّر قديم`).toBe(false);
  });

  it("حلقة التركيز تستخدم --accent", () => {
    const css = readFileSync(join(SRC, "styles.css"), "utf8");
    expect(css).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid var\(--accent\)/);
  });
});
