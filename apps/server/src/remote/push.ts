import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ENGINES, type PendingEdit, type PendingTool, type PushCommand, type PushPayload, type Reminder, type ServerEvent, type SessionInfo } from "@seework/shared";
import { scope } from "../log.js";
import { remoteDir, writePrivateFile } from "./devices.js";
import { createVapidKeys, parseSubscription, sendPush, validVapid, type PushSender, type PushSubscriptionData, type VapidKeys } from "./webPush.js";

const log = scope("remote");

/** قابلة للتبديل في الاختبارات */
export const pushTiming = {
  /** لو قررت من الكمبيوتر خلال هالمدة ما يوصل الجوال شي */
  requestDelayMs: 8_000,
  /** نهاية الدور ممكن يتبعها فحص أو إصلاح أو رسالة منتظرة */
  settleMs: 3_000,
  /** شغل أقصر من كذا المستخدم غالباً جالس يتابعه */
  minWorkMs: 30_000,
  /** صلاحية زر الموافقة في الإشعار */
  actionTtlMs: 30 * 60_000,
};

type Lang = "ar" | "en";
interface StoredPush extends PushSubscriptionData {
  lang: Lang;
  /** أزرار الموافقة والرفض في الإشعار (مطفّية لين يفعّلها المستخدم من الجوال) */
  actions: boolean;
}
interface PushFile {
  v: 1;
  vapid: VapidKeys;
  devices: Record<string, StoredPush>;
}

export interface PushDeps {
  /** الجهاز لسا مقترن والوصول البعيد شغّال */
  authorized(deviceId: string): boolean;
  session(id: string): { info(): SessionInfo; waiters: { has(id: string): boolean }; approve(id: string): unknown; reject(id: string): unknown } | undefined;
  send?: PushSender;
  dir?: string;
}

/** أطول نص نعرضه كامل. أطول منه ينقطع، وما نعطي زر موافقة على شي ما انعرض كله */
const MAX_TEXT = 180;
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").trim();

/**
 * وصف الطلب، وهل ينعرض كامل بحيث تنفع الموافقة عليه من الإشعار. الأوامر القصيرة بس: التعديل ما ينعرض محتواه،
 * والأمر اللي يشتغل في مجلد غير مجلد الجلسة أو له خيارات ثانية يحتاج البطاقة الكاملة.
 */
export function describeRequest(event: ServerEvent, lang: Lang, cwd: string): { text: string; complete: boolean } | null {
  const t = (ar: string, en: string) => (lang === "en" ? en : ar);
  const fit = (label: string, raw: string, complete: boolean) => {
    const text = clean(raw);
    // سطر جديد أو رموز اتجاه مخفية: النص المعروض مو نفس اللي بينشغّل
    const whole = complete && text === raw.trim() && text.length <= MAX_TEXT;
    return { text: `${label} ${text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text}`, complete: whole };
  };
  if (event.type === "tool-request") {
    const { tool, input } = event.request as PendingTool;
    if (typeof input.command === "string" && input.command.trim()) {
      const known = Object.keys(input).every((k) => ["command", "description", "timeout", "cwd"].includes(k)) && (input.cwd === undefined || input.cwd === cwd);
      const note = typeof input.description === "string" && input.description.trim() ? ` (${input.description.trim()})` : "";
      return fit(t("تشغيل:", "Run:"), input.command.trim() + note, known);
    }
    return { text: t(`استخدام أداة ${clean(tool).slice(0, 60)}`, `Use the ${clean(tool).slice(0, 60)} tool`), complete: false };
  }
  if (event.type === "edit-request") {
    const { more, ...first } = event.edit as PendingEdit;
    const files = [first, ...(more ?? [])];
    return fit(t("تعديل:", "Edit:"), files.map((f) => (f.movePath ? `${f.filePath} → ${f.movePath}` : f.filePath)).join(", "), false);
  }
  if (event.type === "question-request") return { ...fit(t("سؤال:", "Question:"), event.questions[0]?.question ?? "", false), complete: false };
  return null;
}

const engineName = (s: SessionInfo) => ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine;
const projectName = (s: SessionInfo) => (s.workspace.originalDir ?? s.cwd).split(/[\\/]/).filter(Boolean).at(-1) ?? "SeeWork";

