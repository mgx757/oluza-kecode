import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClaudeAuthMode, type ClientCommand, type EngineStatus, type ServerEvent } from "@seework/shared";
import {
  ANTHROPIC_API_URL,
  ClaudeAuth,
  ENDPOINT_MANAGED_MESSAGE,
  ENDPOINT_UNVERIFIED_MESSAGE,
  NO_KEY_MESSAGE,
  anthropicEndpointProblem,
  claudeKeyEnv,
  claudeKeySettings,
  isAnthropicUrl,
  testAnthropicKey,
  KEYRING_ACCOUNT,
  KEYRING_SERVICE,
  LEGACY_KEYRING_SERVICE,
  systemKeyStore,
  type KeyringLoader,
  type ClaudeLaunch,
  type SecretStore,
  type SettingsSources,
} from "../src/claudeAuth.js";
import type { AdapterDeps } from "../src/engines/index.js";
import { Logger, redactSecrets, setLogger } from "../src/log.js";
import { applyClaudeAuth, startServer, type ServerHandle } from "../src/server.js";
import type { PtyProcess, PtySpawnOptions } from "../src/terminal.js";
import { FakeAdapter } from "./fake-adapter.js";

/** حساب Claude المعروض يوصل بعد فحص claude auth status (بشكل غير متزامن)؛ ما يخص هذي الاختبارات */
const withoutAccount = <T extends { account?: unknown }>({ account: _account, ...rest }: T) => rest;

// مفتاح وهمي بصيغة صحيحة؛ ما فيه أي مفتاح حقيقي في الاختبارات
const KEY = "sk-ant-api03-TESTKEY" + "x".repeat(40) + "Q9z7";

let dataDir: string;
let logDir: string;
let sessionsDir: string;
let plain: string;
const servers: ServerHandle[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-auth-data-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-auth-log-"));
  sessionsDir = path.join(dataDir, "sessions");
  plain = mkdtempSync(path.join(os.tmpdir(), "seework-auth-proj-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, logDir, plain]) rmSync(d, { recursive: true, force: true });
});

/** مخزن كلمات مرور في الذاكرة بدل مخزن النظام */
class MemoryStore implements SecretStore {
  value: string | null = null;
  get() {
    return this.value;
  }
  set(v: string) {
    this.value = v;
  }
  delete() {
    this.value = null;
  }
}

class FakePty implements PtyProcess {
  readonly pid = 990_001;
  constructor(readonly opts: PtySpawnOptions) {}
  onData() {}
  onExit() {}
  write() {}
  resize() {}
  kill() {}
}

/** كل الملفات تحت مجلد (نصوصها) */
function readAll(dir: string): string {
  let out = "";
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    out += statSync(p).isDirectory() ? readAll(p) : readFileSync(p, "utf8");
  }
  return out;
}

const RAW: EngineStatus[] = [
  { engine: "claude-code", state: "needs-login", version: "2.1.300", loginCommand: "claude auth login", installCommand: "x" },
  { engine: "codex", state: "ready", version: "0.162.1" },
];

let bootN = 0;
/** خادم بملف طريقة مستقل؛ mode = طريقة نختارها قبل التشغيل (بدونها = الافتراضي) */
async function boot(opts: { store?: MemoryStore; mode?: ClaudeAuthMode } = {}) {
  const store = opts.store ?? new MemoryStore();
  const tested: string[] = [];
  const file = path.join(dataDir, `claude-auth-${++bootN}.json`);
  const auth = new ClaudeAuth({ store, file, tester: async (k) => (tested.push(k), { result: "valid", message: "المفتاح صالح." }) });
  if (opts.mode) auth.setMode(opts.mode);
  const deps: AdapterDeps[] = [];
  const ptys: FakePty[] = [];
  const h = await startServer({
    port: 0,
    host: "127.0.0.1",
    checkEngines: async () => RAW,
    sessionsDir,
    claudeAuth: auth,
    createAdapter: (_e, d) => {
      deps.push(d);
      return new FakeAdapter();
    },
    spawnPty: (_f, _a, o) => {
      const p = new FakePty(o);
      ptys.push(p);
      return p;
    },
  });
  servers.push(h);
  return { h, store, tested, deps, ptys, file };
}

