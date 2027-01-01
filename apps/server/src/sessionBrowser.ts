import path from "node:path";
import { DEFAULT_SEARCH, SEARCH_ENGINES, type BrowserAct, type BrowserElement, type BrowserShot, type BrowserState, type SearchEngine, type ServerEvent, cleanVisualEdit, type VisualEdit, type VisualProp, MAX_TEST_STEPS, type PageTestDraft, type PageTestStep } from "@seework/shared";
import { findBrowser, previewUrlProblem, startBrowser, webUrlProblem, windowBrowser, type InstalledBrowser, type RunningBrowser } from "./agentPreview.js";
import { pickTarget, runSteps, type PreviewStep, type StepsResult } from "./agentPreviewSteps.js";
import { PageLog } from "./browserLog.js";
import { cleanElement, inspectScript } from "./browserPick.js";
import { applyScript, cleanRules, rulesScript, settleScript, type PageRule } from "./browserVisual.js";
import { userDataDir } from "./datadir.js";
import { redactSecrets, scope } from "./log.js";

/**
 * المتصفح المدمج: Chrome أو Edge المثبّت يشتغل في الخلفية بملف تعريف مؤقت، ونبث صورة الصفحة للواجهة
 * ونمرر لها الضغط والكتابة (بروتوكول DevTools). الصفحة ما تدخل نافذة SeeWork أبداً، فما توصل لرمز الاتصال.
 *
 * متصفح واحد لكل محادثة. المستخدم يفتح أي موقع، والوكيل ما يطلع من المحلي إلا لموقع انوافق عليه.
 * الصورة تنبث والواجهة تعرضها بس (view).
 *
 * «في نافذة»: بدل الصورة، صفحة المحادثة تبويب في نافذة Chrome أو Brave أو Edge حقيقية، بملف تعريف خاص بـ SeeWork يبقى
 * (تسجيلات الدخول)، بعيد عن متصفح المستخدم. نافذة وحدة لكل المحادثات، والوكيل يستخدمها بنفس الموافقات.
 */

const log = scope("server");

export const MAX_BROWSERS = 3;
/** ما أحد يشوفه: نقفله */
const IDLE_MS = 10 * 60_000;
/** أقل وقت بين صورتين (حوالي 20 في الثانية) */
const FRAME_GAP_MS = 50;
const QUALITY = 75;

/** عنوان الصفحة لما تغيّره بنفسها (ما فيه حدث له)؛ يشتغل في عالم معزول، فكود الصفحة ما يشوفه */
const WORLD = "seework";
const TITLE_BINDING = "seeworkTitle";
const WATCH_TITLE = `if (window === top) { let last; setInterval(() => { if (document.title !== last) ${TITLE_BINDING}((last = document.title).slice(0, 200)); }, 300); }`;

const SIZE = { min: 200, max: 3000 };
const density = (scale: number) => Math.min(2, Math.max(1, scale || 1));
const clamp = (n: number) => Math.round(Math.min(SIZE.max, Math.max(SIZE.min, n)));

interface Entry {
  sessionId: string;
  run: RunningBrowser;
  /** جلسة DevTools حقت الصفحة */
  page: string;
  target: string;
  state: BrowserState;
  log: PageLog;
  viewing: boolean;
  casting: boolean;
  /** تشغيل البث وإيقافه بالدور: أمرين متداخلين يخلّونه يرفض */
  castQueue: Promise<void>;
  lastFrame: number;
  /** كثافة العرض عند المستخدم */
  scale: number;
  /** الوكيل يشتغل على الصفحة: رسائلها له، مو للمستخدم */
  agent?: { accept: boolean; dialogs: string[] };
  /** شكل الصفحة قبل التعديل، والتصوير بالدور (يغيّر مقاس الصفحة لحظة) */
  before?: BrowserShot;
  shots: Promise<unknown>;
  /** نصوّر بمقاس ثاني: ما نبث شكلها للمستخدم */
  hold?: boolean;
  idle?: NodeJS.Timeout;
  gone?: boolean;
  /** يوقف الاستماع: اتصال النافذة مشترك ويبقى بعد التبويب */
  off?: () => void;
  /** آخر عنصر اختاره المستخدم، ورابط صفحته */
  picked?: { element: BrowserElement; url: string };
  /** المختار قبل آخر حفظ من المحرر البصري */
  unsettled?: BrowserElement | undefined;
  /** تسجيل خطوات المستخدم لاختبار. typing = كتب في حقل وما سجلنا قيمته بعد */
  record?: { draft: PageTestDraft; typing: boolean; queue: Promise<unknown>; down?: { x: number; y: number }; stopping?: Promise<PageTestDraft> };
}

export interface BrowserOpen {
  url: string;
  width: number;
  height: number;
  scale: number;
  mobile: boolean;
  search?: SearchEngine;
  /** بدونها: مثل ما هي مفتوحة الحين */
  window?: boolean;
}

/** أداة الوكيل كلها، ومع خطوات */
const AGENT_MS = 45_000;
const AGENT_STEPS_MS = 90_000;
/** الوكيل فتحه وما أحد يشوفه: حجم كمبيوتر عادي */
const AGENT_SIZE = { width: 1280, height: 800, scale: 2, mobile: false };
const MAX_PAGE_TEXT = 3000;
/** أطول صورة للمقارنة */
const MAX_SHOT_HEIGHT = 4000;

export interface AgentPage {
  url: string;
  title: string;
  width: number;
  height: number;
  mobile: boolean;
  steps?: StepsResult;
  text: string;
  dialogs: string[];
  /** أخطاء الصفحة وطلباتها الفاشلة */
  problems: string[];
  /** طلب نحفظ «قبل»: انحفظت، أو المستخدم مثبّت صورته */
  before?: "saved" | "kept";
  blocked?: string;
  image: string;
}

