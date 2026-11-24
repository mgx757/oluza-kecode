import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const constantsUrl = new URL("../../../packages/shared/src/constants.ts", import.meta.url);

// vite.config.ts يُحمَّل وقت الإعداد بلا bundler للحزم؛ أي import لـ barrel الـ shared (index.ts → "./x.js") ينكسر على Node
describe("استيرادات وقت الإعداد", () => {
  it("dev-token.ts لا يستورد @seework/shared (الـ barrel)", () => {
    expect(read("../dev-token.ts")).not.toMatch(/from\s+["']@seework\/shared["']/);
  });

  it("constants.ts بلا أي import", () => {
    expect(read("../../../packages/shared/src/constants.ts")).not.toMatch(/^\s*(import|export\s.*\sfrom)\s/m);
  });

  it("constants.ts يتحمّل على Node مباشرة بدون bundler", () => {
    const out = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", `const m = await import(${JSON.stringify(constantsUrl.href)}); console.log(m.DEV_TOKEN_PATH);`],
      { encoding: "utf8" },
    );
    expect(out.trim()).toBe("/__seework/token");
  });
});