async function waitFor(cond: () => boolean, what = "الشرط") {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

async function connect(h: ServerHandle) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const raw: string[] = [];
  const got: ServerEvent[] = [];
  ws.on("message", (m) => {
    raw.push(m.toString());
    got.push(JSON.parse(m.toString()));
  });
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "engines-status") && got.some((e) => e.type === "claude-auth"), "الحالة الأولى");
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const ask = async <T extends ServerEvent["type"]>(cmd: ClientCommand, t: T) => {
    const n = of(t).length;
    send(cmd);
    await waitFor(() => of(t).length > n, t);
    return of(t).at(-1)!;
  };
  const claude = () => of("engines-status").at(-1)!.statuses.find((s) => s.engine === "claude-code")!;
  return { ws, raw, got, of, send, ask, claude };
}

describe("مفتاح API لـ Claude", () => {
  it("طريقة المفتاح بدون مفتاح: الحالة «يحتاج مفتاح API» وبدء الجلسة ينرفض", async () => {
    const { h } = await boot({ mode: "apiKey" });
    const c = await connect(h);
    expect(withoutAccount(c.of("claude-auth").at(-1)!.info)).toEqual({ mode: "apiKey", keySaved: false });
    expect(c.claude()).toMatchObject({ state: "needs-api-key", auth: "apiKey" });
    // Codex ما يتأثر
    expect(c.of("engines-status").at(-1)!.statuses.find((s) => s.engine === "codex")!.state).toBe("ready");
    const err = await c.ask({ type: "start-session", cwd: plain, engine: "claude-code", isolation: "direct" }, "error");
    expect(err.message).toBe(NO_KEY_MESSAGE);
  });

  it("المفتاح ما يطلع في أي رد، ولا في السجلات، ولا في ملفات الجلسات، ولا في process.env ولا بيئة الطرفية", async () => {
    const { h, store, tested, deps, ptys } = await boot({ mode: "apiKey" });
    const c = await connect(h);
    const saved = await c.ask({ type: "save-claude-key", key: KEY }, "claude-auth");
    expect(saved.error).toBeUndefined();
    expect(withoutAccount(saved.info)).toEqual({ mode: "apiKey", keySaved: true, keyHint: KEY.slice(-4) });
    expect(store.value).toBe(KEY);
    await waitFor(() => c.claude().state === "ready", "جاهز بعد الحفظ");

    // اختبار المفتاح يستخدم المحفوظ، والرد ما فيه المفتاح
    const t = await c.ask({ type: "test-claude-key" }, "claude-key-test");
    expect(t).toMatchObject({ result: "valid" });
    expect(tested).toEqual([KEY]);

    // جلسة: المحوّل ياخذ المفتاح من الخادم مباشرة (عبر deps)، ونرسل رسالة حتى ينكتب سجل الجلسة
    c.send({ type: "start-session", cwd: plain, engine: "claude-code", isolation: "direct" });
    await waitFor(() => c.of("session").length > 0, "الجلسة");
    const s = c.of("session").at(-1)!.session;
    expect(deps.at(-1)!.claudeAuth!()).toEqual({ mode: "apiKey", key: KEY } satisfies ClaudeLaunch);
    await c.ask({ type: "prompt", sessionId: s.id, text: "مرحبا", clientId: "c1" }, "prompt-ack");

    // الطرفية المدمجة: بيئتها من process.env، والمفتاح ما هو فيها
    c.send({ type: "terminal-open", sessionId: s.id, cols: 80, rows: 24 });
    await waitFor(() => ptys.length === 1, "الطرفية");
    expect(Object.values(ptys[0].opts.env).some((v) => v.includes(KEY))).toBe(false);
    expect(Object.values(process.env).some((v) => v?.includes(KEY))).toBe(false);

    // حتى لو حاولت الواجهة تحفظ صيغة غلط، رسالة الرفض ما تعيد النص
    const bad = await c.ask({ type: "save-claude-key", key: "sk-ant-short secret" }, "claude-auth");
    expect(bad.error).toMatch(/صيغة المفتاح/);
    expect(bad.error).not.toContain("short");

    expect(c.raw.join("\n")).not.toContain(KEY);
    expect(c.raw.join("\n")).not.toContain(KEY.slice(0, 30));
    await h.stop();
    expect(readAll(logDir)).not.toContain(KEY.slice(7, 40));
    expect(readAll(sessionsDir)).not.toContain(KEY.slice(7, 40));
    expect(readAll(dataDir)).not.toContain(KEY.slice(7, 40));
  });

  it("حذف المفتاح يرجّع «يحتاج مفتاح API»", async () => {
    const store = new MemoryStore();
    store.value = KEY;
    const { h } = await boot({ mode: "apiKey", store });
    const c = await connect(h);
    expect(c.claude().state).toBe("ready");
    const r = await c.ask({ type: "delete-claude-key" }, "claude-auth");
    expect(r.info.keySaved).toBe(false);
    expect(r.info.keyHint).toBeUndefined();
    expect(store.value).toBeNull();
    await waitFor(() => c.claude().state === "needs-api-key", "يحتاج مفتاح");
  });
});

