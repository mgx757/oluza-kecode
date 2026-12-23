import type { Cdp } from "./agentPreview.js";

/**
 * خطوات preview_screenshot: يضغط ويكتب ويختار في الصفحة قبل اللقطة، مثل المستخدم.
 * الضغط والكتابة بأحداث متصفح حقيقية (مو el.click())، فالزر المغطى أو المعطّل يفشل مثل ما يفشل عند المستخدم.
 * العنصر ينعرف بنصه الظاهر أو اسمه (label وaria-label وplaceholder)، أو بمحدد CSS يبدأ بـ css=.
 */

export const STEP_ACTIONS = ["click", "type", "select", "press", "wait_for"] as const;
export const STEP_KEYS = ["Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Space"] as const;
export const MAX_STEPS = 20;
const MAX_TARGET = 300;
const MAX_TEXT = 2000;
/** كم ننتظر العنصر يظهر، والنص في wait_for */
const FIND_MS = 5_000;
const WAIT_MS = 10_000;

export interface PreviewStep {
  action: (typeof STEP_ACTIONS)[number];
  target?: string;
  text?: string;
  acceptDialog?: boolean;
}

export interface StepsResult {
  done: number;
  /** الخطوة اللي وقفنا عندها وسببها */
  failed?: string;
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
    if (target.length > MAX_TARGET || (text?.length ?? 0) > MAX_TEXT) return `${at}target or text is too long.`;
    if (action !== "press" && action !== "wait_for" && !target) return `${at}${action} needs a target.`;
    if (action !== "click" && text === undefined) return `${at}${action} needs text.`;
    if (action === "wait_for" && !text!.trim()) return `${at}wait_for needs text.`;
    if (action === "press" && !STEP_KEYS.some((k) => k === text)) return `${at}press supports ${STEP_KEYS.join(", ")}.`;
    out.push({ action, ...(target ? { target } : {}), ...(text !== undefined && action !== "click" ? { text } : {}), ...(x.accept_dialog === true ? { acceptDialog: true } : {}) });
  }
  return out;
}

/** سطر لكل خطوة: في بطاقة الموافقة وفي رسالة الفشل */
export function stepText(s: PreviewStep): string {
  const on = s.target ? ` "${s.target}"` : "";
  const dialog = s.acceptDialog ? " (accept the dialog it opens)" : "";
  if (s.action === "type") return `type "${s.text}" into${on}${dialog}`;
  if (s.action === "select") return `select "${s.text}" in${on}${dialog}`;
  if (s.action === "press") return `press ${s.text}${s.target ? ` in${on}` : ""}${dialog}`;
  if (s.action === "wait_for") return `wait for "${s.text}"`;
  return `click${on}${dialog}`;
}

/**
 * يشتغل داخل الصفحة: يلقى العنصر ويجهّزه. نص الدالة ينرسل للمتصفح، فما تستخدم شي من برّاها.
 * المطابقة: الاسم كامل أول، وبعده جزء منه؛ وأكثر من عنصر بنفس الدرجة = غموض، والوكيل يحدد.
 */
function pageStep(step: { action: string; target?: string; text?: string }) {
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

  let el: Element | null = null;
  if (step.target) {
    const pool = step.action === "click" ? CONTROLS : FIELDS;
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
      if (!found.length && step.action === "click") found = [...document.querySelectorAll("body *")].filter((e) => visible(e) && norm((e as HTMLElement).innerText) === want && !e.children.length);
      // label وحقله، وزر داخل رابط: هدف واحد. نترك الأدق (الحقل أو العنصر الداخلي)
      found = found.filter((e) => !found.some((o) => o !== e && (e.contains(o) || (e as HTMLLabelElement).control === o)));
      if (found.length > 1) return no(`${found.length} elements are named like this; use a longer name or a css= selector`, false);
    }
    el = found[0] ?? null;
    if (!el) return no("nothing visible on the page matches it");
    if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") return no("it is disabled");
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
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
  const r = el!.getBoundingClientRect();
  // رابط على سطرين: منتصف المستطيل ممكن يكون فاضي، فنضغط أول سطر
  const box = el!.getClientRects()[0] ?? r;
  const x = Math.min(innerWidth - 1, Math.max(0, box.left + box.width / 2));
  const y = Math.min(innerHeight - 1, Math.max(0, box.top + box.height / 2));
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot?.elementFromPoint(x, y) && hit.shadowRoot.elementFromPoint(x, y) !== hit) hit = hit.shadowRoot.elementFromPoint(x, y);
  const label = (hit?.closest("label") as HTMLLabelElement | null)?.control;
  if (!hit || !(el!.contains(hit) || hit.contains(el!) || label === el)) return no(`it is covered by <${hit?.tagName.toLowerCase() ?? "nothing"}${hit?.id ? ` id="${hit.id}"` : ""}>`);
  return { x, y };
}

type PageReply = { error?: string; retry?: boolean; controls?: string[]; done?: true; insert?: true; key?: true; x?: number; y?: number };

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
  for (const [i, step] of steps.entries()) {
    const failed = (why: string): StepsResult => ({ done: i, failed: `Step ${i + 1} of ${steps.length} (${stepText(step)}) failed: ${why}.` });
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
    const arg = JSON.stringify({ action: step.action, target: step.target, text: step.text });
    let r: PageReply | null = null;
    for (;;) {
      // __name: tsx وesbuild يضيفونها لأسماء الدوال الداخلية
      r = await ask<PageReply>(`(() => { const __name = (f) => f; return (${pageStep.toString()})(${arg}); })()`);
      if ((r && (!r.error || r.retry === false)) || Date.now() >= end || c.aborted()) break;
      await sleep(150);
    }
    if (!r) return failed("the page did not respond");
    if (r.error) return failed(`${r.error}.${r.controls?.length ? ` Visible controls: ${r.controls.map((x) => JSON.stringify(x)).join(", ")}` : ""}`.replace(/\.$/, ""));
    if (r.x !== undefined && r.y !== undefined) {
      const at = { x: r.x, y: r.y, button: "left", clickCount: 1 };
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
    } else if (r.insert) {
      if (step.text) await send("Input.insertText", { text: step.text });
      else await pressKey(send, "Delete");
    } else if (r.key) await pressKey(send, step.text!);
    await settle();
  }
  return { done: steps.length };
}

async function pressKey(send: (m: string, p: Record<string, unknown>) => Promise<unknown>, name: string) {
  const text = name === "Enter" ? "\r" : name === "Space" ? " " : undefined;
  const base = { key: name === "Space" ? " " : name, code: name, windowsVirtualKeyCode: KEY_CODES[name] };
  await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}
