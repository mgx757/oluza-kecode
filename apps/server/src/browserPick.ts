import { MAX_VISUAL_TEXT, VISUAL_PROPS, type BrowserElement, type VisualState } from "@seework/shared";
import { PICK_KEY } from "./browserVisual.js";
import { redactSecrets } from "./log.js";

/**
 * «حدد عنصر» في المتصفح المدمج: نسأل الصفحة وش العنصر تحت الماوس، ونرجّع وصفه للواجهة.
 * الوصف من الصفحة نفسها، فهو بيانات غير موثوقة: نقصّه ونتأكد من أنواعه هنا، والواجهة ترسله للوكيل كبيانات.
 * قيم الخانات ما تنقرأ أبداً (ممكن تكون كلمة مرور).
 */

const MAX_CODE = 20_000;

/** يشتغل داخل الصفحة. نص مو دالة: أدوات البناء تضيف للدوال أسماء ما تعرفها الصفحة. x وy بإحداثيات الصورة اللي يشوفها المستخدم */
const INSPECT = String.raw`(x, y, full) => {
  const v = window.visualViewport ?? { scale: 1, offsetLeft: 0, offsetTop: 0 };
  const px = x / v.scale + v.offsetLeft, py = y / v.scale + v.offsetTop;
  let el = document.elementFromPoint(px, py);
  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(px, py);
    if (!inner || inner === el) break;
    el = inner;
  }
  if (!el) return null;
  // للمحرر البصري: معاينة العنصر السابق ترجع، والمختار ينحفظ بشكله الأصلي
  let visual;
  if (full) {
    const old = window.${PICK_KEY};
    // بدون معاينة ما نلمسه: الصفحة ممكن تكون حدّثته بعد تحديده
    if (old && old.touched && old.el.isConnected) {
      if (old.css === null) old.el.removeAttribute("style"); else old.el.setAttribute("style", old.css);
      if (old.node && old.node.data !== old.data) old.node.data = old.data;
    }
    const kids = [...el.childNodes].filter((c) => c.nodeType !== 8);
    const node = kids.length === 1 && kids[0].nodeType === 3 && kids[0].data.trim() && !/^(script|style|textarea|option)$/.test(el.localName) ? kids[0] : null;
    Object.defineProperty(window, "${PICK_KEY}", { value: { el, css: el.getAttribute("style"), inline: el.getAttribute("style"), node, data: node?.data }, configurable: true, enumerable: false });
    const now = getComputedStyle(el);
    visual = { styles: Object.fromEntries(${JSON.stringify(VISUAL_PROPS)}.map((k) => [k, now.getPropertyValue(k)])), text: node ? node.data.trim() : undefined };
  }
  const only = (root, s) => { try { return root.querySelectorAll(s).length === 1; } catch { return false; } };
  const parts = [];
  const root = el.getRootNode();
  for (let e = el; e && parts.length < 8; e = e.parentElement) {
    const tag = e.localName, test = e.getAttribute("data-testid");
    const own = e.id ? "#" + CSS.escape(e.id) : test ? tag + '[data-testid="' + CSS.escape(test) + '"]' : "";
    if (own && only(root, own)) { parts.unshift(own); break; }
    const same = e.parentElement ? [...e.parentElement.children].filter((c) => c.localName === tag) : [];
    parts.unshift(same.length > 1 ? tag + ":nth-of-type(" + (same.indexOf(e) + 1) + ")" : tag);
  }
  // اسم المكوّن وملفه من أدوات التطوير: React وVue وSvelte
  const names = [];
  let source = "";
  try {
    for (let e = el; e && !names.length && !source; e = e.parentElement) {
      const key = Object.keys(e).find((k) => k.startsWith("__reactFiber$"));
      for (let f = key ? e[key] : null; f && names.length < 3; f = f.return) {
        if (!source && f._debugSource) source = f._debugSource.fileName + ":" + f._debugSource.lineNumber;
        const t = f.type;
        const name = typeof t === "function" ? t.displayName || t.name : t && typeof t === "object" ? t.displayName || t.render?.name || t.type?.name : "";
        if (name) names.push(name);
      }
      for (let c = e.__vueParentComponent; c && names.length < 3; c = c.parent) {
        if (!source && c.type?.__file) source = c.type.__file;
        const name = c.type?.name || c.type?.__name;
        if (name) names.push(name);
      }
      const loc = e.__svelte_meta?.loc;
      if (loc) source = loc.file + ":" + loc.line;
    }
  } catch {}
  // كود العنصر واللي داخله، مرتب ومقصوص. بدون قيم الخانات ولا محتوى السكربتات
  let code = "", left = 400;
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const open = (e) => "<" + e.localName + [...e.attributes].filter((a) => a.name !== "value").slice(0, 30).map((a) => " " + a.name + (a.value ? '="' + a.value.slice(0, 300).replace(/"/g, "&quot;") + '"' : "")).join("") + ">";
  const print = (e, pad) => {
    if (--left < 0 || code.length > ${MAX_CODE}) return;
    const n = e.localName, end = "</" + n + ">";
    if (/^(area|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/.test(n)) return void (code += pad + open(e) + "\n");
    if (/^(script|style|textarea|noscript|template)$/.test(n)) return void (code += pad + open(e) + (e.textContent.trim() ? "…" : "") + end + "\n");
    const kids = [...e.childNodes].filter((c) => c.nodeType === 1 || (c.nodeType === 3 && c.data.trim()));
    if (!kids.length) return void (code += pad + open(e) + end + "\n");
    const words = (c) => esc(c.data.replace(/\s+/g, " ").trim().slice(0, 1000));
    if (kids.length === 1 && kids[0].nodeType === 3) return void (code += pad + open(e) + words(kids[0]) + end + "\n");
    code += pad + open(e) + "\n";
    for (const c of kids) {
      if (c.nodeType === 1) print(c, pad + "  ");
      else code += pad + "  " + words(c) + "\n";
      if (left < 0) break;
    }
    code += pad + end + "\n";
  };
  if (full) {
    print(el, "");
    if (left < 0) code += "…\n";
  }
  const r = el.getBoundingClientRect(), s = getComputedStyle(el);
  const field = /^(input|textarea|select)$/.test(el.localName);
  return {
    tag: el.localName,
    html: "<" + el.localName + [...el.attributes].filter((a) => a.name !== "value").slice(0, 30).map((a) => " " + a.name + '="' + a.value.slice(0, 200) + '"').join("") + ">",
    text: field ? "" : (el.innerText ?? el.textContent ?? "").slice(0, 2000).replace(/\s+/g, " ").trim(),
    code,
    selector: parts.join(" > "),
    components: names,
    source,
    visual,
    styles: { color: s.color, background: s.backgroundColor, font: s.fontSize + " / " + s.fontWeight, padding: s.padding, margin: s.margin, display: s.display },
    box: { x: (r.left - v.offsetLeft) * v.scale, y: (r.top - v.offsetTop) * v.scale, width: r.width * v.scale, height: r.height * v.scale },
  };
}`;

