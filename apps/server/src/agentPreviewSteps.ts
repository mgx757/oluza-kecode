import type { Cdp } from "./agentPreview.js";

/**
 * خطوات preview_screenshot: يضغط ويكتب ويختار في الصفحة قبل اللقطة، مثل المستخدم.
 * الضغط والكتابة بأحداث متصفح حقيقية (مو el.click())، فالزر المغطى أو المعطّل يفشل مثل ما يفشل عند المستخدم.
 * العنصر ينعرف بنصه الظاهر أو اسمه (label وaria-label وplaceholder)، أو بمحدد CSS يبدأ بـ css=.
 * والماوس يقدر يروح لنقطة بدل عنصر (رسم canvas أو خريطة): بكسلات من زاوية اللقطة العليا اليسار.
 */

export const STEP_ACTIONS = ["click", "type", "select", "press", "wait_for", "hover", "drag", "scroll"] as const;
export const SCROLL_DIRECTIONS = ["up", "down", "left", "right"] as const;
export const STEP_KEYS = ["Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Space"] as const;
export const MAX_STEPS = 20;
const MAX_TARGET = 300;
const MAX_TEXT = 2000;
/** كم ننتظر العنصر يظهر، والنص في wait_for */
const FIND_MS = 5_000;
const WAIT_MS = 10_000;
/** أكبر مقاس شاشة تقبله المعاينة */
const MAX_POINT = 3840;
export const MAX_SCROLL = 10_000;
/** حركات السحب بين البداية والنهاية: مكتبات السحب تتجاهل القفزة الوحدة */
const DRAG_MOVES = 12;

export interface Point {
  x: number;
  y: number;
}

export interface PreviewStep {
  action: (typeof STEP_ACTIONS)[number];
  target?: string;
  text?: string;
  acceptDialog?: boolean;
  /** بدل target */
  point?: Point;
  /** نهاية السحب: عنصر أو نقطة */
  to?: string | Point;
  direction?: (typeof SCROLL_DIRECTIONS)[number];
  amount?: number;
}

export interface StepsResult {
  done: number;
  /** الخطوة اللي وقفنا عندها وسببها */
  failed?: string;
  /** وش طلع تحت النقطة، والتمرير اللي ما حرّك شي: الوكيل ما يعرفها من اللقطة لحالها */
  notes: string[];
}

/** نقطة من حقلين؛ نص = سبب الرفض */
function parsePoint(x: unknown, y: unknown, names: string): Point | undefined | string {
  if (x === undefined && y === undefined) return undefined;
  const good = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= MAX_POINT;
  return good(x) && good(y) ? { x, y } : `${names} must both be numbers from 0 to ${MAX_POINT}`;
}

/** يتحقق من الخطوات قبل أي تشغيل؛ نص = سبب الرفض */
export function parseSteps(raw: unknown): PreviewStep[] | string {
  if (!Array.isArray(raw) || !raw.length) return "steps must be a non-empty list.";
  if (raw.length > MAX_STEPS) return `Up to ${MAX_STEPS} steps.`;
  const out: PreviewStep[] = [];
  for (const [i, r] of raw.entries()) {
    const x = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const at = `Step ${i + 1}: `;
    const action = STEP_ACTIONS.find((a) => a === x.action);
    if (!action) return `${at}action must be one of ${STEP_ACTIONS.join(", ")}.`;
    const target = typeof x.target === "string" ? x.target.trim() : "";
    const text = typeof x.text === "string" ? x.text : undefined;
    const to = typeof x.to === "string" ? x.to.trim() : "";
    if (target.length > MAX_TARGET || to.length > MAX_TARGET || (text?.length ?? 0) > MAX_TEXT) return `${at}target or text is too long.`;
    if (action === "click" || action === "hover" || action === "drag" || action === "scroll") {
      const step = parseMouse(action, x, target, to);
      if (typeof step === "string") return `${at}${step}.`;
      out.push({ ...step, ...(x.accept_dialog === true ? { acceptDialog: true } : {}) });
      continue;
    }
    if (action !== "press" && action !== "wait_for" && !target) return `${at}${action} needs a target.`;
    if (text === undefined) return `${at}${action} needs text.`;
    if (action === "wait_for" && !text.trim()) return `${at}wait_for needs text.`;
    if (action === "press" && !STEP_KEYS.some((k) => k === text)) return `${at}press supports ${STEP_KEYS.join(", ")}.`;
    out.push({ action, ...(target ? { target } : {}), text, ...(x.accept_dialog === true ? { acceptDialog: true } : {}) });
  }
  return out;
}

