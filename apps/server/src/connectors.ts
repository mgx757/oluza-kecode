import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import type { AppConnectorId, AppConnectorState } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import type { McpLaunch } from "./engines/types.js";
import { scope } from "./log.js";
import { secretStoreFor } from "./mcpServers.js";

/**
 * ربط تطبيقات المستخدم (Google Docs وDrive وCanva وغيرها) بخوادم MCP الرسمية حقتها، بتسجيل دخول في متصفحه (OAuth مع PKCE).
 * - العناوين ثابتة هنا: ما نقرا عناوين دخول من خادم، فما أحد يحوّل الدخول أو الرمز لمكان ثاني.
 * - الرموز في مخزن كلمات المرور حق النظام، والملف فيه أسماء التطبيقات بس.
 * - المحرّك ما يشوف رمز الدخول أبداً: يكلّم وسيطاً على الجهاز نفسه بسر يتغيّر كل تشغيل، والوسيط يضيف الرمز ويجدّده.
 */
const log = scope("server");

interface Spec {
  authorize: string;
  token: string;
  register?: string;
  revoke?: string;
  scope?: string;
  /** إضافات لرابط الدخول */
  extra?: Record<string, string>;
  servers: { name: string; url: string }[];
}

const G = "https://www.googleapis.com/auth/";
const own = (host: string, name: string): Spec => ({ authorize: `https://${host}/authorize`, token: `https://${host}/token`, register: `https://${host}/register`, servers: [{ name, url: `https://${host}/mcp` }] });

export const CONNECTOR_SPECS: Record<AppConnectorId, Spec> = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    revoke: "https://oauth2.googleapis.com/revoke",
    scope: ["drive.readonly", "drive.file", "documents"].map((s) => G + s).join(" "),
    extra: { access_type: "offline", prompt: "consent" },
    servers: [
      { name: "google-docs", url: "https://docsmcp.googleapis.com/mcp/v1" },
      { name: "google-drive", url: "https://drivemcp.googleapis.com/mcp/v1" },
    ],
  },
  canva: own("mcp.canva.com", "canva"),
  notion: own("mcp.notion.com", "notion"),
  linear: own("mcp.linear.app", "linear"),
};
const IDS = Object.keys(CONNECTOR_SPECS) as AppConnectorId[];

/** المنفذ الثابت لعميل ينشئه المستخدم بنفسه (لازم يسجّل نفس العنوان عند الخدمة). Google يقبل أي منفذ */
export const MANUAL_PORT = 47613;
const WAIT_MS = 10 * 60_000;
const CALL_MS = 20_000;
const MAX_BODY = 20 * 1024 * 1024;
// مخزن ويندوز حده 2560 بايت لكل مدخل، والرموز أطول منه أحياناً، فنقسمها
const PART = 1200;

interface Saved {
  id: AppConnectorId;
  parts: number;
  /** الخدمة رفضت تجديد الدخول: يحتاج دخول جديد */
  expired?: true;
}
interface Secrets {
  clientId: string;
  clientSecret?: string;
  access: string;
  refresh?: string;
  /** وقت انتهاء رمز الوصول */
  until?: number;
}

const file = () => path.join(userDataDir(), "apps.json");
function read(): Saved[] {
  if (!existsSync(file())) return [];
  try {
    const v = JSON.parse(readFileSync(file(), "utf8")) as { apps?: Saved[] };
    return (v.apps ?? []).filter((a) => IDS.includes(a?.id) && Number.isInteger(a.parts));
  } catch (err) {
    log.warn("تعذّرت قراءة التطبيقات المربوطة", { err });
    return [];
  }
}
const write = (apps: Saved[]) => atomicWriteFileSync(file(), JSON.stringify({ v: 1, apps }, null, 2));
const part = (id: string, i: number) => secretStoreFor(`app.${id}.${i}`);

function saveSecrets(id: AppConnectorId, s: Secrets): void {
  const text = JSON.stringify(s);
  const parts = Math.ceil(text.length / PART);
  const before = read().find((a) => a.id === id)?.parts ?? 0;
  try {
    for (let i = 0; i < parts; i++) part(id, i).set(text.slice(i * PART, (i + 1) * PART));
    for (let i = parts; i < before; i++) part(id, i).delete();
  } catch {
    throw new Error("ما قدرنا نحفظ الدخول في مخزن كلمات المرور.");
  }
  write([...read().filter((a) => a.id !== id), { id, parts }]);
}
function loadSecrets(id: AppConnectorId): Secrets | null {
  const saved = read().find((a) => a.id === id);
  if (!saved) return null;
  try {
    let text = "";
    for (let i = 0; i < saved.parts; i++) text += part(id, i).get() ?? "";
    return JSON.parse(text) as Secrets;
  } catch {
    log.warn("دخول التطبيق ما انقرا من مخزن كلمات المرور", { data: { app: id } });
    return null;
  }
}

