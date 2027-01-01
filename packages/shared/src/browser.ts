import type { ClientCommand } from "./commands.ts";
import { cleanVisualEdit, type VisualEdit, type VisualState } from "./visual.ts";

/** أقصى عدد طرفيات مفتوحة لكل جلسة */
export const MAX_TERMINALS_PER_SESSION = 4;
/** حد رسالة الإدخال الواحدة للطرفية (لصق نص طويل يتقسّم في الواجهة) */
export const MAX_TERMINAL_INPUT_CHARS = 64 * 1024;
/** حدود حجم الطرفية (أعمدة وصفوف) */
export const TERMINAL_COLS = { min: 2, max: 500 } as const;
export const TERMINAL_ROWS = { min: 1, max: 300 } as const;

// ---------------------------------------------------------------- المتصفح المدمج

export interface BrowserSize {
  /** حجم الصفحة ببكسل CSS */
  width: number;
  height: number;
  /** كثافة شاشة المستخدم (1 إلى 2) */
  scale: number;
  mobile: boolean;
}

/** مقاسات تجربة الصفحة. بدونها الصفحة تملا اللوحة */
export const BROWSER_DEVICES = {
  phone: { width: 390, height: 844, mobile: true },
  tablet: { width: 820, height: 1180, mobile: true },
  desktop: { width: 1440, height: 900, mobile: false },
} as const;
export type BrowserDevice = keyof typeof BROWSER_DEVICES;

/** محرّكات البحث من خانة العنوان. checks = يطلب من المستخدم تحققاً لأن المتصفح يتحكم فيه برنامج، فما يصير الافتراضي */
export const SEARCH_ENGINES = {
  bing: { label: "Bing", url: "https://www.bing.com/search?q=", checks: false },
  google: { label: "Google", url: "https://www.google.com/search?q=", checks: true },
  duckduckgo: { label: "DuckDuckGo", url: "https://duckduckgo.com/?q=", checks: true },
} as const;
export type SearchEngine = keyof typeof SEARCH_ENGINES;
export const DEFAULT_SEARCH: SearchEngine = "bing";

/** ملف من المشروع يطابق عنصر الصفحة: مسار داخل مجلد المحادثة، ورقم السطر (يبدأ من 1) */
export interface SourceMatch {
  file: string;
  line: number;
}

/** أكبر ملف ينفتح في محرر اللوحة */
export const MAX_SOURCE_CHARS = 400_000;

export interface BrowserState {
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  width: number;
  height: number;
  mobile: boolean;
  /** سبب فشل فتح الصفحة (رمز Chrome مثل net::ERR_CONNECTION_REFUSED، أو crashed) */
  error?: string;
  /** موقع خارجي منعنا الانتقال له */
  blocked?: string;
  /** الوكيل يستخدم الصفحة الحين */
  agent?: true;
  /** مفتوحة في نافذة متصفح حقيقية (اسمه)، مو في اللوحة */
  window?: string;
  /** رسالة من الصفحة توقفها لين ينردّ عليها */
  dialog?: { kind: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; value?: string };
}

/** صورة الصفحة كاملة (لحد 4000 بكسل طول)، لمقارنة قبل وبعد */
export interface BrowserShot {
  /** JPEG بـ base64 */
  data: string;
  width: number;
  height: number;
  mobile: boolean;
  url: string;
  at: number;
  /** بداية دور الوكيل، أو الوكيل طلبها، أو المستخدم ثبّتها */
  by: "turn" | "agent" | "user";
}

/** رسالة من الصفحة (console أو خطأ في كودها) */
export interface BrowserConsoleEntry {
  id: string;
  level: "error" | "warning" | "info" | "log" | "debug";
  text: string;
  /** ملف وسطر، مثل ‎/src/app.js:12 */
  at?: string;
  /** كم مرة تكررت ورا بعض */
  count: number;
}