/** اشتراكات الجوالات، ومتى نرسل لها، وأزرار الموافقة */
export class PushNotifier {
  private readonly file: string;
  private data: PushFile | null = null;
  /** مفاتيح جديدة ما انحفظت: تنحفظ قبل ما أي جوال يشترك عليها */
  private unsaved = false;
  private readonly send: PushSender;
  private readonly requests = new Map<string, NodeJS.Timeout>();
  /** رمز الزر ← الطلب. ينحذف مع أول استخدام، أو لما ينحل الطلب */
  private readonly actions = new Map<string, { deviceId: string; sessionId: string; requestId: string; expires: number; canApprove: boolean }>();
  private readonly work = new Map<string, { since: number; quiet: boolean; timer: NodeJS.Timeout | null }>();
  private stopped = false;

  constructor(private readonly deps: PushDeps) {
    this.file = path.join(deps.dir ?? remoteDir(), "push.json");
    this.send = deps.send ?? sendPush;
  }

  /** أوامر الجوال نفسه: كل جهاز يدير اشتراكه بس */
  async command(cmd: PushCommand, deviceId: string | undefined): Promise<ServerEvent> {
    if (!deviceId) throw new Error("تُفعَّل إشعارات الجوال من الجوال المربوط نفسه.");
    const data = this.load();
    if (this.unsaved) this.save();
    if (cmd.type === "push-subscribe") {
      const sub = parseSubscription(cmd.subscription);
      if (!sub) throw new Error("بيانات الإشعارات من المتصفح غير صالحة، أو خدمة إشعاراته غير مدعومة.");
      // نفس المتصفح انربط من جديد: الاشتراك للجهاز الجديد بس، عشان ما يوصل الإشعار مرتين
      for (const [id, d] of Object.entries(data.devices)) if (d.endpoint === sub.endpoint) delete data.devices[id];
      data.devices[deviceId] = { ...sub, lang: cmd.lang === "en" ? "en" : "ar", actions: cmd.actions === true };
      this.save();
      log.info("فُعّلت إشعارات جوال", { data: { deviceId, service: new URL(sub.endpoint).hostname, actions: cmd.actions === true } });
    } else if (cmd.type === "push-unsubscribe") {
      this.forget(deviceId);
    } else if (cmd.type === "push-test") {
      const sub = data.devices[deviceId];
      if (!sub) throw new Error("فعّل الإشعارات أولاً.");
      const r = await this.deliver(deviceId, sub, { title: "SeeWork", body: sub.lang === "en" ? "Notifications work on this phone." : "الإشعارات مفعّلة على هذا الجوال.", tag: "seework-test", test: true }, { ttlSec: 60, urgent: true });
      if (!r) throw new Error("لم يُرسل الإشعار. تأكد من أن الكمبيوتر متصل بالإنترنت، ثم عطّل الإشعارات وفعّلها.");
    }
    const mine = data.devices[deviceId];
    return { type: "push-info", publicKey: data.vapid.publicKey, subscribed: !!mine, actions: mine?.actions ?? false };
  }

  /** انسحبت صلاحية الجهاز أو أطفأ إشعاراته */
  forget(deviceId: string) {
    for (const [token, a] of this.actions) if (a.deviceId === deviceId) this.actions.delete(token);
    const data = this.load();
    if (!data.devices[deviceId]) return;
    delete data.devices[deviceId];
    try {
      this.save();
    } catch {
      // انكتب في السجل. الجهاز انحذف من الذاكرة، والسحب أو الإرسال اللي نادانا ما يوقف
    }
    log.info("عُطّلت إشعارات جوال", { data: { deviceId } });
  }

  /** زر في الإشعار. الرمز لمرة وحدة، والطلب لازم يكون لسا ينتظر والجهاز لسا مقترن */
  async act(token: unknown, approve: unknown): Promise<boolean> {
    if (typeof token !== "string" || typeof approve !== "boolean") return false;
    const a = this.actions.get(token);
    if (!a) return false;
    this.actions.delete(token);
    const s = this.deps.session(a.sessionId);
    if (approve && !a.canApprove) return false;
    if (a.expires < Date.now() || !s?.waiters.has(a.requestId) || !this.deps.authorized(a.deviceId) || !this.load().devices[a.deviceId]?.actions) return false;
    log.info("قرار من إشعار الجوال", { sessionId: a.sessionId, data: { deviceId: a.deviceId, approve } });
    try {
      await (approve ? s.approve(a.requestId) : s.reject(a.requestId));
      return true;
    } catch (err) {
      log.warn("لم يُنفَّذ قرار إشعار الجوال", { sessionId: a.sessionId, err });
      return false;
    }
  }

