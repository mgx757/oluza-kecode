import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { REMOTE_CLOSE, REMOTE_DEFAULT_PORT, REMOTE_LIMITS, WS_DEVICE_PREFIX, WS_PROTOCOL, offersResume, type Attachment, type PairingInfo, type RemoteDeviceInfo, type RemoteLimits, type RemoteStatus } from "@seework/shared";
import { clip, scope } from "../log.js";
import { ChallengeStore, parseDeviceProof, verifyDeviceSignature } from "./challenges.js";
import { DeviceStore, remoteDir, writePrivateFile, type StoredDevice } from "./devices.js";
import { RemoteListener, remoteAddress } from "./listener.js";
import { PairingManager } from "./pairing.js";
import type { PushSender } from "./webPush.js";
import { RemoteSetupError, RENEW_BEFORE_MS, TailscaleProvider, type TailnetInfo, type TailnetProvider } from "./tailnet.js";

const log = scope("remote");

/** فحص تجديد الشهادة */
const RENEW_CHECK_MS = 24 * 60 * 60_000;

export interface RemoteOptions {
  provider?: TailnetProvider;
  /** مجلد بناء الواجهة؛ null = ما فيه (التفعيل يرفض) */
  webRoot?: string | null;
  /** SEEWORK_REMOTE_PORT أو الافتراضي */
  port?: number;
  /** الاختبارات: عنوان ربط بدل عنوان Tailscale */
  bindHost?: string;
  limits?: Partial<RemoteLimits>;
  /** مجلد البيانات (الأجهزة والإعداد)؛ الافتراضي remote داخل مجلد البيانات */
  dir?: string;
  /** الاختبارات: بدل الإرسال الحقيقي لخدمة الإشعارات */
  pushSend?: PushSender;
}

/** هوية الاتصال: محلي (الرمز) أو جهاز بعيد مقترن */
export type ClientOrigin = { kind: "local" } | { kind: "remote"; deviceId: string; address: string };

/** يدوّر على مجلد بناء الواجهة: SEEWORK_WEB_ROOT، ثم apps/web/dist من src أو dist */
export function defaultWebRoot(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [process.env.SEEWORK_WEB_ROOT, path.resolve(here, "../../../web/dist"), path.resolve(here, "../../web/dist")].filter((x): x is string => !!x);
  return candidates.find((d) => existsSync(path.join(d, "index.html"))) ?? null;
}

interface Bucket {
  tokens: number;
  at: number;
  /** بداية التجاوز المستمر */
  overSince: number | null;
  /** آخر أمر انرفض بالمعدل */
  limitedAt: number;
}

/** ثانية بدون رفض = التجاوز انتهى (أمر يعدّي وسط السيل ما يصفّر العداد) */
const FLOOD_QUIET_MS = 1000;

/** حجم المرفقات بعد فك base64 (تقريب من الطول) */
const decodedBytes = (a: Attachment) => (typeof a?.dataBase64 === "string" ? Math.floor((a.dataBase64.length * 3) / 4) : 0);

/** سبب رفض مرفقات أمر من جهاز بعيد، أو null */
export function remoteAttachmentProblem(cmd: Record<string, unknown>, limits: Pick<RemoteLimits, "maxAttachmentBytes" | "maxAttachments">): string | null {
  const lists: unknown[] = [];
  if (Array.isArray(cmd.attachments)) lists.push(cmd.attachments);
  else if (cmd.attachments && typeof cmd.attachments === "object") lists.push(...Object.values(cmd.attachments as Record<string, unknown>));
  const all = lists.flatMap((l) => (Array.isArray(l) ? (l as Attachment[]) : []));
  if (!all.length) return null;
  if (all.length > limits.maxAttachments) return `من جهاز بعيد: ${limits.maxAttachments} مرفقات كحد أقصى في الرسالة.`;
  const total = all.reduce((n, a) => n + decodedBytes(a), 0);
  if (total > limits.maxAttachmentBytes) return `من جهاز بعيد: حجم المرفقات ${Math.round(limits.maxAttachmentBytes / (1024 * 1024))} ميجابايت كحد أقصى في الرسالة.`;
  return null;
}

export interface RemoteDeps {
  /** زر في إشعار الجوال */
  onPushAction?(token: unknown, approve: unknown): Promise<boolean>;
  /** انسحبت صلاحية جهاز */
  onRevoked?(deviceId: string): void;
  /** اتصال بعيد مصادَق: الخادم يعامله مثل أي اتصال، مع هويته */
  onConnection(ws: WebSocket, origin: ClientOrigin, resumes: boolean): void;
  /** حدث للاتصالات المحلية بس */
  broadcastLocal(event: { type: "remote-status"; status: RemoteStatus } | { type: "remote-pairing"; pairing: PairingInfo | null }): void;
}

