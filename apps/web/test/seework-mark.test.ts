import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SeeWorkIcon, SeeWorkMark } from "../src/icons";

describe("شعار SeeWork", () => {
  it("يرسم السهم والنقطة بالهندسة المعتمدة", () => {
    const html = renderToStaticMarkup(createElement(SeeWorkMark, { label: "SeeWork" }));
    expect(html).toContain('viewBox="0 0 120 120"');
    expect(html).toContain('points="46,60 80,20 104,20 70,60 104,100 80,100"');
    expect(html).toContain('cx="24" cy="60" r="12"');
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
    expect(html).toContain("fill:var(--mark-arrow)");
    expect(html).toContain("fill:var(--oluza)");
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });

  it("الأيقونة بألوان ثابتة في الوضعين", () => {
    const html = renderToStaticMarkup(createElement(SeeWorkIcon, { size: 56 }));
    expect(html).toContain('width="56"');
    expect(html).toContain('fill="#0B0B0F"');
    expect(html).toContain('fill="#FFFFFF"');
    expect(html).toContain('fill="#2EE6C8"');
    expect(html).toContain('aria-label="SeeWork"');
  });
});