function parseMouse(action: "click" | "hover" | "drag" | "scroll", x: Record<string, unknown>, target: string, to: string): PreviewStep | string {
  const point = parsePoint(x.x, x.y, "x and y");
  if (typeof point === "string") return point;
  if (target && point) return "use either target or x and y, not both";
  const on = target ? { target } : point ? { point } : {};
  if (action === "scroll") {
    const direction = SCROLL_DIRECTIONS.find((d) => d === x.direction);
    if (x.direction !== undefined && !direction) return `direction must be one of ${SCROLL_DIRECTIONS.join(", ")}`;
    if (!direction) return target ? { action, target } : "scroll needs a direction, or a target to bring into view";
    const { amount } = x;
    if (amount !== undefined && !(typeof amount === "number" && amount >= 1 && amount <= MAX_SCROLL)) return `amount must be a number from 1 to ${MAX_SCROLL}`;
    return { action, ...on, direction, ...(amount !== undefined ? { amount } : {}) };
  }
  if (!target && !point) return `${action} needs a target, or x and y`;
  if (action !== "drag") return { action, ...on };
  const end = parsePoint(x.to_x, x.to_y, "to_x and to_y");
  if (typeof end === "string") return end;
  if (to && end) return "use either to or to_x and to_y, not both";
  if (!to && !end) return "drag needs to, or to_x and to_y";
  return { action, ...on, to: to || end! };
}

/** سطر لكل خطوة: في بطاقة الموافقة وفي رسالة الفشل */
export function stepText(s: PreviewStep): string {
  const place = (p: string | Point | undefined) => (p === undefined ? "" : typeof p === "string" ? ` "${p}"` : ` the point (${p.x}, ${p.y})`);
  const on = place(s.target ?? s.point);
  const dialog = s.acceptDialog ? " (accept the dialog it opens)" : "";
  if (s.action === "type") return `type "${s.text}" into${on}${dialog}`;
  if (s.action === "select") return `select "${s.text}" in${on}${dialog}`;
  if (s.action === "press") return `press ${s.text}${s.target ? ` in${on}` : ""}${dialog}`;
  if (s.action === "wait_for") return `wait for "${s.text}"`;
  if (s.action === "hover") return `hover over${on}`;
  if (s.action === "drag") return `drag${on} to${place(s.to)}${dialog}`;
  if (s.action === "scroll") return s.direction ? `scroll ${s.direction}${s.amount ? ` ${s.amount}px` : ""}${on ? ` over${on}` : ""}` : `scroll to${on}`;
  return `click${on}${dialog}`;
}

interface PageAsk {
  action: string;
  target?: string;
  text?: string;
  point?: Point;
  /** center: نجيب العنصر لنص الشاشة. nearest: لو مو ظاهر بس. stay: ما نحرّك الصفحة، واللي برّا الشاشة يفشل */
  view: "center" | "nearest" | "stay";
}

/**
 * يشتغل داخل الصفحة: يلقى العنصر ويجهّزه. نص الدالة ينرسل للمتصفح، فما تستخدم شي من برّاها.
 * المطابقة: الاسم كامل أول، وبعده جزء منه؛ وأكثر من عنصر بنفس الدرجة = غموض، والوكيل يحدد.
 */
