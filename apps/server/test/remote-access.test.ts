import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { COMMAND_ACCESS, LOCAL_ONLY_ERROR, REMOTE_CLOSE, REMOTE_LIMITS, WS_DEVICE_PREFIX, WS_PROTOCOL, WS_TOKEN_PREFIX, authMessage, toBase64Url, type PairingInfo, type RemoteLimits, type RemoteStatus, type PushPayload, type ServerEvent } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { certExpiry, type TailnetProvider } from "../src/remote/tailnet.js";
import { startServer, type ServerHandle } from "../src/server.js";
import type { SpawnCli } from "../src/engineLogin.js";

// ── البيئة: Tailscale وهمي بشهادة اختبار على 127.0.0.1 ──

const DNS = "seework-test.example.ts.net";
const FIXTURES = path.join(import.meta.dirname, "fixtures", "remote-tls");
const CERT = readFileSync(path.join(FIXTURES, "test.crt"), "utf8");
const KEY = readFileSync(path.join(FIXTURES, "test.key"), "utf8");

const provider: TailnetProvider = {
  status: async () => ({ dnsName: DNS, ip: "127.0.0.1" }),
  certificate: async () => ({ cert: CERT, key: KEY, expiresAt: certExpiry(CERT, DNS)! }),
};

/** كل الأسماء تروح لـ 127.0.0.1، فالـ Host والـ SNI يكونون اسم الـ tailnet مثل الجوال بالضبط */
const lookup = (_h: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) => (opts?.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4));

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

const canListen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });

/** واجهة مبنية وهمية، مع ملفات ما لازم تطلع أبداً */
function makeWebRoot() {
  const base = mkdtempSync(path.join(os.tmpdir(), "seework-remote-web-"));
  const root = path.join(base, "dist");
  mkdirSync(path.join(root, "assets"), { recursive: true });
  mkdirSync(path.join(root, "sub"), { recursive: true });
  mkdirSync(path.join(root, ".git"), { recursive: true });
  writeFileSync(path.join(root, "index.html"), "<!doctype html><title>SeeWork</title>");
  writeFileSync(path.join(root, "assets", "app.js"), "console.log(1)");
  writeFileSync(path.join(root, "assets", "app.js.map"), "{}");
  writeFileSync(path.join(root, ".env"), "SECRET=leak");
  writeFileSync(path.join(root, ".git", "config"), "SECRET=leak");
  writeFileSync(path.join(root, "sub", "a.txt"), "ok");
  writeFileSync(path.join(base, "secret.txt"), "SECRET=leak");
  let symlink = false;
  try {
    symlinkSync(path.join(base, "secret.txt"), path.join(root, "assets", "link.js"));
    symlink = true;
  } catch {
    // ويندوز بدون صلاحية إنشاء روابط: نتخطى حالة الرابط
  }
  return { root, base, symlink };
}

// ── أدوات الطلبات ──

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function request(port: number, method: string, p: string, opts: { headers?: Record<string, string>; body?: string; host?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = https.request(
      { host: DNS, port, method, path: p, ca: CERT, servername: DNS, lookup: lookup as never, headers: { host: opts.host ?? `${DNS}:${port}`, ...opts.headers }, agent: false },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    r.on("error", reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

/** جهاز مثل الجوال: مفتاح WebCrypto غير قابل للاستخراج */
async function makeDevice(kind = "Android · Chrome") {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
  const sign = async (text: string) => toBase64Url(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(text))));
  return { spki, sign, kind, id: "" };
}
type Device = Awaited<ReturnType<typeof makeDevice>>;

async function waitFor(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 15));
  expect(cond()).toBe(true);
}

// ── خادم الاختبار ──

let server: ServerHandle | null = null;
let logDir: string;
let web: ReturnType<typeof makeWebRoot>;
let rport: number;
let local: WebSocket;
let localEvents: ServerEvent[];
const sockets: WebSocket[] = [];

beforeEach(() => {
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-remote-log-"));
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  web = makeWebRoot();
});

afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await server?.stop();
  server = null;
  setLogger(null);
  rmSync(logDir, { recursive: true, force: true });
  rmSync(web.base, { recursive: true, force: true });
});

const logText = () => readdirSync(logDir).map((n) => readFileSync(path.join(logDir, n), "utf8")).join("");

/** كل أمر وصل لمعالج (بعد البوابة): اسم المعالج ونوع الأمر ومصدره */
let handled: { handler: string; type: string; origin: string }[] = [];

