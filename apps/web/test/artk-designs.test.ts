import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyUsage, type SessionInfo } from "@seework/shared";
import { groupProjects, type Project } from "../src/sidebarModel";
import { PALETTE_KEY, PALETTES as SETS, setPalette, storedPalette } from "../src/seework/palettes";
import { closeTab, firstTabs, MAX_TABS, openTab, readTabs, saveTabs, startTabs, TABS_KEY } from "../src/seework/artk2Tabs";
import { chatState } from "../src/seework/chatState";
import { AVATAR_COLORS, avatarColors, entryChat, initials, LOOSE_KEY, railGroups, topState } from "../src/seework/artk3Projects";
import { applyDesign, DESIGN_NAMES, DESIGNS } from "../src/seework/design";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(path.join(web, file), "utf8");
const tokens = [...read("tailwind.seework.config.cjs").matchAll(/token\('([\w-]+)'/g)].map((m) => m[1]!);

/** الأنماط المشتركة بين ARTK2 وARTK3 في ملف لحالها، والاسم palettes:ocean = نمط ocean */
const sheetOf = (design: string) => read(`src/seework/${design.split(":")[0]}.css`);
const rootOf = (design: string) => {
  const [name, pal] = design.split(":");
  return pal ? `:root:is([data-design="artk1"], [data-design="artk2"], [data-design="artk3"])[data-skin="seework"][data-palette="${pal}"]` : `:root[data-design="${name}"][data-skin="seework"]`;
};
const PALETTES = SETS.map((p) => `palettes:${p.id}`);

function rules(design: string) {
  const css = sheetOf(design).replace(/\/\*[\s\S]*?\*\//g, "");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean), body: m[2]! }));
}

type Rgb = [number, number, number];
/** ألوان الوضع زي ما يشوفها المتصفح: قواعد الفاتح تنضاف فوق الأساسية. اسم اللون بدون بادئة الوضع */
function palette(design: string, theme: "dark" | "light") {
  const root = rootOf(design);
  const out = new Map<string, Rgb>();
  for (const { selectors, body } of rules(design)) {
    if (!selectors.includes(root) && !(theme === "light" && selectors.includes(`${root}[data-theme="light"]`))) continue;
    for (const m of body.matchAll(/--sw-([\w-]+):\s*(\d+) (\d+) (\d+)/g)) out.set(m[1]!.replace(new RegExp(`^${theme}-`), ""), [Number(m[2]), Number(m[3]), Number(m[4])]);
  }
  return out;
}
const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

const THEMED = ["artk2", "artk3"];
describe("شكل المحادثة", () => {
  it("مكتوب مرة وحدة في chat.css، والتصاميم تعطي ألوان بس", () => {
    expect(read("src/seework/chat.css")).toContain('[data-sw-msg="user"]');
    for (const design of ["artk1", "artk2", "artk3"]) {
      const css = read(`src/seework/${design}.css`).replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/\.sw-chat|data-sw-msg|\.command-composer|\.sw-prose|\.unmerged-bar|\.pending-approval|\.env-live/.test(m[1]!)) continue;
        expect(m[2]!.split(";").map((d) => d.trim()).filter((d) => d && !d.startsWith("--run-")), `${design}: ${m[1]!.trim()}`).toEqual([]);
      }
    }
  });
});
it("artk2.css: كل قواعده مشروطة بتصميمه، وألوانه من الأنماط بس", () => {
  for (const s of rules("artk2").flatMap((r) => r.selectors)) expect(s.startsWith(rootOf("artk2")), s).toBe(true);
  expect(read("src/seework/artk2.css")).not.toMatch(/--sw-(dark|light)-[\w-]+:|#[0-9a-f]{6}/);
});
describe.each(["artk3", ...PALETTES])("%s: الألوان والأشكال", (design) => {
  it("كل القواعد مشروطة بالتصميم، فما تغيّر غيره", () => {
    const own = design.includes(":");
    const all = rules(design).flatMap((r) => r.selectors);
    expect(all.length).toBeGreaterThan(20);
    // ملف الأنماط فيه كل الأنماط: كل قاعدة لازم تكون مشروطة بنمط منها
    for (const s of all) expect((own ? PALETTES : [design]).some((d) => s.startsWith(rootOf(d))), s).toBe(true);
  });

  it("يعطي قيمة لكل لون في إعداد Tailwind، وبدون أسماء مجهولة", () => {
    const defined = new Set(rules(design).filter((r) => r.selectors.some((s) => s.startsWith(rootOf(design)))).flatMap((r) => [...r.body.matchAll(/--sw-([\w-]+):\s*\d+ \d+ \d+/g)].map((m) => m[1]!)));
    expect(tokens.length).toBeGreaterThan(70);
    // الظل والتعتيم أسود في كل التصاميم
    expect(tokens.filter((t) => !defined.has(t) && !/-(shadow|scrim)$/.test(t))).toEqual([]);
    expect([...defined].filter((t) => !tokens.includes(t))).toEqual([]);
  });

  it.each(["dark", "light"] as const)("التباين مقروء (WCAG AA) في الوضع %s", (theme) => {
    const p = palette(design, theme);
    const panels = ["surface-container-lowest", "surface", "surface-container-low", "surface-container"];
    const pairs: [string, string, number][] = [
      ...[...panels, "surface-container-high", "surface-container-highest"].map((s): [string, string, number] => ["on-surface", s, 4.5]),
      ...[...panels, "surface-container-high"].map((s): [string, string, number] => ["on-surface-variant", s, 4.5]),
      ...["primary", "error", "success", "warning"].flatMap((c) => panels.map((s): [string, string, number] => [c, s, 4.5])),
      ...["primary", "primary-container", "error", "error-container", "success", "success-container", "warning", "warning-container"].map((c): [string, string, number] => [`on-${c}`, c, 4.5]),
      ["inverse-on-surface", "inverse-surface", 4.5],
      ...panels.slice(0, 3).map((s): [string, string, number] => ["outline", s, 3]),
    ];
    const low = pairs.flatMap(([text, back, need]) => {
      const [a, b] = [p.get(text), p.get(back)];
      if (!a || !b) return [`${text} / ${back}: ناقص`];
      return contrast(a, b) < need ? [`${text} / ${back}: ${contrast(a, b).toFixed(2)}`] : [];
    });
    expect(low).toEqual([]);
  });
});

it("التصاميم ما تتشابه: اللون والخلفية والزوايا، والخط واحد للكل", () => {
  const pick = (design: string, name: string) => rules(design).map((r) => new RegExp(`--sw-${name}:\\s*([^;]+)`).exec(r.body)?.[1]).find(Boolean);
  for (const d of THEMED) expect(pick(d, "font-head") ?? "", d).toContain('"SeeWork Text"');
  for (const [name, from] of [["dark-primary", ["palettes:ocean", "artk3"]], ["dark-background", ["palettes:ocean", "artk3"]], ["r-lg", THEMED]] as const) {
    const values = from.map((d) => pick(d, name));
    expect(values.every(Boolean), name).toBe(true);
    expect(new Set(values).size, `${name}: ${values.join(" | ")}`).toBe(THEMED.length);
  }
});

it("ثلاثة تصاميم بالترتيب", () => {
  expect(DESIGNS.map((d) => DESIGN_NAMES[d])).toEqual(["ARTK1", "ARTK2", "ARTK3"]);
  // نقطة «متصل» داخل شريط ARTK1 بس، ما تطفو فوق الجرس وأزرار النافذة؛ ARTK2 وARTK3 ما يعرضونها
  expect(read("src/seework/ArtkShell.tsx")).toContain("ref={props.connSlot}");
  for (const f of ["Artk2Shell", "Artk3Shell"]) expect(read(`src/seework/${f}.tsx`)).not.toContain("connSlot");
  expect(read("src/App.tsx")).toContain("inline={!showOnboarding} slot={connSlot}");
  // اللي له ملف ألوان ملفه مستورد
  for (const d of THEMED) expect(read("src/App.tsx")).toContain(`import "./seework/${d}.css";`);
});

const hexRgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
it("إطار ARTK3: كتابته مقروءة عليه وعلى بطاقاته، وحروف صور المشاريع مقروءة على كل لون", () => {
  const css = read("src/seework/artk3.css");
  const white = (back: Rgb, alpha: number) => back.map((v) => v + (255 - v) * alpha) as Rgb;
  const color = (name: string) => [...css.matchAll(new RegExp(`--a3-${name}: (#[0-9a-f]{6})`, "g"))].map((m) => hexRgb(m[1]!));
  const frames = color("frame");
  expect(frames).toHaveLength(2);
  const low = frames.flatMap((frame) => [0, 0.08, 0.1, 0.15].flatMap((alpha) => [...color("ink"), ...color("muted")].map((text) => contrast(text, white(frame, alpha)))).concat(frames.flatMap(() => color("ink").map((ink) => contrast(ink, white(frame, 0.2))))));
  expect(Math.min(...low)).toBeGreaterThanOrEqual(4.5);
  for (const c of AVATAR_COLORS) expect(contrast([255, 255, 255], hexRgb(c)), c).toBeGreaterThanOrEqual(4.5);
  // باقي الأنماط: الإطار حاوية لونها الغامقة (--a3-frame في artk3.css)
  for (const pal of PALETTES) {
    const p = palette(pal, "dark");
    const back = p.get("primary-container")!;
    for (const alpha of [0, 0.08, 0.1, 0.15]) for (const name of ["on-surface", "on-primary-container"]) expect(contrast(p.get(name)!, white(back, alpha)), `${pal} ${name} ${alpha}`).toBeGreaterThanOrEqual(4.5);
  }
  // رسالتك بيضاء على بنفسجي ثابت
  const bubble = /--chat-bubble: (#[0-9a-f]{6})/.exec(css)![1]!;
  expect(contrast([255, 255, 255], hexRgb(bubble))).toBeGreaterThanOrEqual(4.5);
});

/** تدرّج كل نمط كما أعطاه المستخدم (0% و50% و100%) */
const GRADIENTS: Record<string, { dark: string[]; light: string[] }> = {
  "palettes:ocean": { dark: ["#4584c2", "#49bae1", "#70e0d9"], light: ["#10558f", "#006e8c", "#048d87"] },
  "palettes:amber": { dark: ["#d46b21", "#f5a32f", "#fed260"], light: ["#8b3f01", "#915b00", "#9c7b1e"] },
  "palettes:indigo": { dark: ["#5577c4", "#9a9af0", "#e0aef6"], light: ["#2347ae", "#5a4ebf", "#9c5ab7"] },
  "palettes:teal": { dark: ["#108d9f", "#29c1b7", "#76e2b6"], light: ["#005c67", "#07726b", "#318d6b"] },
  "palettes:sapphire": { dark: ["#6379e1", "#7baffd", "#7bdaff"], light: ["#3c4c9f", "#2f65b2", "#1688ab"] },
  "palettes:violet": { dark: ["#826fe3", "#c998fe", "#ffb7f7"], light: ["#5544a1", "#7d50ab", "#b260ac"] },
  "palettes:orchid": { dark: ["#ac61cc", "#f487df", "#febcd4"], light: ["#75388e", "#9b458b", "#c45a88"] },
  "palettes:gold": { dark: ["#b17318", "#cdaa2d", "#dad25b"], light: ["#744a08", "#79630e", "#888015"] },
  "palettes:silver": { dark: ["#808080", "#adadad", "#cecece"], light: ["#535353", "#656565", "#7e7e7e"] },
  "palettes:seework": { dark: ["#a8a29e", "#eae8e6", "#eae8e6"], light: ["#3a3734", "#2c2a28", "#57534e"] },
  "palettes:purple": { dark: ["#a884f0", "#c0a1ff", "#dccbff"], light: ["#4a1d96", "#6d28d9", "#6d28d9"] },
  "palettes:black": { dark: ["#bdbdbd", "#f5f5f5", "#ffffff"], light: ["#3a3a3a", "#0a0a0a", "#5c5c5c"] },
  "palettes:clay": { dark: ["#d97757", "#faf9f5", "#e8c4b0"], light: ["#8a3f26", "#141413", "#5e5d59"] },
};
describe.each(PALETTES)("تدرّج %s", (design) => {
  const css = sheetOf(design).replace(/\r\n/g, "\n");

  it.each(["dark", "light"] as const)("الكتابة فوق كل درجة في التدرّج مقروءة في الوضع %s", (theme) => {
    const root = `${rootOf(design)}${theme === "light" ? '[data-theme="light"]' : ""}`;
    const at = css.indexOf(`${root} { --a2-grad:`);
    expect(at).toBeGreaterThan(-1);
    const stops = [...css.slice(at, css.indexOf("}", at)).matchAll(/#[0-9a-f]{6}/g)].map((m) => m[0]);
    expect(stops).toEqual(GRADIENTS[design]![theme]);
    const text = palette(design, theme).get("on-primary")!;
    // طرف التدرّج زاوية الزر، وما تجي عنده كتابة: الأيقونة والاسم في الصفحة المفتوحة بين 17% و81%
    const [from, mid, to] = stops.map(hexRgb) as [Rgb, Rgb, Rgb];
    const at100 = (n: number) => (n < 50 ? [from, mid] : [mid, to]).reduce((a, b) => a.map((v, i) => v + ((b[i]! - v) * (n % 50)) / 50) as Rgb);
    for (let n = 17; n <= 81; n += 4) expect(contrast(text, at100(n)), `${n}%`).toBeGreaterThanOrEqual(4.5);
    for (const end of [from, to]) expect(contrast(text, end)).toBeGreaterThanOrEqual(3);
  });
});

describe("أنماط ARTK2 وARTK3", () => {
  const vars = (design: string, extra: string) => {
    const own = rules(design).filter((r) => r.selectors.includes(rootOf(design) + extra)).map((r) => r.body).join(";");
    // الزوايا والخط أشكال، ومتغيّرات الإطار والمحادثة من artk3.css
    return new Set([...own.matchAll(/(--[\w-]+):/g)].map((m) => m[1]!).filter((v) => !/^--(sw-)?(font|r-|radius|a3-|chat-)/.test(v)));
  };

  it.each(PALETTES)("%s يعطي كل ألوان ARTK3 في كل وضع، فما يبقى لون بنفسجي تحته", (design) => {
    for (const extra of ["", '[data-glass="on"]', '[data-theme="light"]', '[data-theme="light"][data-glass="on"]']) {
      expect(vars("artk3", extra).size, extra).toBeGreaterThan(10);
      expect([...vars("artk3", extra)].filter((v) => !vars(design, extra).has(v)), extra).toEqual([]);
    }
  });

  it("ملف الأنماط ينحمّل بعد artk2.css وartk3.css، وإلا يغطونه", () => {
    const app = read("src/App.tsx");
    for (const d of THEMED) expect(app.indexOf("seework/palettes.css")).toBeGreaterThan(app.indexOf(`seework/${d}.css`));
  });

  it("الطرفية المفتوحة تتبع تبديل التصميم والنمط، وأخضرها لون النجاح", () => {
    const src = read("src/TerminalPanel.tsx");
    const watched = /attributeFilter: \[([^\]]*)\]/.exec(src)![1]!;
    for (const attr of ["data-theme", "data-design", "data-palette"]) expect(watched).toContain(`"${attr}"`);
    expect(src).toMatch(/green: v\("--success"\)/);
  });

  const stub = (entries: [string, string][] = []) => {
    const store = new Map(entries);
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    const root = { dataset: {} as DOMStringMap };
    vi.stubGlobal("document", { documentElement: root });
    return { store, root };
  };
  afterEach(() => vi.unstubAllGlobals());

  it("لون واحد للكل: تبديل التصميم ما يغيّره، والمحذوف أو المجهول يرجع للأساسي", () => {
    const { store, root } = stub();
    expect(storedPalette()).toBe("clay");
    for (const gone of ["mocha", "emerald", "lava", ""]) {
      store.set(PALETTE_KEY, gone);
      expect(storedPalette(), gone).toBe("clay");
    }
    setPalette("teal");
    expect([store.get(PALETTE_KEY), root.dataset.palette]).toEqual(["teal", "teal"]);
    for (const design of DESIGNS) {
      applyDesign(design);
      expect(root.dataset.palette, design).toBe("teal");
    }
  });

  it("اللي يحدّث من لون لكل تصميم: لون التصميم المفتوح يصير لون الكل", () => {
    const from = (...entries: [string, string][]) => { const { store } = stub(entries); return [storedPalette(), store.get(PALETTE_KEY)]; };
    expect(from(["seework.design", "artk2"], ["seework.artk2.palette", "teal"], ["seework.artk1.palette", "gold"])).toEqual(["teal", "teal"]);
    expect(from(["seework.artk1.palette", "seework"])).toEqual(["seework", "seework"]);
    expect(from(["seework.design", "artk4"], ["seework.artk4.palette", "gold"])).toEqual(["gold", "gold"]);
    // بدون اختيار: لون التصميم الأساسي وقتها
    expect(from(["seework.design", "artk2"])[0]).toBe("ocean");
    expect(from(["seework.design", "artk3"])[0]).toBe("purple");
    expect(from()).toEqual(["clay", "clay"]);
    // ما اختار لون وبدّل التصميم وأعاد الفتح: نفس اللون
    const { store: later } = stub();
    storedPalette();
    later.set("seework.design", "artk2");
    expect(storedPalette()).toBe("clay");
    // اختيار جديد يغلب القديم
    expect(from([PALETTE_KEY, "black"], ["seework.design", "artk3"], ["seework.artk3.palette", "gold"])[0]).toBe("black");
  });

  it("«متصل» و«جاهز» يبقون أخضر، مو باللون الرئيسي", () => {
    for (const mark of [".conn-status.connected", ".engine-state.ready", ".checks-list li.ok .checks-mark"]) {
      const rule = rules("artk2").find((r) => r.selectors.some((s) => s.includes(mark)));
      expect(rule?.body, mark).toContain("var(--success)");
    }
  });
});

const session = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id, cwd: `D:/${id}`, engine: "codex", status: "idle", usage: emptyUsage(), createdAt: 0, lastActivity: 0, ...extra }) as SessionInfo;

describe("تبويبات ARTK2", () => {
  afterEach(() => vi.unstubAllGlobals());
  const none = () => false;

  it("أول مرة: المثبّتة، وبعدها الأحدث، والمجموع 4", () => {
    const list = [1, 2, 3, 4, 5, 6].map((n) => session(`s${n}`, { lastActivity: n }));
    expect(firstTabs(list, none)).toEqual(["s6", "s5", "s4", "s3"]);
    expect(firstTabs(list, (id) => id === "s1")).toEqual(["s1", "s6", "s5", "s4"]);
    expect(firstTabs([], none)).toEqual([]);
  });

  it("قبل الحفظ: المفتوحة معها حتى لو أقدم وحدة", () => {
    const list = [1, 2, 3, 4, 5, 6].map((n) => session(`s${n}`, { lastActivity: n }));
    expect(startTabs(list, none)).toEqual(["s6", "s5", "s4", "s3"]);
    expect(startTabs(list, none, "s5")).toEqual(["s6", "s5", "s4", "s3"]);
    expect(startTabs(list, none, "s1")).toEqual(["s6", "s5", "s4", "s3", "s1"]);
  });

  it("المحادثات الجديدة تنضاف بعد الأربع الأولى وما تطرد وحدة منها", () => {
    let tabs = startTabs([1, 2, 3, 4].map((n) => session(`s${n}`, { lastActivity: n })), none);
    for (let n = 5; n <= 16; n++) tabs = openTab(tabs, `s${n}`, none);
    expect(tabs).toHaveLength(16);
    expect(tabs.slice(0, 4)).toEqual(["s4", "s3", "s2", "s1"]);
  });

  it("المفتوحة من قبل تبقى مكانها، والجديدة آخر شي", () => {
    const tabs = ["a", "b"];
    expect(openTab(tabs, "a", none)).toBe(tabs);
    expect(openTab(tabs, "c", none)).toEqual(["a", "b", "c"]);
  });

  it("فوق الحد: ينشال تبويب المحادثة المحذوفة أول، وإلا أقدم واحد غير مثبّت", () => {
    const full = Array.from({ length: MAX_TABS }, (_, i) => `t${i}`);
    expect(openTab(full, "new", (id) => id === "t0")).toEqual(["t0", ...full.slice(2), "new"]);
    expect(openTab(full, "new", none, (id) => id !== "t5")).toEqual([...full.filter((t) => t !== "t5"), "new"]);
    // كلها مثبّتة: الجديدة تنفتح برضه
    expect(openTab(full, "new", (id) => id !== "new")).toEqual([...full.slice(1), "new"]);
  });

  it("الإقفال يفتح اللي بعده، وإلا اللي قبله، وآخر واحد ما بعده شي", () => {
    expect(closeTab(["a", "b", "c"], "b")).toEqual({ tabs: ["a", "c"], neighbor: "c" });
    expect(closeTab(["a", "b", "c"], "c")).toEqual({ tabs: ["a", "b"], neighbor: "b" });
    expect(closeTab(["a"], "a")).toEqual({ tabs: [], neighbor: null });
    expect(closeTab(["a"], "x")).toEqual({ tabs: ["a"], neighbor: null });
  });

  it("تنحفظ وترجع، والمحفوظ الخربان ما يوقفها", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) });
    expect(readTabs()).toBeNull();
    saveTabs(["a", "b"]);
    expect(readTabs()).toEqual(["a", "b"]);
    values.set(TABS_KEY, "{خربان");
    expect(readTabs()).toBeNull();
    values.set(TABS_KEY, JSON.stringify(["a", 3, null, ...Array.from({ length: MAX_TABS + 5 }, (_, i) => `t${i}`)]));
    expect(readTabs()).toHaveLength(MAX_TABS);
    values.set(TABS_KEY, JSON.stringify({ a: 1 }));
    expect(readTabs()).toBeNull();
  });
});

