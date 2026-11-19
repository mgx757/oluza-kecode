import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@kecode/shared";
import { emptyUsage } from "@kecode/shared";
import { COMING_SOON, ComingSoon, serverCheckStatus } from "../src/PageParts";
import { filterSearch, searchItems } from "../src/searchModel";
import { MENU_CLOSED, NAV_PIN_KEY, Shell, clampTip, isMenuOpen, loadNavPinned, menuNextIndex, menuReduce, saveNavPinned } from "../src/Shell";
import { groupProjects } from "../src/sidebarModel";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const shell = (over: Partial<Parameters<typeof Shell>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(Shell, { route: { page: "workspace", tab: "parallel" }, onNavigate: () => {}, crumbs: ["kecode", "مساحة العمل"], projects: [], projectKey: null, onSelectProject: () => {}, connected: true, waiting: 0, onSearch: () => {}, children: createElement("p", null, "x"), ...over }),
  );

describe("الهيكل: الشريط العلوي وقائمة الأيقونات", () => {
  it("الأقسام العشرة في ثلاث مجموعات بعناوينها العربية، وبدون ما يبان شي بالإنجليزي كعنوان قسم", () => {
    const html = shell();
    for (const g of ["العمل", "الكود", "النظام"]) expect(html).toContain(`aria-label="${g}"`);
    const items = [...html.matchAll(/data-nav="(\w+)"/g)].map((m) => m[1]);
    expect(items).toEqual(["overview", "projects", "workspace", "chats", "tasks", "review", "brain", "agents", "activity", "settings"]);
    for (const label of ["نظرة عامة", "المشاريع", "مساحة العمل", "المحادثات", "المهام", "المراجعة وGit", "عقل المشروع", "الوكلاء", "النشاط", "الإعدادات"]) expect(html).toContain(label);
  });

  it("الصفحة الحالية فقط aria-current، وتتغير مع المسار", () => {
    const cur = (route: Parameters<typeof Shell>[0]["route"]) => [...shell({ route }).matchAll(/data-nav="(\w+)"[^>]*aria-current="page"/g)].map((m) => m[1]);
    expect(cur({ page: "review" })).toEqual(["review"]);
    expect(cur({ page: "settings" })).toEqual(["settings"]);
  });

  it("الشريط العلوي: المسار، والبحث بـ Ctrl K، واختيار المشروع", () => {
    const html = shell();
    expect(html).toContain('aria-label="المسار"');
    expect(html).toContain('aria-current="page"><span title="مساحة العمل">');
    expect(html).toMatch(/aria-keyshortcuts="Control\+K Meta\+K"/);
    expect(html).toContain('aria-label="المشروع الحالي"');
  });

  it("شارة «تنتظر قرارك» على مساحة العمل بس لما يكون فيه شي ينتظر", () => {
    expect(shell({ waiting: 0 })).not.toContain("menu-dot");
    const html = shell({ waiting: 3 });
    expect(html).toContain("menu-dot");
    expect(html).toContain('aria-label="مساحة العمل، 3 تنتظر قرارك"');
  });

  it("اختيار المشروع يعرض المشاريع المتاحة", () => {
    const s = (id: string, dir: string): SessionInfo => ({ id, cwd: dir, workspace: { mode: "direct", originalDir: dir, git: false }, engine: "claude-code", status: "idle", usage: emptyUsage(), createdAt: 1, lastActivity: 1 });
    const projects = groupProjects([s("a", "C:\\p\\alpha"), s("b", "C:\\p\\beta")]);
    const html = shell({ projects, projectKey: projects[0].key });
    expect(html).toContain("<option");
    expect(html).toMatch(/<option value="[^"]+" selected="">/);
  });
});

