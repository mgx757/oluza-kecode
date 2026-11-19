import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VertixShell } from "./VertixShell";
import { accountOf } from "./VertixTopbar";
import type { LabShellProps } from "../src/App";

const render = (over: Partial<LabShellProps> = {}) =>
  renderToStaticMarkup(
    createElement(VertixShell, {
      route: { page: "workspace", tab: "parallel" },
      onNavigate: () => {},
      crumbs: ["kecode", "مساحة العمل"],
      connected: true,
      waiting: 0,
      onSearch: () => {},
      theme: "light",
      onTheme: () => {},
      claudeAuth: null,
      send: () => true,
      children: createElement("p", null, "x"),
      ...over,
    }),
  );

describe("هيكل Vertix التجريبي", () => {
  it("الشريط العلوي = «العمل» والجانبي = «الكود» و«النظام»، والحالي عليه aria-current", () => {
    const html = render();
    const top = html.slice(html.indexOf("vx-top-nav"), html.indexOf("vx-top-actions"));
    expect([...top.matchAll(/data-nav="(\w+)"/g)].map((m) => m[1])).toEqual(["overview", "projects", "workspace", "chats", "tasks"]);
    const side = html.slice(html.indexOf("vx-sidebar-main"));
    expect([...side.matchAll(/data-nav="(\w+)"/g)].map((m) => m[1])).toEqual(["review", "brain", "agents", "activity", "settings"]);
    expect(html).toMatch(/aria-current="page"[^>]*data-nav="workspace"|data-nav="workspace"[^>]*aria-current="page"/);
    expect(html).toContain('href="#/workspace/parallel"');
  });

  it("الشعار Kecode ولا يظهر Vertix؛ أزرار المظهر مربوطة بالوضع الحالي", () => {
    const html = render({ theme: "dark" });
    expect(html).toContain("Kecode");
    expect(html).not.toMatch(/Vertix/i);
    expect(html).toMatch(/aria-label="الوضع الداكن" aria-pressed="true"/);
  });

  it("نقطة الانتظار على مساحة العمل، ونقطة الجرس من غير المقروء", () => {
    const html = render({ waiting: 2, notifs: { items: [{ id: "a", type: "task", tone: "info", icon: "tasks", title: "t", at: 0 } as never], read: [], onMarkRead: () => {}, onOpen: () => {}, onHistory: () => {} } });
    expect(html).toContain("مساحة العمل، 2 تنتظر قرارك");
    expect(html).toContain('class="vx-dot"');
    expect(render()).not.toContain('class="vx-dot"');
  });

  it("الحساب من حالة Claude، و«غير مسجّل» بدونها", () => {
    expect(accountOf(null).name).toBe("غير مسجّل");
    expect(accountOf({ info: { mode: "apiKey", keySaved: false }, at: 0 }).signedIn).toBe(false);
    expect(accountOf({ info: { mode: "apiKey", keySaved: true, keyHint: "abcd" }, at: 0 }).sub).toContain("abcd");
    expect(accountOf({ info: { mode: "claudeLogin", keySaved: false }, at: 0 }).signedIn).toBe(true);
  });

  it("الأنماط محصورة تحت .vx-shell وبدون روابط خارجية", () => {
    const css = readFileSync(new URL("./vertix.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/https?:|@import/);
    const selectors = [...css.matchAll(/(^|})\s*([^@{}][^{}]*)\{/g)].map((m) => m[2].trim()).filter((s) => !/^(from|to|\d+%|@media.*)$/.test(s));
    for (const s of selectors) for (const part of s.split(/,(?![^(]*\))/)) expect(part.trim(), part).toMatch(/^(\.vx-|:where\(\.vx-|:root\[data-theme="light"\] \.vx-shell|\[dir="rtl"\] \.vx-shell)/);
  });
});
