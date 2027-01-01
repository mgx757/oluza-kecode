/** المحرر البصري: يعدّل نص العنصر المحدد ولونه ومسافاته في الصفحة، ثم في كود المشروع */

export const VISUAL_PROPS = ["color", "background-color", "font-size", "font-weight", "padding", "margin", "border-radius"] as const;
export type VisualProp = (typeof VISUAL_PROPS)[number];
export const isVisualProp = (x: unknown): x is VisualProp => (VISUAL_PROPS as readonly unknown[]).includes(x);

export const MAX_VISUAL_TEXT = 200;

/** القيم الحالية للعنصر كما يحسبها المتصفح. text = موجود لو العنصر فيه نص بس، بدون عناصر داخله */
export interface VisualState {
  text?: string;
  styles: Record<VisualProp, string>;
}

/** اللي غيّره المستخدم بس */
export interface VisualEdit {
  text?: string;
  styles: Partial<Record<VisualProp, string>>;
}

/** وين ينحفظ كل تغيير. بدون file = ما نحفظه بأنفسنا، والوكيل يكتبه */
export interface VisualTarget {
  what: VisualProp | "text";
  file?: string;
  line?: number;
  /** قاعدة CSS اللي فيها القيمة، وكم عنصر في الصفحة الحين تنطبق عليه: التغيير يشملها كلها */
  selector?: string;
  count?: number;
  /**
   * missing = ما هو مكتوب في ملف نعرفه؛ many = مكتوب في أكثر من مكان وما نخمّن؛
   * complex = متغير أو حساب أو كود لازم يتعدّل بفهم
   */
  why?: "missing" | "many" | "complex";
}

const COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$|^transparent$/i;
const LENGTH = /^-?(?:\d{1,4}(?:\.\d{1,3})?)(?:px|rem|em|%)$|^0$/;

/** القيمة نظيفة، أو null. تنكتب في ملفات المشروع وفي الصفحة، فما نقبل إلا أشكالاً معروفة */
export function visualValue(prop: VisualProp, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().replace(/\s+/g, " ");
  if (prop === "color" || prop === "background-color") return COLOR.test(v) ? v.toLowerCase() : null;
  if (prop === "font-weight") return /^[1-9]00$/.test(v) ? v : null;
  const parts = v.split(" ");
  const max = prop === "padding" || prop === "margin" ? 4 : 1;
  if (!v || parts.length > max || !parts.every((p) => LENGTH.test(p)) || (prop !== "margin" && parts.some((p) => p.startsWith("-")))) return null;
  return parts.join(" ");
}

/** نص يصلح مكان النص القديم في HTML وJSX وداخل علامات اقتباس، بدون ما يصير كوداً */
export const plainText = (s: string): boolean => !/[<>{}&"'`\\$\n\r]/.test(s) && s.trim() === s && s.length > 0 && s.length <= MAX_VISUAL_TEXT;

/** تعديل من الواجهة بعد التحقق؛ null = فيه قيمة غير مقبولة */
export function cleanVisualEdit(raw: unknown): VisualEdit | null {
  const r = raw as { text?: unknown; styles?: unknown } | null;
  if (!r || typeof r !== "object" || !r.styles || typeof r.styles !== "object") return null;
  const styles: VisualEdit["styles"] = {};
  for (const [k, v] of Object.entries(r.styles)) {
    const value = isVisualProp(k) ? visualValue(k, v) : null;
    if (value === null) return null;
    styles[k as VisualProp] = value;
  }
  if (r.text !== undefined && (typeof r.text !== "string" || r.text.length > MAX_VISUAL_TEXT)) return null;
  return { styles, ...(r.text !== undefined ? { text: r.text as string } : {}) };
}

/** «1px 2px 1px 2px» ← «1px 2px» */
export function shortSides(sides: readonly [string, string, string, string]): string {
  const [t, r, b, l] = sides;
  if (l !== r) return `${t} ${r} ${b} ${l}`;
  if (b !== t) return `${t} ${r} ${b}`;
  return r !== t ? `${t} ${r}` : t;
}

export function fourSides(v: string): [string, string, string, string] {
  const p = v.trim().split(/\s+/);
  const t = p[0] || "0px";
  const r = p[1] ?? t;
  return [t, r, p[2] ?? t, p[3] ?? r];
}

/** ‎"rgb(255, 0, 10)"‎ ← ‎"#ff000a"‎؛ null = شفاف أو صيغة ما نعرفها */
export function toHex(color: string): string | null {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase();
  const m = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+([\d.]+))?\s*\)$/.exec(color.trim());
  if (!m || (m[4] !== undefined && Number(m[4]) === 0)) return null;
  return `#${[m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}`;
}

/** بصمة الأماكن اللي شافها المستخدم: تغيّرت بين العرض والحفظ = ما نحفظ */
export const targetsKey = (targets: readonly VisualTarget[]): string => targets.map((t) => [t.what, t.file ?? "", t.line ?? "", t.selector ?? ""].join("|")).join("\n");