export const inspectScript = (x: number, y: number, full = false) => `(${INSPECT})(${Number(x)}, ${Number(y)}, ${full})`;

// eslint-disable-next-line no-control-regex
const text = (v: unknown, max: number) => (typeof v === "string" ? redactSecrets(v.slice(0, 20_000).replace(/[\0-\x1f\x7f]+/g, " ").trim()).slice(0, max) : "");
/** نفسها، والأسطر تبقى */
// eslint-disable-next-line no-control-regex
const lines = (v: unknown, max: number) => (typeof v === "string" ? redactSecrets(v.slice(0, max * 2).replace(/[\0-\x08\x0b-\x1f\x7f]+/g, " ").trimEnd()).slice(0, max) : "");
const px = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(Math.max(-100_000, Math.min(100_000, v))) : 0);

/** رد الصفحة بعد التحقق والقص؛ null = ما فيه عنصر أو الرد مو مفهوم */
export function cleanElement(raw: unknown): BrowserElement | null {
  const r = raw as Record<string, unknown> | null | undefined;
  if (!r || typeof r !== "object" || typeof r.tag !== "string" || !r.box || typeof r.box !== "object") return null;
  const box = r.box as Record<string, unknown>;
  const visual = r.visual && typeof r.visual === "object" ? (r.visual as { text?: unknown; styles?: Record<string, unknown> }) : null;
  const words = visual && typeof visual.text === "string" && visual.text.length <= MAX_VISUAL_TEXT && redactSecrets(visual.text) === visual.text ? visual.text : undefined;
  const styles = r.styles && typeof r.styles === "object" ? Object.entries(r.styles).slice(0, 10) : [];
  return {
    tag: text(r.tag, 60),
    html: text(r.html, 400),
    ...(r.code ? { code: lines(r.code, MAX_CODE) } : {}),
    text: text(r.text, 200),
    selector: text(r.selector, 400),
    components: Array.isArray(r.components) ? r.components.map((c) => text(c, 80)).filter(Boolean).slice(0, 3) : [],
    source: text(r.source, 300),
    styles: styles.map(([k, v]) => `${text(k, 30)}: ${text(v, 80)}`).join("; "),
    ...(visual ? { visual: { styles: Object.fromEntries(VISUAL_PROPS.map((k) => [k, text(visual.styles?.[k], 80)])) as VisualState["styles"], ...(words ? { text: words } : {}) } } : {}),
    box: { x: px(box.x), y: px(box.y), width: px(box.width), height: px(box.height) },
  };
}