describe("تسجيل دخول Claude Code (claudeLogin)", () => {
  it("هو الافتراضي بدون أي متغيّر بيئة: نفس فحص تسجيل الدخول الحالي، مع أمر الدخول", async () => {
    const { h, file } = await boot();
    const c = await connect(h);
    expect(withoutAccount(c.of("claude-auth").at(-1)!.info)).toEqual({ mode: "claudeLogin", keySaved: false });
    // الحالة من فحص الأداة نفسه (هنا يحتاج تسجيل دخول)، والمفتاح ما له دخل
    expect(c.claude()).toMatchObject({ state: "needs-login", auth: "claudeLogin", loginCommand: "claude auth login", version: "2.1.300" });
    // ما انكتب ملف: الافتراضي ما يحتاج حفظ
    expect(existsSync(file)).toBe(false);
  });

  it("التبديل بين الطريقتين يشتغل في الاتجاهين، وينحفظ بدون أي سر، والمحوّل يشوف الطريقة الجديدة", async () => {
    const store = new MemoryStore();
    store.value = KEY;
    const { h, deps, file } = await boot({ store });
    const c = await connect(h);
    const toKey = await c.ask({ type: "set-claude-auth", mode: "apiKey" }, "claude-auth");
    expect(toKey.error).toBeUndefined();
    expect(toKey.info.mode).toBe("apiKey");
    await waitFor(() => c.claude().auth === "apiKey", "طريقة المفتاح");
    expect(c.claude().state).toBe("ready");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mode: "apiKey" });
    // جلسة بطريقة المفتاح، وبعدها نرجع لتسجيل الدخول
    c.send({ type: "start-session", cwd: plain, engine: "claude-code", isolation: "direct" });
    await waitFor(() => c.of("session").length > 0, "الجلسة");
    expect(deps).toHaveLength(1);
    expect(deps[0].claudeAuth!()).toEqual({ mode: "apiKey", key: KEY });

    const toLogin = await c.ask({ type: "set-claude-auth", mode: "claudeLogin" }, "claude-auth");
    expect(toLogin.error).toBeUndefined();
    expect(toLogin.info.mode).toBe("claudeLogin");
    await waitFor(() => c.claude().auth === "claudeLogin", "طريقة الدخول");
    expect(readFileSync(file, "utf8")).not.toContain(KEY.slice(7, 30));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mode: "claudeLogin" });
    // المحوّل يقرأ الطريقة لحظة تشغيل العملية، فيشوف آخر اختيار، وطريقة الدخول ما فيها مفتاح
    for (const d of deps) expect(d.claudeAuth!()).toEqual({ mode: "claudeLogin" });
  });

  it("ملف طريقة تالف أو قيمة غير معروفة: يرجع للافتراضي (تسجيل الدخول)، وأي طريقة غير معروفة تنرفض", () => {
    const bad = path.join(dataDir, "bad-auth.json");
    writeFileSync(bad, "{not json");
    expect(new ClaudeAuth({ store: new MemoryStore(), file: bad }).info().mode).toBe("claudeLogin");
    writeFileSync(bad, JSON.stringify({ mode: "other" }));
    const a = new ClaudeAuth({ store: new MemoryStore(), file: bad });
    expect(a.info().mode).toBe("claudeLogin");
    expect(() => a.setMode("other")).toThrow(/غير معروفة/);
  });

  it("applyClaudeAuth: المفتاح يحدد الجاهزية في طريقة المفتاح، والفحص الأصلي في طريقة الدخول", () => {
    const withKey = { info: () => ({ mode: "apiKey" as const, keySaved: true }) };
    const noKey = { info: () => ({ mode: "apiKey" as const, keySaved: false }) };
    const login = { info: () => ({ mode: "claudeLogin" as const, keySaved: false }) };
    const notInstalled: EngineStatus[] = [{ engine: "claude-code", state: "not-installed" }];
    expect(applyClaudeAuth(notInstalled, withKey)[0]).toEqual({ engine: "claude-code", state: "ready", auth: "apiKey" });
    expect(applyClaudeAuth(notInstalled, noKey)[0].state).toBe("needs-api-key");
    expect(applyClaudeAuth(notInstalled, login)[0]).toEqual({ engine: "claude-code", state: "not-installed", auth: "claudeLogin" });
  });
});