/** أوامر Claude/Codex اللي شغّلها الخادم (تسجيل الدخول والخروج وحالة الحساب): الوسائط بس */
let cliCalls: string[][] = [];
/** claude/codex وهمي: تسجيل الدخول يطبع رابط دخول وينتظر لين ينقتل، والباقي «غير مسجّل» */
const fakeCli: SpawnCli = (_engine, args) => {
  cliCalls.push(args);
  const script = args.includes("login") ? 'process.stdout.write("open https://claude.ai/oauth/authorize?x=1\\n"); setInterval(() => {}, 1000);' : "process.stdout.write(JSON.stringify({ loggedIn: false }));";
  return spawn(process.execPath, ["-e", script]);
};

/** الإشعارات اللي كانت بتنرسل لخدمة الإشعارات */
let pushed: PushPayload[] = [];

async function boot(limits: Partial<RemoteLimits> = {}, enable = true) {
  pushed = [];
  rport = await freePort();
  handled = [];
  cliCalls = [];
  server = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], engineCli: fakeCli, handlerSpy: (handler, cmd, origin) => handled.push({ handler, type: String(cmd.type), origin: origin.kind }), remote: { provider, webRoot: web.root, port: rport, bindHost: "127.0.0.1", limits, pushSend: async (_sub, payload) => (pushed.push(payload as PushPayload), { ok: true }), dir: mkdtempSync(path.join(os.tmpdir(), "seework-remote-data-")) } });
  localEvents = [];
  local = new WebSocket(`ws://127.0.0.1:${server.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + server.token]);
  sockets.push(local);
  local.on("message", (m) => localEvents.push(JSON.parse(m.toString())));
  await new Promise((r) => local.once("open", r));
  if (enable) {
    send(local, { type: "remote-enable" });
    await waitFor(() => lastStatus()?.state === "on");
  }
}

const send = (ws: WebSocket, cmd: Record<string, unknown>) => ws.send(JSON.stringify(cmd));
const lastStatus = () => (localEvents.filter((e) => e.type === "remote-status").at(-1) as { status: RemoteStatus } | undefined)?.status;
const lastPairing = () => (localEvents.filter((e) => e.type === "remote-pairing").at(-1) as { pairing: PairingInfo | null } | undefined)?.pairing;
const api = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) =>
  request(rport, method, p, { headers: { origin: `https://${DNS}:${rport}`, ...(body ? { "content-type": "application/json" } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });

/** رمز إقران جديد من الكمبيوتر */
async function startPairing(): Promise<string> {
  const before = localEvents.length;
  send(local, { type: "remote-pair-start" });
  await waitFor(() => localEvents.slice(before).some((e) => e.type === "remote-pairing" && !!e.pairing?.url));
  return lastPairing()!.url!.split("#")[1]!;
}

async function pair(d: Device, approve = true): Promise<Device> {
  const secret = await startPairing();
  const r = await api("POST", "/api/pair", { secret, spki: d.spki, kind: d.kind });
  expect(r.status).toBe(200);
  const { requestId, code } = JSON.parse(r.body) as { requestId: string; code: string };
  await waitFor(() => lastPairing()?.request?.id === requestId);
  expect(lastPairing()!.request!.code).toBe(code);
  send(local, { type: "remote-pair-decide", requestId, approve });
  await waitFor(() => lastPairing()?.outcome === (approve ? "approved" : "rejected"));
  const polled = JSON.parse((await api("GET", `/api/pair/${requestId}`)).body) as { status: string; deviceId?: string };
  expect(polled.status).toBe(approve ? "approved" : "rejected");
  d.id = polled.deviceId ?? "";
  return d;
}

async function challenge(): Promise<string> {
  const r = await api("GET", "/api/challenge");
  expect(r.status).toBe(200);
  return (JSON.parse(r.body) as { challenge: string }).challenge;
}

/** يفتح WS بعيد؛ يرجع "open" أو رمز الرفض، والاتصال والأحداث */
async function connect(d: Device, opts: { challenge?: string; signature?: string; origin?: string; host?: string; deviceId?: string } = {}) {
  const ch = opts.challenge ?? (await challenge());
  const deviceId = opts.deviceId ?? d.id;
  const sig = opts.signature ?? (await d.sign(authMessage(ch, `${DNS}:${rport}`, deviceId)));
  // اسم الـ URL هو اسم الـ tailnet، فالـ SNI يطابقه بدون servername
  const ws = new WebSocket(`wss://${DNS}:${rport}/ws`, [WS_PROTOCOL, `${WS_DEVICE_PREFIX}${deviceId}.${ch}.${sig}`], {
    ca: CERT,
    lookup: lookup as never,
    origin: opts.origin ?? `https://${DNS}:${rport}`,
    ...(opts.host ? { headers: { host: opts.host } } : {}),
  });
  sockets.push(ws);
  const events: ServerEvent[] = [];
  ws.on("message", (m) => events.push(JSON.parse(m.toString())));
  const result = await new Promise<"open" | number>((resolve) => {
    ws.once("open", () => resolve("open"));
    ws.once("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0));
    ws.once("error", () => resolve(-1));
  });
  return { ws, events, result };
}

const closeCode = (ws: WebSocket) => new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));

