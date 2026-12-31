#!/usr/bin/env node
/**
 * يكتب src/seework/palettes.css من src/seework/palettes.json (القواعد في palettes-css.mjs).
 *
 *   pnpm --filter @seework/web gen:palettes           → يكتب الملف
 *   pnpm --filter @seework/web gen:palettes --check   → يفشل لو الملف مو محدّث (بدون كتابة)
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderPalettesCss } from "./palettes-css.mjs";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/seework");
const spec = JSON.parse(readFileSync(path.join(dir, "palettes.json"), "utf8"));
const file = path.join(dir, "palettes.css");
const css = renderPalettesCss(spec);

if (process.argv.includes("--check")) {
  if (readFileSync(file, "utf8") !== css) {
    console.error("palettes.css مو محدّث: شغّل pnpm --filter @seework/web gen:palettes");
    process.exit(1);
  }
  console.log("palettes.css محدّث");
} else {
  writeFileSync(file, css);
  console.log(`انكتب ${path.relative(process.cwd(), file)} (${spec.palettes.length} أنماط)`);
}
