import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EngineIcon, IconChevronStart, IconSearch, IconSend } from "../src/icons";

const iconsSource = readFileSync(new URL("../src/icons.tsx", import.meta.url), "utf8");
const iconsCss = readFileSync(new URL("../src/icons.css", import.meta.url), "utf8");

describe("Fluent UI icons", () => {
  it("renders decorative Regular icons at the requested size with inherited color", () => {
    const html = renderToStaticMarkup(createElement(IconSearch, { size: 24 }));
    expect(html).toContain('data-fui-icon=""');
    expect(html).toContain('font-size="24"');
    expect(html).toContain('fill="currentColor"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
  });

  it("exposes an accessible name only when a label is provided", () => {
    const html = renderToStaticMarkup(createElement(IconSearch, { label: "Search" }));
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Search"');
    expect(html).not.toContain('aria-hidden="true"');
  });

  it("marks send and start-disclosure icons for direction-aware mirroring", () => {
    expect(renderToStaticMarkup(createElement(IconSend, {}))).toContain("kecode-icon-flip-rtl");
    expect(renderToStaticMarkup(createElement(IconChevronStart, {}))).toContain("kecode-icon-flip-ltr");
    expect(iconsCss).toContain('[dir="rtl"] .kecode-icon-flip-rtl');
    expect(iconsCss).toContain('[dir="ltr"] .kecode-icon-flip-ltr');
  });

  it("uses only Regular Fluent variants in the centralized component", () => {
    const fluentImport = iconsSource.slice(0, iconsSource.indexOf('} from "@fluentui/react-icons";'));
    expect(fluentImport).toContain("Regular");
    expect(fluentImport).not.toMatch(/\b\w+(?:Filled|Color)\b/g);
  });

  it("defines sidebar, toolbar, composer, and menu sizes", () => {
    for (const size of [24, 20, 18, 16]) {
      expect(iconsCss).toContain(`width: ${size}px;`);
      expect(iconsCss).toContain(`height: ${size}px;`);
    }
  });

  it("keeps official OpenAI artwork for both themes", () => {
    const html = renderToStaticMarkup(createElement(EngineIcon, { engine: "codex" }));
    expect(html).toContain('class="eng-on-dark"');
    expect(html).toContain('class="eng-on-light"');
    expect(html.match(/<img/g)).toHaveLength(2);
  });
});
