import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@kecode/shared";
import { Sidebar } from "../src/Sidebar";
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, SIDEBAR_WIDTH_KEY, clampSidebarWidth, parseSidebarWidth, widthFromKey, widthFromPointer } from "../src/sidebarModel";

afterEach(() => vi.unstubAllGlobals());

const stubStorage = (data: Record<string, string>) => vi.stubGlobal("localStorage", { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: () => {} });

const renderSidebar = (sessions: SessionInfo[] = []) =>
  renderToStaticMarkup(
    createElement(Sidebar, {
      sessions,
      activeId: null,
      lost: {},
      connected: true,
      titleOf: () => "t",
      onSelect: () => {},
      onNewSession: () => {},
      onQuickChat: () => {},
      onPickFolder: () => {},
      onDeleteSession: () => {},
      sessionPreferences: {},
      projectPreferences: {},
      onSessionPreference: () => {},
      onProjectPreference: () => {},
      onOpenSettings: () => {},
    }),
  );

describe("عرض القائمة الجانبية", () => {
  it("الحدود 240–480 والافتراضي 288", () => {
    expect([SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT]).toEqual([240, 480, 288]);
    expect(clampSidebarWidth(100)).toBe(240);
    expect(clampSidebarWidth(9999)).toBe(480);
    expect(clampSidebarWidth(300.4)).toBe(300);
    expect(clampSidebarWidth(NaN)).toBe(288);
  });

  it("القيمة المحفوظة: صالحة تُستعاد، وتالفة أو غائبة أو برا الحدود تتصحّح", () => {
    expect(parseSidebarWidth(null)).toBe(288);
    expect(parseSidebarWidth("abc")).toBe(288);
    expect(parseSidebarWidth("")).toBe(288);
    expect(parseSidebarWidth("360")).toBe(360);
    expect(parseSidebarWidth("50")).toBe(240);
    expect(parseSidebarWidth("5000")).toBe(480);
  });

  it("السحب في RTL: لليسار يوسّع (الحافة اليمنى ثابتة)، وفي LTR لليمين يوسّع", () => {
    // RTL: القائمة على اليمين وحافتها اليمنى عند x=1000
    expect(widthFromPointer(700, 1000, true)).toBe(300);
    expect(widthFromPointer(600, 1000, true)).toBe(400);
    expect(widthFromPointer(900, 1000, true)).toBe(240); // ضيّق: يثبت عند الحد الأدنى
    expect(widthFromPointer(0, 1000, true)).toBe(480); // أوسع من الحد الأعلى
    expect(widthFromPointer(350, 0, false)).toBe(350);
  });

  it("الأسهم تغيّر 16px باتجاه واعٍ لـ RTL، مع Home/End وحدود", () => {
    expect(widthFromKey(288, "ArrowLeft", true)).toBe(304);
    expect(widthFromKey(288, "ArrowRight", true)).toBe(272);
    expect(widthFromKey(288, "ArrowRight", false)).toBe(304);
    expect(widthFromKey(240, "ArrowRight", true)).toBe(240);
    expect(widthFromKey(480, "ArrowLeft", true)).toBe(480);
    expect(widthFromKey(300, "Home", true)).toBe(240);
    expect(widthFromKey(300, "End", true)).toBe(480);
    expect(widthFromKey(300, "ArrowUp", true)).toBeNull();
  });

  it("المقبض: separator عمودي بقيم aria، والعرض المحفوظ يُستعاد عند التحميل", () => {
    stubStorage({ [SIDEBAR_WIDTH_KEY]: "400" });
    const html = renderSidebar();
    expect(html).toMatch(/role="separator"[^>]*aria-orientation="vertical"/);
    expect(html).toContain('aria-valuenow="400"');
    expect(html).toContain('aria-valuemin="240"');
    expect(html).toContain('aria-valuemax="480"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain("--sb-w:400px");
  });

  it("بدون قيمة محفوظة العرض 288", () => {
    stubStorage({});
    expect(renderSidebar()).toContain("--sb-w:288px");
  });

  it("الشريط المطوي: بدون مقبض (عرضه ثابت 64px)", () => {
    stubStorage({ "kecode.sidebar.collapsed": "1" });
    const html = renderSidebar();
    expect(html).toContain("sidebar rail");
    expect(html).not.toContain('role="separator"');
  });
});

describe("أسفل القائمة: بلا بطاقة مستخدم", () => {
  for (const [name, collapsed] of [["المطوية", "1"], ["المفتوحة", "0"]] as const) {
    it(`${name}: حول ثم الإعدادات آخر شي، بلا صورة ولا اسم`, () => {
      stubStorage({ "kecode.sidebar.collapsed": collapsed });
      const html = renderSidebar();
      const about = html.indexOf('aria-label="حول Kecode"');
      const settings = html.indexOf('aria-label="الإعدادات"');
      expect(about).toBeGreaterThan(-1);
      expect(about).toBeLessThan(settings);
      // الإعدادات آخر زر في القائمة
      expect(html.slice(settings + 1)).not.toContain("<button");
      expect(html).not.toContain("avatar");
      expect(html).not.toContain("sb-user");
      expect(html).not.toContain("المستخدم");
    });
  }
});

describe("رؤوس الأقسام", () => {
  it("لا زر + في «المشاريع» ولا «محادثات سريعة»، وبقي + لكل مشروع", () => {
    stubStorage({});
    const mk = (id: string, scratch: boolean) =>
      ({ id, cwd: `D:\\p${id}`, engine: "claude-code", status: "idle", usage: {}, createdAt: 0, lastActivity: 1, workspace: { mode: "direct", originalDir: `D:\\p${id}`, git: false, ...(scratch ? { scratch: true } : {}) } }) as unknown as SessionInfo;
    const html = renderSidebar([mk("a", false), mk("q", true)]);
    expect(html).not.toContain('aria-label="فتح مجلد مشروع"');
    expect(html).not.toContain('title="محادثة سريعة جديدة"');
    expect(html).toContain("sb-p-add");
    expect(html).toContain("sb-sec-head");
  });
});

describe("الحالات الفارغة", () => {
  it("بدون مشاريع: سطر واحد وزر واحد «فتح مجلد»", () => {
    stubStorage({});
    const html = renderSidebar();
    const card = html.slice(html.indexOf("sb-empty-card"), html.indexOf("</div>", html.indexOf("sb-empty-card")));
    expect(card).toContain("ما فيه مشاريع بعد.");
    expect(card.match(/<button/g)).toHaveLength(1);
    expect(card).toContain("فتح مجلد");
  });

  it("مسار المشروع في تلميح صف المشروع", () => {
    stubStorage({ "kecode.sidebar.open": JSON.stringify({ "d:/pa": true }) });
    const s = { id: "a", cwd: "D:\pa", engine: "claude-code", status: "idle", usage: {}, createdAt: 0, lastActivity: 1, workspace: { mode: "direct", originalDir: "D:\pa", git: false } } as unknown as SessionInfo;
    const html = renderToStaticMarkup(
      createElement(Sidebar, { sessions: [s], activeId: "a", lost: {}, connected: true, titleOf: () => "عنوان طويل جداً للجلسة", onSelect: () => {}, onNewSession: () => {}, onQuickChat: () => {}, onPickFolder: () => {}, onDeleteSession: () => {}, sessionPreferences: {}, projectPreferences: {}, onSessionPreference: () => {}, onProjectPreference: () => {}, onOpenSettings: () => {} }),
    );
    expect(html).toContain('title="D:\pa"');
  });
});
