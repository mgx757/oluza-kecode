/**
 * يبني palettes.css من src/seework/palettes.json (gen-palettes.mjs يكتبه، وtest/palettes-gen.test.ts يتأكد إنه محدّث).
 *
 * لكل نمط ألوانه الأساسية بس (أدوار مثل primary وsurface وink، ثلاثي "R G B"، داكن وفاتح)، وطرفي التدرّج،
 * ولون خلفية الطرفية في الفاتح. كل الباقي يطلع منها هنا بقواعد ثابتة:
 * - متغيّرات Tailwind (--sw-*) كل واحد ياخذ دوره (أكثر من متغيّر ممكن يشاركون نفس الدور).
 * - متغيّرات المكوّنات (--surface و--panel و--ink…) نفس الأدوار بصيغة #hex.
 * - الزجاج والتوهّج وألوان مؤشر التشغيل نفس الأدوار بشفافية ثابتة.
 * الأدوار اللي نفسها في كل الأنماط (الخطأ والنجاح…) في "base" بالملف.
 */

/** ثلاثي "R G B" → #rrggbb */
export const hex = (t) => "#" + t.split(/\s+/).map((n) => Number(n).toString(16).padStart(2, "0")).join("");
/** #rrggbb → "R G B" */
export const triplet = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(" ");
const rgb = (t, alpha) => (alpha === undefined ? `rgb(${t})` : `rgb(${t} / ${alpha})`);

/** المصممين اللي ياخذون الأنماط، بنفس ترتيب :is() في الملف */
export const PALETTE_DESIGNS = ["artk1", "artk2", "artk3"];

/** [المتغيّر، الدور] لمتغيّرات Tailwind بترتيبها في الملف */
const SW = {
  dark: [
    ["primary", "primary"], ["on-primary", "on-primary"], ["primary-container", "primary-container"], ["on-primary-container", "on-primary-container"],
    ["secondary", "muted"], ["on-secondary", "surface"], ["secondary-container", "container"], ["on-secondary-container", "ink"],
    ["tertiary", "muted"], ["on-tertiary", "surface"], ["tertiary-container", "container-high"], ["on-tertiary-container", "ink"],
    ["error", "error"], ["on-error", "on-error"], ["error-container", "error-container"], ["on-error-container", "on-error-container"],
    ["background", "surface"], ["on-background", "ink"], ["surface", "surface"], ["surface-dim", "dim"], ["surface-bright", "bright"],
    ["surface-container-lowest", "dim"], ["surface-container-low", "container-low"], ["surface-container", "container"],
    ["surface-container-high", "container-high"], ["surface-container-highest", "bright"], ["on-surface", "ink"], ["surface-variant", "container"],
    ["on-surface-variant", "muted"], ["outline", "outline"], ["outline-variant", "outline-variant"], ["inverse-surface", "ink"],
    ["inverse-on-surface", "surface"], ["inverse-primary", "primary-container"],
  ],
  light: [
    ["primary", "primary"], ["on-primary", "on-primary"], ["primary-container", "primary-container"], ["on-primary-container", "on-primary-container"],
    ["secondary", "muted"], ["on-secondary", "surface"], ["secondary-container", "container"], ["on-secondary-container", "ink"],
    ["tertiary", "muted"], ["on-tertiary", "surface"], ["tertiary-container", "container-high"], ["on-tertiary-container", "ink"],
    ["error", "error"], ["on-error", "on-primary"], ["error-container", "error-container"], ["on-error-container", "on-error-container"],
    ["background", "surface"], ["on-background", "ink"], ["surface", "surface"], ["surface-dim", "container-high"], ["surface-bright", "bright"],
    ["surface-container-lowest", "bright"], ["surface-container-low", "bright"], ["surface-container", "container"],
    ["surface-container-high", "container-high"], ["surface-container-highest", "highest"], ["on-surface", "ink"], ["surface-variant", "container"],
    ["on-surface-variant", "muted"], ["outline", "outline"], ["outline-variant", "outline-variant"], ["inverse-surface", "ink"],
    ["inverse-on-surface", "surface"], ["inverse-primary", "primary-container"],
  ],
};
/** ألوان الحالة (--sw-success…) بدون الوضع في الاسم */
const STATUS = {
  dark: [["success", "success"], ["on-success", "on-success"], ["success-container", "success-container"], ["on-success-container", "on-success-container"], ["warning", "warning"], ["on-warning", "on-warning"], ["warning-container", "warning-container"], ["on-warning-container", "on-warning-container"]],
  light: [["success", "success"], ["on-success", "on-primary"], ["success-container", "success-container"], ["on-success-container", "on-success-container"], ["warning", "warning"], ["on-warning", "on-primary"], ["warning-container", "warning-container"], ["on-warning-container", "on-warning-container"]],
};

