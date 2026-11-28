import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { PAGES, hashFor } from "../src/nav";
import { useTheme } from "../src/theme";
import { AppShell } from "../src/shell/AppShell";
import { ThemeToggle, themeToggle } from "../src/shell/Sidebar";

type El = ReactElement<{ className?: string; onClick?: () => void; children?: ReactNode }>;
/** يمشي على شجرة العناصر (ThemeToggle بلا hooks فيُستدعى مباشرة) */
function findAll(node: ReactNode, pred: (e: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((n) => findAll(n, pred, out));
  else if (isValidElement(node)) {
    const e = node as El;
    if (pred(e)) out.push(e);
    findAll(e.props.children, pred, out);
  }
  return out;
}
import { accountOf } from "../src/shell/Account";
import type { ShellProps } from "../src/shell/AppShell";

const render = (over: Partial<ShellProps> = {}) =>
  renderToStaticMarkup(
    createElement(AppShell, {
      route: { page: "workspace", tab: "sessions" },
      onNavigate: () => {},
      crumbs: ["seework", "مساحة العمل"],
      connected: true,
      waiting: 0,
      searchItems: [], onPickSearch: () => {},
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
    expect([...top.matchAll(/data-nav="(\w+)"/g)].map((m) => m[1])).toEqual(["overview", "projects", "workspace", "team", "tasks"]);
    const side = html.slice(html.indexOf("vx-sidebar-main"));
    expect([...side.matchAll(/data-nav="(\w+)"/g)].map((m) => m[1])).toEqual(["review", "brain", "skills", "agents", "activity", "settings"]);
    expect(html).toMatch(/aria-current="page"[^>]*data-nav="workspace"|data-nav="workspace"[^>]*aria-current="page"/);
    expect(html).toContain('href="#/workspace/sessions"');
  });

  it("الشعار SeeWork ولا يظهر Vertix", () => {
    const html = render({ theme: "dark" });
    expect(html).toContain("SeeWork");
    expect(html).not.toMatch(/Vertix/i);
  });

  it("زر مظهر واحد في الشريط العلوي: الأيقونة = الوضع الحالي، والتلميح وaria-label = الوجهة، وaria-pressed = الداكن", () => {
    for (const [theme, label, on] of [
      ["light", "التبديل إلى الداكن", "sun"],
      ["dark", "التبديل إلى الفاتح", "moon"],
    ] as const) {
      const html = render({ theme });
      expect(html.match(/vx-theme-toggle/g)).toHaveLength(1);
      expect(html.slice(html.indexOf("vx-sidebar"))).not.toContain("vx-theme-toggle");
      const start = html.lastIndexOf("<button", html.indexOf("vx-theme-toggle"));
      const box = html.slice(start, html.indexOf("</button>", start));
      expect(box).toContain(`title="${label}"`);
      expect(box).toContain(`aria-label="${label}"`);
      expect(box).toContain(`aria-pressed="${theme === "dark"}"`);
      expect(box.match(/vx-theme-icon on/g)).toHaveLength(1);
      expect(box).toContain('data-anim="false"');
      expect(on === "sun" ? "light" : "dark").toBe(theme);
    }
  });

  it("النقر يبدّل الوضع (فاتح ↔ داكن)", () => {
    // زر الإعداد الأول (ThemeToggle) وزر الشريط العلوي يستخدمان نفس themeToggle
    const click = (theme: "light" | "dark") => {
      let got: string | undefined;
      const tree = ThemeToggle({ theme, onTheme: (t) => (got = t) });
      const btn = findAll(tree, (e) => typeof e.props?.className === "string" && e.props.className.includes("vx-theme-toggle"));
      expect(btn).toHaveLength(1);
      btn[0].props.onClick!();
      return got;
    };
    expect(click("light")).toBe("dark");
    expect(click("dark")).toBe("light");
    expect(themeToggle("light").next).toBe("dark");
  });

  it("الاختيار يُحفظ بنفس طريقة التطبيق (seework.theme وdata-theme)", () => {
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
      expect(store.get("seework.theme")).toBe("light");
      expect(attrs.get("data-theme")).toBe("light");
      expect(renderToStaticMarkup(createElement(Probe))).toBe("<i>light</i>");
      set(themeToggle("light").next);
      expect(store.get("seework.theme")).toBe("dark");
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
    for (const s of selectors) for (const part of s.split(/,(?![^(]*\))/)) expect(part.trim(), part).toMatch(/^(\.vx-|:where\(\.vx-|:root\[data-theme="light"\] \.vx-(shell|vars)|\[dir="rtl"\] \.vx-)/);
  });

  it("الصفحات الإحدى عشرة كلها قابلة للوصول برابط، وكل صفحة تفعّل عنصراً واحداً فقط في الشريط الجانبي", () => {
    // أقسام «العمل» في الشريطين: العلوي يختفي فوق 700px والجانبي تحتها، فالظاهر واحد بس
    for (const page of PAGES) {
      const html = render({ route: { page } });
      expect(html, page).toContain(`href="${hashFor({ page })}"`);
      const side = html.slice(html.indexOf('class="vx-sidebar"'));
      expect(side.match(/aria-current="page"/g) ?? [], page).toHaveLength(1);
      expect(side, page).toMatch(new RegExp(`data-nav="${page}"[^>]*aria-current="page"|aria-current="page"[^>]*data-nav="${page}"`));
      const top = html.slice(html.indexOf("vx-top-nav"), html.indexOf("vx-top-actions"));
      expect((top.match(/aria-current="page"/g) ?? []).length, page).toBeLessThanOrEqual(1);
    }
    expect(PAGES).toHaveLength(11);
  });

  it("تلميح (data-tip) لكل عنصر في الشريط الجانبي", () => {
    const side = render().slice(render().indexOf("vx-sidebar-main"));
    for (const id of ["review", "brain", "skills", "agents", "activity", "settings"]) expect(side).toMatch(new RegExp(`data-tip="[^"]+"[^>]*data-nav="${id}"|data-nav="${id}"[^>]*data-tip="[^"]+"`));
  });

  it("لا بقايا من القائمة القديمة: لا مفتاح seework.nav.pinned ولا ملف Shell.tsx القديم", () => {
    expect(render()).not.toMatch(/menu-rail|menu-wrap|is-nav-pinned/);
    for (const f of ["../src/shell.css", "../src/shell/AppShell.tsx", "../src/App.tsx"]) expect(readFileSync(new URL(f, import.meta.url), "utf8")).not.toMatch(/nav\.pinned|\.menu-rail|layout="vertix"/);
  });

  it("RTL/LTR: خصائص منطقية في الأنماط، وعكس الاتجاه عبر --vx-dir", () => {
    const css = readFileSync(new URL("../src/shell/shell-vx.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/\[dir="rtl"\] \.vx-shell \{ --vx-dir: -1/);
    expect(css).toMatch(/\.vx-sidebar \{[^}]*inset-inline|padding-inline/);
  });

  it("الجوال (≤700px): الشريط الجانبي يتحول إلى صف أفقي بأول أربعة عناصر", () => {
    const css = readFileSync(new URL("../src/shell/shell-vx.css", import.meta.url), "utf8");
    const mobile = css.slice(css.indexOf("@media (max-width: 700px)"), css.indexOf("@media (max-width: 375px)"));
    expect(mobile).toMatch(/\.vx-layout \{ flex-direction: column/);
    expect(mobile).toMatch(/\.vx-sidebar-main \{ flex-direction: row/);
    expect(mobile).toMatch(/\.vx-sidebar-main \.vx-side-button:nth-child\(n \+ 5\) \{ display: none/);
  });
});
