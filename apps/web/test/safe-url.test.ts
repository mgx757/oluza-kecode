import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { externalHref } from "../src/safeUrl";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

describe("الروابط الخارجية", () => {
  it("http وhttps وmailto بس", () => {
    expect(externalHref("https://github.com/o/r/pull/1")).toBe("https://github.com/o/r/pull/1");
    expect(externalHref("http://localhost:3000/")).toBe("http://localhost:3000/");
    expect(externalHref("mailto:a@example.com")).toBe("mailto:a@example.com");
    for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "java\tscript:alert(1)", "file:///C:/Windows/system32/calc.exe", "data:text/html,<script>1</script>", "vbscript:x", "seework://app/", "//evil.example", "/relative", "", null, undefined, 5]) {
      expect(externalHref(bad), String(bad)).toBeUndefined();
    }
  });

  it("كل <a href> في الواجهة يمر على externalHref ومعه rel=EXTERNAL_REL", () => {
    const files = readdirSync(src, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith(".tsx"));
    const links: string[] = [];
    for (const f of files) {
      const text = readFileSync(path.join(f.parentPath, f.name), "utf8");
      for (const m of text.matchAll(/<a\b[^>]*>/g)) links.push(`${f.name}: ${m[0]}`);
    }
    expect(links.length).toBeGreaterThanOrEqual(3);
    for (const a of links) {
      expect(a).toMatch(/href=\{(externalHref\(|openedHref\})/);
      expect(a).toContain("rel={EXTERNAL_REL}");
    }
  });
});