describe("بيئة عملية Claude والتنقية", () => {
  it("claudeKeyEnv: المفتاح فقط، بدون مصادر مصادقة تتقدّم عليه، وبدون لمس المصدر", () => {
    const source = { PATH: "/bin", ANTHROPIC_API_KEY: "old", ANTHROPIC_AUTH_TOKEN: "t", CLAUDE_CODE_OAUTH_TOKEN: "o", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_BASE_URL: "http://proxy", HOME: "/h" };
    const env = claudeKeyEnv(source, KEY);
    // والأوامر اللي يشغّلها الوكيل ما تشوف المفتاح (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB)
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: KEY, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1", CLAUDE_CONFIG_DIR: path.join(process.env.SEEWORK_DATA_DIR!, "claude") });
    expect(source.ANTHROPIC_API_KEY).toBe("old");
  });

  it("claudeKeySettings: إخفاء الأسرار عن أوامر الوكيل في طبقة --settings، فإعدادات المستخدم ما تقدر تلغيه", () => {
    expect(claudeKeySettings().env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe("1");
  });
});

describe("قراءة مخزن كلمات المرور", () => {
  const authWith = (store: SecretStore) => new ClaudeAuth({ store, file: path.join(dataDir, `store-${Math.random()}.json`) });

  it("مفتاح محفوظ بصيغة صحيحة: محفوظ وآخر 4 أحرف بس، والطريقة تشوفه", () => {
    const store = new MemoryStore();
    store.value = KEY;
    const a = authWith(store);
    expect(a.info()).toEqual({ mode: "claudeLogin", keySaved: true, keyHint: KEY.slice(-4) });
    expect(JSON.stringify(a.info())).not.toContain(KEY.slice(0, 20));
    a.setMode("apiKey");
    expect(a.launch()).toEqual({ mode: "apiKey", key: KEY });
  });

  it("قيمة تالفة في المخزن (مو بصيغة sk-ant-): تنتجاهل كأنها ما فيه مفتاح", () => {
    const store = new MemoryStore();
    store.value = "not a key";
    const a = authWith(store);
    a.setMode("apiKey");
    expect(a.info().keySaved).toBe(false);
    expect(a.launch()).toEqual({ mode: "apiKey", key: null });
  });

  it("المخزن ما يشتغل (قراءة أو حفظ أو حذف): سبب عربي، والخادم ما يطيح، والمفتاح ما يطلع في الرسالة", () => {
    const broken: SecretStore = {
      get: () => {
        throw new Error("Secret Service not available");
      },
      set: () => {
        throw new Error("access denied");
      },
      delete: () => {
        throw new Error("access denied");
      },
    };
    const a = authWith(broken);
    expect(a.info().keySaved).toBe(false);
    expect(a.info().storeError).toMatch(/تعذّر الوصول إلى مخزن كلمات المرور.*Secret Service/);
    expect(() => a.saveKey(KEY)).toThrow(/تعذّر الوصول إلى مخزن كلمات المرور/);
    try {
      a.saveKey(KEY);
    } catch (err) {
      expect((err as Error).message).not.toContain(KEY.slice(7, 30));
    }
    expect(a.info().keySaved).toBe(false);
    expect(() => a.deleteKey()).toThrow(/تعذّر الوصول إلى مخزن كلمات المرور/);
  });

  it("systemKeyStore: مدخل SeeWork/anthropic-api-key، والحذف بدون مفتاح ينجح، وأي خطأ ثاني يوصل", () => {
    const made: string[] = [];
    const values = new Map<string, string>();
    let deleteError: Error | null = null;
    const load: KeyringLoader = () => ({
      Entry: class {
        private service: string;
        constructor(service: string, account: string) {
          this.service = service;
          made.push(`${service}/${account}`);
        }
        getPassword() {
          return values.get(this.service) ?? null;
        }
        setPassword(v: string) {
          values.set(this.service, v);
        }
        deletePassword() {
          if (deleteError) throw deleteError;
          values.delete(this.service);
          return true;
        }
      },
    });
    const s = systemKeyStore(load);
    // ما تتحمّل المكتبة قبل أول استخدام
    expect(made).toEqual([]);
    expect(s.get()).toBeNull();
    s.set(KEY);
    expect(s.get()).toBe(KEY);
    expect(made).toEqual([`${KEYRING_SERVICE}/${KEYRING_ACCOUNT}`, `${LEGACY_KEYRING_SERVICE}/${KEYRING_ACCOUNT}`]);
    s.delete();
    expect(s.get()).toBeNull();
    deleteError = new Error("No matching entry found in secure storage");
    expect(() => s.delete()).not.toThrow();
    deleteError = new Error("Platform secure storage failure");
    expect(() => s.delete()).toThrow("Platform secure storage failure");
  });
});

describe("اختبار المفتاح (GET /v1/models)", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** fetch وهمي يسجّل الطلب ويرد بالرمز المعطى (أو يرمي) */
  const stub = (reply: number | Error) => {
    const seen: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      if (reply instanceof Error) throw reply;
      return new Response(null, { status: reply });
    });
    return seen;
  };

  it("ما يتبع إعادة التوجيه (redirect: error)، ويرسل المفتاح لـ api.anthropic.com بس", async () => {
    const seen = stub(200);
    expect((await testAnthropicKey(KEY)).result).toBe("valid");
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0].url).host).toBe("api.anthropic.com");
    expect(seen[0].init.redirect).toBe("error");
    expect((seen[0].init.headers as Record<string, string>)["x-api-key"]).toBe(KEY);
  });

  it("الرموز: 401/403 غير صالح، وغيرها أو فشل الاتصال (ومنه رفض التوجيه) تعذّر الاتصال؛ والرسالة ما فيها المفتاح", async () => {
    for (const [reply, result] of [
      [401, "invalid"],
      [403, "invalid"],
      [500, "unreachable"],
      [302, "unreachable"],
      [new TypeError("fetch failed: redirect mode is set to error"), "unreachable"],
    ] as const) {
      stub(reply);
      const r = await testAnthropicKey(KEY);
      expect(r.result).toBe(result);
      expect(r.message).not.toContain(KEY.slice(7, 30));
    }
  });
});

