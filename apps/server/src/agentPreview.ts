import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { userDataDir } from "./datadir.js";
import { resolveCommand } from "./engines/check.js";
import { killProcessTree, trackProcess } from "./procs.js";
import { runSteps, type PreviewStep, type StepsResult } from "./agentPreviewSteps.js";

/**
 * أداة preview_screenshot: لقطة لصفحة محلية (خادم التطوير) بمتصفح Chrome أو Edge المثبّت، بدون مكتبات إضافية:
 * نشغّل المتصفح headless بملف تعريف مؤقت ونكلّمه ببروتوكول DevTools (CDP) على WebSocket محلي.
 * ترجع اللقطة (JPEG) وأخطاء الـ console والصفحة، وهل فيه تمرير أفقي. العناوين المحلية بس (localhost وloopback).
 */

export const PREVIEW_TIMEOUT_MS = 45_000;
/** مع خطوات: كل خطوة ممكن تنتظر عنصراً أو صفحة */
const STEPS_TIMEOUT_MS = 90_000;
const START_TIMEOUT_MS = 15_000;
const MAX_PAGE_HEIGHT = 4000;
const MAX_MESSAGES = 20;
export const DEVICES = {
  desktop: { width: 1280, height: 800, mobile: false },
  mobile: { width: 390, height: 844, mobile: true },
  tablet: { width: 820, height: 1180, mobile: true },
} as const;

export type BrowserKind = "Chrome" | "Brave" | "Edge" | "Chromium";
export interface InstalledBrowser {
  kind: BrowserKind;
  file: string;
}

/** متصفحات Chromium المثبّتة: Chrome ثم Brave ثم Edge؛ أو SEEWORK_BROWSER بس */
export function installedBrowsers(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): InstalledBrowser[] {
  if (env.SEEWORK_BROWSER) return existsSync(env.SEEWORK_BROWSER) ? [{ kind: "Chromium", file: env.SEEWORK_BROWSER }] : [];
  const candidates: InstalledBrowser[] = [];
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter((x): x is string => !!x);
    const add = (kind: BrowserKind, ...parts: string[]) => candidates.push(...roots.map((r) => ({ kind, file: path.join(r, ...parts) })));
    add("Chrome", "Google", "Chrome", "Application", "chrome.exe");
    add("Brave", "BraveSoftware", "Brave-Browser", "Application", "brave.exe");
    add("Edge", "Microsoft", "Edge", "Application", "msedge.exe");
  } else if (platform === "darwin") {
    for (const [kind, name] of [["Chrome", "Google Chrome"], ["Brave", "Brave Browser"], ["Edge", "Microsoft Edge"], ["Chromium", "Chromium"]] as const) candidates.push({ kind, file: `/Applications/${name}.app/Contents/MacOS/${name}` });
  } else {
    for (const [kind, name] of [["Chrome", "google-chrome"], ["Chrome", "google-chrome-stable"], ["Brave", "brave-browser"], ["Chromium", "chromium"], ["Chromium", "chromium-browser"], ["Edge", "microsoft-edge"]] as const) {
      const p = resolveCommand(name, platform);
      if (p) candidates.push({ kind, file: p });
    }
  }
  return candidates.filter((b, i) => existsSync(b.file) && candidates.findIndex((x) => x.kind === b.kind && existsSync(x.file)) === i);
}

/** المتصفح اللي يشتغل في الخلفية؛ null = ما فيه */
export const findBrowser = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null => installedBrowsers(env, platform)[0]?.file ?? null;

/** المتصفح الافتراضي في ويندوز، لو هو واحد من المدعومين */
function defaultKind(): Promise<BrowserKind | undefined> {
  if (process.platform !== "win32") return Promise.resolve(undefined);
  const reg = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  const key = "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice";
  return new Promise((resolve) => {
    execFile(reg, ["query", key, "/v", "ProgId"], { windowsHide: true, timeout: 5000 }, (err, out) => resolve(err ? undefined : /ChromeHTML/i.test(out) ? "Chrome" : /BraveHTML/i.test(out) ? "Brave" : /MSEdgeHTM/i.test(out) ? "Edge" : undefined));
  });
}