function pageStep(step: PageAsk) {
  const norm = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const names = (el: Element): string[] => {
    const h = el as HTMLInputElement;
    const by = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id ? document.getElementById(id)?.textContent : "")).join(" ");
    const labels = h.labels ? [...h.labels].map((l) => l.textContent) : [];
    const button = el.tagName === "INPUT" && /^(button|submit|reset)$/.test(h.type) ? h.value : "";
    const own = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ? "" : (el as HTMLElement).innerText;
    const img = el.querySelector("img[alt]")?.getAttribute("alt");
    return [el.getAttribute("aria-label"), by, ...labels, button, own, el.getAttribute("placeholder"), el.getAttribute("title"), img, el.getAttribute("name")].map(norm).filter(Boolean);
  };
  const FIELDS = "input:not([type=hidden]),textarea,select,[contenteditable=''],[contenteditable=true],[role=textbox],[role=combobox],[role=searchbox]";
  const CONTROLS = `a[href],button,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],[onclick],[tabindex],${FIELDS}`;
  const controls = () => [...new Set([...document.querySelectorAll(CONTROLS)].filter(visible).map((e) => names(e)[0] ?? "").filter(Boolean))].slice(0, 25).map((t) => t.slice(0, 60));
  const no = (error: string, retry = true) => ({ error, retry, controls: controls() });

  const mouse = /^(click|hover|drag|scroll)$/.test(step.action);
  let el: Element | null = null;
  if (step.target) {
    const pool = mouse ? `${CONTROLS},[draggable=true]` : FIELDS;
    let found: Element[];
    if (step.target.startsWith("css=")) {
      try {
        found = [...document.querySelectorAll(step.target.slice(4))].filter(visible);
      } catch {
        return no("the CSS selector is not valid", false);
      }
      if (found.length > 1) return no(`${found.length} elements match this selector; make it more specific`, false);
    } else {
      const want = norm(step.target);
      const all = [...document.querySelectorAll(pool)].filter(visible);
      found = all.filter((e) => names(e).includes(want));
      if (!found.length) found = all.filter((e) => names(e).some((n) => n.includes(want)));
      // نص عادي ينضغط (بطاقة بمستمع حدث): أصغر عنصر نصه مطابق
      if (!found.length && mouse) found = [...document.querySelectorAll("body *")].filter((e) => visible(e) && norm((e as HTMLElement).innerText) === want && !e.children.length);
      // label وحقله، وزر داخل رابط: هدف واحد. نترك الأدق (الحقل أو العنصر الداخلي)
      found = found.filter((e) => !found.some((o) => o !== e && (e.contains(o) || (e as HTMLLabelElement).control === o)));
      if (found.length > 1) return no(`${found.length} elements are named like this; use a longer name or a css= selector`, false);
    }
    el = found[0] ?? null;
    if (!el) return no("nothing visible on the page matches it");
    // المرور على زر معطّل يطلّع تلميحه، والتمرير فوقه عادي
    if (step.action !== "hover" && step.action !== "scroll" && ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true")) return no("it is disabled");
    if (step.view !== "stay") el.scrollIntoView({ block: step.view, inline: step.view, behavior: "instant" });
  }
  if (step.action === "select") {
    if (!(el instanceof HTMLSelectElement)) return no("it is not a <select>; click it and then click the option", false);
    const want = norm(step.text);
    const opt = [...el.options].find((o) => norm(o.label) === want || o.value === step.text) ?? [...el.options].find((o) => norm(o.label).includes(want));
    if (!opt) return no(`no such option; it has: ${[...el.options].map((o) => o.label).slice(0, 20).join(", ")}`);
    if (opt.disabled) return no("that option is disabled");
    el.value = opt.value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { done: true };
  }
  if (step.action === "type" && el) {
    const f = el as HTMLInputElement;
    if (f.tagName === "SELECT") return no("it is a <select>; use the select action", false);
    if (f.tagName === "INPUT" && /^(checkbox|radio|button|submit|reset|image|file)$/.test(f.type)) return no(`a ${f.type} input can't be typed into`, false);
    if (f.readOnly) return no("it is read-only");
    f.focus();
    // حقول التاريخ واللون وأمثالها ما تقبل كتابة حرف حرف: نحط القيمة مباشرة
    if (f.tagName === "INPUT" && /^(date|time|datetime-local|month|week|color|range)$/.test(f.type)) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(f, step.text ?? "");
      if (step.text && f.value !== step.text) return no(`the ${f.type} field did not accept this value`, false);
      f.dispatchEvent(new Event("input", { bubbles: true }));
      f.dispatchEvent(new Event("change", { bubbles: true }));
      return { done: true };
    }
    if (typeof f.select === "function") f.select();
    else getSelection()?.selectAllChildren(el);
    return { insert: true };
  }
  if (step.action === "press") {
    (el as HTMLElement | null)?.focus();
    return { key: true };
  }
  let x = step.point?.x ?? innerWidth / 2;
  let y = step.point?.y ?? innerHeight / 2;
  if (el) {
    const r = el.getBoundingClientRect();
    // رابط على سطرين: منتصف المستطيل ممكن يكون فاضي، فنضغط أول سطر
    const box = el.getClientRects()[0] ?? r;
    x = box.left + box.width / 2;
    y = box.top + box.height / 2;
    if (step.view === "center") {
      x = Math.min(innerWidth - 1, Math.max(0, x));
      y = Math.min(innerHeight - 1, Math.max(0, y));
    }
  }
  if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return no(el ? "it is outside the visible part of the page; scroll first so both ends of the drag are visible" : `the point is outside the screen, which is ${innerWidth}x${innerHeight}`, false);
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot?.elementFromPoint(x, y) && hit.shadowRoot.elementFromPoint(x, y) !== hit) hit = hit.shadowRoot.elementFromPoint(x, y);
  const tag = (e: Element | null) => `<${e?.tagName.toLowerCase() ?? "nothing"}${e?.id ? ` id="${e.id}"` : ""}>`;
  if (el) {
    const label = (hit?.closest("label") as HTMLLabelElement | null)?.control;
    if (!hit || !(el.contains(hit) || hit.contains(el) || label === el)) return no(`it is covered by ${tag(hit)}`);
  }
  // إطار من موقع ثاني (دفع أو دخول): الموافقة على عنوان الصفحة ما تشمله
  if (step.action === "click" || step.action === "drag") {
    let deep = hit;
    let [dx, dy] = [x, y];
    while (deep && /^I?FRAME$/.test(deep.tagName)) {
      const inner = (deep as HTMLIFrameElement).contentDocument;
      if (!inner) return no("it is inside a frame from another site, and the approval covers this page only", false);
      const f = deep.getBoundingClientRect();
      dx -= f.left + deep.clientLeft;
      dy -= f.top + deep.clientTop;
      deep = inner.elementFromPoint(dx, dy);
    }
  }
  const control = hit?.closest(CONTROLS) ?? hit;
  // مساحة فاضية: اسمها نص الصفحة كامل، فما نذكره
  const name = control && (control.matches(CONTROLS) || !control.children.length) ? names(control)[0]?.slice(0, 60) : "";
  const off = (control as HTMLButtonElement | null)?.disabled ? ", which is disabled" : "";
  return { x, y, width: innerWidth, height: innerHeight, on: `${tag(control)}${name ? ` "${name}"` : ""}${off}` };
}

