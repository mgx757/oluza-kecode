import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { NAV } from "../src/nav";
import { badgeText, DockNav, readDockCollapsed } from "../lab/DockNav";

type AppC = (p: { layout?: "sidebar" | "dock" }) => ReturnType<typeof App>;
const AppC = App as AppC;
beforeAll(() => {
  // بيئة node: نوفّر الحد الأدنى من المتصفح لعرض App ساكناً (بدون تأثيرات)
  vi.stubGlobal("location", { hash: "", host: "127.0.0.1:5317", protocol: "http:", search: "", href: "http://127.0.0.1:5317/" });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

const dock = (page: string, waiting = 0) => renderToStaticMarkup(createElement(DockNav, { route: { page } as never, onNavigate: () => {}, waiting }));

describe("App layout", () => {
  it("الافتراضي sidebar: نفس المخرجات بدون أي أثر للـ dock", () => {
    const def = renderToStaticMarkup(createElement(AppC, {}));
    expect(renderToStaticMarkup(createElement(AppC, { layout: "sidebar" }))).toBe(def);
    expect(def).toContain('class="sidebar"');
    expect(def).not.toContain("dock");
  });
  it("layout=dock يضيف الشريط السفلي", () => {
    expect(renderToStaticMarkup(createElement(AppC, { layout: "dock" }))).toContain('aria-label="التنقل"');
  });
});

describe("DockNav", () => {
  it("يعرض كل عناصر NAV", () => {
    const html = dock("overview");
    for (const g of NAV) for (const i of g.items) expect(html).toContain(`data-nav="${i.id}"`);
    expect(html.match(/class="dock-btn"/g)).toHaveLength(NAV.flatMap((g) => g.items).length);
  });
  it("العنصر النشط فقط aria-current=page", () => {
    const html = dock("review");
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/data-nav="review"[^>]*aria-current="page"|aria-current="page"[^>]*data-nav="review"/);
  });
  it("الشارة: 9+ فوق التسعة وعلى مساحة العمل فقط", () => {
    expect(badgeText(3)).toBe("3");
    expect(badgeText(12)).toBe("9+");
    expect(dock("overview", 12)).toContain(">9+<");
    expect(dock("overview", 0)).not.toContain("dock-badge");
  });
  it("حفظ الطي: مفتاح kecode.lab.dock والقيمة 1 فقط تعني مطوي", () => {
    expect(readDockCollapsed("1")).toBe(true);
    expect(readDockCollapsed("0")).toBe(false);
    expect(readDockCollapsed(null)).toBe(false);
  });
});