/** متصفح النافذة الحقيقية: اللي يستخدمه المستخدم لو مدعوم، وإلا أول واحد مثبّت */
export async function windowBrowser(): Promise<InstalledBrowser | null> {
  const all = installedBrowsers();
  const kind = all.length > 1 ? await defaultKind() : undefined;
  return all.find((b) => b.kind === kind) ?? all[0] ?? null;
}

/** أي موقع http/https بدون اسم وكلمة مرور في العنوان؛ يرجع سبب الرفض أو null */
export function webUrlProblem(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "url is not a valid address.";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "Only http and https addresses are allowed.";
  return u.username || u.password ? "Addresses with a user name or password are not allowed." : null;
}

/** عنوان محلي بس (localhost أو loopback)؛ يرجع سبب الرفض أو null */
export function previewUrlProblem(raw: string): string | null {
  const problem = webUrlProblem(raw);
  if (problem) return problem;
  const h = new URL(raw).hostname.toLowerCase();
  const local = h === "localhost" || h.endsWith(".localhost") || h === "[::1]" || /^127(\.\d{1,3}){3}$/.test(h);
  return local ? null : "Only local addresses are allowed (localhost, 127.0.0.1 or [::1]), such as a dev server you started.";
}

/** عميل CDP صغير: أوامر بمعرّف، وأحداث للمستمعين */
export class Cdp {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private listeners = new Set<(method: string, params: Record<string, unknown>, sessionId?: string) => void>();

  constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      let msg: { id?: number; result?: Record<string, unknown>; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p?.reject(new Error(msg.error.message));
        else p?.resolve(msg.result ?? {});
      } else if (msg.method) for (const l of this.listeners) l(msg.method, msg.params ?? {}, msg.sessionId);
    });
    ws.on("close", () => {
      for (const p of this.pending.values()) p.reject(new Error("The browser closed."));
      this.pending.clear();
    });
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(l: (method: string, params: Record<string, unknown>, sessionId?: string) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** ينتظر حدثاً (بمهلة) */
  wait(method: string, sessionId: string, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        off();
        resolve(false);
      }, ms);
      const off = this.on((m, _p, sid) => {
        if (m === method && sid === sessionId) {
          clearTimeout(timer);
          off();
          resolve(true);
        }
      });
    });
  }
}

export interface PreviewOptions {
  url: string;
  device?: keyof typeof DEVICES;
  width?: number;
  height?: number;
  fullPage?: boolean;
  waitFor?: string;
  steps?: readonly PreviewStep[];
  signal?: AbortSignal;
  browser?: string;
}

export interface PreviewResult {
  title: string;
  finalUrl: string;
  width: number;
  height: number;
  mobile: boolean;
  /** عرض الصفحة لو أعرض من الشاشة (تمرير أفقي)، وإلا null */
  overflowWidth: number | null;
  pageHeight: number;
  waitedFor?: boolean;
  steps?: StepsResult;
  /** نص الصفحة الظاهر بعد الخطوات: بعض النماذج ما تقرأ الصور */
  pageText?: string;
  messages: string[];
  image: string;
}

/** ملف التعريف المؤقت: أبناء المتصفح ممكن يمسكونه لحظات بعد القتل (ويندوز)؛ لو فشل الحذف نعيده بعدين، وفشله ما يخرّب النتيجة */
function removeProfile(dir: string, tries = 0) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    if (tries < 5) setTimeout(() => removeProfile(dir, tries + 1), 2000).unref();
  }
}

const clip = (t: string, n = 300) => (t.length > n ? `${t.slice(0, n)}…` : t);

function describeArg(a: Record<string, unknown>): string {
  if (a.value !== undefined) return typeof a.value === "string" ? a.value : JSON.stringify(a.value);
  return String(a.description ?? a.type ?? "");
}

export interface RunningBrowser {
  cdp: Cdp;
  /** ينتهي لما ينقطع الاتصال أو يطيح المتصفح */
  closed: Promise<void>;
  /** يقطع الاتصال بس: كل أمر معلّق يرفض */
  disconnect(): void;
  stop(): Promise<void>;
}

/** مدة ينقفل فيها المتصفح لحاله (ويحفظ تسجيلات الدخول) قبل ما نقتله. القتل المفاجئ كان يفلت منه فرع أحياناً */
const QUIT_MS = 3000;

/**
 * يشغّل المتصفح ويتصل فيه؛ يرمي بعد ما ينظّف. بدون keep: في الخلفية بملف تعريف مؤقت.
 * keep = مجلد ملف تعريف يبقى: نافذة حقيقية قدام المستخدم، بصوتها وتسجيلات دخولها
 */