describe("عنوان API في طريقة المفتاح: api.anthropic.com بس", () => {
  const managed = (url: string): SettingsSources => [{ source: "user", settings: {} }, { source: "managed", settings: { env: { ANTHROPIC_BASE_URL: url } } }];

  it("طبقة --settings تثبّت العنوان (تغلب إعدادات المستخدم والمشروع)", () => {
    expect(claudeKeySettings().env.ANTHROPIC_BASE_URL).toBe(ANTHROPIC_API_URL);
  });

  it("isAnthropicUrl: https://api.anthropic.com بس (بدون منفذ ثاني ولا بيانات دخول)", () => {
    for (const ok of ["", "https://api.anthropic.com", "https://api.anthropic.com/", "https://api.anthropic.com:443"]) expect(isAnthropicUrl(ok)).toBe(true);
    for (const bad of ["http://api.anthropic.com", "https://proxy.example.com", "https://api.anthropic.com.evil.io", "https://api.anthropic.com:8443", "https://u:p@api.anthropic.com", "غلط"]) expect(isAnthropicUrl(bad)).toBe(false);
  });

  it("الإعدادات المُدارة بعنوان ثاني: رفض برسالة فيها اسم الخادم بس (بدون المسار ولا بيانات الدخول)", async () => {
    const msg = await anthropicEndpointProblem("/x", async () => managed("https://user:secret@gateway.corp.example:8080/v1/path"));
    expect(msg).toBe(ENDPOINT_MANAGED_MESSAGE("gateway.corp.example:8080"));
    expect(msg).not.toContain("secret");
    expect(msg).not.toContain("/v1/path");
  });

  it("إعدادات المستخدم بعنوان ثاني: ما ترفض (طبقة --settings تغلبها) لكن تنسجّل كتحذير", async () => {
    const sources: SettingsSources = [{ source: "user", settings: { env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } } }];
    expect(await anthropicEndpointProblem("/x", async () => sources)).toBeNull();
    expect(readAll(logDir)).toContain("proxy.example.com");
  });

  it("عنوان Anthropic في المُدارة، أو ما فيه عنوان: سليم؛ وتعذّر القراءة: رفض (ما نخاطر بالمفتاح)", async () => {
    expect(await anthropicEndpointProblem("/x", async () => managed("https://api.anthropic.com"))).toBeNull();
    expect(await anthropicEndpointProblem("/x", async () => [])).toBeNull();
    expect(
      await anthropicEndpointProblem("/x", async () => {
        throw new Error("boom");
      }),
    ).toBe(ENDPOINT_UNVERIFIED_MESSAGE);
  });

  it("الخادم: بدء جلسة Claude بطريقة المفتاح يُرفض لو المُدارة فيها عنوان ثاني؛ وطريقة الدخول ما تتأثر", async () => {
    const store = new MemoryStore();
    store.value = KEY;
    const auth = new ClaudeAuth({ store, file: path.join(dataDir, "endpoint-auth.json"), resolveSettings: async () => managed("https://gateway.corp.example") });
    auth.setMode("apiKey");
    const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => RAW, sessionsDir, claudeAuth: auth, createAdapter: () => new FakeAdapter() });
    servers.push(h);
    const c = await connect(h);
    const err = await c.ask({ type: "start-session", cwd: plain, engine: "claude-code", isolation: "direct" }, "error");
    expect(err.message).toBe(ENDPOINT_MANAGED_MESSAGE("gateway.corp.example"));
    expect(c.of("session")).toHaveLength(0);
    expect(await new ClaudeAuth({ store, file: path.join(dataDir, "endpoint-login.json"), resolveSettings: async () => managed("https://gateway.corp.example") }).endpointProblem(plain)).toBeNull();
  });

  it("التنقية تمسح أي مفتاح sk-ant- حتى المقطوع", () => {
    expect(redactSecrets(`x ${KEY} y`)).not.toContain("TESTKEY");
    expect(redactSecrets("key=sk-ant-abc")).not.toContain("sk-ant-abc");
  });
});
