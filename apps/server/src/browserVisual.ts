import { plainText, targetsKey, visualValue, VISUAL_PROPS, type BrowserElement, type VisualEdit, type VisualProp, type VisualTarget } from "@seework/shared";
import { findSource, loadSource, projectStyles, saveSource } from "./browserSource.js";

/**
 * المحرر البصري: معاينة التعديل على العنصر في الصفحة، ومكان كل تغيير في كود المشروع، وحفظه.
 * نحفظ بأنفسنا اللي مكانه مؤكد بس: قاعدة CSS وحدة فيها القيمة مكتوبة صريحة، أو نص يطلع مرة وحدة. الباقي للوكيل.
 * اللي يجي من الصفحة (المحددات وأسماء الملفات) دليل للبحث: ما ينكتب إلا قيم تحققنا من شكلها، وفي ملف داخل المشروع.
 */

/** العنصر المحدد وشكله الأصلي، محفوظين في الصفحة بين الأوامر (browserPick.ts يحطهم) */
export const PICK_KEY = "__seeworkPick";

const RESTORE = String.raw`(p) => {
  if (p.css === null) p.el.removeAttribute("style"); else p.el.setAttribute("style", p.css);
  if (p.node && p.node.data !== p.data) p.node.data = p.data;
}`;

/** يرجّع العنصر لشكله ثم يطبّق التعديل كامل؛ null = يرجّعه بس. false = العنصر راح من الصفحة */
const APPLY = String.raw`(edit) => {
  const p = window.${PICK_KEY};
  if (!p || !p.el.isConnected) return false;
  (${RESTORE})(p);
  if (!edit) return true;
  for (const [k, v] of Object.entries(edit.styles)) p.el.style.setProperty(k, v, "important");
  if (edit.text !== undefined && p.node) p.node.data = p.data.replace(/\S[\s\S]*\S|\S/, () => edit.text);
  return true;
}`;
export const applyScript = (edit: VisualEdit | null) => `(${APPLY})(${JSON.stringify(edit)})`;

/** بعد الحفظ شكل العنصر الجديد هو الأصلي، والتراجع يرجّع اللي قبله */
export const settleScript = (undo: boolean) => `((undo) => {
  const p = window.${PICK_KEY};
  if (!p || !p.el.isConnected) return;
  if (!undo) p.before = { css: p.css, data: p.data }, p.css = p.el.getAttribute("style"), p.data = p.node?.data;
  else if (p.before) p.css = p.before.css, p.data = p.before.data, p.before = undefined, (${RESTORE})(p);
})(${undo})`;

/** القاعدة اللي تحكم كل خاصية: نقرأ ملفات الأنماط المفتوحة للصفحة ونرتبها مثل المتصفح. inline = مكتوبة على العنصر نفسه */
const RULES = String.raw`(props) => {
  const p = window.${PICK_KEY};
  if (!p || !p.el.isConnected) return null;
  const own = document.createElement("i");
  own.setAttribute("style", p.css ?? "");
  const weight = (s) => {
    const t = s.replace(/:where\([^)]*\)/g, "").replace(/::[\w-]+/g, " x ").replace(/\[[^\]]*\]/g, ".a").replace(/:(?:not|is|has)\(/g, " ").replace(/:[\w-]+(?:\([^)]*\))?/g, ".a");
    return (t.match(/#[\w-]+/g) ?? []).length * 1e6 + (t.match(/\.[\w-]+/g) ?? []).length * 1e3 + (t.replace(/[#.][\w-]+/g, " ").match(/[a-z][\w-]*/gi) ?? []).length;
  };
  const split = (s) => { const out = []; let d = 0, c = ""; for (const ch of s) { if (ch === "(" || ch === "[") d++; if (ch === ")" || ch === "]") d--; if (ch === "," && !d) { out.push(c); c = ""; } else c += ch; } return [...out, c]; };
  const found = {};
  let order = 0;
  const walk = (rules, layered, nested) => {
    for (const r of rules) {
      order++;
      if (r.selectorText !== undefined && r.style) {
        let hit = null;
        if (!nested) for (const s of split(r.selectorText)) { try { if (!/::/.test(s) && p.el.matches(s)) hit = Math.max(hit ?? 0, weight(s)); } catch {} }
        if (hit !== null) for (const k of props) {
          const v = r.style.getPropertyValue(k);
          if (!v) continue;
          const rank = [r.style.getPropertyPriority(k) ? 1 : 0, layered ? 0 : 1, hit, order];
          const old = found[k];
          const i = old ? rank.findIndex((n, j) => n !== old.rank[j]) : 0;
          if (!old || (i >= 0 && rank[i] > old.rank[i])) found[k] = { rank, selector: r.selectorText };
        }
        if (r.cssRules?.length) walk(r.cssRules, layered, true);
      } else if (r.cssRules) {
        if (r.media && !matchMedia(r.media.mediaText).matches) continue;
        walk(r.cssRules, layered || r.constructor.name === "CSSLayerBlockRule", nested);
      } else if (r.styleSheet) { try { walk(r.styleSheet.cssRules, layered, nested); } catch {} }
    }
  };
  for (const s of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) { if (s.disabled) continue; try { walk(s.cssRules, false, false); } catch {} }
  return props.map((k) => {
    if (own.style.getPropertyValue(k)) return { prop: k, inline: true };
    const f = found[k];
    if (!f) return { prop: k };
    let count = 1;
    try { count = document.querySelectorAll(f.selector).length; } catch {}
    return { prop: k, selector: f.selector.slice(0, 500), count };
  });
}`;
export const rulesScript = (props: readonly VisualProp[]) => `(${RULES})(${JSON.stringify(props)})`;