/** متغيّرات المكوّنات (skin-seework.css): r = الأدوار، p = النمط */
const COMPONENTS = {
  dark: (r) => [
    ["--surface", hex(r.surface)], ["--canvas-inset", hex(r.dim)], ["--panel", hex(r["container-low"])], ["--raised", hex(r.container)], ["--term-bg", hex(r.dim)],
    ["--hover", hex(r["container-high"])], ["--line", hex(r["outline-variant"])], ["--line-strong", hex(r.outline)], ["--control-line", hex(r.outline)],
    ["--ink", hex(r.ink)], ["--muted", hex(r.muted)], ["--seework", hex(r.primary)], ["--on-seework", hex(r["on-primary"])], ["--mark-arrow", hex(r.primary)],
    ["--soft", hex(r["container-high"])], ["--signal", hex(r.warning)], ["--danger", hex(r.error)], ["--on-danger", hex(r["on-error"])], ["--success", hex(r.success)],
    ["--add-bg", hex(r["success-container"])], ["--del-bg", hex(r["error-container"])], ["--scrim", "rgb(0 0 0 / 60%)"], ["--shadow-ink", "rgb(0 0 0 / 42%)"], ["--edge", rgb(r.ink, "4%")],
  ],
  light: (r, p) => [
    ["--surface", hex(r.surface)], ["--canvas-inset", p.lightInset], ["--panel", hex(r.bright)], ["--raised", hex(r.bright)], ["--term-bg", p.lightInset],
    ["--hover", hex(r["container-high"])], ["--line", hex(r["outline-variant"])], ["--line-strong", hex(r.outline)], ["--control-line", hex(r.outline)],
    ["--ink", hex(r.ink)], ["--muted", hex(r.muted)], ["--seework", hex(r.primary)], ["--on-seework", hex(r["on-primary"])], ["--mark-arrow", hex(r.primary)],
    ["--soft", hex(r["container-high"])], ["--signal", hex(r.warning)], ["--danger", hex(r.error)], ["--on-danger", hex(r["on-primary"])], ["--success", hex(r.success)],
    ["--add-bg", hex(r["success-container"])], ["--del-bg", hex(r["error-container"])], ["--scrim", rgb(r.ink, "42%")], ["--shadow-ink", rgb(r.ink, "14%")], ["--edge", "rgb(255 255 255 / 70%)"],
  ],
};

/** الزجاج (glass.css): d = أدوار الداكن، l = أدوار الفاتح، g = طرفي تدرّج الداكن */
const GLASS = {
  // glow: توهّج النمط اللي لونه الأساسي أبيض تقريباً (Warm Clay)، وإلا يفتّح الخلفية تحت النص
  dark: (d, g, p) => [
    ["--sw-canvas", rgb(d.surface)], ["--sw-glow-a", rgb(p.glow ?? d.primary, ".2")], ["--sw-glow-b", rgb(triplet(g[0]), ".24")], ["--sw-glow-c", rgb(triplet(g[1]), ".12")],
    ["--sw-glass-bar", rgb(d.container, "0.55")], ["--sw-glass-tree", rgb(d["container-low"], "0.55")], ["--sw-glass-panel", rgb(d["container-high"], "0.42")],
    ["--sw-glass-line", rgb(d.ink, "0.12")], ["--sw-glass-edge", rgb(d.ink, "0.09")], ["--sw-glass-shadow", "rgb(0 0 0 / 0.28)"],
    ["--sw-glass-success", rgb(d.success)], ["--sw-glass-warning", rgb(d.warning)], ["--sw-glass-error", rgb(d.error)], ["--sw-glass-added", rgb(d.success)],
  ],
  light: (d, g, l, p) => [
    ["--sw-canvas", rgb(l.surface)], ["--sw-glow-a", rgb(triplet(g[1]), ".28")], ["--sw-glow-b", rgb(p.glow ?? d.primary, ".1")], ["--sw-glow-c", rgb(p.lightGlow ?? l.bright, ".7")],
    ["--sw-glass-bar", rgb(l.bright, "0.55")], ["--sw-glass-tree", rgb(l.bright, "0.45")], ["--sw-glass-panel", rgb(l.bright, "0.6")],
    ["--sw-glass-line", rgb(l["outline-variant"], "0.8")], ["--sw-glass-edge", "rgb(255 255 255 / 0.9)"], ["--sw-glass-shadow", rgb(l.ink, "0.12")],
    ["--sw-glass-success", rgb(l.success)], ["--sw-glass-warning", rgb(l.warning)], ["--sw-glass-error", rgb(l.error)], ["--sw-glass-added", rgb(l.success)],
  ],
};

