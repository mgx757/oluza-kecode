import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MODEL, localizeServerText } from "@seework/shared";
import { summarizeTools } from "../src/chatModel";
import { initLocale, LANG_KEY } from "../src/locale";
import { localModel } from "../src/models";
import { SettingsDialog, TrustSection } from "../src/Settings";
import { AddAgent } from "../src/seework/AddAgent";
import { SwAgents } from "../src/seework/AgentsPage";
import { relTime } from "../src/sidebarModel";

const html = { lang: "ar", dir: "rtl" };
const stubPage = (search: string, saved: string | null) => {
  html.lang = "ar";
  html.dir = "rtl";
  vi.stubGlobal("document", { documentElement: html });
  vi.stubGlobal("window", { location: { search } });
  vi.stubGlobal("localStorage", { getItem: (k: string) => (k === LANG_KEY ? saved : null), setItem: () => {} });
};
const english = () => vi.stubGlobal("document", { documentElement: { lang: "en", dir: "ltr", dataset: {} } });

const settings = () =>
  renderToStaticMarkup(
    createElement(SettingsDialog, {
      sessions: [],
      engines: null,
      checking: false,
      theme: "dark",
      onTheme: () => {},
      alerts: { sound: true, volume: 0.5, notify: false },
      onAlerts: () => {},
      onRecheck: () => {},
      claudeAuth: null,
      keyTest: null,
      onClearKeyTest: () => {},
      connected: true,
      send: () => true,
      trustList: { entries: [] },
      onClose: () => {},
    }),
  );

afterEach(() => vi.unstubAllGlobals());

describe("لغة الواجهة", () => {
  it("initLocale: العربية افتراضياً، والإنجليزية من الاختيار المحفوظ أو ?lang=en، والاتجاه معها", () => {
    stubPage("", null);
    initLocale();
    expect(html).toEqual({ lang: "ar", dir: "rtl" });
    stubPage("", "en");
    initLocale();
    expect(html).toEqual({ lang: "en", dir: "ltr" });
    stubPage("?lang=ar", "en");
    initLocale();
    expect(html).toEqual({ lang: "ar", dir: "rtl" });
    stubPage("?lang=en", null);
    initLocale();
    expect(html).toEqual({ lang: "en", dir: "ltr" });
  });

  it("الإعدادات بالعربي افتراضياً، وبالإنجليزي لما lang=en، وفيها اختيار اللغة", () => {
    const ar = settings();
    expect(ar).toContain("الإعدادات");
    expect(ar).toContain("المظهر");
    expect(ar).toMatch(/name="lang" checked=""[^>]*\/>العربية/);
    english();
    const en = settings();
    for (const text of ["Settings", "Appearance", "Alerts", "Approvals", "Engines", "No sessions yet."]) expect(en).toContain(text);
    expect(en).toMatch(/name="lang" checked=""[^>]*\/>English/);
    expect(en.replace(/العربية/g, "")).not.toMatch(/[؀-ۿ]/);
  });

  it("المجلدات الموثوقة: تنعرض لما يكون فيه مجلد، وبدونها ما يبقى قسم فاضي", () => {
    const section = (entries: unknown[]) => renderToStaticMarkup(createElement(TrustSection, { list: { entries }, connected: true, send: () => true } as never));
    expect(section([])).toBe("");
    const one = section([{ root: "C:\\work\\demo", decision: "trusted", mcp: [] }]);
    expect(one).toContain("C:\\work\\demo");
    expect(one).toContain("إلغاء الثقة");
    // العنوان لقارئ الشاشة بس
    expect(one).toMatch(/<h3 id="set-trust" class="sr-only">/);
  });

  it("نصوص مبنية في النماذج تتبع اللغة: ملخص الأدوات، الوقت النسبي، والنموذج الافتراضي", () => {
    const tools = [{ tool: "Read" }, { tool: "Read" }, { tool: "Grep" }];
    expect(summarizeTools(tools)).toBe("قرأ ملفين وبحث في المشروع");
    const now = Date.now();
    expect(relTime(now - 5 * 60_000, now)).toBe("5 د");
    const def = { value: DEFAULT_MODEL, label: "الافتراضي", description: "النموذج الافتراضي في إعدادات المحرّك" };
    expect(localModel(def)).toEqual(def);
    english();
    expect(summarizeTools(tools)).toBe("Read 2 files and searched the project");
    expect(relTime(now - 5 * 60_000, now)).toBe("5m");
    expect(localModel(def)).toMatchObject({ label: "Default", description: "The engine's default model" });
  });
});