describe("حالة المحادثة في القوائم", () => {
  const waiting = session("w", { status: "awaiting-approval" });
  const running = session("r", { status: "running", unmerged: 2 });
  const failed = session("f", { turnFailed: true });
  const unmerged = session("u", { unmerged: 1 });
  const idle = session("i");

  it("حالة المحادثة: الأهم أول", () => {
    expect([waiting, running, failed, unmerged, idle].map(chatState)).toEqual(["waiting", "running", "error", "unmerged", "idle"]);
    expect(chatState(session("q", { status: "awaiting-answer" }))).toBe("waiting");
    expect(chatState(session("e", { status: "error", unmerged: 3 }))).toBe("error");
  });

});

describe("شريط مشاريع ARTK3", () => {
  const at = (id: string, dir: string, extra: Partial<SessionInfo> = {}) => session(id, { cwd: `D:/${dir}`, ...extra });
  const project = (key: string, sessions: SessionInfo[]): Project => ({ key, dir: `D:/${key}`, name: key, sessions, lastActivity: 0 });
  const shop = [at("s1", "shop", { lastActivity: 1 }), at("s2", "shop", { lastActivity: 5, status: "running" })];
  const pin = at("pin", "shop", { lastActivity: 2, unmerged: 1 });
  const solo = at("solo", "solo", { status: "awaiting-approval" });
  // مفتاح المشروع من sidebarModel نفسه، عشان المثبّتة تنضم لمشروعها الصحيح
  const key = groupProjects(shop)[0]!.key;
  const model = { projects: [{ ...project("shop", shop), key }], pinnedList: [pin, solo], chats: [] as SessionInfo[] };

  it("المثبّتة ترجع لمشروعها أول القائمة، ومشروع كل محادثاته مثبّتة يطلع", () => {
    const groups = railGroups(model);
    expect(groups.map((g) => g.sessions.map((s) => s.id).join(","))).toEqual(["pin,s1,s2", "solo"]);
    expect(groups.map((g) => g.state)).toEqual(["running", "waiting"]);
  });

  it("كل محادثة تطلع في مكان واحد بس، واللي بدون مشروع لحالها أول", () => {
    const loose = session("chat", { workspace: { scratch: true } as SessionInfo["workspace"] });
    const pinnedLoose = session("pchat", { workspace: { scratch: true } as SessionInfo["workspace"] });
    const groups = railGroups({ ...model, pinnedList: [...model.pinnedList, pinnedLoose], chats: [loose] });
    expect(groups[0]).toMatchObject({ key: LOOSE_KEY, project: null });
    const ids = groups.flatMap((g) => g.sessions.map((s) => s.id));
    expect([...ids].sort()).toEqual(["chat", "pchat", "pin", "s1", "s2", "solo"]);
    expect(railGroups({ projects: [], pinnedList: [], chats: [] })).toEqual([]);
  });

  it("الضغط على المشروع يرجّعك لآخر محادثة كنت فيها، وإلا الأحدث", () => {
    const [g] = railGroups(model);
    expect(entryChat(g!, "s1")).toBe("s1");
    expect(entryChat(g!, "deleted")).toBe("s2");
    expect(entryChat(g!, undefined)).toBe("s2");
  });

  it("اللي تنتظرك تغلب الباقي", () => {
    expect(topState([session("a"), session("b", { status: "running" }), session("c", { status: "awaiting-approval" })])).toBe("waiting");
    expect(topState([])).toBe("idle");
  });

  it("حروف المشروع: عربي وإنجليزي ورموز", () => {
    expect(["store-app", "seework", "متجر العطور", "المتجر", "x", "2024_report", "--", "👍"].map(initials)).toEqual(["SA", "SE", "مع", "مت", "X", "2R", "?", "?"]);
  });

  it("لون كل مشروع ثابت مهما تغيّر الترتيب، وما يتكرر وفيه لون فاضي", () => {
    const keys = ["d:/a", "d:/b", "d:/c", "d:/d", "d:/e", "d:/f"];
    const colors = avatarColors(keys);
    expect(avatarColors([...keys].reverse())).toEqual(colors);
    expect(new Set(Object.values(colors)).size).toBe(AVATAR_COLORS.length);
    expect(Object.keys(avatarColors([...keys, "d:/g"]))).toHaveLength(7);
  });
});