export interface PageRule {
  prop: VisualProp;
  inline?: boolean;
  selector?: string;
  count?: number;
}

export function cleanRules(raw: unknown): PageRule[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x: Record<string, unknown> | null) => {
    const prop = VISUAL_PROPS.find((p) => p === x?.prop);
    if (!prop) return [];
    return [{ prop, ...(x!.inline === true ? { inline: true } : {}), ...(typeof x!.selector === "string" && x!.selector.length <= 500 ? { selector: x!.selector } : {}), ...(Number.isInteger(x!.count) && (x!.count as number) >= 0 ? { count: x!.count as number } : {}) }];
  });
}

// ------------------------------------------------------------------ CSS

/** المحدد بشكل واحد: المتصفح يكتبه بطريقته والملف بطريقة كاتبه */
export const sameSelector = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\s+/g, " ").replace(/\s*([,>+~])\s*/g, "$1").replace(/'/g, '"').replace(/(^|[^:]):(before|after|first-line|first-letter)\b/g, "$1::$2").trim().toLowerCase();

interface Rule {
  selector: string;
  /** بداية ونهاية محتوى القاعدة */
  from: number;
  to: number;
  nested: boolean;
}

/** قواعد الملف بأماكنها. مو محلل CSS كامل: يتخطى التعليقات والنصوص، ويعرف التداخل */
export function cssRules(css: string, from = 0, to = css.length): Rule[] {
  const out: Rule[] = [];
  const stack: { selector: string; from: number; at: boolean; inRule: boolean }[] = [];
  let start = from;
  for (let i = from; i < to; i++) {
    const ch = css[i]!;
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? to : end + 1;
    } else if (ch === '"' || ch === "'") {
      for (i++; i < to && css[i] !== ch && css[i] !== "\n"; i++) if (css[i] === "\\") i++;
    } else if (ch === ";") start = i + 1;
    else if (ch === "{") {
      const head = css.slice(start, i).replace(/\/\*[\s\S]*?\*\//g, " ").trim();
      const up = stack.at(-1);
      stack.push({ selector: head, from: i + 1, at: head.startsWith("@"), inRule: !!up && (up.inRule || !up.at) });
      start = i + 1;
    } else if (ch === "}") {
      const top = stack.pop();
      if (top && !top.at) out.push({ selector: top.selector, from: top.from, to: i, nested: top.inRule });
      start = i + 1;
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** أسماء ثانية تحط نفس القيمة: وجودها في القاعدة يعني إن تغيير الخاصية لحالها ما يكفي */
const RELATED: Record<VisualProp, RegExp> = {
  color: /^$/,
  "background-color": /^background-image$/,
  "font-size": /^font$/,
  "font-weight": /^font$/,
  padding: /^padding-/,
  margin: /^margin-/,
  "border-radius": /^border-.+-radius$/,
};
const SIMPLE_COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([\d\s.,%/deg]+\))$/i;

interface Spot {
  from: number;
  to: number;
}

/** مكان قيمة الخاصية داخل القاعدة؛ "complex" = موجودة بشكل ما نعدّله، null = مو موجودة */
function declaration(css: string, rule: Rule, prop: VisualProp): Spot | "complex" | null {
  let found: Spot | "complex" | null = null;
  let i = rule.from;
  while (i < rule.to) {
    // تعليق أو مسافة قبل الاسم
    const skip = /^(?:\s|;|\/\*[\s\S]*?\*\/)+/.exec(css.slice(i, rule.to));
    if (skip) {
      i += skip[0].length;
      continue;
    }
    const m = /^([-\w]+)(\s*:\s*)([^;{}]*)/.exec(css.slice(i, rule.to));
    if (!m) {
      // قاعدة متداخلة أو شي ما نعرفه: ما نكمل بالتخمين
      const block = css.indexOf("}", i);
      if (block < 0 || block >= rule.to) break;
      i = block + 1;
      continue;
    }
    const name = m[1]!.toLowerCase();
    const raw = m[3]!;
    if (name === prop || (prop === "background-color" && name === "background")) {
      const value = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/!important\s*$/i, "").trim();
      const at = i + m[1]!.length + m[2]!.length;
      const plain = prop === "color" || prop === "background-color" ? SIMPLE_COLOR.test(value) : /^[\d.]+(?:px|rem|em|%)?(?:\s+-?[\d.]+(?:px|rem|em|%)?){0,3}$|^-[\d.]+/.test(value) || (prop === "font-weight" && /^(?:normal|bold)$/i.test(value));
      // مكررة في نفس القاعدة: الأخيرة هي اللي تشتغل
      found = plain && raw.startsWith(value) ? { from: at, to: at + value.length } : "complex";
    } else if (RELATED[prop].test(name)) return "complex";
    i += m[0].length;
  }
  return found;
}

const lineAt = (text: string, at: number) => text.slice(0, at).split("\n").length;

/** أجزاء CSS في الملف: كله، أو وسوم style في HTML */
function sheets(file: string, text: string): Spot[] {
  if (/\.css$/i.test(file)) return [{ from: 0, to: text.length }];
  return [...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => ({ from: m.index + m[0].indexOf(">") + 1, to: m.index + m[0].length - "</style>".length }));
}

interface Change extends Spot {
  file: string;
  value: string;
}
type Found = { target: VisualTarget; change?: Change };

function styleTarget(files: readonly { file: string; text: string }[], rule: PageRule, value: string): Found {
  const base = { what: rule.prop } as const;
  if (rule.inline) return { target: { ...base, why: "complex" } };
  if (!rule.selector) return { target: { ...base, why: "missing" } };
  const wanted = sameSelector(rule.selector);
  const hits: { file: string; line: number; spot: Spot | "complex" }[] = [];
  for (const { file, text } of files) {
    for (const part of sheets(file, text)) for (const r of cssRules(text, part.from, part.to)) {
      if (r.nested || sameSelector(r.selector) !== wanted) continue;
      const spot = declaration(text, r, rule.prop);
      if (spot) hits.push({ file, line: lineAt(text, spot === "complex" ? r.from : spot.from), spot });
    }
  }
  const about = { ...base, selector: rule.selector, ...(rule.count !== undefined ? { count: rule.count } : {}) };
  if (!hits.length) return { target: { ...about, why: "missing" } };
  if (hits.length > 1) return { target: { ...about, why: "many" } };
  const { file, line, spot } = hits[0]!;
  if (spot === "complex") return { target: { ...about, why: "complex" } };
  return { target: { ...about, file, line }, change: { file, ...spot, value } };
}

// ------------------------------------------------------------------ النص

const WORD = /[\p{L}\p{N}_]/u;
/** أسطر حول مكان العنصر ينحسب فيها النص له */
const NEAR = 8;

/** النص مكتوب مرة وحدة في الملف، أو مرة وحدة قرب سطر العنصر */
export function textSpot(text: string, old: string, line: number): Spot | "many" | null {
  const all: Spot[] = [];
  for (let i = text.indexOf(old); i >= 0; i = text.indexOf(old, i + old.length)) {
    if (WORD.test(text[i - 1] ?? "") || WORD.test(text[i + old.length] ?? "")) continue;
    all.push({ from: i, to: i + old.length });
  }
  if (all.length === 1) return all[0]!;
  const near = all.filter((s) => Math.abs(lineAt(text, s.from) - line) <= NEAR);
  return near.length === 1 ? near[0]! : all.length ? "many" : null;
}

async function textTarget(root: string, el: BrowserElement, value: string, original?: string): Promise<Found> {
  const base = { what: "text" } as const;
  const old = el.visual?.text;
  if (!old) return { target: { ...base, why: "missing" } };
  if (!plainText(old) || !plainText(value)) return { target: { ...base, why: "complex" } };
  let many = false;
  for (const m of await findSource(root, el, original)) {
    const { text } = await loadSource(root, m.file);
    const spot = textSpot(text, old, m.line);
    if (spot === "many") many = true;
    else if (spot) return { target: { ...base, file: m.file, line: lineAt(text, spot.from) }, change: { file: m.file, ...spot, value } };
  }
  return { target: { ...base, why: many ? "many" : "missing" } };
}

// ------------------------------------------------------------------ الأماكن والحفظ

async function locate(root: string, el: BrowserElement, edit: VisualEdit, rules: readonly PageRule[], original?: string): Promise<Found[]> {
  const out: Found[] = [];
  if (edit.text !== undefined) out.push(await textTarget(root, el, edit.text, original));
  const props = VISUAL_PROPS.filter((p) => edit.styles[p] !== undefined);
  const files = props.length ? await projectStyles(root) : [];
  for (const p of props) out.push(styleTarget(files, rules.find((r) => r.prop === p) ?? { prop: p }, visualValue(p, edit.styles[p])!));
  return out;
}

export async function visualTargets(root: string, el: BrowserElement, edit: VisualEdit, rules: readonly PageRule[], original?: string): Promise<VisualTarget[]> {
  return (await locate(root, el, edit, rules, original)).map((f) => f.target);
}

/** [اللي له مكان مؤكد، الباقي] */
export function splitVisual(edit: VisualEdit, targets: readonly VisualTarget[]): [VisualEdit, VisualEdit] {
  const direct = new Set(targets.filter((t) => t.file).map((t) => t.what));
  const part = (yes: boolean): VisualEdit => ({
    styles: Object.fromEntries(Object.entries(edit.styles).filter(([k]) => direct.has(k as VisualProp) === yes)),
    ...(edit.text !== undefined && direct.has("text") === yes ? { text: edit.text } : {}),
  });
  return [part(true), part(false)];
}

/** ملف حفظناه ونصه قبلها، للتراجع */
export interface VisualUndo {
  file: string;
  before: string;
  hash: string;
}

/** يحفظ اللي مكانه مؤكد. seen = الأماكن اللي وافق عليها المستخدم؛ تغيّرت = ما ينكتب شي */
export async function saveVisual(root: string, el: BrowserElement, edit: VisualEdit, rules: readonly PageRule[], seen: string, original?: string): Promise<{ targets: VisualTarget[]; undo: VisualUndo[] }> {
  const found = await locate(root, el, edit, rules, original);
  const targets = found.map((f) => f.target);
  if (targetsKey(targets) !== seen) throw new Error("تغيّر الكود بعد أن عرضنا مكان الحفظ. راجع المكان ثم احفظ من جديد.");
  const byFile = new Map<string, Change[]>();
  for (const { change } of found) if (change) byFile.set(change.file, [...(byFile.get(change.file) ?? []), change]);
  if (!byFile.size) throw new Error("لا يوجد تعديل يمكن حفظه مباشرة. اطلبه من الوكيل.");
  const undo: VisualUndo[] = [];
  try {
    for (const [file, changes] of byFile) {
      const { text, hash } = await loadSource(root, file);
      let next = text;
      // من الآخر للأول: الأماكن اللي قبلها ما تتحرك
      for (const c of [...changes].sort((a, b) => b.from - a.from)) next = next.slice(0, c.from) + c.value + next.slice(c.to);
      undo.push({ file, before: text, hash: await saveSource(root, file, hash, next) });
    }
  } catch (err) {
    // ملف ثاني ما انحفظ: نرجّع الأول، فما يبقى نص تعديل
    await undoVisual(root, undo).catch(() => {});
    throw err;
  }
  return { targets, undo };
}

/** يرجّع الملفات لنصها قبل الحفظ. ملف تغيّر بعدنا ما نكتب فوقه (saveSource يرمي) */
export async function undoVisual(root: string, undo: readonly VisualUndo[]): Promise<void> {
  for (const u of undo) await saveSource(root, u.file, u.hash, u.before);
}
