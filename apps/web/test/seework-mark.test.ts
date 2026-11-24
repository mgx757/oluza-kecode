import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SeeWorkIcon, SeeWorkMark } from "../src/icons";

describe("شعار SeeWork", () => {
  it("يرسم الإطارين والبؤبؤين بالهندسة المعتمدة", () => {
    const html = renderToStaticMarkup(createElement(SeeWorkMark, { label: "SeeWork" }));
    expect(html).toContain('viewBox="6 6 108 108"');
    expect(html).toContain('x="14" y="39" width="42" height="42" rx="13"');
    expect(html).toContain('x="64" y="39" width="42" height="42" rx="13"');
    expect(html).toContain('cx="42" cy="60" r="7"');
    expect(html).toContain('cx="92" cy="60" r="7"');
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
    expect(html).toContain("fill:var(--oluza)");
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });

  it("الأيقونة بألوان ثابتة في الوضعين", () => {
    const html = renderToStaticMarkup(createElement(SeeWorkIcon, { size: 56 }));
    expect(html).toContain('width="56"');
    expect(html).toContain('fill="#0B0B0F"');
    expect(html).toContain('stroke="#FFFFFF"');
    expect(html).toContain('fill="#168DCD"');
    expect(html).toContain('aria-label="SeeWork"');
  });
});