export async function startBrowser(browser: string, signal?: AbortSignal, flags: string[] = [], keep?: string): Promise<RunningBrowser> {
  const tmpRoot = path.join(userDataDir(), "tmp");
  mkdirSync(keep ?? tmpRoot, { recursive: true });
  const profile = keep ?? mkdtempSync(path.join(tmpRoot, "preview-"));
  // منفذ تشغيل سابق
  if (keep) rmSync(path.join(keep, "DevToolsActivePort"), { force: true });
  const child = spawn(browser, [
    "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-sync",
    ...(keep
      // الوكيل يشتغل على النافذة حتى وهي ورا نافذة ثانية
      ? ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"]
      : ["--headless=new", "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--mute-audio", "--hide-scrollbars", "--disable-gpu"]),
    ...flags, "about:blank",
  ], { stdio: "ignore", windowsHide: !keep, detached: process.platform !== "win32" });
  trackProcess(child, browser);
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  let cdp: Cdp | null = null;
  let ws: WebSocket | null = null;
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      if (cdp && ws?.readyState === WebSocket.OPEN && child.exitCode === null) {
        cdp.send("Browser.close").catch(() => {});
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([exited, new Promise((r) => (timer = setTimeout(r, QUIT_MS)))]);
        clearTimeout(timer);
      }
      try {
        ws?.close();
      } catch {
        /* انقفل */
      }
      if (child.pid && child.exitCode === null) await killProcessTree(child.pid).catch(() => {});
      if (!keep) removeProfile(profile);
    })());
  try {
    // المتصفح يكتب المنفذ في DevToolsActivePort
    const portFile = path.join(profile, "DevToolsActivePort");
    const started = Date.now();
    let endpoint = "";
    while (!endpoint) {
      if (signal?.aborted) throw new Error("Cancelled.");
      if (child.exitCode !== null) throw new Error("The browser exited before it started.");
      if (Date.now() - started > START_TIMEOUT_MS) throw new Error("The browser did not start in time.");
      try {
        const [port, wsPath] = readFileSync(portFile, "utf8").split(/\r?\n/);
        if (port && wsPath) endpoint = `ws://127.0.0.1:${Number(port)}${wsPath}`;
      } catch {
        /* لسا */
      }
      if (!endpoint) await new Promise((r) => setTimeout(r, 50));
    }
    ws = new WebSocket(endpoint, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
    await new Promise<void>((resolve, reject) => {
      ws!.once("open", () => resolve());
      ws!.once("error", reject);
    });
    const live = ws;
    const closed = new Promise<void>((resolve) => live.once("close", () => resolve()));
    live.on("error", () => {});
    return { cdp: (cdp = new Cdp(live)), closed, disconnect: () => live.terminate(), stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

/** يشغّل المتصفح ويلتقط الصفحة؛ يرمي برسالة إنجليزية للوكيل */
export async function capturePreview(o: PreviewOptions): Promise<PreviewResult> {
  const browser = o.browser ?? findBrowser();
  if (!browser) throw new Error("No Chrome or Edge browser was found on this computer.");
  const dev = DEVICES[o.device ?? "desktop"];
  const width = Math.min(3840, Math.max(240, o.width ?? dev.width));
  const height = Math.min(2160, Math.max(240, o.height ?? dev.height));
  let running: RunningBrowser | null = null;
  let timedOut = false;
  // المهلة أو الإلغاء: نقفل الاتصال، فكل أمر معلّق يرفض وننظّف تحت
  const stop = () => {
    timedOut = true;
    running?.disconnect();
  };
  const limit = o.steps?.length ? STEPS_TIMEOUT_MS : PREVIEW_TIMEOUT_MS;
  const timer = setTimeout(stop, limit);
  o.signal?.addEventListener("abort", stop, { once: true });
  const deadline = Date.now() + limit;
  const left = () => Math.max(0, deadline - Date.now());
  try {
    running = await startBrowser(browser, o.signal);
    const { cdp } = running;
    const { targetId } = (await cdp.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
    const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    const messages: string[] = [];
    // alert وconfirm يوقفون الصفحة لين ينردّ عليهم: نرفض، إلا لو الخطوة طلبت القبول
    let acceptDialog = false;
    cdp.on((method, p, sid) => {
      if (sid !== sessionId || method !== "Page.javascriptDialogOpening") return;
      const accept = acceptDialog || p.type === "alert" || p.type === "beforeunload";
      messages.push(`${String(p.type)} dialog ${accept ? "accepted" : "dismissed"}: ${clip(String(p.message ?? ""))}`);
      void cdp.send("Page.handleJavaScriptDialog", { accept }, sessionId).catch(() => {});
    });
    cdp.on((method, p, sid) => {
      if (sid !== sessionId || messages.length >= MAX_MESSAGES) return;
      if (method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "warning" || p.type === "assert")) {
        messages.push(`console.${p.type}: ${clip(((p.args as Record<string, unknown>[]) ?? []).map(describeArg).join(" "))}`);
      } else if (method === "Runtime.exceptionThrown") {
        const d = p.exceptionDetails as { text?: string; exception?: { description?: string } };
        messages.push(`page error: ${clip(d.exception?.description?.split("\n")[0] ?? d.text ?? "error")}`);
      } else if (method === "Log.entryAdded") {
        const e = p.entry as { level?: string; text?: string; url?: string };
        if (e.level === "error") messages.push(`browser: ${clip(`${e.text ?? ""}${e.url ? ` (${e.url})` : ""}`)}`);
      }
    });
    await Promise.all([cdp.send("Page.enable", {}, sessionId), cdp.send("Runtime.enable", {}, sessionId), cdp.send("Log.enable", {}, sessionId)]);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: dev.mobile }, sessionId);
    if (dev.mobile) await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
    const loaded = cdp.wait("Page.loadEventFired", sessionId, Math.min(20_000, left()));
    const nav = (await cdp.send("Page.navigate", { url: o.url }, sessionId)) as { errorText?: string };
    if (nav.errorText) throw new Error(`Could not open ${o.url}: ${nav.errorText}. Is the server running?`);
    await loaded;
    const evaluate = async <T>(expression: string): Promise<T> => ((await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result as { value: T }).value;
    const steps = o.steps?.length
      ? await runSteps({ cdp, sessionId, evaluate, left, aborted: () => !!o.signal?.aborted || timedOut, origin: new URL(o.url).origin, setAcceptDialog: (v) => (acceptDialog = v) }, o.steps)
      : undefined;
    let waitedFor: boolean | undefined;
    if (o.waitFor && !steps?.failed) {
      const needle = JSON.stringify(o.waitFor.toLowerCase());
      waitedFor = false;
      while (left() > 3000 && !o.signal?.aborted) {
        if (await evaluate<boolean>(`!!document.body && document.body.innerText.toLowerCase().includes(${needle})`)) {
          waitedFor = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 200));
      }
    } else await new Promise((r) => setTimeout(r, 400));
    const m = await evaluate<{ title: string; url: string; sw: number; cw: number; sh: number }>(
      "({ title: document.title, url: location.href, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, sh: document.documentElement.scrollHeight })",
    );
    const pageText = steps ? await evaluate<string>("(document.body?.innerText ?? '').replace(/[ \\t]+/g, ' ').replace(/\\n\\s*\\n+/g, '\\n').trim().slice(0, 1501)") : undefined;
    const full = !!o.fullPage;
    const shot = (await cdp.send("Page.captureScreenshot", {
      format: "jpeg",
      quality: 70,
      ...(full ? { captureBeyondViewport: true, clip: { x: 0, y: 0, width: m.cw || width, height: Math.min(MAX_PAGE_HEIGHT, Math.max(m.sh, height)), scale: 1 } } : {}),
    }, sessionId)) as { data: string };
    return {
      title: m.title,
      finalUrl: m.url,
      width,
      height,
      mobile: dev.mobile,
      overflowWidth: m.sw > m.cw + 1 ? m.sw : null,
      pageHeight: m.sh,
      ...(waitedFor !== undefined ? { waitedFor } : {}),
      ...(steps ? { steps, pageText: clip(pageText ?? "", 1500) } : {}),
      messages,
      image: shot.data,
    };
  } catch (err) {
    if (timedOut) throw new Error(o.signal?.aborted ? "Cancelled." : `The page did not finish within ${limit / 1000}s.`);
    throw err;
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", stop);
    await running?.stop();
  }
}
