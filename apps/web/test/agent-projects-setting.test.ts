import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_PREFERENCES, type Preferences } from "@seework/shared";
import { AgentProjectsSection } from "../src/Settings";

const box = (preferences: Preferences | null, connected = true) =>
  renderToStaticMarkup(createElement(AgentProjectsSection, { preferences, connected, send: () => true })).match(/<input[^>]*>/)![0];

describe("إعداد «الوكيل ومشاريعك»", () => {
  it("مفعّل من البداية، ويعرض الإطفاء", () => {
    expect(box(DEFAULT_PREFERENCES)).toContain("checked");
    expect(box({ ...DEFAULT_PREFERENCES, agentListsProjects: false })).not.toContain("checked");
  });

  it("مقفول لين توصل الإعدادات أو يرجع الاتصال", () => {
    expect(box(DEFAULT_PREFERENCES)).not.toContain("disabled");
    expect(box(null)).toContain("disabled");
    expect(box(DEFAULT_PREFERENCES, false)).toContain("disabled");
  });
});