  onEvent(event: ServerEvent) {
    if (this.stopped) return;
    if (event.type === "edit-request" || event.type === "tool-request" || event.type === "question-request") {
      const id = event.type === "edit-request" ? event.edit.id : event.type === "tool-request" ? event.request.id : event.id;
      this.later(`${event.sessionId}:${id}`, () => this.notifyRequest(event, id));
    } else if (event.type === "approval-resolved") {
      this.settle(event.sessionId, event.id);
    } else if (event.type === "session") this.track(event.session);
  }

  stop() {
    this.stopped = true;
    for (const t of this.requests.values()) clearTimeout(t);
    for (const w of this.work.values()) if (w.timer) clearTimeout(w.timer);
    this.requests.clear();
    this.work.clear();
    this.actions.clear();
  }

  private later(key: string, fn: () => void) {
    const t = setTimeout(() => {
      this.requests.delete(key);
      fn();
    }, pushTiming.requestDelayMs);
    t.unref();
    this.requests.set(key, t);
  }

  private settle(sessionId: string, requestId: string) {
    const key = `${sessionId}:${requestId}`;
    const t = this.requests.get(key);
    if (t) clearTimeout(t);
    this.requests.delete(key);
    for (const [token, a] of this.actions) if (a.sessionId === sessionId && a.requestId === requestId) this.actions.delete(token);
  }

  private notifyRequest(event: ServerEvent, requestId: string) {
    const info = "sessionId" in event && event.sessionId ? this.deps.session(event.sessionId)?.info() : undefined;
    if (!info) return;
    for (const [token, a] of this.actions) if (a.expires < Date.now()) this.actions.delete(token);
    this.toAll({ ttlSec: pushTiming.actionTtlMs / 1000, urgent: true }, (sub, deviceId) => {
      const d = describeRequest(event, sub.lang, info.cwd);
      if (!d) return null;
      const token = sub.actions && event.type !== "question-request" ? randomBytes(32).toString("base64url") : undefined;
      if (token) this.actions.set(token, { deviceId, sessionId: info.id, requestId, expires: Date.now() + pushTiming.actionTtlMs, canApprove: d.complete });
      return {
        ...this.base(info),
        body: `${event.type === "question-request" ? (sub.lang === "en" ? "Needs your answer" : "ينتظر جوابك") : sub.lang === "en" ? "Needs your approval" : "يحتاج إلى موافقتك"}\n${d.text}`,
        ...(token ? { action: { token, ...(d.complete ? { approve: sub.lang === "en" ? "Approve" : "موافقة" } : {}), reject: sub.lang === "en" ? "Reject" : "رفض", failed: sub.lang === "en" ? "Your decision didn’t go through. Open SeeWork to decide." : "لم يصل قرارك. افتح SeeWork واتخذ القرار منه." } } : {}),
      };
    });
  }

  /** نهاية الشغل كله (مو كل دور)، وتنبيه «ممكن يكون معلّق» */
  private track(s: SessionInfo) {
    const busy = s.status === "running" || s.status === "awaiting-approval" || s.status === "awaiting-answer" || !!s.fix || !!s.checks;
    const w = this.work.get(s.id);
    if (busy) {
      const entry = w ?? { since: Date.now(), quiet: false, timer: null };
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
      const quiet = !!s.quietSince;
      if (quiet && !entry.quiet) this.toAll({ ttlSec: 3600, urgent: true }, (sub) => ({ ...this.base(s), body: sub.lang === "en" ? "May be stuck: nothing from the agent for a while." : "قد يكون معلّقاً: لم يصل شيء من الوكيل منذ فترة." }));
      entry.quiet = quiet;
      this.work.set(s.id, entry);
      return;
    }
    if (!w || w.timer) return;
    w.timer = setTimeout(() => {
      this.work.delete(s.id);
      const now = this.deps.session(s.id)?.info();
      if (!now || Date.now() - w.since < pushTiming.minWorkMs) return;
      this.toAll({ ttlSec: 6 * 3600, urgent: false }, (sub) => ({ ...this.base(now), body: finishedText(now, sub.lang) }));
    }, pushTiming.settleMs);
    w.timer.unref();
  }