/** يشتغل داخل الصفحة: مجموع التمرير لكل اللي تحت النقطة، نعرف منه هل تحرّك شي */
function pageScroll(x: number, y: number) {
  let sum = scrollX + scrollY;
  for (let e = document.elementFromPoint(x, y); e; e = e.parentElement ?? ((e.getRootNode() as ShadowRoot).host ?? null)) sum += e.scrollTop + e.scrollLeft;
  return sum;
}

/** يشتغل داخل الصفحة: العنصر تحت نقطة، أو اللي فيه المؤشر. أسماؤه ومحدده، وقيمته لو حقل (بدون كلمات المرور) */
function pagePick(at: Point | null) {
  let el = at ? document.elementFromPoint(at.x, at.y) : document.activeElement;
  while (el?.shadowRoot) {
    const inner = at ? el.shadowRoot.elementFromPoint(at.x, at.y) : el.shadowRoot.activeElement;
    if (!inner || inner === el) break;
    el = inner;
  }
  if (!el || el === document.body || el === document.documentElement) return null;
  const FIELDS = "input:not([type=hidden]),textarea,select,[contenteditable=''],[contenteditable=true],[role=textbox],[role=combobox],[role=searchbox]";
  const own = el.closest(`a[href],button,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],[onclick],${FIELDS}`) ?? el;
  const field = ((own as HTMLLabelElement).control as HTMLElement | null | undefined) ?? own;
  const clean = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim();
  const input = field as HTMLInputElement;
  const isField = field.matches(FIELDS);
  const labels = input.labels ? [...input.labels].map((l) => l.textContent) : [];
  const names = [field.getAttribute("aria-label"), ...labels, isField ? "" : (field as HTMLElement).innerText, field.getAttribute("placeholder"), field.getAttribute("title"), isField ? field.getAttribute("name") : ""].map(clean).filter((n) => n && n.length <= 80);
  const only = (s: string) => document.querySelectorAll(s).length === 1;
  const parts: string[] = [];
  for (let e: Element | null = field; e && parts.length < 8; e = e.parentElement) {
    const test = e.getAttribute("data-testid");
    const id = e.id ? `#${CSS.escape(e.id)}` : test ? `[data-testid="${CSS.escape(test)}"]` : "";
    if (id && only(id)) {
      parts.unshift(id);
      break;
    }
    const tag = e.localName;
    const same = e.parentElement ? [...e.parentElement.children].filter((c) => c.localName === tag) : [];
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(e) + 1})` : tag);
  }
  const css = parts.join(" > ");
  const r = field.getBoundingClientRect();
  const secret = input.type === "password" || (field.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).some((t) => /^(?:current-password|new-password|one-time-code|cc-)/.test(t));
  const choice = field.tagName === "INPUT" && /^(checkbox|radio|button|submit|reset|image|file)$/.test(input.type);
  return {
    names, css: only(css) ? css : "", box: { x: r.left, y: r.top, width: r.width, height: r.height }, area: field.tagName === "TEXTAREA" || (field as HTMLElement).isContentEditable,
    ...(isField && !choice && field.tagName !== "SELECT" ? (secret ? { secret: true } : { value: (field as HTMLElement).isContentEditable ? (field as HTMLElement).innerText : input.value }) : {}),
  };
}

export interface PickedTarget {
  /** اسم يلقاه runSteps لحاله بدون غموض، وإلا محدد */
  target: string;
  value?: string;
  secret?: boolean;
  /** Enter فيه سطر جديد، مو إرسال */
  area: boolean;
}

/** اسم العنصر كما ينكتب في خطوة: نجرّب أسماءه بنفس مطابقة التشغيل، والأول اللي يوصل له هو بس. null = ما فيه عنصر يتسمّى */
export async function pickTarget(evaluate: <T>(expression: string) => Promise<T>, at: Point | null): Promise<PickedTarget | null> {
  const run = <T>(fn: string, args: string) => evaluate<T>(`(() => { const __name = (f) => f; return (${fn})(${args}); })()`);
  const p = await run<{ names: string[]; css: string; box: { x: number; y: number; width: number; height: number }; value?: string; secret?: boolean; area: boolean } | null>(pagePick.toString(), JSON.stringify(at));
  if (!p) return null;
  const about = { area: p.area, ...(p.value !== undefined ? { value: p.value } : {}), ...(p.secret ? { secret: true } : {}) };
  // اسم فيه رقم (عدّاد، تاريخ) يتغيّر: المحدد أثبت
  const names = [...new Set(p.names)].filter((n) => !/\d/.test(n) || !p.css);
  for (const target of names.slice(0, 4)) {
    const r = await run<PageReply | null>(pageStep.toString(), JSON.stringify({ action: "hover", target, view: "stay" }));
    if (r?.x !== undefined && r.y !== undefined && r.x >= p.box.x && r.x <= p.box.x + p.box.width && r.y >= p.box.y && r.y <= p.box.y + p.box.height) return { target, ...about };
  }
  return p.css ? { target: `css=${p.css}`, ...about } : null;
}

type PageReply = { error?: string; retry?: boolean; controls?: string[]; done?: true; insert?: true; key?: true; x?: number; y?: number; width?: number; height?: number; on?: string };

const KEY_CODES: Record<string, number> = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, Space: 32 };

export interface StepsContext {
  cdp: Cdp;
  sessionId: string;
  evaluate: <T>(expression: string) => Promise<T>;
  /** الوقت الباقي للأداة كلها */
  left: () => number;
  aborted: () => boolean;
  /** العنوان اللي وافق عليه المستخدم: ما نضغط ولا نكتب في غيره */
  origin: string;
  /** قرار مربع الحوار (confirm وأمثاله) أثناء الخطوة الحالية */
  setAcceptDialog: (accept: boolean) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** ينفّذ الخطوات بالترتيب ويوقف عند أول فشل؛ اللقطة بعدها تبيّن وين وصلت الصفحة */
export async function runSteps(c: StepsContext, steps: readonly PreviewStep[]): Promise<StepsResult> {
  const send = (method: string, params: Record<string, unknown>) => c.cdp.send(method, params, c.sessionId);
  /** الصفحة ممكن تنتقل وسط السؤال، فالسياق يروح: نعيد بدل ما نفشل */
  const ask = async <T>(expression: string): Promise<T | null> => {
    try {
      return (await c.evaluate<T>(expression)) ?? null;
    } catch (err) {
      if (/context|navigat|Cannot find|Inspected target/i.test((err as Error).message)) return null;
      throw err;
    }
  };
  const settle = async () => {
    await sleep(200);
    const end = Date.now() + Math.min(10_000, Math.max(0, c.left() - 3000));
    while (Date.now() < end && !c.aborted() && (await ask<string>("document.readyState")) !== "complete") await sleep(100);
  };
  const notes: string[] = [];
  // __name: tsx وesbuild يضيفونها لأسماء الدوال الداخلية
  const run = <T>(fn: string, args: string) => ask<T>(`(() => { const __name = (f) => f; return (${fn})(${args}); })()`);
  for (const [i, step] of steps.entries()) {
    const failed = (why: string): StepsResult => ({ done: i, notes, failed: `Step ${i + 1} of ${steps.length} (${stepText(step)}) failed: ${why}.` });
    // الخطوة السابقة ممكن ودّت الصفحة لموقع أو خدمة محلية ثانية: الموافقة ما تشملها
    const url = (await ask<string>("location.href")) ?? "";
    if (!url.startsWith(`${c.origin}/`)) return failed(`the page left ${c.origin} and is now at ${url.slice(0, 200) || "an unknown address"}. If that address is local, call the tool again with it as url`);
    c.setAcceptDialog(!!step.acceptDialog);
    const end = Date.now() + Math.min(step.action === "wait_for" ? WAIT_MS : FIND_MS, Math.max(0, c.left() - 3000));
    if (step.action === "wait_for") {
      const needle = JSON.stringify(step.text!.replace(/\s+/g, " ").trim().toLowerCase());
      let seen = false;
      do {
        seen = (await ask<boolean>(`!!document.body && document.body.innerText.replace(/\\s+/g, " ").toLowerCase().includes(${needle})`)) === true;
        if (!seen) await sleep(150);
      } while (!seen && Date.now() < end && !c.aborted());
      if (!seen) return failed("the text did not appear");
      continue;
    }
    /** يسأل الصفحة عن العنصر أو النقطة لين يجهز أو تنتهي المهلة؛ نص = سبب الفشل */
    const find = async (q: Omit<PageAsk, "action">): Promise<PageReply | string> => {
      let r: PageReply | null = null;
      for (;;) {
        r = await run<PageReply>(pageStep.toString(), JSON.stringify({ action: step.action, ...q }));
        if ((r && (!r.error || r.retry === false)) || Date.now() >= end || c.aborted()) break;
        await sleep(150);
      }
      if (!r) return "the page did not respond";
      return r.error ? `${r.error}.${r.controls?.length ? ` Visible controls: ${r.controls.map((x) => JSON.stringify(x)).join(", ")}` : ""}`.replace(/\.$/, "") : r;
    };
    const from = { ...(step.target ? { target: step.target } : {}), ...(step.point ? { point: step.point } : {}) };
    if (step.action === "drag") {
      const to = typeof step.to === "string" ? { target: step.to } : { point: step.to! };
      // طرف منهم نقطة: مكانها على الشاشة الحالية، فما نحرّك الصفحة. وإلا نجيب الاثنين، ونقيس البداية بعد ما استقرت
      const both = !!step.target && typeof step.to === "string";
      if (both) {
        const first = await find({ ...from, view: "center" });
        if (typeof first === "string") return failed(first);
      }
      const b = await find({ ...to, view: both ? "nearest" : "stay" });
      if (typeof b === "string") return failed(`the end of the drag: ${b}`);
      const a = await find({ ...from, view: "stay" });
      if (typeof a === "string") return failed(a);
      await drag(c, { x: a.x!, y: a.y! }, { x: b.x!, y: b.y! });
      if (step.point) notes.push(`Step ${i + 1} dragged from ${a.on}.`);
      if (typeof step.to !== "string") notes.push(`Step ${i + 1} dropped on ${b.on}.`);
      await settle();
      continue;
    }
    const r = await find({ ...from, ...(step.text !== undefined ? { text: step.text } : {}), view: "center" });
    if (typeof r === "string") return failed(r);
    if (step.action === "scroll") {
      // بدون اتجاه: scrollIntoView فوق جاب العنصر وخلصنا
      if (step.direction) {
        const [x, y] = [r.x!, r.y!];
        const across = step.direction === "left" || step.direction === "right";
        const by = (step.amount ?? Math.round((across ? r.width! : r.height!) * 0.8)) * (step.direction === "up" || step.direction === "left" ? -1 : 1);
        const where = () => run<number>(pageScroll.toString(), `${x}, ${y}`);
        const start = await where();
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: across ? by : 0, deltaY: across ? 0 : by });
        await sleep(200);
        // التمرير الناعم ياخذ لحظات: ننتظره يوقف
        let last = await where();
        for (const stop = Date.now() + 2_000; Date.now() < stop && !c.aborted(); ) {
          await sleep(100);
          const now = await where();
          if (now === last) break;
          last = now;
        }
        if (start !== null && last === start) notes.push(`Step ${i + 1} did not scroll anything: it is already at the end, or nothing there scrolls ${step.direction}.`);
      }
    } else if (r.x !== undefined && r.y !== undefined) {
      const at = { x: r.x, y: r.y, button: "left", clickCount: 1 };
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
      if (step.action === "click") {
        await send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
      }
      if (step.point) notes.push(`Step ${i + 1} ${step.action === "click" ? "clicked" : "is over"} ${r.on}.`);
    } else if (r.insert) {
      if (step.text) await send("Input.insertText", { text: step.text });
      else await pressKey(send, "Delete");
    } else if (r.key) await pressKey(send, step.text!);
    await settle();
  }
  return { done: steps.length, notes };
}

/**
 * سحب بحركات متتابعة. عنصر draggable يحوّله المتصفح لسحب نظام ما تكمّله أحداث الماوس،
 * فنعترضه ونكمّله بأحداث السحب نفسها. الاعتراض ينطفي بعدها: النافذة الحقيقية يستخدمها المستخدم.
 */
async function drag(c: StepsContext, a: Point, b: Point) {
  const send = (method: string, params: Record<string, unknown>) => c.cdp.send(method, params, c.sessionId);
  let data: unknown;
  const off = c.cdp.on((method, p, sid) => {
    if (sid === c.sessionId && method === "Input.dragIntercepted") data = p.data;
  });
  const held = { button: "left", buttons: 1 };
  let down = false;
  try {
    await send("Input.setInterceptDrags", { enabled: true });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...a });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", ...a, ...held, clickCount: 1 });
    down = true;
    let entered = false;
    for (let n = 1; n <= DRAG_MOVES; n++) {
      const at = { x: a.x + ((b.x - a.x) * n) / DRAG_MOVES, y: a.y + ((b.y - a.y) * n) / DRAG_MOVES };
      if (data === undefined) await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at, ...held });
      else {
        if (!entered) await send("Input.dispatchDragEvent", { type: "dragEnter", ...at, data });
        entered = true;
        await send("Input.dispatchDragEvent", { type: "dragOver", ...at, data });
      }
      await sleep(16);
    }
    if (data !== undefined) {
      if (!entered) await send("Input.dispatchDragEvent", { type: "dragEnter", ...b, data });
      await send("Input.dispatchDragEvent", { type: "dragOver", ...b, data });
      await send("Input.dispatchDragEvent", { type: "drop", ...b, data });
      // الإفلات أنهى السحب: إطلاق الزر بعده يطلّع mouseup ما يصير مع مستخدم حقيقي
      down = false;
    }
  } finally {
    // حتى لو فشل وسطها: زر الماوس ما يبقى مضغوط في صفحة المستخدم
    if (down) await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...b, button: "left", clickCount: 1 }).catch(() => {});
    await send("Input.setInterceptDrags", { enabled: false }).catch(() => {});
    off();
  }
}

async function pressKey(send: (m: string, p: Record<string, unknown>) => Promise<unknown>, name: string) {
  const text = name === "Enter" ? "\r" : name === "Space" ? " " : undefined;
  const base = { key: name === "Space" ? " " : name, code: name, windowsVirtualKeyCode: KEY_CODES[name] };
  await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}