/** موقع واحد: google.com وwww.google.com، بـ http أو https */
export const siteOf = (url: string) => new URL(url).host.toLowerCase().replace(/^www\./, "");

/** «localhost:3000» أو «3000» أو «google.com» بدل العنوان الكامل */
export function normalizeAddress(raw: string): string {
  const t = raw.trim();
  if (/^\d{2,5}(\/|$)/.test(t)) return `http://localhost:${t}`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t;
  // المواقع العامة https، والمحلية (وعناوين الشبكة بالأرقام) http
  return /^(?!\d+(?:\.\d+){3}(?:[:/]|$))[^/:\s]+\.[a-z]{2,}(?:[:/?#]|$)/i.test(t) && previewUrlProblem(`http://${t}`) ? `https://${t}` : `http://${t}`;
}

const NO_BROWSER = "لم نعثر على Chrome أو Brave أو Edge على هذا الجهاز.";

/** امتدادات ملفات تشبه أسماء المواقع: «node.js» و«index.html» بحث، مو موقع */
const FILE_NAME = /^[^/:?#]+\.(?:[cm]?[jt]sx?|json|html?|css|scss|xml|ya?ml|toml|vue|svelte|php|exe|dll|txt|csv|env|lock|log)$/i;

/** اللي كتبه المستخدم عنوان؟ غيره ينبحث عنه. كلمة وحدة بدون منفذ («react») بحث، مثل المتصفحات */
export function looksLikeAddress(raw: string): boolean {
  const t = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^\d{2,5}(\/|$)/.test(t)) return true;
  if (/\s/.test(t) || FILE_NAME.test(t)) return false;
  return /^(?:localhost|\[[0-9a-f:]+\]|\d{1,3}(?:\.\d{1,3}){3}|(?:[^\s/:?#@.]+\.)+[a-z][a-z0-9-]*[a-z])(?::\d{1,5})?(?:[/?#]|$)/i.test(t) || /^[a-z][a-z0-9-]*:\d{2,5}(?:[/?#]|$)/i.test(t);
}

export const searchUrl = (text: string, engine: SearchEngine = DEFAULT_SEARCH) => SEARCH_ENGINES[engine].url + encodeURIComponent(text.trim());

export class BrowserManager {
  /** النافذة الحقيقية المشتركة، وتبويباتها المستخدمة */
  private shared: Promise<RunningBrowser & { kind: string }> | null = null;
  private readonly tabs = new Set<string>();
  private readonly entries = new Map<string, Entry>();
  /** محادثات متصفحها قاعد يشتغل */
  private readonly starting = new Set<string>();
  /** الموقع الخارجي اللي وافق عليه المستخدم لنداء الوكيل الحالي */
  private readonly agentSite = new Map<string, string>();

  constructor(private readonly opts: { emit: (e: ServerEvent) => void; browser?: () => string | null; windowBrowser?: () => Promise<InstalledBrowser | null>; windowFlags?: string[]; idleMs?: number }) {}

  private publish(e: Entry) {
    // قبل ما يجهز حالته ناقصة
    if (!e.gone && this.entries.get(e.sessionId) === e) this.opts.emit({ type: "browser-state", sessionId: e.sessionId, state: { ...e.state } });
  }

  private send(e: Entry, method: string, params: Record<string, unknown> = {}) {
    return e.run.cdp.send(method, params, e.page);
  }

  /** عنوان الصفحة المفتوحة؛ null = المتصفح مقفول */
  address(sessionId: string): string | null {
    return this.entries.get(sessionId)?.state.url ?? null;
  }

  /** العنصر اللي اختاره المستخدم، لو الصفحة هي نفسها */
  picked(sessionId: string): { element: BrowserElement; url: string } | null {
    const e = this.entries.get(sessionId);
    return e?.picked && e.picked.url === e.state.url ? e.picked : null;
  }

  private window(): Promise<RunningBrowser & { kind: string }> {
    return (this.shared ??= (async () => {
      const found = await (this.opts.windowBrowser ?? windowBrowser)();
      if (!found) throw new Error(NO_BROWSER);
      // ملف تعريف لكل متصفح: ملف Chrome ما ينفتح صح في Brave
      const run = await startBrowser(found.file, undefined, this.opts.windowFlags ?? [], path.join(userDataDir(), "browser-profile", found.kind.toLowerCase()));
      const forget = () => {
        this.shared = null;
        this.tabs.clear();
        for (const e of [...this.entries.values()]) if (e.state.window) this.drop(e);
        void run.stop();
      };
      run.closed.then(forget, forget);
      log.info("فُتحت نافذة المتصفح", { data: { browser: found.kind } });
      return { ...run, kind: found.kind };
    })().catch((err) => {
      this.shared = null;
      log.warn("لم تُفتح نافذة المتصفح", { err });
      throw (err as Error).message === NO_BROWSER ? err : new Error("لم تُفتح نافذة المتصفح. حاول مرة أخرى.");
    }));
  }

  /** تبويب في النافذة المشتركة: إيقافه يقفل التبويب بس */
  private async tab(): Promise<{ run: RunningBrowser; targetId: string; kind: string }> {
    const win = await this.window();
    const { targetInfos } = (await win.cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
    // النافذة تبدأ بتبويب فاضي: نستخدمه بدل ما يبقى
    let targetId = targetInfos.find((t) => t.type === "page" && t.url === "about:blank" && !this.tabs.has(t.targetId))?.targetId;
    if (targetId) this.tabs.add(targetId);
    else {
      targetId = ((await win.cdp.send("Target.createTarget", { url: "about:blank" })) as { targetId: string }).targetId;
      this.tabs.add(targetId);
    }
    const id = targetId;
    const stop = async () => {
      if (this.tabs.delete(id)) await win.cdp.send("Target.closeTarget", { targetId: id }).catch(() => {});
    };
    return { run: { cdp: win.cdp, closed: win.closed, disconnect: () => {}, stop }, targetId: id, kind: win.kind };
  }

  /** نافذة مصغّرة ما تنرسم، ومقاسها يغيّره المستخدم */
  private async showWindow(e: Entry) {
    const { windowId, bounds } = (await this.send(e, "Browser.getWindowForTarget").catch(() => e.run.cdp.send("Browser.getWindowForTarget", { targetId: e.target }))) as { windowId: number; bounds: { windowState?: string } };
    if (bounds.windowState === "minimized") await e.run.cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    await this.send(e, "Page.bringToFront");
  }

  /** الوكيل يستخدم نفس الصفحة اللي قدام المستخدم. الموافقة على الخطوات قبل ما نوصل هنا؛ يرمي برسالة إنجليزية */
  async agent(sessionId: string, o: { url?: string; site?: string; steps?: readonly PreviewStep[]; saveBefore?: boolean; signal: AbortSignal }): Promise<AgentPage> {
    const known = this.entries.get(sessionId);
    if (known?.agent) throw new Error("Another browser call is still running in this session.");
    if (known?.state.dialog) throw new Error("The page is showing a message that the user has to answer first.");
    if (!known && !o.url) throw new Error("The browser is closed. Pass url to open a page.");
    const limit = o.steps?.length ? AGENT_STEPS_MS : AGENT_MS;
    const deadline = Date.now() + limit;
    let stopped = false;
    let stop = () => {};
    // صفحة معلّقة (حلقة لا تنتهي) ما ترد على شي: نطلع بالمهلة، والصفحة تبقى للمستخدم
    const gaveUp = new Promise<never>((_, reject) => {
      stop = () => {
        stopped = true;
        reject(new Error(o.signal.aborted ? "Cancelled." : `The page did not finish within ${limit / 1000}s.`));
      };
    });
    gaveUp.catch(() => {});
    const timer = setTimeout(stop, limit);
    o.signal.addEventListener("abort", stop, { once: true });
    let e = known;
    if (o.site) this.agentSite.set(sessionId, o.site);
    try {
      if (!e) {
        await Promise.race([this.open(sessionId, { url: o.url!, ...AGENT_SIZE }, true), gaveUp]);
        e = this.entries.get(sessionId);
        if (!e) throw new Error("The browser closed.");
      } else {
        this.startAgent(e);
        if (o.url) await Promise.race([this.navigate(e, normalizeAddress(o.url)), gaveUp]);
      }
      const page = await Promise.race([this.agentRun(e, o, () => Math.max(0, deadline - Date.now()), () => stopped), gaveUp]);
      log.info("استخدم الوكيل المتصفح المدمج", { data: { sessionId, steps: o.steps?.length ?? 0, problems: page.problems.length } });
      return page;
    } finally {
      clearTimeout(timer);
      o.signal.removeEventListener("abort", stop);
      this.agentSite.delete(sessionId);
      e ??= this.entries.get(sessionId);
      if (e) {
        delete e.agent;
        delete e.state.agent;
        this.publish(e);
        if (!e.viewing) this.rest(e);
      }
    }
  }

  /** بداية دور الوكيل: نصوّر الصفحة المفتوحة عشان نقارنها بعد ما يعدّل. صورة ثبّتها المستخدم تبقى */
  turnStart(sessionId: string) {
    const e = this.entries.get(sessionId);
    if (!e || e.state.window || e.before?.by === "user" || e.state.error || e.state.dialog || e.state.loading) return;
    this.shoot(e, "turn").then((shot) => {
      if (e.before?.by !== "user") e.before = shot;
    }, () => {});
  }

  /** صورة الصفحة كاملة بعرض محدد (عرضها الحالي لو ما انحدد) */
  private shoot(e: Entry, by: BrowserShot["by"], like?: { width: number; mobile: boolean }): Promise<BrowserShot> {
    const run = e.shots.then(async () => {
      const width = like?.width ?? e.state.width;
      const mobile = like?.mobile ?? e.state.mobile;
      const other = width !== e.state.width || mobile !== e.state.mobile;
      const url = e.state.url;
      try {
        if (other) {
          e.hold = true;
          await this.metrics(e, { width, height: e.state.height, mobile });
          await new Promise((r) => setTimeout(r, 300));
        }
        const { cssContentSize } = (await this.send(e, "Page.getLayoutMetrics")) as { cssContentSize: { height: number } };
        const height = Math.min(MAX_SHOT_HEIGHT, Math.max(1, Math.ceil(cssContentSize.height)));
        const r = (await this.send(e, "Page.captureScreenshot", { format: "jpeg", quality: 80, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 / e.scale } })) as { data: string };
        return { data: r.data, width, height, mobile, url, at: Date.now(), by };
      } finally {
        if (other) {
          // بالمقاس الحالي: المستخدم ممكن غيّره وإحنا نصوّر
          await this.metrics(e, e.state).catch(() => {});
          e.hold = false;
          await this.cast(e, true).catch(() => {});
        }
      }
    });
    e.shots = run.catch(() => {});
    return run;
  }

  private async compare(e: Entry, how: "before" | "compare", reload = false) {
    if (e.state.window) return;
    if (e.agent) throw new Error("الوكيل يستخدم الصفحة الآن. انتظر حتى ينتهي ثم قارن.");
    // رسالة الصفحة توقفها، فالتصوير يعلّق
    const waiting = () => {
      if (e.state.dialog) throw new Error("الصفحة تعرض رسالة. ردّ عليها أولاً ثم قارن.");
    };
    waiting();
    if (reload) {
      const loaded = new Promise<void>((resolve) => {
        const off = e.run.cdp.on((m, _p, sid) => {
          if (sid !== e.page || m !== "Page.loadEventFired") return;
          off();
          resolve();
        });
        setTimeout(() => {
          off();
          resolve();
        }, 15_000).unref();
      });
      await this.send(e, "Page.reload", { ignoreCache: true });
      await loaded;
      await new Promise((r) => setTimeout(r, 500));
      waiting();
    }
    if (e.state.error) throw new Error("لم تُفتح الصفحة، فلا يمكن تصويرها.");
    const before = how === "compare" ? e.before : undefined;
    const shot = await this.shoot(e, "user", before);
    if (!before) e.before = shot;
    this.opts.emit({ type: "browser-compare", sessionId: e.sessionId, before: before ?? shot, after: before ? shot : null });
  }

  private startAgent(e: Entry) {
    e.agent = { accept: false, dialogs: [] };
    e.state.agent = true;
    clearTimeout(e.idle);
    this.publish(e);
  }

  private async agentRun(e: Entry, o: { url?: string; steps?: readonly PreviewStep[]; saveBefore?: boolean }, left: () => number, aborted: () => boolean): Promise<AgentPage> {
    const evaluate = async <T>(expression: string): Promise<T> => ((await this.send(e, "Runtime.evaluate", { expression, returnByValue: true })).result as { value: T }).value;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const loaded = async () => {
      const end = Date.now() + Math.min(20_000, Math.max(0, left() - 5000));
      while (Date.now() < end && !aborted() && !e.state.error && (e.state.loading || (await evaluate<string>("document.readyState").catch(() => "")) !== "complete")) await sleep(100);
    };
    if (e.state.window) await this.showWindow(e);
    await loaded();
    if (e.state.window) {
      const v = await evaluate<{ width: number; height: number; scale: number }>("({ width: innerWidth, height: innerHeight, scale: devicePixelRatio })");
      Object.assign(e.state, { width: v.width, height: v.height });
      e.scale = v.scale;
    }
    if (e.state.error) throw new Error(`Could not open ${e.state.url}: ${e.state.error}. Is the server running?`);
    if (o.url) await sleep(400);
    delete e.state.blocked;
    let before: AgentPage["before"];
    if (o.saveBefore && !e.state.window) {
      before = e.before?.by === "user" ? "kept" : "saved";
      if (before === "saved") e.before = await this.shoot(e, "agent");
    }
    // تصوير بمقاس ثاني يحرّك العناصر من تحت الضغطة
    await e.shots;
    const steps = o.steps?.length
      ? await runSteps({ cdp: e.run.cdp, sessionId: e.page, evaluate, left, aborted, origin: new URL(o.url ? normalizeAddress(o.url) : e.state.url).origin, setAcceptDialog: (v) => e.agent && (e.agent.accept = v) }, o.steps)
      : undefined;
    if (steps) {
      await sleep(400);
      await loaded();
    }
    const m = await evaluate<{ title: string; url: string; text: string }>("({ title: document.title, url: location.href, text: (document.body?.innerText ?? '').replace(/[ \\t]+/g, ' ').replace(/\\n\\s*\\n+/g, '\\n').trim().slice(0, 12000) })");
    const v = ((await this.send(e, "Page.getLayoutMetrics")) as { cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } }).cssVisualViewport;
    // نفس اللي يشوفه المستخدم، بكثافة 1: صورة أصغر للنموذج
    const shot = (await this.send(e, "Page.captureScreenshot", { format: "jpeg", quality: 70, clip: { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale: 1 / e.scale } })) as { data: string };
    const text = redactSecrets(m.text);
    return {
      url: m.url, title: m.title.slice(0, 200), width: e.state.width, height: e.state.height, mobile: e.state.mobile,
      ...(steps ? { steps } : {}),
      ...(before ? { before } : {}),
      text: text.length > MAX_PAGE_TEXT ? `${text.slice(0, MAX_PAGE_TEXT)}…` : text,
      dialogs: e.agent?.dialogs ?? [], problems: e.log.problems(), ...(e.state.blocked ? { blocked: e.state.blocked } : {}), image: shot.data,
    };
  }

  async open(sessionId: string, o: BrowserOpen, byAgent = false): Promise<void> {
    const url = byAgent || looksLikeAddress(o.url) ? normalizeAddress(o.url) : searchUrl(o.url, o.search);
    if (webUrlProblem(url)) throw new Error("العنوان غير صحيح. اكتب موقعاً مثل google.com أو عنواناً محلياً مثل localhost:3000.");
    const known = this.entries.get(sessionId);
    const inWindow = o.window ?? !!known?.state.window;
    if (known && inWindow !== !!known.state.window) {
      if (known.agent) throw new Error("الوكيل يستخدم الصفحة الآن. انتظر حتى ينتهي.");
      await this.close(sessionId);
    } else if (known) {
      if (known.state.window) await this.showWindow(known);
      else await this.resize(known, o);
      return this.navigate(known, url);
    }
    if (this.starting.has(sessionId)) throw new Error("جارٍ فتح المتصفح، انتظر لحظة.");
    if (!inWindow && [...this.entries.values()].filter((e) => !e.state.window).length + this.starting.size >= MAX_BROWSERS) throw new Error(`وصلت إلى الحد الأقصى: ${MAX_BROWSERS} متصفحات مفتوحة. أغلق واحداً في محادثة أخرى.`);
    const file = inWindow ? "" : this.opts.browser ? this.opts.browser() : findBrowser();
    if (file === null) throw new Error(NO_BROWSER);
    this.starting.add(sessionId);
    let run: RunningBrowser | undefined;
    try {
      // بث الصورة ياخذ كثافته من المتصفح نفسه، مو من محاكاة الشاشة
      const tab = inWindow ? await this.tab() : null;
      run = tab?.run ?? (await startBrowser(file, undefined, [`--force-device-scale-factor=${density(o.scale)}`]));
      const { cdp } = run;
      const { targetId } = tab ?? ((await cdp.send("Target.createTarget", { url: "about:blank" })) as { targetId: string });
      const { sessionId: page } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
      const pageLog = new PageLog({
        frame: targetId,
        // المخفي يوصله كل شي لما يرجع
        emit: (u) => this.entries.get(sessionId) === e && e.viewing && this.opts.emit({ type: "browser-log", sessionId, ...u }),
        body: async (requestId) => {
          const r = (await cdp.send("Network.getResponseBody", { requestId }, page)) as { body: string; base64Encoded: boolean };
          // رد بدون نوع محتوى يوصل base64 حتى لو كان نص
          const text = r.base64Encoded ? Buffer.from(r.body, "base64").toString("utf8") : r.body;
          return /[\0\uFFFD]/.test(text) ? "" : text;
        },
      });
      const e: Entry = {
        log: pageLog, sessionId, run, page, target: targetId, viewing: !byAgent, scale: 1, casting: false, castQueue: Promise.resolve(), shots: Promise.resolve(), lastFrame: 0,
        state: { url, title: "", loading: true, canBack: false, canForward: false, width: 0, height: 0, mobile: false, ...(tab ? { window: tab.kind } : {}) },
      };
      e.off = cdp.on((method, p, sid) => {
        if (sid === page) {
          e.log.handle(method, p);
          this.onEvent(e, method, p);
        }
        else if (!sid) this.onTarget(e, method, p);
      });
      // تبويبات النافذة تنقفل معها (window)؛ ربط كل تبويب بها يخليه في الذاكرة لين تنقفل
      if (!tab) run.closed.then(() => this.drop(e), () => this.drop(e));
      if (!tab) await cdp.send("Browser.setDownloadBehavior", { behavior: "deny" });
      await cdp.send("Target.setDiscoverTargets", { discover: true });
      await Promise.all([this.send(e, "Page.enable"), this.send(e, "Runtime.enable"), this.send(e, "Log.enable"), this.send(e, "Network.enable")]);
      await this.send(e, "Runtime.addBinding", { name: TITLE_BINDING, executionContextName: WORLD });
      await this.send(e, "Page.addScriptToEvaluateOnNewDocument", { source: WATCH_TITLE, worldName: WORLD });
      await Promise.all([this.send(e, "Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Request" }] })]);
      if (!tab) await this.resize(e, o);
      // انقفلت المحادثة أو التطبيق وهو يشتغل
      if (!this.starting.has(sessionId)) return void (await run.stop());
      this.entries.set(sessionId, e);
      if (byAgent) this.startAgent(e);
      else this.publish(e);
      if (tab) await this.showWindow(e);
      await this.cast(e);
      log.info("فُتح المتصفح المدمج", { data: { sessionId } });
      await this.navigate(e, url);
    } catch (err) {
      if (run && !this.entries.has(sessionId)) await run.stop();
      throw err;
    } finally {
      this.starting.delete(sessionId);
    }
  }

  private async navigate(e: Entry, url: string) {
    Object.assign(e.state, { url, loading: true, error: undefined, blocked: undefined });
    this.publish(e);
    const r = (await this.send(e, "Page.navigate", { url })) as { errorText?: string };
    if (r.errorText && r.errorText !== "net::ERR_ABORTED" && !e.state.blocked) {
      Object.assign(e.state, { loading: false, error: r.errorText });
      this.publish(e);
    }
  }

  private async resize(e: Entry, o: { width: number; height: number; scale: number; mobile: boolean }) {
    const width = clamp(o.width);
    const height = clamp(o.height);
    const scale = density(o.scale);
    Object.assign(e.state, { width, height, mobile: o.mobile });
    e.scale = scale;
    await this.metrics(e, e.state);
    if (this.entries.has(e.sessionId)) {
      this.publish(e);
      // حجم البث ينحدد وقت ما يبدأ
      await this.cast(e, true);
    }
  }

  private async metrics(e: Entry, o: { width: number; height: number; mobile: boolean }) {
    await this.send(e, "Emulation.setDeviceMetricsOverride", { width: o.width, height: o.height, deviceScaleFactor: e.scale, mobile: o.mobile });
    await this.send(e, "Emulation.setTouchEmulationEnabled", o.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  }

  private cast(e: Entry, restart = false): Promise<void> {
    if (e.state.window) return Promise.resolve();
    const run = e.castQueue.then(() => this.castNow(e, restart));
    e.castQueue = run.catch(() => {});
    return run;
  }

  private async castNow(e: Entry, restart: boolean) {
    if (e.viewing === e.casting && !(restart && e.casting)) return;
    if (e.casting) {
      e.casting = false;
      await this.send(e, "Page.stopScreencast");
    }
    if (!e.viewing) return;
    e.casting = true;
    await this.send(e, "Page.startScreencast", { format: "jpeg", quality: QUALITY, maxWidth: Math.round(e.state.width * e.scale), maxHeight: Math.round(e.state.height * e.scale) });
  }

  /** الواجهة تعرضه أو أخفته: بدون عرض ما نبث، وبعد مدة نقفله */
  async view(sessionId: string, on: boolean) {
    const e = this.entries.get(sessionId);
    if (!e) return void this.opts.emit({ type: "browser-state", sessionId, state: null });
    clearTimeout(e.idle);
    if (!on && !e.agent) this.rest(e);
    e.viewing = on;
    // نافذة انفتحت من جديد تحتاج أول صورة
    if (on) this.opts.emit({ type: "browser-log", sessionId, ...e.log.all() });
    await this.cast(e, on);
    this.publish(e);
  }

  /** ما أحد يستخدمه: ينقفل بعد مدة. النافذة يقفلها المستخدم */
  private rest(e: Entry) {
    clearTimeout(e.idle);
    if (e.state.window) return;
    e.idle = setTimeout(() => void this.close(e.sessionId), this.opts.idleMs ?? IDLE_MS).unref();
  }

  /** قواعد CSS اللي تحكم العنصر المختار في الصفحة، لكل خاصية */
  async rules(sessionId: string, props: readonly VisualProp[]): Promise<PageRule[]> {
    const e = this.entries.get(sessionId);
    if (!e || e.state.dialog || !props.length) return [];
    const r = await this.send(e, "Runtime.evaluate", { expression: rulesScript(props), returnByValue: true, timeout: 3000 }).catch(() => null);
    return cleanRules((r?.result as { value?: unknown } | undefined)?.value);
  }

  /** انحفظ التعديل: العنصر المختار صار بنصه الجديد. null = تراجع لما قبله */
  async settle(sessionId: string, edit: VisualEdit | null): Promise<void> {
    const e = this.entries.get(sessionId);
    if (!e?.picked) return;
    const { element } = e.picked;
    if (edit) {
      e.unsettled = element;
      if (edit.text !== undefined && element.visual) e.picked = { ...e.picked, element: { ...element, text: edit.text, visual: { ...element.visual, text: edit.text } } };
    } else if (e.unsettled) {
      e.picked = { ...e.picked, element: e.unsettled };
      e.unsettled = undefined;
    }
    if (!e.state.dialog) await this.send(e, "Runtime.evaluate", { expression: settleScript(!edit), returnByValue: true, timeout: 1000 }).catch(() => null);
  }

  /** يبدأ تسجيل خطوات المستخدم من الصفحة المفتوحة */
  recordStart(sessionId: string): PageTestDraft {
    const e = this.entries.get(sessionId);
    if (!e) throw new Error("المتصفح مغلق.");
    if (e.state.window) throw new Error("التسجيل داخل اللوحة فقط. أعد الصفحة من النافذة أولاً.");
    if (previewUrlProblem(e.state.url)) throw new Error("تسجيل الاختبارات للصفحات التي تعمل على جهازك فقط.");
    const draft: PageTestDraft = { url: e.state.url, steps: [], on: true, skipped: [], ...(e.state.mobile ? { mobile: true } : {}) };
    e.record = { draft, typing: false, queue: Promise.resolve() };
    return draft;
  }

  /** التسجيل الشغّال الحين؛ null = ما فيه */
  recording(sessionId: string): PageTestDraft | null {
    const d = this.entries.get(sessionId)?.record?.draft;
    return d ? { ...d, steps: [...d.steps] } : null;
  }

  /** يوقف التسجيل ويرجّع خطواته؛ null = ما فيه تسجيل */
  async recordStop(sessionId: string): Promise<PageTestDraft | null> {
    const e = this.entries.get(sessionId);
    const r = e?.record;
    if (!e || !r) return null;
    // ضغطتان على «إنهاء»: نفس النتيجة، وآخر حقل مكتوب ما يضيع
    return (r.stopping ??= (async () => {
      await r.queue.catch(() => {});
      await this.typed(e).catch(() => {});
      if (e.record === r) delete e.record;
      return { ...r.draft, on: false };
    })());
  }

  private note(e: Entry, step: PageTestStep) {
    const d = e.record?.draft;
    if (!d || d.steps.length >= MAX_TEST_STEPS) return;
    d.steps.push(step);
    this.opts.emit({ type: "page-test-draft", sessionId: e.sessionId, draft: { ...d, steps: [...d.steps] } });
  }
  private skip(e: Entry, what: PageTestDraft["skipped"][number]) {
    const d = e.record?.draft;
    if (d && !d.skipped.includes(what)) d.skipped.push(what);
  }

  private target(e: Entry, at: { x: number; y: number } | null) {
    return pickTarget(async <T>(expression: string) => ((await this.send(e, "Runtime.evaluate", { expression, returnByValue: true, timeout: 1000 })).result as { value: T }).value, at);
  }

  /** خلص الكتابة في حقل: خطوة وحدة بقيمته كلها، بدل كل حرف */
  private async typed(e: Entry) {
    if (!e.record?.typing) return;
    e.record.typing = false;
    const t = await this.target(e, null);
    if (!t) return;
    if (t.secret) return this.skip(e, "password");
    if (t.value === undefined) return;
    // ضغط الحقل قبل الكتابة فيه ما له داعي: الكتابة تحط المؤشر لحالها
    const last = e.record.draft.steps.at(-1);
    if (last?.action === "click" && last.target === t.target) e.record.draft.steps.pop();
    this.note(e, { action: "type", target: t.target, text: redactSecrets(t.value).slice(0, 2000) });
  }

  /** يسجّل الإجراء قبل ما يوصل للصفحة: بعده العنصر ممكن يختفي */
  private async watch(e: Entry, act: BrowserAct) {
    const r = e.record!;
    if (act.kind === "text") r.typing = true;
    else if (act.kind === "key" && act.event === "down") {
      const only = act.key === "Enter" || act.key === "Escape";
      // مسافة على زر أو مربع اختيار ضغط، مو كتابة
      const press = act.key === " " && !r.typing && (await this.target(e, null).catch(() => null))?.value === undefined;
      if (press) this.note(e, { action: "press", text: "Space" });
      else if (act.text && act.key !== "Enter") r.typing = true;
      else if (act.key === "Backspace" || act.key === "Delete") r.typing = true;
      else if (only) {
        if (act.key === "Enter" && (await this.target(e, null))?.area) return void (r.typing = true);
        await this.typed(e);
        this.note(e, { action: "press", text: act.key });
      } else if (act.key === "Tab") {
        await this.typed(e);
        this.note(e, { action: "press", text: "Tab" });
      } else if (/^(?:Arrow(?:Up|Down|Left|Right)|Home|End)$/.test(act.key)) {
        // داخل حقل نص تحرّك المؤشر بس، وغيره تختار (قائمة، خيارات)
        const t = await this.target(e, null);
        if (t?.value === undefined && !t?.secret) this.note(e, { action: "press", text: act.key });
      }
    } else if (act.kind === "mouse" && act.button === "left" && act.event === "down") {
      await this.typed(e);
      r.down = { x: act.x, y: act.y };
      if (act.clicks > 1) return;
      const t = await this.target(e, r.down);
      this.note(e, t ? { action: "click", target: t.target } : { action: "click", point: { x: act.x, y: act.y } });
    } else if (act.kind === "mouse" && act.event === "up" && r.down) {
      const far = Math.hypot(act.x - r.down.x, act.y - r.down.y) > 12;
      delete r.down;
      if (!far) return;
      // سحب: الضغطة اللي سجلناها مو ضغطة
      if (r.draft.steps.at(-1)?.action === "click") r.draft.steps.pop();
      this.skip(e, "drag");
    }
  }

  act(sessionId: string, act: BrowserAct): Promise<void> {
    const e = this.entries.get(sessionId);
    if (!e) return Promise.reject(new Error("المتصفح مغلق."));
    const r = e.record;
    if (!r || !["mouse", "text", "key"].includes(act.kind) || (act.kind === "mouse" && act.event === "move" && !act.held)) return this.perform(sessionId, act);
    // بالدور: الرفع ما يسبق الضغط اللي ينتظر اسم عنصره. فشل التسجيل ما يوقف الصفحة
    const run = r.queue.then(async () => {
      if (!e.state.dialog) await this.watch(e, act).catch((err) => log.warn("تعذّر تسجيل خطوة في المتصفح", { err }));
      await this.perform(sessionId, act);
    });
    r.queue = run.catch(() => {});
    return run;
  }

  private async perform(sessionId: string, act: BrowserAct) {
    const e = this.entries.get(sessionId);
    if (!e) throw new Error("المتصفح مغلق.");
    // النافذة يستخدمها المستخدم مباشرة
    if (e.state.window && !["reload", "back", "forward", "show", "dialog"].includes(act.kind)) return;
    switch (act.kind) {
      case "reload":
        // صفحة ما فتحت أصلاً: نرجع نطلب عنوانها
        if (e.state.error || e.state.blocked) return this.navigate(e, e.state.url);
        return void (await this.send(e, "Page.reload", { ignoreCache: true }));
      case "show":
        if (e.state.window) await this.showWindow(e);
        return;
      case "back":
      case "forward": {
        const h = (await this.send(e, "Page.getNavigationHistory")) as { currentIndex: number; entries: { id: number }[] };
        const next = h.entries[h.currentIndex + (act.kind === "back" ? -1 : 1)];
        if (next) await this.send(e, "Page.navigateToHistoryEntry", { entryId: next.id });
        return;
      }
      case "inspect": {
        // رسالة الصفحة توقفها، وصفحة معلّقة ما ترد: نرجع بدون عنصر بدل ما ننتظر
        const r = e.state.dialog ? null : await this.send(e, "Runtime.evaluate", { expression: inspectScript(act.x, act.y, act.pick), returnByValue: true, timeout: 1000 }).catch(() => null);
        const element = cleanElement((r?.result as { value?: unknown } | undefined)?.value);
        if (act.pick) {
          e.picked = element ? { element, url: e.state.url } : undefined;
          e.unsettled = undefined;
        }
        return void this.opts.emit({ type: "browser-element", sessionId, element, picked: act.pick });
      }
      case "style": {
        const edit = act.edit === null ? null : cleanVisualEdit(act.edit);
        if (!e.picked || e.state.dialog) return;
        await this.send(e, "Runtime.evaluate", { expression: applyScript(edit), returnByValue: true, timeout: 1000 });
        return;
      }
      case "compare":
        return this.compare(e, "compare", act.reload);
      case "before":
        return this.compare(e, "before");
      case "resize":
        return this.resize(e, act);
      case "dialog":
        if (!e.state.dialog) return;
        await this.send(e, "Page.handleJavaScriptDialog", { accept: act.accept, ...(act.text !== undefined ? { promptText: act.text } : {}) });
        return;
      case "mouse":
        await this.send(e, "Input.dispatchMouseEvent", {
          type: act.event === "down" ? "mousePressed" : act.event === "up" ? "mouseReleased" : "mouseMoved",
          x: act.x, y: act.y, button: act.event === "move" && !act.held ? "none" : act.button, buttons: act.held ? 1 : 0, clickCount: act.clicks, modifiers: act.mods,
        });
        return;
      case "wheel":
        await this.send(e, "Input.dispatchMouseEvent", { type: "mouseWheel", x: act.x, y: act.y, deltaX: act.dx, deltaY: act.dy, modifiers: act.mods });
        return;
      case "text":
        await this.send(e, "Input.insertText", { text: act.text });
        return;
      case "key":
        await this.send(e, "Input.dispatchKeyEvent", {
          type: act.event === "up" ? "keyUp" : act.text ? "keyDown" : "rawKeyDown", key: act.key, code: act.code, windowsVirtualKeyCode: act.keyCode, modifiers: act.mods,
          ...(act.text && act.event === "down" ? { text: act.text } : {}),
        });
    }
  }

  /** النوافذ الجديدة تنقفل: صفحة وحدة لكل محادثة. في النافذة الحقيقية تبويبات المستخدم له، ونقفل اللي فتحه الوكيل بس */
  private onTarget(e: Entry, method: string, p: Record<string, unknown>) {
    if (method === "Target.targetDestroyed" && e.state.window && p.targetId === e.target) return this.drop(e);
    if (method !== "Target.targetCreated") return;
    const t = p.targetInfo as { targetId: string; type: string; openerId?: string };
    if (t.type === "page" && t.targetId !== e.target && (!e.state.window || (e.agent && t.openerId === e.target))) e.run.cdp.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {});
  }

  private onEvent(e: Entry, method: string, p: Record<string, unknown>) {
    const quiet = (r: Promise<unknown>) => void r.catch(() => {});
    if (method === "Page.screencastFrame") {
      const wait = Math.max(0, e.lastFrame + FRAME_GAP_MS - Date.now());
      e.lastFrame = Date.now() + wait;
      if (e.viewing && !e.hold) this.opts.emit({ type: "browser-frame", sessionId: e.sessionId, data: p.data as string });
      // المتصفح ما يرسل الصورة الجاية لين نأكد هذي
      setTimeout(() => quiet(this.send(e, "Page.screencastFrameAck", { sessionId: p.sessionId })), wait);
    } else if (method === "Runtime.bindingCalled" && p.name === TITLE_BINDING) {
      const title = String(p.payload).slice(0, 200);
      if (title === e.state.title) return;
      e.state.title = title;
      this.publish(e);
    } else if (method === "Fetch.requestPaused") {
      const url = (p.request as { url: string }).url;
      const outside = p.frameId === e.target && url !== "about:blank" && this.outside(e, url);
      if (!outside) return quiet(this.send(e, "Fetch.continueRequest", { requestId: p.requestId }));
      quiet(this.send(e, "Fetch.failRequest", { requestId: p.requestId, errorReason: "Aborted" }));
      this.block(e, url);
    } else if (method === "Page.windowOpen") {
      if (e.state.window && !e.agent) return;
      // رابط يفتح نافذة جديدة: نفتحه في نفس الصفحة، والنافذة الجديدة يقفلها onTarget
      const url = String(p.url ?? "");
      if (this.outside(e, url)) this.block(e, url);
      else quiet(this.navigate(e, url));
    } else if (method === "Page.javascriptDialogOpening" && e.agent) {
      const accept = e.agent.accept || p.type === "alert" || p.type === "beforeunload";
      if (e.agent.dialogs.length < 10) e.agent.dialogs.push(`${String(p.type)} dialog ${accept ? "accepted" : "dismissed"}: ${redactSecrets(String(p.message ?? "").slice(0, 300))}`);
      quiet(this.send(e, "Page.handleJavaScriptDialog", { accept }));
    } else if (method === "Page.javascriptDialogOpening") {
      e.state.dialog = { kind: String(p.type) as NonNullable<BrowserState["dialog"]>["kind"], message: String(p.message ?? "").slice(0, 2000), ...(p.defaultPrompt ? { value: String(p.defaultPrompt) } : {}) };
      this.publish(e);
    } else if (method === "Page.javascriptDialogClosed") {
      delete e.state.dialog;
      this.publish(e);
    } else if (method === "Page.frameStartedLoading" && p.frameId === e.target) {
      e.state.loading = true;
      this.publish(e);
    } else if (method === "Page.frameNavigated" && !(p.frame as { parentId?: string }).parentId) {
      const f = p.frame as { url: string; unreachableUrl?: string };
      // رابط أو تحويلة لموقع ما فتح: نبيّن عنوانه وخطأه بدل ما يبقى العنوان القديم
      if (f.unreachableUrl) Object.assign(e.state, { url: f.unreachableUrl, error: e.state.error ?? "net::ERR_FAILED" });
      else if (f.url !== "about:blank") Object.assign(e.state, { url: f.url, error: undefined, blocked: undefined });
      quiet(this.refresh(e));
    } else if ((method === "Page.navigatedWithinDocument" && p.frameId === e.target)) {
      e.state.url = String(p.url);
      quiet(this.refresh(e));
    } else if (method === "Page.frameStoppedLoading" && p.frameId === e.target) {
      e.state.loading = false;
      quiet(this.refresh(e));
    } else if (method === "Inspector.targetCrashed") {
      Object.assign(e.state, { loading: false, error: "crashed" });
      this.publish(e);
    }
  }

  /** المستخدم يفتح أي موقع. وقت نداء الوكيل: المحلي، والموقع اللي وافق عليه المستخدم بس */
  private outside(e: Entry, url: string): boolean {
    if (webUrlProblem(url)) return true;
    return !!e.agent && !!previewUrlProblem(url) && siteOf(url) !== this.agentSite.get(e.sessionId);
  }

  private block(e: Entry, url: string) {
    // http/https بس: الرابط ينعرض كزر يفتح متصفح المستخدم
    Object.assign(e.state, { loading: false, ...(/^https?:\/\//i.test(url) ? { blocked: url.slice(0, 2000) } : {}) });
    this.publish(e);
  }

  private async refresh(e: Entry) {
    const h = (await this.send(e, "Page.getNavigationHistory")) as { currentIndex: number; entries: { url: string; title: string }[] };
    const real = (i: number) => !!h.entries[i] && h.entries[i]!.url !== "about:blank";
    Object.assign(e.state, { title: (h.entries[h.currentIndex]?.title ?? "").slice(0, 200), canBack: real(h.currentIndex - 1), canForward: real(h.currentIndex + 1) });
    this.publish(e);
  }

  /** انقفل المتصفح أو طاح */
  private drop(e: Entry) {
    if (e.gone) return;
    clearTimeout(e.idle);
    e.off?.();
    e.log.stop();
    if (this.entries.get(e.sessionId) === e) this.entries.delete(e.sessionId);
    e.gone = true;
    this.opts.emit({ type: "browser-state", sessionId: e.sessionId, state: null });
    void e.run.stop();
  }

  async close(sessionId: string) {
    this.starting.delete(sessionId);
    const e = this.entries.get(sessionId);
    if (!e) return;
    this.drop(e);
    await e.run.stop();
  }

  async closeAll() {
    this.starting.clear();
    const win = await this.shared?.catch(() => null);
    // النافذة تنقفل كلها مرة وحدة، وتحفظ تسجيلات الدخول
    if (win) await win.stop();
    await Promise.all([...this.entries.keys()].map((id) => this.close(id)));
  }
}