const HEADER = `/*
 * ملف مولَّد: لا تعدّله باليد. الألوان في palettes.json، والقواعد في scripts/palettes-css.mjs،
 * وتوليده بـ pnpm --filter @seework/web gen:palettes.
 * أنماط ألوان ${PALETTE_DESIGNS.map((d) => d.toUpperCase()).join(" و")} (palettes.ts). كل نمط يعطي متغيّرات الألوان كلها (داكن وفاتح وزجاج)، والأشكال والخط من
 * ${PALETTE_DESIGNS.map((d) => `${d}.css`).join(" و")}. ينحمّل بعدهم. إطار ARTK3 ياخذ لونه من النمط في artk3.css.
 * التباين وتطابق المتغيّرات مفحوصين في test/artk-designs.test.ts وtest/glass-theme.test.ts.
 */
`;

const block = (sel, lines) => `${sel} {\n${lines.map(([k, v]) => `  ${k}: ${v};`).join("\n")}\n}\n`;

/** الأدوار كاملة لوضع: المشترك ثم أدوار النمط */
function roles(spec, palette, mode) {
  const all = { ...spec.base[mode], ...palette[mode] };
  for (const [, role] of [...SW[mode], ...STATUS[mode]]) if (!all[role]) throw new Error(`palettes.json: ${palette.id} ${mode} بدون الدور ${role}`);
  return all;
}

export function renderPalettesCss(spec) {
  const designs = PALETTE_DESIGNS.map((d) => `[data-design="${d}"]`).join(", ");
  let out = HEADER;
  for (const p of spec.palettes) {
    const root = `:root:is(${designs})[data-skin="seework"][data-palette="${p.id}"]`;
    const light = `${root}[data-theme="light"]`;
    const d = roles(spec, p, "dark");
    const l = roles(spec, p, "light");
    const sw = (mode, r) => [...SW[mode].map(([v, role]) => [`--sw-${mode}-${v}`, r[role]]), ...STATUS[mode].map(([v, role]) => [`--sw-${v}`, r[role]])];
    const grad = (g, mid) => `linear-gradient(135deg, ${g[0]} 0%, ${mid} 50%, ${g[1]} 100%)`;
    const run = (g, r) => `--run-gap: ${hex(r["primary-container"])}; --run-1: ${g[0]}; --run-2: ${hex(r.primary)}; --run-3: ${g[1]}; --run-glow: ${hex(r.primary)};`;
    out += `\n/* ================= ${p.name} ================= */\n`;
    out += block(root, [...sw("dark", d), ...COMPONENTS.dark(d, p)]);
    out += "\n" + block(`${root}[data-glass="on"]`, GLASS.dark(d, p.grad.dark, p));
    out += "\n" + block(light, [...sw("light", l), ...COMPONENTS.light(l, p)]);
    out += "\n" + block(`${light}[data-glass="on"]`, GLASS.light(d, p.grad.dark, l, p));
    out += `\n${root} { --a2-grad: ${grad(p.grad.dark, hex(d.primary))}; }\n`;
    out += `${light} { --a2-grad: ${grad(p.grad.light, hex(l.primary))}; }\n`;
    out += `${light} .sw-root [data-artk2-dock] { background: ${hex(l.container)}; }\n`;
    out += `${root} .sw-root .sw-chat .command-composer { ${run(p.grad.dark, d)} }\n`;
    out += `${light} .sw-root .sw-chat .command-composer { ${run(p.grad.light, l)} }\n`;
  }
  return out;
}