/**
 * الوصول البعيد كله: الإعداد (remote.json)، والأجهزة، والإقران، والمستمع، والاتصالات البعيدة.
 * مطفّي = ما فيه أي مستمع غير المحلي.
 */
export class RemoteAccess {
  readonly limits: RemoteLimits;
  readonly devices: DeviceStore;
  readonly pairing: PairingManager;
  private readonly challenges: ChallengeStore;
  private readonly provider: TailnetProvider;
  private readonly configFile: string;
  private readonly port: number;
  private enabled = false;
  private state: RemoteStatus["state"] = "off";
  private problem: RemoteStatus["problem"];
  private message: string | undefined;
  private listener: RemoteListener | null = null;
  private tailnet: TailnetInfo | null = null;
  private certExpiresAt: number | undefined;
  private renewTimer: ReturnType<typeof setInterval> | null = null;
  private readonly wss: WebSocketServer;
  /** اتصالات كل جهاز */
  private readonly sockets = new Map<string, Set<WebSocket>>();
  private readonly buckets = new Map<string, Bucket>();
  /** تسلسل التفعيل والإطفاء: عملية وحدة في كل مرة */
  private chain: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(private readonly deps: RemoteDeps, private readonly opts: RemoteOptions = {}) {
    this.limits = { ...REMOTE_LIMITS, ...opts.limits };
    const dir = opts.dir ?? remoteDir();
    this.configFile = path.join(dir, "remote.json");
    this.devices = new DeviceStore(dir);
    this.provider = opts.provider ?? new TailscaleProvider();
    this.port = opts.port ?? (Number(process.env.SEEWORK_REMOTE_PORT) || REMOTE_DEFAULT_PORT);
    this.challenges = new ChallengeStore(this.limits);
    this.pairing = new PairingManager(this.limits, (input, address) => this.devices.add(input, address));
    this.pairing.onChange((pairing) => {
      this.deps.broadcastLocal({ type: "remote-pairing", pairing });
      // جهاز جديد = قائمة الأجهزة تغيّرت
      if (pairing?.outcome === "approved") this.emitStatus();
    });
    this.wss = new WebSocketServer({ noServer: true, maxPayload: this.limits.maxPayload, handleProtocols: (p) => (p.has(WS_PROTOCOL) ? WS_PROTOCOL : false) });
    this.wss.on("error", (err) => log.error("خطأ في خادم WebSocket البعيد", { err }));
    this.enabled = this.readConfig();
  }

  /** عند تشغيل الخادم: لو كان مفعّل قبل، يرجع يشتغل (الفشل يظهر في الحالة، ما يوقف الخادم) */
  async restore(): Promise<void> {
    if (!this.enabled) return;
    log.info("كان الوصول البعيد مفعّلاً؛ جارٍ تشغيله");
    await this.serial(() => this.startListener());
  }

