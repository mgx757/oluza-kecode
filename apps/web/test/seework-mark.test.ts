import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SeeWorkIcon, SeeWorkMark } from "../src/icons";

describe("شعار SeeWork", () => {
  it("يرسم حرف S والنقطة بنفس هندسة ملف الشعار", () => {
    const html = renderToStaticMarkup(createElement(SeeWorkMark, { label: "SeeWork" }));
    expect(html).toContain('viewBox="0 0 120 120"');
    const file = readFileSync(new URL("../../../brand/seework-mark.svg", import.meta.url), "utf8");
    for (const part of ['d="M68 26H47a17 17 0 0 0 0 34H73a17 17 0 0 1 0 34H28"', 'cx="92" cy="26" r="11"']) {
      expect(html).toContain(part);
      expect(file).toContain(part);
    }
  });

  it("فيه role وaria-label، ويصير زخرفيًا بدون label", () => {
    const named = renderToStaticMarkup(createElement(SeeWorkMark, { label: "SeeWork" }));
    expect(named).toContain('role="img"');
    expect(named).toContain('aria-label="SeeWork"');
    const decorative = renderToStaticMarkup(createElement(SeeWorkMark, {}));
    expect(decorative).toContain('aria-hidden="true"');
    expect(decorative).not.toContain("aria-label");
  });

  it("الألوان من المتغيّرات مو مكتوبة مباشرة", () => {
    const html = renderToStaticMarkup(createElement(SeeWorkMark, {}));
    expect(html).toContain("stroke:var(--mark-arrow)");
    expect(html).toContain("fill:var(--seework)");
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });

  it("الأيقونة بألوان ثابتة في الوضعين", () => {
    const html = renderToStaticMarkup(createElement(SeeWorkIcon, { size: 56 }));
    expect(html).toContain('width="56"');
    expect(html).toContain('fill="#0B0B0F"');
    expect(html).toContain('stroke="#FFFFFF"');
    expect(html).toContain('fill="#2EE6C8"');
    expect(html).toContain('aria-label="SeeWork"');
  });
});
