import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KEYCODE_ICON_PATH, KeyCodeIcon } from "../src/icons";
import { PRODUCT_NAME } from "../src/brand";
import { BASE_TITLE } from "../src/useAlerts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("هوية KeyCode", () => {
  it("اسم المنتج KeyCode في الواجهة والعنوان وعنوان النافذة", () => {
    expect(PRODUCT_NAME).toBe("KeyCode");
    expect(BASE_TITLE).toBe("KeyCode");
    expect(read("../index.html")).toContain("<title>KeyCode</title>");
  });

  it("الـ favicon هو icon.svg من المرجع، وبدون أيقونات Kecode القديمة في index.html", () => {
    const html = read("../index.html");
    expect(html).toContain('rel="icon" href="/icon.svg"');
    expect(html).not.toContain("kecode-icon");
    expect(html).not.toContain("favicon.svg");
    expect(html).toContain("keycode-icon-192.png");
  });

  it("icon.svg بنفس هندسة المرجع (مسار الشكل والنقطة الزرقاء)", () => {
    const svg = read("../public/icon.svg");
    expect(svg).toContain(`d="${KEYCODE_ICON_PATH}"`);
    expect(svg).toContain('fill="#168dcd"');
    expect(svg).toContain('fill="#0a0c0f"');
  });

  it("مكوّن الأيقونة: نفس الهندسة، وfill ثابت، وaria-label افتراضي KeyCode", () => {
    const html = renderToStaticMarkup(createElement(KeyCodeIcon, { size: 56 }));
    expect(html).toContain('viewBox="0 0 64 64"');
    expect(html).toContain('width="56"');
    expect(html).toContain(`d="${KEYCODE_ICON_PATH}"`);
    expect(html).toContain('aria-label="KeyCode"');
    expect(html).toContain('role="img"');
  });

  it("شاشة الترحيب وبطاقة «حول» تقولان KeyCode، لا Kecode", () => {
    for (const f of ["../src/Welcome.tsx", "../src/Settings.tsx", "../src/Shell.tsx"]) {
      const text = read(f).replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
      expect(text, f).not.toMatch(/>\s*Kecode\s*</);
    }
    expect(read("../src/Welcome.tsx")).toContain('className="brand-name">KeyCode<');
  });
});