// ── الاختبارات ──

describe("الإقران", () => {
  it("ناجح: الجهاز يتصل بعد الموافقة، ويطلع في القائمة كمتصل، والسجل فيه الإقران والاتصال بدون السر", async () => {
    await boot();
    expect(lastStatus()!.url).toBe(`https://${DNS}:${rport}`);
    const secret = await startPairing();
    const d = await makeDevice();
    const r = await api("POST", "/api/pair", { secret, spki: d.spki, kind: d.kind });
    const { requestId } = JSON.parse(r.body) as { requestId: string };
    send(local, { type: "remote-pair-decide", requestId, approve: true });
    await waitFor(() => lastPairing()?.outcome === "approved");
    d.id = (JSON.parse((await api("GET", `/api/pair/${requestId}`)).body) as { deviceId: string }).deviceId;
    const c = await connect(d);
    expect(c.result).toBe("open");
    await waitFor(() => c.events.some((e) => e.type === "sync"));
    await waitFor(() => lastStatus()!.connected === 1);
    expect(lastStatus()!.devices).toMatchObject([{ id: d.id, kind: d.kind, online: 1, lastAddress: "127.0.0.1" }]);
    // الجهاز البعيد ما يوصله أي حدث إدارة
    expect(c.events.some((e) => e.type.startsWith("remote-"))).toBe(false);
    const log = logText();
    expect(log).toContain("اقترن جهاز جديد");
    expect(log).toContain("اتصل جهاز بعيد");
    expect(log).not.toContain(secret);
  });

  it("رمز منتهي: 410 وما فيه طلب", async () => {
    await boot({ pairTtlMs: 300 });
    const secret = await startPairing();
    await new Promise((r) => setTimeout(r, 400));
    const d = await makeDevice();
    expect((await api("POST", "/api/pair", { secret, spki: d.spki })).status).toBe(410);
  });

  it("رمز مستخدم مرتين (بعد ما انحسم): 403", async () => {
    await boot();
    const secret = await startPairing();
    const a = await makeDevice();
    const r = await api("POST", "/api/pair", { secret, spki: a.spki });
    send(local, { type: "remote-pair-decide", requestId: (JSON.parse(r.body) as { requestId: string }).requestId, approve: true });
    await waitFor(() => lastPairing()?.outcome === "approved");
    const b = await makeDevice();
    expect((await api("POST", "/api/pair", { secret, spki: b.spki })).status).toBe(403);
  });

  it("رمز غلط: 403؛ والحد يقفل (429) حتى بالرمز الصحيح", async () => {
    await boot();
    const secret = await startPairing();
    const d = await makeDevice();
    for (let i = 0; i < REMOTE_LIMITS.pairFailPerIpMax; i++) expect((await api("POST", "/api/pair", { secret: `wrong-${i}`, spki: d.spki })).status).toBe(403);
    expect((await api("POST", "/api/pair", { secret, spki: d.spki })).status).toBe(429);
    expect(logText()).toContain("أُقفل الإقران لهذا العنوان مؤقتاً");
  });

  it("الرفض من الكمبيوتر: ما فيه جهاز، والاتصال بمعرّف مخترع ينرفض", async () => {
    await boot();
    const d = await pair(await makeDevice(), false);
    expect(d.id).toBe("");
    expect(lastStatus()!.devices).toEqual([]);
    expect((await connect(d, { deviceId: "AAAAAAAAAAAAAAAAAAAAAA" })).result).toBe(401);
  });

  it("سباق: محاولة ثانية بنفس الرمز والطلب معلّق = الطلب ينلغي وتحذير race على الكمبيوتر", async () => {
    await boot();
    const secret = await startPairing();
    const attacker = await makeDevice("Attacker");
    const mine = await makeDevice("Mine");
    const first = await api("POST", "/api/pair", { secret, spki: attacker.spki, kind: attacker.kind });
    expect(first.status).toBe(200);
    const { requestId } = JSON.parse(first.body) as { requestId: string };
    await waitFor(() => !!lastPairing()?.request);
    const second = await api("POST", "/api/pair", { secret, spki: mine.spki, kind: mine.kind });
    expect(second.status).toBe(409);
    await waitFor(() => lastPairing()?.outcome === "race");
    expect(lastPairing()!.request).toBeUndefined();
    expect(JSON.parse((await api("GET", `/api/pair/${requestId}`)).body)).toEqual({ status: "race" });
    // موافقة متأخرة على طلب المهاجم ما تمر
    send(local, { type: "remote-pair-decide", requestId, approve: true, clientMsgId: "decide-late-1" });
    await waitFor(() => localEvents.some((e) => e.type === "ack" && e.clientMsgId === "decide-late-1"));
    expect(localEvents.find((e) => e.type === "ack" && e.clientMsgId === "decide-late-1")).toMatchObject({ ok: false });
    expect(lastStatus()!.devices).toEqual([]);
    expect(logText()).toContain("سباق إقران");
  });
});