  status(): RemoteStatus {
    const online = (id: string) => this.sockets.get(id)?.size ?? 0;
    const devices: RemoteDeviceInfo[] = this.devices.list().map((d) => ({ id: d.id, name: d.name, kind: d.kind, createdAt: d.createdAt, ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}), ...(d.lastAddress ? { lastAddress: d.lastAddress } : {}), online: online(d.id) }));
    return {
      enabled: this.enabled,
      state: this.state,
      port: this.port,
      ...(this.state === "on" && this.listener ? { url: this.listener.origin } : {}),
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.message ? { message: this.message } : {}),
      ...(this.certExpiresAt ? { certExpiresAt: this.certExpiresAt } : {}),
      devices,
      connected: [...this.sockets.values()].reduce((n, s) => n + s.size, 0),
    };
  }

  /** عدد الاتصالات البعيدة المفتوحة */
  get connected() {
    return [...this.sockets.values()].reduce((n, s) => n + s.size, 0);
  }

  enable(): Promise<RemoteStatus> {
    return this.serial(async () => {
      this.enabled = true;
      this.writeConfig();
      log.info("فُعّل الوصول البعيد من الكمبيوتر");
      await this.startListener();
      return this.status();
    });
  }

  disable(): Promise<RemoteStatus> {
    return this.serial(async () => {
      this.enabled = false;
      this.writeConfig();
      await this.stopListener("عُطّل الوصول البعيد من الكمبيوتر");
      return this.status();
    });
  }

  startPairing(): PairingInfo {
    if (this.state !== "on" || !this.listener) throw new Error("شغّل الوصول البعيد أولاً.");
    return this.pairing.start(this.listener.origin);
  }

  /** يسحب صلاحية الجهاز: يحذف مفتاحه ويقطع كل اتصالاته فوراً */
  revoke(deviceId: string): void {
    const d = this.devices.get(deviceId);
    if (!d) throw new Error("الجهاز غير موجود (ربما سُحبت صلاحيته).");
    this.devices.remove(deviceId);
    const closed = this.closeDevice(deviceId, REMOTE_CLOSE.revoked, "سُحبت صلاحية الجهاز");
    this.buckets.delete(deviceId);
    this.deps.onRevoked?.(deviceId);
    log.info("سُحبت صلاحية جهاز", { data: { deviceId, closed } });
    this.emitStatus();
  }

  rename(deviceId: string, name: unknown): void {
    this.devices.rename(deviceId, name);
    this.emitStatus();
  }

  /** الجهاز لسا مقترن (كل أمر يتأكد: السحب يوقف الأوامر حتى قبل ما ينقفل الاتصال) */
  isAuthorized(deviceId: string): boolean {
    return this.enabled && this.state === "on" && !!this.devices.get(deviceId);
  }

  /** معدل الأوامر لكل جهاز (رصيد يتعبّى). flood = تجاوز مستمر: الاتصال ينقطع */
  allowCommand(deviceId: string, now = Date.now()): "ok" | "limited" | "flood" {
    const b = this.buckets.get(deviceId) ?? { tokens: this.limits.commandBurst, at: now, overSince: null, limitedAt: 0 };
    b.tokens = Math.min(this.limits.commandBurst, b.tokens + ((now - b.at) / 1000) * this.limits.commandsPerSec);
    b.at = now;
    this.buckets.set(deviceId, b);
    if (b.overSince !== null && now - b.limitedAt > FLOOD_QUIET_MS) b.overSince = null;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return "ok";
    }
    b.limitedAt = now;
    b.overSince ??= now;
    return now - b.overSince >= this.limits.floodDisconnectMs ? "flood" : "limited";
  }

  /** يقطع اتصالات جهاز (السيل أو السحب)؛ يرجع عددها */
  closeDevice(deviceId: string, code: number, reason: string): number {
    const set = this.sockets.get(deviceId);
    if (!set) return 0;
    const list = [...set];
    for (const ws of list) {
      try {
        ws.close(code);
      } catch {
        // مقفول أصلاً
      }
      // ما ننتظر رد الإغلاق: بعد لحظة يتقطع مهما صار
      setTimeout(() => ws.terminate(), 250).unref();
    }
    this.sockets.delete(deviceId);
    this.emitStatus();
    return list.length;
  }

  /** إيقاف الخادم كله: يقفل المستمع بدون ما يغيّر الإعداد المحفوظ */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.serial(() => this.stopListener("إيقاف الخادم", false));
    this.wss.close();
  }

  // ── داخلي ──

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private emitStatus() {
    this.deps.broadcastLocal({ type: "remote-status", status: this.status() });
  }

  private setState(state: RemoteStatus["state"], problem?: RemoteStatus["problem"], message?: string) {
    this.state = state;
    this.problem = problem;
    this.message = message;
    this.emitStatus();
  }

  private async startListener(): Promise<void> {
    if (this.stopped || this.listener) return;
    this.setState("starting");
    try {
      const webRoot = this.opts.webRoot === undefined ? defaultWebRoot() : this.opts.webRoot;
      if (!webRoot || !existsSync(path.join(webRoot, "index.html"))) throw new RemoteSetupError("no-web-build", "لا توجد نسخة مبنية من الواجهة (pnpm build). الوصول البعيد يقدّم الواجهة المبنية فقط.");
      const info = await this.provider.status();
      const tls = await this.provider.certificate(info);
      if (!this.enabled || this.stopped) return this.setState("off");
      const listener = new RemoteListener({
        bindHost: this.opts.bindHost ?? info.ip,
        port: this.port,
        dnsName: info.dnsName,
        tls,
        webRoot,
        challenges: this.challenges,
        pairing: this.pairing,
        onPushAction: (token, approve) => this.deps.onPushAction?.(token, approve) ?? Promise.resolve(false),
        onUpgrade: (req, socket, head) => this.upgrade(req, socket, head, info),
      });
      try {
        await listener.start();
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "EADDRINUSE" || code === "EACCES") throw new RemoteSetupError("port-busy", `المنفذ ${this.port} مستخدم. غيّره بـ SEEWORK_REMOTE_PORT.`);
        throw err;
      }
      this.listener = listener;
      this.tailnet = info;
      this.certExpiresAt = tls.expiresAt;
      this.renewTimer = setInterval(() => void this.renew(), RENEW_CHECK_MS);
      this.renewTimer.unref();
      log.info("الوصول البعيد يعمل", { data: { host: info.dnsName, ip: this.opts.bindHost ?? info.ip, port: this.port, certExpiresAt: new Date(tls.expiresAt).toISOString() } });
      this.setState("on");
    } catch (err) {
      const problem = err instanceof RemoteSetupError ? err.problem : "failed";
      const message = err instanceof RemoteSetupError ? err.message : `تعذّر تشغيل الوصول البعيد: ${clip((err as Error).message, 200)}`;
      log.warn("تعذّر تشغيل الوصول البعيد", { data: { problem, reason: clip(message, 200) } });
      this.setState("error", problem, message);
    }
  }

  private async stopListener(reason: string, emit = true): Promise<void> {
    if (this.renewTimer) clearInterval(this.renewTimer);
    this.renewTimer = null;
    let closed = 0;
    for (const id of [...this.sockets.keys()]) closed += this.closeDevice(id, REMOTE_CLOSE.disabled, reason);
    this.challenges.clear();
    this.pairing.reset();
    this.buckets.clear();
    const listener = this.listener;
    this.listener = null;
    this.tailnet = null;
    this.certExpiresAt = undefined;
    if (listener) {
      await listener.stop();
      log.info("أُغلق المستمع البعيد", { data: { reason, closed } });
    }
    if (emit) this.setState("off");
    else this.state = "off";
  }

  private async renew() {
    if (!this.listener || !this.tailnet || !this.certExpiresAt || this.certExpiresAt - Date.now() > RENEW_BEFORE_MS) return;
    try {
      const tls = await this.provider.certificate(this.tailnet);
      this.listener?.setTls(tls);
      this.certExpiresAt = tls.expiresAt;
      this.emitStatus();
    } catch (err) {
      log.warn("تعذّر تجديد شهادة الوصول البعيد", { data: { reason: clip((err as Error).message, 200) } });
    }
  }

  /** المصادقة عند الترقية: إثبات الجهاز في البروتوكول الفرعي، والـ challenge ينحذف مع أي محاولة */
  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, info: TailnetInfo) {
    const ip = remoteAddress(req);
    const refuse = (reason: string, deviceId?: string) => {
      log.warn("رُفض اتصال بعيد", { data: { reason, ip, ...(deviceId ? { deviceId } : {}) } });
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    };
    const header = req.headers["sec-websocket-protocol"];
    const list = (Array.isArray(header) ? header.join(",") : (header ?? "")).split(",").map((p) => p.trim());
    if (!list.includes(WS_PROTOCOL)) return refuse("بروتوكول ناقص");
    const proofs = list.filter((p) => p.startsWith(WS_DEVICE_PREFIX));
    const proof = proofs.length === 1 ? parseDeviceProof(proofs[0]!, WS_DEVICE_PREFIX) : null;
    if (!proof) return refuse("إثبات الجهاز ناقص أو خاطئ");
    // الـ challenge يروح قبل أي فحص ثاني: ما ينفع مرة ثانية مهما كانت النتيجة
    const fresh = this.challenges.consume(proof.challenge);
    const device = this.devices.get(proof.deviceId);
    if (!device) return refuse("جهاز غير مقترن أو مسحوب", proof.deviceId);
    if (!fresh) return refuse("challenge منتهي أو مستخدم", device.id);
    const host = `${info.dnsName}:${this.port}`;
    if (!verifyDeviceSignature(device.spki, proof.challenge, host, device.id, proof.signature)) return refuse("توقيع خاطئ", device.id);
    if ((this.sockets.get(device.id)?.size ?? 0) >= this.limits.maxConnectionsPerDevice) return refuse("اتصالات الجهاز تجاوزت الحد", device.id);
    this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, device, ip, offersResume(req.headers["sec-websocket-protocol"])));
  }

  private accept(ws: WebSocket, device: StoredDevice, ip: string, resumes: boolean) {
    // انسحب أو انطفى بين الفحص والترقية
    if (!this.isAuthorized(device.id)) return ws.close(REMOTE_CLOSE.revoked);
    const set = this.sockets.get(device.id) ?? new Set<WebSocket>();
    set.add(ws);
    this.sockets.set(device.id, set);
    this.devices.touch(device.id, ip);
    log.info("اتصل جهاز بعيد", { data: { deviceId: device.id, ip, connections: set.size } });
    ws.once("close", (code) => {
      const s = this.sockets.get(device.id);
      s?.delete(ws);
      if (s && !s.size) this.sockets.delete(device.id);
      if (this.devices.get(device.id)) this.devices.touch(device.id);
      log.info("انقطع جهاز بعيد", { data: { deviceId: device.id, code } });
      this.emitStatus();
    });
    this.deps.onConnection(ws, { kind: "remote", deviceId: device.id, address: ip }, resumes);
    this.emitStatus();
  }

  private readConfig(): boolean {
    try {
      return (JSON.parse(readFileSync(this.configFile, "utf8")) as { enabled?: unknown }).enabled === true;
    } catch {
      return false;
    }
  }

  private writeConfig() {
    try {
      writePrivateFile(this.configFile, JSON.stringify({ v: 1, enabled: this.enabled }, null, 2));
    } catch (err) {
      log.error("تعذّر حفظ إعداد الوصول البعيد", { err });
    }
  }
}