const b64 = (b: Buffer) => b.toString("base64url");

/** سبب الرفض من الخدمة بدون ما نكتب أي رمز في السجل */
class OAuthError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export interface ConnectorsDeps {
  changed: () => void;
  fetch?: typeof fetch;
  specs?: Record<AppConnectorId, Spec>;
}

export class Connectors {
  private readonly waiting = new Map<AppConnectorId, { url: string; cancel: () => void }>();
  private readonly errors = new Map<AppConnectorId, string>();
  private readonly refreshing = new Map<AppConnectorId, Promise<string>>();
  private readonly secret = randomBytes(32).toString("hex");
  private proxy: http.Server | null = null;
  private port = 0;
  private readonly fetch: typeof fetch;
  private readonly specs: Record<AppConnectorId, Spec>;

  constructor(private readonly deps: ConnectorsDeps) {
    this.fetch = deps.fetch ?? fetch;
    this.specs = deps.specs ?? CONNECTOR_SPECS;
  }

  list(): AppConnectorState[] {
    const saved = read();
    return IDS.map((id) => {
      const wait = this.waiting.get(id);
      const app = saved.find((a) => a.id === id);
      const error = this.errors.get(id);
      return { id, state: wait ? "waiting" : !app ? "off" : app.expired ? "expired" : "on", ...(wait ? { url: wait.url } : {}), ...(error ? { error } : {}) };
    });
  }

  /** يشغّل الوسيط لو فيه تطبيق مربوط */
  async start(): Promise<void> {
    if (read().length) await this.listen();
  }

  stop(): void {
    for (const w of this.waiting.values()) w.cancel();
    this.waiting.clear();
    this.proxy?.close();
    this.proxy?.closeAllConnections();
    this.proxy = null;
    this.port = 0;
  }

  /** للمحرّك: عناوين على الجهاز نفسه، بدون أي رمز دخول */
  launch(): McpLaunch[] {
    if (!this.port) return [];
    return read().filter((a) => !a.expired).flatMap((a) =>
      this.specs[a.id].servers.map((s) => ({ name: s.name, url: `http://127.0.0.1:${this.port}/${a.id}/${s.name}`, headers: { Authorization: `Bearer ${this.secret}` } })),
    );
  }

  /** سبب الفشل يطلع جنب التطبيق نفسه */
  fail(id: AppConnectorId, message: string) {
    this.errors.set(id, message);
    this.deps.changed();
  }