describe("المصادقة", () => {
  it("توقيع غلط: 401", async () => {
    await boot();
    const d = await pair(await makeDevice());
    const other = await makeDevice();
    const ch = await challenge();
    const forged = await other.sign(authMessage(ch, `${DNS}:${rport}`, d.id));
    expect((await connect(d, { challenge: ch, signature: forged })).result).toBe(401);
    expect(logText()).toContain("توقيع خاطئ");
  });

  it("challenge معاد (replay): المرة الثانية 401 حتى بتوقيع صحيح", async () => {
    await boot();
    const d = await pair(await makeDevice());
    const ch = await challenge();
    const sig = await d.sign(authMessage(ch, `${DNS}:${rport}`, d.id));
    expect((await connect(d, { challenge: ch, signature: sig })).result).toBe("open");
    expect((await connect(d, { challenge: ch, signature: sig })).result).toBe(401);
  });

  it("challenge فشل مرة ما ينفع بعدها (ينحذف مع أي محاولة)", async () => {
    await boot();
    const d = await pair(await makeDevice());
    const ch = await challenge();
    expect((await connect(d, { challenge: ch, signature: "AAAA" })).result).toBe(401);
    expect((await connect(d, { challenge: ch })).result).toBe(401);
  });

  it("challenge منتهي: 401", async () => {
    await boot({ challengeTtlMs: 200 });
    const d = await pair(await makeDevice());
    const ch = await challenge();
    await new Promise((r) => setTimeout(r, 300));
    expect((await connect(d, { challenge: ch })).result).toBe(401);
  });

  it("جهاز مسحوب يحاول يتصل: 401", async () => {
    await boot();
    const d = await pair(await makeDevice());
    send(local, { type: "remote-device-revoke", deviceId: d.id });
    await waitFor(() => lastStatus()!.devices.length === 0);
    expect((await connect(d)).result).toBe(401);
  });

  it("challenge لكل عنوان محدود: الأقدم ينشال", async () => {
    await boot({ challengesPerIp: 2 });
    const d = await pair(await makeDevice());
    const first = await challenge();
    await challenge();
    await challenge();
    expect((await connect(d, { challenge: first })).result).toBe(401);
  });
});

describe("السحب والإطفاء", () => {
  it("السحب يقطع اتصال شغّال فوراً بكود 4403، وأوامره ما تتنفّذ", async () => {
    await boot();
    const d = await pair(await makeDevice());
    const c = await connect(d);
    expect(c.result).toBe("open");
    const closed = closeCode(c.ws);
    const t0 = Date.now();
    send(local, { type: "remote-device-revoke", deviceId: d.id });
    expect(await closed).toBe(REMOTE_CLOSE.revoked);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(logText()).toContain("سُحبت صلاحية جهاز");
  });

  it("الإطفاء يقطع كل الاتصالات البعيدة ويقفل المنفذ، والمحلي يبقى", async () => {
    await boot();
    const d = await pair(await makeDevice());
    const a = await connect(d);
    const b = await connect(d);
    const codes = Promise.all([closeCode(a.ws), closeCode(b.ws)]);
    send(local, { type: "remote-disable" });
    expect(await codes).toEqual([REMOTE_CLOSE.disabled, REMOTE_CLOSE.disabled]);
    await waitFor(() => lastStatus()?.state === "off");
    expect(await canListen(rport)).toBe(true);
    expect(local.readyState).toBe(WebSocket.OPEN);
  });
});

