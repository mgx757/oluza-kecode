import type { BrowserAct, BrowserState, ServerEvent } from "@kecode/shared";
import { findBrowser, previewUrlProblem, startBrowser, type RunningBrowser } from "./agentPreview.js";
import { PageLog } from "./browserLog.js";
import { scope } from "./log.js";

/**
 * المتصفح المدمج: Chrome أو Edge المثبّت يشتغل في الخلفية بملف تعريف مؤقت، ونبث صورة الصفحة للواجهة
 * ونمرر لها الضغط والكتابة (بروتوكول DevTools). الصفحة ما تدخل نافذة Kecode أبداً، فما توصل لرمز الاتصال.
 *
 * متصفح واحد لكل محادثة. الصفحة الرئيسية عناوين محلية بس (خادم التطوير)؛ أي انتقال لموقع خارجي يوقف
 * وينعرض رابطه، ويقدر المستخدم يفتحه في متصفحه. الصورة تنبث والواجهة تعرضها بس (view).
 */

const log = scope("server");

export const MAX_BROWSERS = 3;
/** ما أحد يشوفه: نقفله */
const IDLE_MS = 10 * 60_000;
/** أقل وقت بين صورتين (حوالي 20 في الثانية) */
const FRAME_GAP_MS = 50;
const QUALITY = 75;

/** عنوان الصفحة لما تغيّره بنفسها (ما فيه حدث له)؛ يشتغل في عالم معزول، فكود الصفحة ما يشوفه */
const WORLD = "kecode";
const TITLE_BINDING = "kecodeTitle";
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
  idle?: NodeJS.Timeout;
  gone?: boolean;
}

export interface BrowserOpen {
  url: string;
  width: number;
  height: number;
  scale: number;
  mobile: boolean;
}

