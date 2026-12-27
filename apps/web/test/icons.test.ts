import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EngineIcon, IconChevronStart, IconSearch, IconSend } from "../src/icons";

const iconsSource = readFileSync(new URL("../src/icons.tsx", import.meta.url), "utf8");
const iconsCss = readFileSync(new URL("../src/icons.css", import.meta.url), "utf8");

describe("UI line icons", () => {
  it("renders decorative outline icons at the requested size with inherited color", () => {
    const html = renderToStaticMarkup(createElement(IconSearch, { size: 24 }));
    expect(html).toContain('class="seework-icon"');
    expect(html).toContain('width="24"');
    expect(html).toContain('height="24"');
    expect(html).toContain('fill="none"');
    expect(html).toContain('stroke="currentColor"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
  });

  it("exposes an accessible name only when a label is provided", () => {
    const html = renderToStaticMarkup(createElement(IconSearch, { label: "Search" }));
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Search"');
    expect(html).not.toContain('aria-hidden="true"');
  });

  it("mirrors the start-disclosure chevron by direction, and the send icon stays unmirrored", () => {
    expect(renderToStaticMarkup(createElement(IconChevronStart, {}))).toContain("seework-icon-flip-ltr");
    expect(renderToStaticMarkup(createElement(IconSend, {}))).not.toContain("seework-icon-flip");
    expect(iconsCss).toContain('[dir="rtl"] .seework-icon-flip-rtl');
    expect(iconsCss).toContain('[dir="ltr"] .seework-icon-flip-ltr');
  });

  it("draws every icon in-house without an icon-font dependency", () => {
    expect(iconsSource).not.toContain("@fluentui/react-icons");
  });

  it("defines sidebar, composer, and toolbar/menu sizes", () => {
    for (const size of [20, 18, 16]) {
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