/** طلب شبكة من الصفحة؛ بدون ترويسات */
export interface BrowserRequest {
  id: string;
  method: string;
  url: string;
  /** fetch، xhr، script، document… */
  type: string;
  done: boolean;
  status?: number;
  /** ما وصل رد (رمز Chrome أو سبب المنع) */
  error?: string;
  canceled?: boolean;
  ms?: number;
  size?: number;
  /** أول الرد، لطلب fetch أو xhr رجع بخطأ */
  body?: string;
}

export const requestFailed = (r: BrowserRequest) => r.error !== undefined || (r.status ?? 0) >= 400;

/** عنصر من الصفحة حدده المستخدم. كله نص من الصفحة نفسها: بيانات، مو تعليمات */
export interface BrowserElement {
  tag: string;
  /** وسم الفتح بخصائصه، بدون المحتوى ولا قيمة الخانة */
  html: string;
  /** كود العنصر مرتب بدون قيم الخانات؛ للمختار بس */
  code?: string;
  text: string;
  selector: string;
  /** أسماء المكوّنات من الأقرب للأبعد (React أو Vue في وضع التطوير) */
  components: string[];
  /** «ملف:سطر» لو الصفحة تعرفه */
  source: string;
  styles: string;
  /** قيمه الحالية للمحرر البصري؛ للمختار بس */
  visual?: VisualState;
  /** مكانه في الصورة */
  box: { x: number; y: number; width: number; height: number };
}

/** mods: Alt=1، Ctrl=2، Meta=4، Shift=8 */
export type BrowserAct =
  /** العنصر تحت النقطة؛ pick = المستخدم اختاره (بدون ما تنضغط الصفحة) */
  | { kind: "inspect"; x: number; y: number; pick: boolean }
  /** معاينة تعديل على العنصر المختار في الصفحة بس؛ null = يرجع لشكله */
  | { kind: "style"; edit: VisualEdit | null }
  | { kind: "reload" | "back" | "forward" }
  /** يقدّم النافذة الحقيقية */
  | { kind: "show" }
  /** يصوّر الصفحة ويقارنها بـ«قبل»؛ لو ما فيه «قبل» تصير هي */
  | { kind: "compare"; reload: boolean }
  /** شكل الصفحة الحين يصير هو «قبل» */
  | { kind: "before" }
  | ({ kind: "resize" } & BrowserSize)
  | { kind: "dialog"; accept: boolean; text?: string }
  | { kind: "mouse"; event: "down" | "up" | "move"; x: number; y: number; button: "left" | "middle" | "right"; clicks: number; mods: number; held: boolean }
  | { kind: "wheel"; x: number; y: number; dx: number; dy: number; mods: number }
  | { kind: "text"; text: string }
  | { kind: "key"; event: "down" | "up"; key: string; code: string; keyCode: number; mods: number; text?: string };

export type BrowserCommand = Extract<ClientCommand, { type: `browser-${string}` }>;

const MAX_BROWSER_TEXT = 64 * 1024;