describe("الهيكل: بدون قائمة جانبية", () => {
  it("لا aside ولا طي ولا مفتاح تخزين، والمحتوى بكامل العرض", () => {
    const html = shell();
    expect(html).not.toMatch(/<aside|class="sidebar|is-collapsed|data-collapsed|toggle-sidebar/);
    const src = read("../src/Shell.tsx");
    expect(src).not.toMatch(/SIDEBAR_KEY|kecode\.sidebar|initialCollapsed|lsSet|lsGet/);
    const css = read("../src/shell.css");
    expect(css).not.toMatch(/\.sidebar|var\(--sidebar-w/);
    expect(css).toMatch(/\.shell \{ display: flex; flex-direction: column/);
  });
  it("الشريط العلوي بارتفاع 52px بخلفية --bg-1", () => {
    expect(read("../src/tokens.css")).toMatch(/--topbar-h: 52px/);
    expect(read("../src/shell.css")).toMatch(/\.topbar \{[^}]*background: var\(--bg-1\)[^}]*border-block-end: 1px solid var\(--border-subtle\)/);
  });
});

describe("قائمة الأيقونات: الوصول والمعاني", () => {
  const html = shell();
  it("الزر: aria-label «القائمة» وhaspopup وcontrols وexpanded=false مبدئياً، والشعار بعده", () => {
    expect(html).toMatch(/<button[^>]*class="menu-btn"[^>]*aria-label="القائمة"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"[^>]*aria-controls="app-menu"/);
    expect(html.indexOf('class="menu-btn"')).toBeLessThan(html.indexOf('class="brand"'));
    expect(html.indexOf('class="brand"')).toBeLessThan(html.indexOf('class="crumbs"'));
  });
  it("القائمة role=menu مغلقة مبدئياً، وكل عنصر role=menuitem بـ aria-label", () => {
    expect(html).toMatch(/id="app-menu" class="menu-rail" role="menu"[^>]*data-open="false"/);
    expect([...html.matchAll(/role="menuitem"/g)]).toHaveLength(10);
    expect(html).toMatch(/role="menuitem" class="menu-item" data-nav="overview" data-key="overview" aria-label="نظرة عامة"/);
  });
  it("عنصر واحد فقط في ترتيب Tab (roving)", () => {
    expect([...html.matchAll(/class="menu-item"[^>]*tabindex="0"/g)]).toHaveLength(1);
  });
  it("فواصل بين المجموعات فقط، والتلميح موجود مخفياً", () => {
    expect([...html.matchAll(/class="menu-sep"/g)]).toHaveLength(3);
    expect(html).toContain('class="menu-tip"');
    expect(html).toContain('data-show="false"');
  });
});

describe("قائمة الأيقونات: فتح وإغلاق", () => {
  it("التحويم يفتح دون تثبيت، وانتهاء المهلة يغلق", () => {
    let s = menuReduce(MENU_CLOSED, "enter");
    expect(isMenuOpen(s)).toBe(true);
    expect(s.pinned).toBe(false);
    s = menuReduce(s, "leave");
    expect(isMenuOpen(s)).toBe(false);
  });
  it("النقر يثبّت (يبقى مفتوحاً بعد خروج المؤشر)، والنقر الثاني يغلق", () => {
    let s = menuReduce(MENU_CLOSED, "toggle");
    expect(s.pinned).toBe(true);
    s = menuReduce(s, "leave");
    expect(isMenuOpen(s)).toBe(true);
    expect(isMenuOpen(menuReduce(s, "toggle"))).toBe(false);
  });
  it("Esc/نقر خارجي/اختيار عنصر (close) يغلق حتى المثبّت", () => {
    expect(menuReduce(menuReduce(MENU_CLOSED, "toggle"), "close")).toEqual(MENU_CLOSED);
  });
  it("الفتح بالكيبورد يثبّت", () => {
    expect(menuReduce(MENU_CLOSED, "pin").pinned).toBe(true);
  });
  it("المؤقتات: التلميح الأول 80ms والإغلاق 250ms والتنقل بين الأيقونات فوري", () => {
    const src = read("../src/Shell.tsx");
    expect(src).toMatch(/setTimeout\(\(\) => setTip\(\{ key, warm: false \}\), 80\)/);
    expect(src).toMatch(/\}, 250\)/);
    expect(src).toMatch(/if \(tip \|\| instant\) setTip/);
  });
});

describe("قائمة الأيقونات: لوحة المفاتيح", () => {
  it("الأسهم تلتف، وHome/End يقفزان", () => {
    expect(menuNextIndex(0, "ArrowDown", 10)).toBe(1);
    expect(menuNextIndex(9, "ArrowDown", 10)).toBe(0);
    expect(menuNextIndex(0, "ArrowUp", 10)).toBe(9);
    expect(menuNextIndex(4, "Home", 10)).toBe(0);
    expect(menuNextIndex(4, "End", 10)).toBe(9);
    expect(menuNextIndex(4, "x", 10)).toBe(4);
  });
  it("Esc يعيد التركيز للزر، وEnter/Space على الزر يفتح ويركّز العنصر النشط", () => {
    const src = read("../src/Shell.tsx");
    expect(src).toMatch(/closeAll\(true\)/);
    expect(src).toMatch(/btnRef\.current\?\.focus\(\)/);
    expect(src).toMatch(/e\.key === "Enter" \|\| e\.key === " "/);
    expect(src).toMatch(/focusItem\(activeIdx\)/);
  });
  it("التلميح يظهر عند التركيز أيضاً", () => {
    expect(read("../src/Shell.tsx")).toMatch(/onFocus=\{\(\) => \{[^}]*focusHover\(i\.id, true\)/);
  });
});

describe("قائمة الأيقونات: موضع التلميح", () => {
  it("يتمركز على الأيقونة، ويُحصر داخل الشاشة مع بقاء السهم متجهاً لها", () => {
    expect(clampTip(300, 32, 800)).toEqual({ center: 300, dy: 0 });
    const top = clampTip(5, 32, 800);
    expect(top.center).toBe(24);
    expect(top.dy).toBe(5 - 24);
    const bottom = clampTip(790, 32, 800);
    expect(bottom.center).toBe(776);
    expect(bottom.dy).toBe(14);
  });
  it("CSS: جهة inline-end بفجوة 12px من حافة القائمة، شريط accent 2px على جهة الأيقونة، وانتقال 120ms", () => {
    const css = read("../src/shell.css");
    expect(css).toMatch(/\.menu-tip \{[^}]*inset-inline-start: calc\(100% \+ 13px\)/);
    expect(css).toMatch(/\.menu-tip-card \{[^}]*border-inline-start: 2px solid var\(--accent\)/);
    expect(css).toMatch(/transform 120ms/);
  });
  it("حركة مخفّضة: الشفافية فقط", () => {
    expect(read("../src/shell.css")).toMatch(/prefers-reduced-motion: reduce\) \{[\s\S]*rail-fade[\s\S]*\.menu-item \{ animation: none/);
  });
});

describe("تثبيت القائمة", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };
  it("المفتاح kecode.nav.pinned، والحفظ والاسترجاع، والمبدئي غير مثبّت", () => {
    expect(NAV_PIN_KEY).toBe("kecode.nav.pinned");
    const st = mem();
    expect(loadNavPinned(st)).toBe(false);
    saveNavPinned(true, st);
    expect(st.m.get(NAV_PIN_KEY)).toBe("1");
    expect(loadNavPinned(st)).toBe(true);
    saveNavPinned(false, st);
    expect(loadNavPinned(st)).toBe(false);
  });
  it("التخزين المعطّل لا يرمي خطأ", () => {
    const bad = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); } };
    expect(loadNavPinned(bad)).toBe(false);
    expect(() => saveNavPinned(true, bad)).not.toThrow();
    expect(loadNavPinned(undefined)).toBe(false);
  });
  it("زر التثبيت في آخر القائمة بعد فاصل: aria-pressed وaria-label", () => {
    const html = shell();
    expect(html).toMatch(/data-key="pin" aria-label="تثبيت القائمة" aria-pressed="false"/);
    expect(html.indexOf('data-key="pin"')).toBeGreaterThan(html.indexOf('data-nav="settings"'));
  });
  it("Ctrl+\ يبدّل التثبيت، والنقر على زر القائمة المثبّتة يلغيه", () => {
    const src = read("../src/Shell.tsx");
    expect(src).toMatch(/e\.key === "\\\\"/);
    expect(src).toMatch(/setNavPinned\(\(v\) => !v\)/);
    expect(src).toMatch(/if \(navPinned\) \{\s*setNavPinned\(false\)/);
  });
  it("CSS: المحتوى ينزاح 76px بانتقال 220ms، وفي الشاشة الضيقة (<900px) يُغطّى بدل الدفع", () => {
    const css = read("../src/shell.css");
    expect(css).toMatch(/\.is-nav-pinned \.main-col \{ padding-inline-start: 76px; \}/);
    expect(css).toMatch(/\.main-col \{ transition: padding-inline-start 220ms/);
    expect(css).toMatch(/max-width: 899px\) \{ \.is-nav-pinned \.main-col \{ padding-inline-start: 0/);
    expect(css).toMatch(/\.menu-rail\[data-pinned="true"\] \{ position: fixed;[^}]*inset-inline-start: 8px/);
  });
  it("زر القائمة يتحوّل ✕ عند الفتح (الشريطان ±45° والأوسط يخفت، 200ms)", () => {
    const css = read("../src/shell.css");
    expect(css).toMatch(/\.menu-btn\[data-open="true"\] \.menu-bars i:nth-child\(1\) \{ transform: translateY\(6px\) rotate\(45deg\)/);
    expect(css).toMatch(/nth-child\(3\) \{ transform: translateY\(-6px\) rotate\(-45deg\)/);
    expect(css).toMatch(/nth-child\(2\) \{ opacity: 0/);
    expect(css).toMatch(/transform 200ms var\(--ease\)/);
  });
  it("زجاج القائمة وأبعادها وحركة الفتح", () => {
    const css = read("../src/shell.css");
    expect(css).toMatch(/color-mix\(in srgb, var\(--bg-1\) 82%, transparent\)/);
    expect(css).toMatch(/backdrop-filter: blur\(18px\) saturate\(140%\)/);
    expect(css).toMatch(/@supports not/);
    expect(css).toMatch(/border-radius: 18px/);
    expect(css).toMatch(/rail-in 220ms cubic-bezier\(0\.2, 0\.9, 0\.25, 1\.05\)/);
    expect(css).toMatch(/calc\(var\(--i, 0\) \* 30ms\)/);
  });
});

describe("محاذاة الزر والقائمة (محور واحد)", () => {
  const css = read("../src/shell.css");
  const px = (re: RegExp) => Number(css.match(re)?.[1]);
  it("خانة الزر والقائمة بنفس العرض (60px) ونفس إزاحة البداية، والزر في منتصف الخانة", () => {
    const slotW = px(/\.menu-wrap \{[^}]*width: (\d+)px/);
    const railW = px(/\.menu-rail \{[^}]*width: (\d+)px/);
    const btnW = px(/\.menu-btn \{[^}]*width: (\d+)px/);
    expect(slotW).toBe(60);
    expect(railW).toBe(slotW);
    expect(css).toMatch(/\.menu-wrap \{[^}]*place-items: center/);
    expect(css).toMatch(/\.menu-rail \{[^}]*inset-inline-start: 0/);
    expect(css).toMatch(/\.topbar \{[^}]*padding-inline: 8px /);
    // مركز الزر = مركز القائمة في LTR وRTL (تناظر منطقي): ±0.5px
    const start = 8;
    for (const dir of ["ltr", "rtl"]) {
      const slotL = start, railL = start;
      const btnCenter = slotL + (slotW - btnW) / 2 + btnW / 2;
      const railCenter = railL + railW / 2;
      expect(Math.abs(btnCenter - railCenter), dir).toBeLessThanOrEqual(0.5);
    }
    // العناصر 44px مع حشوة 7px + حد 1px = 60
    expect(px(/\.menu-item \{[^}]*width: (\d+)px/) + 2 * (px(/\.menu-rail \{[^}]*padding: (\d+)px/) + 1)).toBe(railW);
  });
  it("عمود واحد: الخانة تأخذ زجاج القائمة بزاويتين علويتين، والقائمة بزاويتين علويتين مربعتين وبلا حد علوي", () => {
    expect(css).toMatch(/\.menu-wrap::before \{[^}]*border-start-start-radius: 18px; border-start-end-radius: 18px/);
    expect(css).toMatch(/\.menu-wrap\[data-open="true"\]::before \{ opacity: 1/);
    expect(css).toMatch(/\.menu-rail \{[^}]*border-start-start-radius: 0; border-start-end-radius: 0/);
    expect(css).toMatch(/\.menu-rail \{[^}]*border-block-start: 0/);
    expect(css).toMatch(/\.menu-rail \{[^}]*inset-block-start: calc\(100% \+ 1px\)/);
    expect(css).toMatch(/\.menu-wrap::after/);
  });
  it("الخانة تحمل data-open", () => {
    expect(shell()).toMatch(/class="menu-wrap" data-open="false"/);
  });
});

describe("RTL في الهيكل", () => {
  it("الوثيقة عربية RTL", () => {
    expect(read("../index.html")).toMatch(/<html[^>]*lang="ar"[^>]*dir="rtl"/);
  });
  it("أنماط الهيكل بخصائص منطقية فقط: لا left/right ولا margin/padding-left/right", () => {
    const css = read("../src/shell.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const bad = css.split("\n").filter((l) => /(^|[\s{;])(left|right)\s*:|(margin|padding|border)-(left|right)|text-align\s*:\s*(left|right)|float\s*:\s*(left|right)/.test(l));
    expect(bad).toEqual([]);
  });
  it("الكود والمسارات معزولة LTR داخل الواجهة: اسم المشروع bdi dir=ltr", () => {
    const sess = { id: "a", cwd: "C:\\p\\alpha", workspace: { mode: "direct", originalDir: "C:\\p\\alpha", git: false }, engine: "claude-code", status: "idle", usage: emptyUsage(), createdAt: 1, lastActivity: 1 } as SessionInfo;
    const [p] = groupProjects([sess]);
    expect(shell({ projects: [p], projectKey: p.key })).toContain('<bdi dir="ltr" class="mono">alpha</bdi>');
  });
});

describe("الصفحات الفاضية «قريباً»", () => {
  it("نظرة عامة: نفس تصميم الحالة الفاضية", () => {
    for (const page of ["overview"] as const) {
      const c = COMING_SOON[page];
      const html = renderToStaticMarkup(createElement(ComingSoon, { page, ...c }));
      expect(html).toContain('class="empty"');
      expect(html).toContain("<h2>قريباً</h2>");
      expect(html).toContain(`data-page="${page}"`);
    }
  });
});

describe("البحث السريع", () => {
  const s = (id: string, dir: string): SessionInfo => ({ id, cwd: dir, workspace: { mode: "direct", originalDir: dir, git: false }, engine: "claude-code", status: "idle", usage: emptyUsage(), createdAt: 1, lastActivity: 1 });
  const items = searchItems([s("s1", "C:\\p\\alpha"), s("s2", "C:\\p\\beta")], (x) => (x.id === "s1" ? "إصلاح الدخول" : "ثيم داكن"));
  it("فاضي: الأقسام بس", () => {
    expect(filterSearch(items, "").every((i) => i.kind === "page")).toBe(true);
  });
  it("يلقى قسماً ومشروعاً وجلسة، والتطابق من البداية أولاً", () => {
    expect(filterSearch(items, "المراجعة")[0]).toMatchObject({ kind: "page", route: { page: "review" } });
    expect(filterSearch(items, "alp")[0]).toMatchObject({ kind: "project", sessionId: "s1" });
    expect(filterSearch(items, "الدخول")[0]).toMatchObject({ kind: "session", sessionId: "s1" });
    expect(filterSearch(items, "zzzz")).toEqual([]);
  });
});

describe("تحقق من الخادم", () => {
  it("غير متصل = خطأ، وأثناء الفحص = تحذير، وإلا نجاح", () => {
    expect(serverCheckStatus({ connected: false, checking: false }).tone).toBe("danger");
    expect(serverCheckStatus({ connected: true, checking: true }).tone).toBe("warning");
    expect(serverCheckStatus({ connected: true, checking: false, checkedAt: Date.now() })).toMatchObject({ tone: "success" });
  });
});