describe("البوابة: التصنيف الإلزامي", () => {
  it("كل أمر مو remote ينرفض من البعيد قبل المعالج، والنوع المجهول كمان", async () => {
    await boot({ commandBurst: 10_000, commandsPerSec: 10_000 });
    const d = await pair(await makeDevice());
    const c = await connect(d);
    await waitFor(() => c.events.some((e) => e.type === "sync"));
    const blocked = Object.entries(COMMAND_ACCESS).filter(([, a]) => a !== "remote").map(([t]) => t);
    // conditional بقيم غير آمنة
    const unsafe: Record<string, Record<string, unknown>> = {
      "set-approval-mode": { sessionId: "s", mode: "full" },
      "start-session": { cwd: os.tmpdir(), approvalMode: "full" },
      "set-preference": { key: "allowAgentDelegation", value: true },
      "save-schedule": { sessionId: "s", schedule: { title: "x", limits: { minutes: 5 } } },
      "save-automation": { sessionId: "s", rule: { event: "ci", limits: { minutes: 5 } } },
    };
    const types = [...blocked, "x-unknown"];
    for (const [i, type] of types.entries()) send(c.ws, { type, clientMsgId: `blocked-${i}`, ...(unsafe[type] ?? { sessionId: "s", deviceId: d.id }) });
    await waitFor(() => types.every((_, i) => c.events.some((e) => e.type === "ack" && e.clientMsgId === `blocked-${i}`)), 5000);
    for (const [i, type] of types.entries()) {
      const ack = c.events.find((e) => e.type === "ack" && e.clientMsgId === `blocked-${i}`);
      expect(ack, type).toMatchObject({ ok: false, error: LOCAL_ONLY_ERROR });
    }
    // كل واحد انرفض في البوابة (السجل)، وما وصل لأي معالج أصلاً (spy على مداخل المعالجات)
    const log = logText();
    for (const type of types) expect(log, type).toContain(`"command":"${type}"`);
    const fromRemote = handled.filter((h) => h.origin === "remote");
    for (const type of types) expect(fromRemote.filter((h) => h.type === type), type).toEqual([]);
    // الـ spy موصول فعلاً: أمر remote من نفس الجهاز يوصل للمعالج
    send(c.ws, { type: "list-trust", clientMsgId: "allowed-1" });
    await waitFor(() => c.events.some((e) => e.type === "ack" && e.clientMsgId === "allowed-1"));
    expect(handled.filter((h) => h.origin === "remote" && h.type === "list-trust")).toEqual([{ handler: "handle", type: "list-trust", origin: "remote" }]);
    // والأوامر المحلية بس نفسها توصل لمعالجها من الكمبيوتر (المنع للبعيد بس)
    send(local, { type: "remote-pair-start" });
    await waitFor(() => handled.some((h) => h.origin === "local" && h.type === "remote-pair-start"));
    expect(lastStatus()!.state).toBe("on");
    expect(lastStatus()!.devices).toHaveLength(1);
  });

  it("تسجيل دخول المحرّكات بدون طرفية: محلي بس زي الطرفية، ما يشتغل أمره من البعيد، وحالته (فيها الرابط) ما توصل للبعيد", async () => {
    await boot({ commandBurst: 10_000, commandsPerSec: 10_000 });
    const d = await pair(await makeDevice());
    const c = await connect(d);
    await waitFor(() => c.events.some((e) => e.type === "sync"));
    const cmds: Record<string, unknown>[] = [
      { type: "engine-login-start", engine: "claude-code" },
      { type: "engine-login-start", engine: "codex" },
      { type: "engine-login-code", engine: "claude-code", code: "code-123" },
      { type: "engine-login-cancel", engine: "claude-code" },
      { type: "claude-logout" },
    ];
    for (const [i, cmd] of cmds.entries()) send(c.ws, { ...cmd, clientMsgId: `login-${i}` });
    await waitFor(() => cmds.every((_, i) => c.events.some((e) => e.type === "ack" && e.clientMsgId === `login-${i}`)), 5000);
    for (const [i, cmd] of cmds.entries()) expect(c.events.find((e) => e.type === "ack" && e.clientMsgId === `login-${i}`), String(cmd.type)).toMatchObject({ ok: false, error: LOCAL_ONLY_ERROR });
    // ما وصل لمعالج، وما اشتغل أمر دخول ولا خروج (حالة الحساب وقت التشغيل بس)
    expect(handled.filter((h) => h.origin === "remote")).toEqual([]);
    expect(cliCalls.filter((a) => a.includes("login") || a.includes("logout"))).toEqual([]);

    // من الكمبيوتر يشتغل بنفس الأمر، وحالته للكمبيوتر بس
    send(local, { type: "engine-login-start", engine: "claude-code" });
    await waitFor(() => localEvents.some((e) => e.type === "engine-login" && e.login.state === "waiting" && !!(e.login as { url?: string }).url));
    expect(handled.filter((h) => h.origin === "local" && h.type === "engine-login-start")).toEqual([{ handler: "claude-auth", type: "engine-login-start", origin: "local" }]);
    expect(cliCalls).toContainEqual(["auth", "login", "--claudeai"]);
    send(local, { type: "engine-login-cancel", engine: "claude-code" });
    await waitFor(() => localEvents.some((e) => e.type === "engine-login" && e.login.state === "cancelled"));
    // الترتيب ثابت في الاتصال الواحد: بعد رد هذا الأمر، أي حدث انبث قبله وصل
    send(c.ws, { type: "list-trust", clientMsgId: "after-login" });
    await waitFor(() => c.events.some((e) => e.type === "ack" && e.clientMsgId === "after-login"));
    expect(c.events.filter((e) => e.type === "engine-login")).toEqual([]);
  });

  it("conditional بقيم آمنة يعدّي البوابة، والقرارات من البعيد تنكتب في السجل بدون المحتوى", async () => {
    await boot();
    const d = await pair(await makeDevice());
    const c = await connect(d);
    await waitFor(() => c.events.some((e) => e.type === "sync"));
    send(c.ws, { type: "set-preference", key: "allowAgentDelegation", value: false, clientMsgId: "pref-1" });
    await waitFor(() => c.events.some((e) => e.type === "ack" && e.clientMsgId === "pref-1"));
    expect(c.events.find((e) => e.type === "ack" && e.clientMsgId === "pref-1")).toMatchObject({ ok: true });
    await waitFor(() => localEvents.some((e) => e.type === "preferences" && e.prefs.allowAgentDelegation === false));
    send(c.ws, { type: "answer", sessionId: "s-missing", id: "q1", answers: { "سؤال": "جواب-سري-9131" }, clientMsgId: "ans-1" });
    await waitFor(() => c.events.some((e) => e.type === "ack" && e.clientMsgId === "ans-1"));
    const log = logText();
    expect(log).toContain("قرار من جهاز بعيد");
    expect(log).not.toContain("جواب-سري-9131");
  });

  it("الطرفيات ما توصل للجهاز البعيد", async () => {
    await boot();
    const d = await pair(await makeDevice());
    const c = await connect(d);
    await waitFor(() => c.events.some((e) => e.type === "sync"));
    const sync = c.events.find((e) => e.type === "sync") as { terminalIds: string[] };
    expect(sync.terminalIds).toEqual([]);
  });
});