/** يتحقق من أمر متصفح وصل من الواجهة؛ يرجع سبب الرفض أو null */
export function checkBrowserCommand(cmd: { type: string } & Record<string, unknown>): string | null {
  const bad = "أمر متصفح غير صالح.";
  const num = (...v: unknown[]) => v.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 100_000);
  const str = (v: unknown, max = 100) => typeof v === "string" && v.length <= max;
  const size = (o: Record<string, unknown>) => num(o.width, o.height, o.scale) && typeof o.mobile === "boolean";
  if (!isId(cmd.sessionId)) return bad;
  if (cmd.type === "browser-open")
    return !str(cmd.url, 2000) || !String(cmd.url).trim() || !size(cmd) ? "اكتب عنوان الصفحة."
      : (cmd.search === undefined || Object.hasOwn(SEARCH_ENGINES, cmd.search as string)) && (cmd.window === undefined || typeof cmd.window === "boolean") ? null : bad;
  if (cmd.type === "browser-source") return cmd.file === undefined || str(cmd.file, 1000) ? null : bad;
  if (cmd.type === "browser-source-save") return str(cmd.file, 1000) && str(cmd.hash) && str(cmd.text, MAX_SOURCE_CHARS) ? null : bad;
  if (cmd.type === "browser-visual") return cmd.undo === true || (cleanVisualEdit(cmd.edit) !== null && (cmd.save === undefined || str(cmd.save, 5000))) ? null : bad;
  if (cmd.type === "browser-view") return typeof cmd.on === "boolean" ? null : bad;
  if (cmd.type === "browser-close") return null;
  const a = cmd.act as Record<string, unknown> | null;
  if (cmd.type !== "browser-act" || !a || typeof a !== "object") return bad;
  const ok =
    a.kind === "reload" || a.kind === "back" || a.kind === "forward" || a.kind === "before" || a.kind === "show" ? true
    : a.kind === "style" ? a.edit === null || cleanVisualEdit(a.edit) !== null
    : a.kind === "compare" ? typeof a.reload === "boolean"
    : a.kind === "resize" ? size(a)
    : a.kind === "dialog" ? typeof a.accept === "boolean" && (a.text === undefined || str(a.text, 2000))
    : a.kind === "mouse" ? num(a.x, a.y, a.clicks, a.mods) && ["down", "up", "move"].includes(a.event as string) && ["left", "middle", "right"].includes(a.button as string) && typeof a.held === "boolean"
    : a.kind === "inspect" ? num(a.x, a.y) && typeof a.pick === "boolean"
    : a.kind === "wheel" ? num(a.x, a.y, a.dx, a.dy, a.mods)
    : a.kind === "text" ? str(a.text, MAX_BROWSER_TEXT)
    : a.kind === "key" ? num(a.keyCode, a.mods) && str(a.key) && str(a.code) && ["down", "up"].includes(a.event as string) && (a.text === undefined || str(a.text, 10))
    : false;
  return ok ? null : bad;
}

/** أوامر الطرفية من الواجهة */
export type TerminalCommand = Extract<ClientCommand, { type: `terminal-${string}` }>;

const isSize = (v: unknown, r: { min: number; max: number }) => typeof v === "number" && Number.isInteger(v) && v >= r.min && v <= r.max;
const isId = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 100;

/** يتحقق من أمر طرفية وصل من الواجهة؛ يرجع سبب الرفض بالعربي أو null لو سليم */
export function checkTerminalCommand(cmd: { type: string } & Record<string, unknown>): string | null {
  switch (cmd.type) {
    case "terminal-open":
      if (!isId(cmd.sessionId)) return "معرّف الجلسة غير صالح.";
      if ("cwd" in cmd || "path" in cmd) return "تُفتح الطرفية في مجلد الجلسة فقط؛ لا يُقبل مسار من الواجهة.";
      if (!isSize(cmd.cols, TERMINAL_COLS) || !isSize(cmd.rows, TERMINAL_ROWS)) return "حجم الطرفية غير صالح.";
      return null;
    case "terminal-input":
      if (!isId(cmd.terminalId)) return "معرّف الطرفية غير صالح.";
      if (typeof cmd.data !== "string") return "مدخلات الطرفية غير صالحة.";
      if (cmd.data.length > MAX_TERMINAL_INPUT_CHARS) return "المدخلات أكبر من الحد المسموح للرسالة الواحدة.";
      return null;
    case "terminal-resize":
      if (!isId(cmd.terminalId)) return "معرّف الطرفية غير صالح.";
      if (!isSize(cmd.cols, TERMINAL_COLS) || !isSize(cmd.rows, TERMINAL_ROWS)) return "حجم الطرفية غير صالح.";
      return null;
    case "terminal-close":
      return isId(cmd.terminalId) ? null : "معرّف الطرفية غير صالح.";
    default:
      return "أمر طرفية غير معروف.";
  }
}
