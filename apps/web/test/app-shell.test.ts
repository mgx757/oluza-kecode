import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useTheme } from "../src/theme";
import { AppShell } from "../src/shell/AppShell";
import { Sidebar, themeToggle } from "../src/shell/Sidebar";

type El = ReactElement<{ className?: string; onClick?: () => void; children?: ReactNode }>;
/** يمشي على شجرة العناصر (Sidebar بلا hooks فيُستدعى مباشرة) */
function findAll(node: ReactNode, pred: (e: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((n) => findAll(n, pred, out));
  else if (isValidElement(node)) {
    const e = node as El;
    if (pred(e)) out.push(e);
    findAll(e.props.children, pred, out);
  }
  return out;
}
import { accountOf } from "../src/shell/Topbar";
import type { ShellProps } from "../src/shell/AppShell";

const render = (over: Partial<ShellProps> = {}) =>
  renderToStaticMarkup(
    createElement(AppShell, {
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

describe("هيكل التطبيق (Shell)", () => {
  it("الشريط العلوي = «العمل» والجانبي = «الكود» و«النظام»، والحالي عليه aria-current", () => {
    const html = render();
    const top = html.slice(html.indexOf("vx-top-nav"), html.indexOf("vx-top-actions"));
    expect([...top.matchAll(/data-nav="(\w+)"/g)].map((m) => m[1])).toEqual(["overview", "projects", "workspace", "chats", "tasks"]);
    const side = html.slice(html.indexOf("vx-sidebar-main"));
    expect([...side.matchAll(/data-nav="(\w+)"/g)].map((m) => m[1])).toEqual(["review", "brain", "agents", "activity", "settings"]);
    expect(html).toMatch(/aria-current="page"[^>]*data-nav="workspace"|data-nav="workspace"[^>]*aria-current="page"/);
    expect(html).toContain('href="#/workspace/parallel"');
  });

  it("الشعار Kecode ولا يظهر Vertix", () => {
    const html = render({ theme: "dark" });
    expect(html).toContain("Kecode");
    expect(html).not.toMatch(/Vertix/i);
  });

  it("زر مظهر واحد: الأيقونة = الوضع الحالي، والتلميح وaria-label = الوجهة، وaria-pressed = الداكن", () => {
    for (const [theme, label, on] of [
      ["light", "التبديل إلى الداكن", "sun"],
      ["dark", "التبديل إلى الفاتح", "moon"],
    ] as const) {
      const html = render({ theme });
      const box = html.slice(html.indexOf("vx-theme-buttons"), html.indexOf("vx-sidebar-main"));
      expect(box.match(/<button/g)).toHaveLength(1);
      expect(box).toContain(`data-tip="${label}"`);
      expect(box).toContain(`aria-label="${label}"`);
      expect(box).toContain(`aria-pressed="${theme === "dark"}"`);
      expect(box.match(/vx-theme-icon on/g)).toHaveLength(1);
      expect(box).toContain('data-anim="false"');
      expect(on === "sun" ? "light" : "dark").toBe(theme);
    }
  });

  it("النقر يبدّل الوضع (فاتح ↔ داكن)", () => {
    const click = (theme: "light" | "dark") => {
      let got: string | undefined;
      const tree = Sidebar({ route: { page: "review" }, onNavigate: () => {}, theme, onTheme: (t) => (got = t), onHelp: () => {}, helpOpen: false });
      const btn = findAll(tree, (e) => typeof e.props?.className === "string" && e.props.className.includes("vx-theme-toggle"));
      expect(btn).toHaveLength(1);
      btn[0].props.onClick!();
      return got;
    };
    expect(click("light")).toBe("dark");
    expect(click("dark")).toBe("light");
    expect(themeToggle("light").next).toBe("dark");
  });

  it("الاختيار يُحفظ بنفس طريقة التطبيق (kecode.theme وdata-theme)", () => {
    const store = new Map<string, string>();
    const attrs = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    vi.stubGlobal("document", { documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k) } });
    try {
      let set!: (t: "light" | "dark") => void;
      const Probe = () => {
        const [theme, s] = useTheme();
        set = s;
        return createElement("i", null, theme);
      };
      expect(renderToStaticMarkup(createElement(Probe))).toBe("<i>dark</i>");
      set(themeToggle("dark").next);
      expect(store.get("kecode.theme")).toBe("light");
      expect(attrs.get("data-theme")).toBe("light");
      expect(renderToStaticMarkup(createElement(Probe))).toBe("<i>light</i>");
      set(themeToggle("light").next);
      expect(store.get("kecode.theme")).toBe("dark");
      expect(attrs.has("data-theme")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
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
    const css = readFileSync(new URL("../src/shell/shell-vx.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/https?:|@import/);
    const selectors = [...css.matchAll(/(^|})\s*([^@{}][^{}]*)\{/g)].map((m) => m[2].trim()).filter((s) => !/^(from|to|\d+%|@media.*|@keyframes vx-.*)$/.test(s));
    for (const s of selectors) for (const part of s.split(/,(?![^(]*\))/)) expect(part.trim(), part).toMatch(/^(\.vx-|:where\(\.vx-|:root\[data-theme="light"\] \.vx-shell|\[dir="rtl"\] \.vx-shell)/);
  });
});