/** «localhost:3000» أو «3000» بدل العنوان الكامل */
export function normalizeAddress(raw: string): string {
  const t = raw.trim();
  if (/^\d{2,5}(\/|$)/.test(t)) return `http://localhost:${t}`;
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`;
}

export class BrowserManager {
  private readonly entries = new Map<string, Entry>();
  /** محادثات متصفحها قاعد يشتغل */
  private readonly starting = new Set<string>();

  constructor(private readonly opts: { emit: (e: ServerEvent) => void; browser?: () => string | null; idleMs?: number }) {}

  private publish(e: Entry) {
    if (!e.gone) this.opts.emit({ type: "browser-state", sessionId: e.sessionId, state: { ...e.state } });
  }

  private send(e: Entry, method: string, params: Record<string, unknown> = {}) {
    return e.run.cdp.send(method, params, e.page);
  }

  async open(sessionId: string, o: BrowserOpen): Promise<void> {
    const url = normalizeAddress(o.url);
    if (previewUrlProblem(url)) throw new Error("المتصفح المدمج يفتح العناوين المحلية بس، مثل http://localhost:3000.");
    const known = this.entries.get(sessionId);
    if (known) {
      await this.resize(known, o);
      return this.navigate(known, url);
    }
    if (this.starting.has(sessionId)) throw new Error("المتصفح قاعد يفتح، انتظر لحظة.");
    if (this.entries.size + this.starting.size >= MAX_BROWSERS) throw new Error(`وصلت للحد الأقصى: ${MAX_BROWSERS} متصفحات مفتوحة. اقفل واحد في محادثة ثانية.`);
    const file = this.opts.browser ? this.opts.browser() : findBrowser();
    if (!file) throw new Error("ما لقينا Chrome أو Edge على هذا الجهاز.");
    this.starting.add(sessionId);
    let run: RunningBrowser | undefined;
    try {
      // بث الصورة ياخذ كثافته من المتصفح نفسه، مو من محاكاة الشاشة
      run = await startBrowser(file, undefined, [`--force-device-scale-factor=${density(o.scale)}`]);
      const { cdp } = run;
      const { targetId } = (await cdp.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
      const { sessionId: page } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
      const pageLog = new PageLog({
        frame: targetId,
        // المخفي يوصله كل شي لما يرجع
        emit: (u) => this.entries.get(sessionId) === e && e.viewing && this.opts.emit({ type: "browser-log", sessionId, ...u }),
        body: async (requestId) => {
          const r = (await cdp.send("Network.getResponseBody", { requestId }, page)) as { body: string; base64Encoded: boolean };
          return r.base64Encoded ? "" : r.body;
        },
      });
      const e: Entry = {
        log: pageLog, sessionId, run, page, target: targetId, viewing: true, casting: false, castQueue: Promise.resolve(), lastFrame: 0,
        state: { url, title: "", loading: true, canBack: false, canForward: false, width: 0, height: 0, mobile: false },
      };
      cdp.on((method, p, sid) => {
        if (sid === page) {
          e.log.handle(method, p);
          this.onEvent(e, method, p);
        }
        else if (!sid) this.onTarget(e, method, p);
      });
      run.closed.then(() => this.drop(e), () => this.drop(e));
      await cdp.send("Browser.setDownloadBehavior", { behavior: "deny" });
      await cdp.send("Target.setDiscoverTargets", { discover: true });
      await Promise.all([this.send(e, "Page.enable"), this.send(e, "Runtime.enable"), this.send(e, "Log.enable"), this.send(e, "Network.enable")]);
      await this.send(e, "Runtime.addBinding", { name: TITLE_BINDING, executionContextName: WORLD });
      await this.send(e, "Page.addScriptToEvaluateOnNewDocument", { source: WATCH_TITLE, worldName: WORLD });
      await Promise.all([this.send(e, "Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Request" }] })]);
      await this.resize(e, o);
      // انقفلت المحادثة أو التطبيق وهو يشتغل
      if (!this.starting.has(sessionId)) return void (await run.stop());
      this.entries.set(sessionId, e);
      this.publish(e);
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
    await this.send(e, "Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: o.mobile });
    await this.send(e, "Emulation.setTouchEmulationEnabled", o.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    Object.assign(e.state, { width, height, mobile: o.mobile });
    if (this.entries.has(e.sessionId)) {
      this.publish(e);
      // حجم البث ينحدد وقت ما يبدأ
      await this.cast(e, true);
    }
  }

  private cast(e: Entry, restart = false): Promise<void> {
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
    await this.send(e, "Page.startScreencast", { format: "jpeg", quality: QUALITY, maxWidth: e.state.width * 2, maxHeight: e.state.height * 2 });
  }

  /** الواجهة تعرضه أو أخفته: بدون عرض ما نبث، وبعد مدة نقفله */
  async view(sessionId: string, on: boolean) {
    const e = this.entries.get(sessionId);
    if (!e) return void this.opts.emit({ type: "browser-state", sessionId, state: null });
    clearTimeout(e.idle);
    if (!on) e.idle = setTimeout(() => void this.close(sessionId), this.opts.idleMs ?? IDLE_MS).unref();
    e.viewing = on;
    // نافذة انفتحت من جديد تحتاج أول صورة
    if (on) this.opts.emit({ type: "browser-log", sessionId, ...e.log.all() });
    await this.cast(e, on);
    this.publish(e);
  }

  async act(sessionId: string, act: BrowserAct) {
    const e = this.entries.get(sessionId);
    if (!e) throw new Error("المتصفح مقفول.");
    switch (act.kind) {
      case "reload":
        // صفحة ما فتحت أصلاً: نرجع نطلب عنوانها
        if (e.state.error || e.state.blocked) return this.navigate(e, e.state.url);
        return void (await this.send(e, "Page.reload", { ignoreCache: true }));
      case "back":
      case "forward": {
        const h = (await this.send(e, "Page.getNavigationHistory")) as { currentIndex: number; entries: { id: number }[] };
        const next = h.entries[h.currentIndex + (act.kind === "back" ? -1 : 1)];
        if (next) await this.send(e, "Page.navigateToHistoryEntry", { entryId: next.id });
        return;
      }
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

  /** النوافذ الجديدة تنقفل: صفحة وحدة لكل محادثة */
  private onTarget(e: Entry, method: string, p: Record<string, unknown>) {
    if (method !== "Target.targetCreated") return;
    const t = p.targetInfo as { targetId: string; type: string };
    if (t.type === "page" && t.targetId !== e.target) e.run.cdp.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {});
  }

  private onEvent(e: Entry, method: string, p: Record<string, unknown>) {
    const quiet = (r: Promise<unknown>) => void r.catch(() => {});
    if (method === "Page.screencastFrame") {
      const wait = Math.max(0, e.lastFrame + FRAME_GAP_MS - Date.now());
      e.lastFrame = Date.now() + wait;
      if (e.viewing) this.opts.emit({ type: "browser-frame", sessionId: e.sessionId, data: p.data as string });
      // المتصفح ما يرسل الصورة الجاية لين نأكد هذي
      setTimeout(() => quiet(this.send(e, "Page.screencastFrameAck", { sessionId: p.sessionId })), wait);
    } else if (method === "Runtime.bindingCalled" && p.name === TITLE_BINDING) {
      const title = String(p.payload).slice(0, 200);
      if (title === e.state.title) return;
      e.state.title = title;
      this.publish(e);
    } else if (method === "Fetch.requestPaused") {
      const url = (p.request as { url: string }).url;
      const outside = p.frameId === e.target && url !== "about:blank" && previewUrlProblem(url);
      if (!outside) return quiet(this.send(e, "Fetch.continueRequest", { requestId: p.requestId }));
      quiet(this.send(e, "Fetch.failRequest", { requestId: p.requestId, errorReason: "Aborted" }));
      this.block(e, url);
    } else if (method === "Page.windowOpen") {
      // رابط يفتح نافذة جديدة: نفتحه في نفس الصفحة، والنافذة الجديدة يقفلها onTarget
      const url = String(p.url ?? "");
      if (previewUrlProblem(url)) this.block(e, url);
      else quiet(this.navigate(e, url));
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
      if (!f.unreachableUrl && f.url !== "about:blank") Object.assign(e.state, { url: f.url, error: undefined, blocked: undefined });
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
    await Promise.all([...this.entries.keys()].map((id) => this.close(id)));
  }
}
