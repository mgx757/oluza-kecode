import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KecodeIcon, KecodeMark } from "../src/icons";

describe("شعار Kecode", () => {
  it("يرسم السهم والنقطة بالهندسة المعتمدة", () => {
    const html = renderToStaticMarkup(createElement(KecodeMark, { label: "Kecode" }));
    expect(html).toContain('viewBox="0 0 120 120"');
    expect(html).toContain('points="46,60 80,20 104,20 70,60 104,100 80,100"');
    expect(html).toContain('cx="24" cy="60" r="12"');
  });

  it("فيه role وaria-label، ويصير زخرفيًا بدون label", () => {
    const named = renderToStaticMarkup(createElement(KecodeMark, { label: "Kecode" }));
    expect(named).toContain('role="img"');
    expect(named).toContain('aria-label="Kecode"');
    const decorative = renderToStaticMarkup(createElement(KecodeMark, {}));
    expect(decorative).toContain('aria-hidden="true"');
    expect(decorative).not.toContain("aria-label");
  });

  it("الألوان من المتغيّرات مو مكتوبة مباشرة", () => {
    const html = renderToStaticMarkup(createElement(KecodeMark, {}));
    expect(html).toContain("fill:var(--mark-arrow)");
    expect(html).toContain("fill:var(--oluza)");
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });

  it("الأيقونة بألوان ثابتة في الوضعين", () => {
    const html = renderToStaticMarkup(createElement(KecodeIcon, { size: 56 }));
    expect(html).toContain('width="56"');
    expect(html).toContain('fill="#0B0B0F"');
    expect(html).toContain('fill="#FFFFFF"');
    expect(html).toContain('fill="#2EE6C8"');
    expect(html).toContain('aria-label="Kecode"');
  });
});
