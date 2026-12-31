import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@seework/shared";
import { Sidebar } from "../src/Sidebar";

afterEach(() => vi.unstubAllGlobals());

const stubStorage = (data: Record<string, string>) => vi.stubGlobal("localStorage", { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: () => {} });

const renderSidebar = (sessions: SessionInfo[] = []) =>
  renderToStaticMarkup(
    createElement(Sidebar, {
      drawer: { open: false, onClose: () => {} },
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

describe("القائمة درج الجوال بس", () => {
  it("درج مقفول: بدون مقبض تغيير العرض ولا زر الطي ولا الشريط المطوي", () => {
    stubStorage({ "seework.sidebar.collapsed": "1", "seework.sidebar.width": "400" });
    const html = renderSidebar();
    expect(html).toContain('class="sidebar drawer"');
    expect(html).toContain('role="dialog"');
    expect(html).not.toContain("rail");
    expect(html).not.toContain('role="separator"');
    expect(html).not.toContain("--sb-w");
    expect(html).toContain("إغلاق القائمة");
  });
});

describe("أسفل القائمة: بلا بطاقة مستخدم", () => {
  it("حول ثم الإعدادات آخر شي، بلا صورة ولا اسم", () => {
    stubStorage({});
    const html = renderSidebar();
    const about = html.indexOf('aria-label="حول SeeWork"');
    const settings = html.indexOf('aria-label="الإعدادات"');
    expect(about).toBeGreaterThan(-1);
    expect(about).toBeLessThan(settings);
    // الإعدادات آخر زر في القائمة
    expect(html.slice(settings + 1)).not.toContain("<button");
    expect(html).not.toContain("avatar");
    expect(html).not.toContain("sb-user");
    expect(html).not.toContain("المستخدم");
  });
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
    expect(card).toContain("لا توجد مشاريع بعد.");
    expect(card.match(/<button/g)).toHaveLength(1);
    expect(card).toContain("فتح مجلد");
  });

  it("مسار المشروع في تلميح صف المشروع", () => {
    stubStorage({ "seework.sidebar.open": JSON.stringify({ "d:/pa": true }) });
    const s = { id: "a", cwd: "D:\pa", engine: "claude-code", status: "idle", usage: {}, createdAt: 0, lastActivity: 1, workspace: { mode: "direct", originalDir: "D:\pa", git: false } } as unknown as SessionInfo;
    const html = renderToStaticMarkup(
      createElement(Sidebar, { drawer: { open: false, onClose: () => {} }, sessions: [s], activeId: "a", lost: {}, connected: true, titleOf: () => "عنوان طويل جداً للجلسة", onSelect: () => {}, onNewSession: () => {}, onQuickChat: () => {}, onPickFolder: () => {}, onDeleteSession: () => {}, sessionPreferences: {}, projectPreferences: {}, onSessionPreference: () => {}, onProjectPreference: () => {}, onOpenSettings: () => {} }),
    );
    expect(html).toContain('title="D:\pa"');
  });
});