describe("الحدود", () => {
  it("رسالة فوق maxPayload تقطع الاتصال", async () => {
    await boot({ maxPayload: 64 * 1024 });
    const d = await pair(await makeDevice());
    const c = await connect(d);
    const closed = closeCode(c.ws);
    send(c.ws, { type: "client-log", level: "warn", origin: "x", message: "a".repeat(100 * 1024) });
    expect(await closed).toBe(1009);
  });

  it("مرفقات فوق الحد: ack فاشل", async () => {
    await boot({ maxAttachmentBytes: 10 * 1024 });
    const d = await pair(await makeDevice());
    const c = await connect(d);
    await waitFor(() => c.events.some((e) => e.type === "sync"));
    send(c.ws, { type: "prompt", sessionId: "s", text: "x", attachments: [{ name: "a.png", mime: "image/png", dataBase64: "A".repeat(20 * 1024) }], clientMsgId: "att-1" });
    await waitFor(() => c.events.some((e) => e.type === "ack" && e.clientMsgId === "att-1"));
    expect(c.events.find((e) => e.type === "ack" && e.clientMsgId === "att-1")).toMatchObject({ ok: false });
    expect(String((c.events.find((e) => e.type === "ack" && e.clientMsgId === "att-1") as { error?: string }).error)).toContain("المرفقات");
  });

  it("سيل أوامر: رفض ثم قطع بكود 4429", async () => {
    await boot({ commandsPerSec: 5, commandBurst: 5, floodDisconnectMs: 300 });
    const d = await pair(await makeDevice());
    const c = await connect(d);
    await waitFor(() => c.events.some((e) => e.type === "sync"));
    const closed = closeCode(c.ws);
    const timer = setInterval(() => c.ws.readyState === WebSocket.OPEN && send(c.ws, { type: "get-updates", clientMsgId: `f-${Math.random()}` }), 5);
    const code = await closed;
    clearInterval(timer);
    expect(code).toBe(REMOTE_CLOSE.flood);
    expect(c.events.some((e) => e.type === "ack" && e.ok === false && /كثيرة/.test(e.error ?? ""))).toBe(true);
  });

  it("اتصالات الجهاز فوق الحد: 401", async () => {
    await boot({ maxConnectionsPerDevice: 2 });
    const d = await pair(await makeDevice());
    expect((await connect(d)).result).toBe("open");
    expect((await connect(d)).result).toBe("open");
    expect((await connect(d)).result).toBe(401);
  });
});