  /** نتيجة فحوص طلب الدمج على GitHub (prWatch.ts). بوسم لحاله، فما تمسح إشعار نهاية الشغل */
  prChecks(s: SessionInfo, outcome: "passed" | "failed") {
    if (this.stopped) return;
    this.toAll({ ttlSec: 6 * 3600, urgent: outcome === "failed" }, (sub) => ({
      ...this.base(s),
      tag: `seework-pr-${s.id}`,
      body: outcome === "failed" ? (sub.lang === "en" ? "Pull request checks failed." : "فشلت فحوص طلب الدمج.") : sub.lang === "en" ? "Pull request checks passed." : "نجحت فحوص طلب الدمج.",
    }));
  }

  /** تذكير طلبه المستخدم. بلغته هو، مو لغة الجوال */
  reminder(r: Reminder) {
    if (this.stopped) return;
    this.toAll({ ttlSec: 24 * 3600, urgent: true }, () => ({ title: r.title.slice(0, 100), tag: `seework-reminder-${r.id}`, test: true, body: (r.detail ?? (r.lang === "en" ? "Reminder" : "تذكير")).slice(0, 200) }));
  }

  private base(s: SessionInfo) {
    return { title: `${engineName(s)} · ${projectName(s)}`.slice(0, 100), tag: `seework-${s.id}`, sessionId: s.id };
  }

  private toAll(opts: { ttlSec: number; urgent: boolean }, build: (sub: StoredPush, deviceId: string) => PushPayload | null) {
    const { devices } = this.load();
    for (const [deviceId, sub] of Object.entries(devices)) {
      if (!this.deps.authorized(deviceId)) continue;
      const payload = build(sub, deviceId);
      if (payload) void this.deliver(deviceId, sub, payload, opts);
    }
  }

  private async deliver(deviceId: string, sub: StoredPush, payload: PushPayload, opts: { ttlSec: number; urgent: boolean }): Promise<boolean> {
    const r = await this.send(sub, payload, this.load().vapid, opts);
    if (r.ok) return true;
    // عنوان الاشتراك سر للجهاز، فما ينكتب في السجل
    log.warn("لم يُرسل إشعار الجوال", { data: { deviceId, status: r.status ?? 0, gone: r.gone } });
    // الاشتراك ممكن تجدّد ونحن نرسل: نحذف نفسه بس
    if (r.gone && this.load().devices[deviceId]?.endpoint === sub.endpoint) this.forget(deviceId);
    return false;
  }

  private load(): PushFile {
    if (this.data) return this.data;
    let vapid: VapidKeys | null = null;
    const devices: PushFile["devices"] = Object.create(null) as PushFile["devices"];
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<PushFile>;
      if (validVapid(raw.vapid)) {
        vapid = raw.vapid;
        for (const [id, d] of Object.entries(raw.devices ?? {})) {
          const sub = parseSubscription({ endpoint: d?.endpoint, keys: { p256dh: d?.p256dh, auth: d?.auth } });
          if (sub) devices[id] = { ...sub, lang: d.lang === "en" ? "en" : "ar", actions: d.actions === true };
        }
      }
    } catch {
      // أول مرة، أو ملف تالف: مفاتيح جديدة والجوالات تشترك من جديد
    }
    this.unsaved = !vapid;
    this.data = { v: 1, vapid: vapid ?? createVapidKeys(), devices };
    return this.data;
  }

  private save() {
    try {
      writePrivateFile(this.file, JSON.stringify(this.load(), null, 1));
      this.unsaved = false;
    } catch (err) {
      log.error("تعذّر حفظ إشعارات الجوالات", { err });
      throw new Error("تعذّر حفظ إعداد الإشعارات على الكمبيوتر.");
    }
  }
}

function finishedText(s: SessionInfo, lang: Lang): string {
  const t = (ar: string, en: string) => (lang === "en" ? en : ar);
  if (s.status === "error") return t("توقف بخطأ.", "Stopped with an error.");
  if (s.limitHit) return t("توقف عند سقف التكلفة أو الوقت.", "Stopped at the cost or time limit.");
  if (s.lastChecks && !s.lastChecks.ok) return t("انتهى، وفيه فحوص فاشلة.", "Finished, with failing checks.");
  return t("انتهى وينتظرك.", "Finished and waiting for you.");
}