  /** يجهّز رابط الدخول وينتظر المستخدم يكمّله في متصفحه */
  async connect(id: AppConnectorId, client?: { id?: string; secret?: string }): Promise<void> {
    const spec = this.specs[id];
    if (!spec) throw new Error("التطبيق غير معروف.");
    this.waiting.get(id)?.cancel();
    this.errors.delete(id);
    const manual = client?.id?.trim();
    // Google: إعداد سابق محفوظ يكفي، فما نطلبه مرة ثانية
    const old = !manual && !spec.register ? loadSecrets(id) : null;
    if (!manual && !old && !spec.register) throw new Error("أدخل Client ID وClient secret أول.");
    const state = b64(randomBytes(24));
    const verifier = b64(randomBytes(48));
    const server = http.createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(manual && spec.register ? MANUAL_PORT : 0, "127.0.0.1", resolve);
      });
    } catch {
      throw new Error("ما قدرنا نجهّز استقبال الدخول على الجهاز. أعد المحاولة.");
    }
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    let creds: { clientId: string; clientSecret?: string };
    try {
      creds = manual ? { clientId: manual, ...(client?.secret?.trim() ? { clientSecret: client.secret.trim() } : {}) } : old ? { clientId: old.clientId, ...(old.clientSecret ? { clientSecret: old.clientSecret } : {}) } : await this.register(spec, redirect);
    } catch (err) {
      server.close();
      log.warn("الخدمة رفضت تسجيل SeeWork", { data: { app: id, reason: err instanceof OAuthError ? err.code : "network" } });
      throw new Error(err instanceof OAuthError ? "الخدمة ما قبلت ربط SeeWork مباشرة. أنشئ عميلاً في حسابك عندهم وأدخل رقمه." : "ما قدرنا نوصل للخدمة. تأكد من النت.");
    }
    const url = new URL(spec.authorize);
    for (const [k, v] of Object.entries({ response_type: "code", client_id: creds.clientId, redirect_uri: redirect, state, code_challenge: b64(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", ...(spec.scope ? { scope: spec.scope } : {}), ...(spec.register ? { resource: spec.servers[0].url } : {}), ...spec.extra })) url.searchParams.set(k, v);

    const finish = () => {
      clearTimeout(timer);
      server.close();
      if (this.waiting.get(id)?.cancel === finish) this.waiting.delete(id);
    };
    const timer = setTimeout(() => {
      finish();
      this.fail(id, "انتهى وقت تسجيل الدخول. أعد المحاولة.");
    }, WAIT_MS);
    timer.unref();
    server.on("request", (req, res) => {
      const at = new URL(req.url ?? "/", redirect);
      const got = at.searchParams.get("state") ?? "";
      // صفحة ثانية في المتصفح تقدر تفتح هذا العنوان: بدون الرمز الصحيح ما نسوي شي
      if (at.pathname !== "/callback" || got.length !== state.length || !timingSafeEqual(Buffer.from(got), Buffer.from(state))) return void res.writeHead(404).end();
      const code = at.searchParams.get("code");
      const page = (ok: boolean) => res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" }).end(`<!doctype html><meta charset="utf-8"><title>SeeWork</title><body dir="rtl" style="font:18px system-ui;text-align:center;padding:20vh 16px">${ok ? "تم الربط. ارجع لـ SeeWork." : "ما كمل الربط. ارجع لـ SeeWork وأعد المحاولة."}</body>`);
      finish();
      if (!code) {
        page(false);
        return this.fail(id, at.searchParams.get("error") === "access_denied" ? "ما وافقت على الربط في صفحة الخدمة." : "الخدمة رفضت تسجيل الدخول.");
      }
      void (async () => {
        try {
          const t = await this.token(spec, creds, { grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier });
          saveSecrets(id, { ...creds, ...t });
          await this.listen();
          this.errors.delete(id);
          log.info("انربط تطبيق", { data: { app: id } });
          page(true);
          this.deps.changed();
        } catch (err) {
          log.warn("تعذّر إكمال ربط التطبيق", { data: { app: id, reason: err instanceof OAuthError ? err.code : "failed" } });
          page(false);
          this.fail(id, err instanceof OAuthError ? "الخدمة رفضت تسجيل الدخول." : (err as Error).message);
        }
      })();
    });
    this.waiting.set(id, { url: url.href, cancel: finish });
    this.deps.changed();
  }

  /** يفصل التطبيق ويحذف دخوله من الجهاز (وعند Google يلغيه من حسابه) */
  async disconnect(id: AppConnectorId): Promise<void> {
    this.errors.delete(id);
    const wait = this.waiting.get(id);
    if (wait) {
      wait.cancel();
      return this.deps.changed();
    }
    const saved = read().find((a) => a.id === id);
    if (saved) {
      const s = loadSecrets(id);
      const revoke = this.specs[id].revoke;
      if (s && revoke) await this.fetch(revoke, { method: "POST", body: new URLSearchParams({ token: s.refresh ?? s.access }), redirect: "error", signal: AbortSignal.timeout(CALL_MS) }).catch(() => log.warn("ما قدرنا نلغي الدخول عند الخدمة", { data: { app: id } }));
      try {
        for (let i = 0; i < saved.parts; i++) part(id, i).delete();
      } catch {
        throw new Error("ما قدرنا نحذف الدخول من مخزن كلمات المرور.");
      }
      write(read().filter((a) => a.id !== id));
    }
    this.deps.changed();
  }

  private async register(spec: Spec, redirect: string): Promise<{ clientId: string; clientSecret?: string }> {
    const res = await this.fetch(spec.register!, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ client_name: "SeeWork", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
      redirect: "error",
      signal: AbortSignal.timeout(CALL_MS),
    });
    const v = (await res.json().catch(() => ({}))) as { client_id?: string; client_secret?: string; error?: string };
    if (!res.ok || typeof v.client_id !== "string") throw new OAuthError("register", String(v.error ?? res.status));
    return { clientId: v.client_id, ...(v.client_secret ? { clientSecret: v.client_secret } : {}) };
  }

  private async token(spec: Spec, client: { clientId: string; clientSecret?: string }, body: Record<string, string>): Promise<Pick<Secrets, "access" | "refresh" | "until">> {
    const res = await this.fetch(spec.token, {
      method: "POST",
      headers: { accept: "application/json" },
      body: new URLSearchParams({ ...body, client_id: client.clientId, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}), ...(spec.register ? { resource: spec.servers[0].url } : {}) }),
      redirect: "error",
      signal: AbortSignal.timeout(CALL_MS),
    });
    const v = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
    if (!res.ok || typeof v.access_token !== "string") throw new OAuthError("token", String(v.error ?? res.status));
    return { access: v.access_token, ...(v.refresh_token ? { refresh: v.refresh_token } : {}), ...(Number(v.expires_in) > 0 ? { until: Date.now() + Number(v.expires_in) * 1000 } : {}) };
  }

  /** رمز وصول صالح؛ stale = الخدمة رفضت الحالي. تجديد واحد في نفس الوقت: بعض الخدمات تلغي رمز التجديد بعد أول استخدام */
  private access(id: AppConnectorId, stale?: string): Promise<string> {
    const running = this.refreshing.get(id);
    if (running) return running;
    const run = (async () => {
      const s = loadSecrets(id);
      if (!s) throw new OAuthError("missing", "missing");
      if (s.access !== stale && (!s.until || s.until - 60_000 > Date.now())) return s.access;
      try {
        if (!s.refresh) throw new OAuthError("refresh", "invalid_grant");
        const t = await this.token(this.specs[id], s, { grant_type: "refresh_token", refresh_token: s.refresh });
        saveSecrets(id, { ...s, until: undefined, ...t });
        return t.access;
      } catch (err) {
        if (err instanceof OAuthError && /^(invalid_grant|invalid_client|unauthorized_client|invalid_token)$/.test(err.code)) {
          log.warn("انتهى دخول التطبيق", { data: { app: id } });
          write(read().map((a) => (a.id === id ? { ...a, expired: true as const } : a)));
          this.deps.changed();
        }
        throw err;
      }
    })().finally(() => this.refreshing.delete(id));
    this.refreshing.set(id, run);
    return run;
  }

  private async listen(): Promise<void> {
    if (this.proxy) return;
    const server = (this.proxy = http.createServer((req, res) => void this.forward(req, res).catch((err: unknown) => {
      log.warn("تعذّر تمرير طلب لتطبيق مربوط", { err });
      if (!res.headersSent) res.writeHead(502);
      res.end();
    })));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    server.unref();
    this.port = (server.address() as AddressInfo).port;
  }

  private async forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const given = Buffer.from(req.headers.authorization ?? "");
    const wanted = Buffer.from(`Bearer ${this.secret}`);
    // Origin يعني صفحة في متصفح، والمحرّك ما يرسله
    if (req.headers.origin || given.length !== wanted.length || !timingSafeEqual(given, wanted)) return void res.writeHead(403).end();
    const [, id, name] = (req.url ?? "").split("?")[0].split("/") as [string, AppConnectorId, string];
    const target = IDS.includes(id) ? this.specs[id].servers.find((s) => s.name === name) : undefined;
    if (!target || !["GET", "POST", "DELETE"].includes(req.method ?? "")) return void res.writeHead(404).end();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) return void res.writeHead(413).end();
      chunks.push(c as Buffer);
    }
    const headers: Record<string, string> = { "accept-encoding": "identity" };
    for (const h of ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"]) if (typeof req.headers[h] === "string") headers[h] = req.headers[h];
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const send = (token: string) => this.fetch(target.url, { method: req.method, headers: { ...headers, authorization: `Bearer ${token}` }, ...(size ? { body: Buffer.concat(chunks) } : {}), redirect: "error", signal: gone.signal });
    let upstream: Response;
    try {
      const token = await this.access(id);
      upstream = await send(token);
      if (upstream.status === 401) {
        await upstream.body?.cancel();
        upstream = await send(await this.access(id, token));
      }
    } catch (err) {
      if (!(err instanceof OAuthError)) throw err;
      return void res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("The sign-in for this app ended. Ask the user to connect it again from Customize in SeeWork.");
    }
    const out: Record<string, string> = {};
    for (const h of ["content-type", "mcp-session-id", "mcp-protocol-version", "cache-control", "retry-after"]) {
      const v = upstream.headers.get(h);
      if (v) out[h] = v;
    }
    // 401 يخلي المحرّك يفتح دخوله الخاص: الدخول هنا من SeeWork بس
    res.writeHead(upstream.status === 401 ? 403 : upstream.status, out);
    if (!upstream.body) return void res.end();
    const body = Readable.fromWeb(upstream.body as never);
    body.on("error", () => res.destroy());
    body.pipe(res);
  }
}