describe("Host وOrigin", () => {
  it("HTTP: Host غلط 421، و/api بـ Origin غلط أو بدون إثبات same-origin 403", async () => {
    await boot();
    expect((await request(rport, "GET", "/", { host: "evil.example:1" })).status).toBe(421);
    expect((await request(rport, "GET", "/api/challenge", { headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await request(rport, "GET", "/api/challenge")).status).toBe(403);
    expect((await request(rport, "GET", "/api/challenge", { headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
    expect((await request(rport, "POST", "/api/pair", { headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: "{}" })).status).toBe(403);
  });

  it("WS: Origin غلط 403، وHost غلط 421", async () => {
    await boot();
    const d = await pair(await makeDevice());
    expect((await connect(d, { origin: "https://evil.example" })).result).toBe(403);
    expect((await connect(d, { host: "evil.example:1" })).result).toBe(421);
  });

  it("الخادم المحلي: Host غريب (DNS rebinding) مرفوض", async () => {
    await boot({}, false);
    const ws = new WebSocket(`ws://127.0.0.1:${server!.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + server!.token], { headers: { host: "rebind.evil.example" } });
    sockets.push(ws);
    const r = await new Promise<"open" | number>((resolve) => {
      ws.once("open", () => resolve("open"));
      ws.once("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0));
      ws.once("error", () => resolve(-1));
    });
    expect(r).toBe(401);
  });

  it("الخادم المحلي يرفض عنوان غير loopback", async () => {
    await expect(startServer({ port: 0, host: "0.0.0.0", checkEngines: async () => [] })).rejects.toThrow(/localhost/);
  });
});

describe("الملفات الثابتة", () => {
  it("الواجهة تنقدّم بترويسات الأمان، والمسارات الخطرة ما تطلع", async () => {
    await boot();
    const index = await request(rport, "GET", "/");
    expect(index.status).toBe(200);
    expect(index.body).toContain("SeeWork");
    expect(String(index.headers["content-security-policy"])).toContain("frame-ancestors 'none'");
    expect(index.headers["x-content-type-options"]).toBe("nosniff");
    expect((await request(rport, "GET", "/pair")).body).toContain("SeeWork");
    expect((await request(rport, "GET", "/assets/app.js")).status).toBe(200);
    const bad = [
      "/../secret.txt",
      "/../../secret.txt",
      "/%2e%2e/secret.txt",
      "/%2E%2E%2Fsecret.txt",
      "/assets/%2e%2e/%2e%2e/secret.txt",
      "/..%5csecret.txt",
      "/assets\\..\\..\\secret.txt",
      "/C:/Windows/win.ini",
      "/assets/%252e%252e/secret.txt",
      "/.env",
      "/.git/config",
      "/assets/app.js.map",
      "/sub",
      "/sub/",
      "/assets",
      "/missing.js",
      "/index.html%00.js",
      ...(web.symlink ? ["/assets/link.js"] : []),
    ];
    for (const p of bad) {
      const r = await request(rport, "GET", p);
      expect(r.status, p).not.toBe(200);
      expect(r.body, p).not.toContain("SECRET");
    }
    expect((await request(rport, "POST", "/")).status).toBe(405);
  });
});

/** المستمعين المفتوحين لهذه العملية: [عنوان، منفذ] */
function listeningSockets(): { addr: string; port: number }[] | null {
  const pid = String(process.pid);
  if (process.platform === "win32") {
    const out = execFileSync("netstat", ["-ano"], { encoding: "utf8", windowsHide: true });
    return out
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s+/))
      .filter((c) => c[0] === "TCP" && c[3] === "LISTENING" && c[4] === pid)
      .map((c) => {
        const i = c[1]!.lastIndexOf(":");
        return { addr: c[1]!.slice(0, i).replace(/^\[|\]$/g, ""), port: Number(c[1]!.slice(i + 1)) };
      });
  }
  if (process.platform === "linux") {
    const out = execFileSync("ss", ["-ltnpH"], { encoding: "utf8" });
    return out
      .split("\n")
      .filter((l) => l.includes(`pid=${pid},`))
      .map((l) => {
        const local = l.trim().split(/\s+/)[3]!;
        const i = local.lastIndexOf(":");
        return { addr: local.slice(0, i).replace(/^\[|\]$/g, ""), port: Number(local.slice(i + 1)) };
      });
  }
  return null;
}

const isLoopbackAddr = (a: string) => a === "127.0.0.1" || a === "::1" || a.startsWith("127.");

describe("المنافذ المفتوحة", () => {
  it("الوصول البعيد مطفّي: كل المستمعين loopback؛ ومفعّل: المستمع البعيد على عنوان الربط بس؛ وبعد الإطفاء يختفي", async () => {
    await boot({}, false);
    const off = listeningSockets();
    if (!off) return; // نظام ما نعرف نفحصه (macOS)
    expect(off.length).toBeGreaterThan(0);
    expect(off.filter((s) => !isLoopbackAddr(s.addr))).toEqual([]);
    expect(off.some((s) => s.port === rport)).toBe(false);

    send(local, { type: "remote-enable" });
    await waitFor(() => lastStatus()?.state === "on");
    const on = listeningSockets()!;
    expect(on.filter((s) => s.port === rport)).toEqual([{ addr: "127.0.0.1", port: rport }]);
    expect(on.filter((s) => !isLoopbackAddr(s.addr))).toEqual([]);

    send(local, { type: "remote-disable" });
    await waitFor(() => lastStatus()?.state === "off");
    const after = listeningSockets()!;
    expect(after.some((s) => s.port === rport)).toBe(false);
    expect(after.filter((s) => !isLoopbackAddr(s.addr))).toEqual([]);
  });
});

describe("إشعارات الجوال", () => {
  const keys = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
  const pushInfo = (events: ServerEvent[]) => events.filter((e) => e.type === "push-info").at(-1) as { subscribed: boolean } | undefined;

  it("الجوال يشترك ويوصله إشعار التجربة، والسحب يوقف إشعاراته، والكمبيوتر ما يقدر يشترك", async () => {
    await boot();
    const d = await pair(await makeDevice());
    const phone = await connect(d);
    expect(phone.result).toBe("open");
    send(phone.ws, { type: "push-subscribe", subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys }, lang: "en", actions: false });
    await waitFor(() => pushInfo(phone.events)?.subscribed === true);
    // الرد لصاحبه بس
    expect(pushInfo(localEvents)).toBeUndefined();
    send(phone.ws, { type: "push-test" });
    await waitFor(() => pushed.length === 1);
    expect(pushed[0]).toMatchObject({ test: true, title: "SeeWork" });
    expect(logText()).not.toContain("fcm/send/x");

    send(local, { type: "push-get", clientMsgId: "pg-1" });
    await waitFor(() => localEvents.some((e) => e.type === "ack" && e.clientMsgId === "pg-1"));
    expect(localEvents.find((e) => e.type === "ack" && e.clientMsgId === "pg-1")).toMatchObject({ ok: false });

    send(local, { type: "remote-device-revoke", deviceId: d.id });
    await waitFor(() => logText().includes("عُطّلت إشعارات جوال"));
  });

  it("مسار الزر: رمز غلط أو طلب من موقع ثاني ينرفض", async () => {
    await boot();
    expect((await api("POST", "/api/push-action", { token: "x", approve: true })).status).toBe(410);
    expect((await api("POST", "/api/push-action", { token: "x", approve: true }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await api("POST", "/api/push-action", { token: "x".repeat(2000), approve: true })).status).toBe(413);
    expect((await api("GET", "/api/push-action")).status).toBe(404);
  });
});

describe("الإعداد والأوامر من الكمبيوتر", () => {
  it("التفعيل بدون نسخة مبنية من الواجهة يرجع خطأ واضح", async () => {
    rmSync(path.join(web.root, "index.html"));
    await boot({}, false);
    send(local, { type: "remote-enable" });
    await waitFor(() => lastStatus()?.state === "error");
    expect(lastStatus()!.problem).toBe("no-web-build");
    expect(await canListen(rport)).toBe(true);
  });

  it("الإقران يحتاج الوصول شغّال", async () => {
    await boot({}, false);
    send(local, { type: "remote-pair-start", clientMsgId: "ps-1" });
    await waitFor(() => localEvents.some((e) => e.type === "ack" && e.clientMsgId === "ps-1"));
    expect(localEvents.find((e) => e.type === "ack" && e.clientMsgId === "ps-1")).toMatchObject({ ok: false });
  });
});
