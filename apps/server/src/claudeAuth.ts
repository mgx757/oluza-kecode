import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ANTHROPIC_KEY_PATTERN, LEGACY_LABEL, type ClaudeAuthInfo, type ClaudeAuthMode, type ClaudeKeyTest } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { ownClaudeEnv, ownRemoteSettings } from "./claudeConfig.js";
import { userDataDir } from "./datadir.js";
import { getLogger, scope } from "./log.js";

/**
 * طريقة اتصال SeeWork بـ Claude. القواعد:
 * - الافتراضي تسجيل دخول Claude الخاص بـ SeeWork (claudeLogin، في مجلده المستقل: claudeConfig.ts)، و«مفتاح API» خيار في الإعدادات.
 * - المفتاح ينحفظ في مخزن كلمات المرور حق النظام فقط (Windows Credential Manager، Keychain في ماك، Secret Service في لينكس).
 *   ما يُكتب في ملف ولا سجل، وما يرجع للواجهة (آخر 4 أحرف بس)، وما يدخل process.env: ينمرّر لعملية Claude وحدها عبر env حق SDK.
 */

const log = scope("server");

/** مكان المفتاح في مخزن كلمات المرور */
export const KEYRING_SERVICE = "SeeWork";
/** المفاتيح المحفوظة قبل تغيير الاسم: تنقرا وتنتقل للاسم الجديد أول ما نحتاجها */
export const LEGACY_KEYRING_SERVICE = LEGACY_LABEL;
export const KEYRING_ACCOUNT = "anthropic-api-key";

/** مخزن سر واحد (يُستبدل في الاختبارات بمخزن في الذاكرة) */
export interface SecretStore {
  get(): string | null;
  set(value: string): void;
  delete(): void;
}

/** ما نحتاجه من مدخل @napi-rs/keyring (الواجهة المتزامنة) */
export interface KeyringEntry {
  getPassword(): string | null | undefined;
  setPassword(v: string): void;
  deletePassword(): boolean;
}
export type KeyringLoader = () => { Entry: new (service: string, account: string) => KeyringEntry };

const loadKeyring: KeyringLoader = () => createRequire(import.meta.url)("@napi-rs/keyring") as typeof import("@napi-rs/keyring");

/**
 * مخزن كلمات المرور حق النظام عبر @napi-rs/keyring؛ يتحمّل أول مرة نحتاجه حتى ما يطيح الخادم لو ملفه الأصلي ناقص.
 * load يُستبدل في الاختبارات بمكتبة وهمية
 */
export function systemKeyStore(load: KeyringLoader = loadKeyring, account = KEYRING_ACCOUNT): SecretStore {
  let entries: { now: KeyringEntry; old: KeyringEntry } | null = null;
  const open = () => {
    if (entries) return entries;
    const { Entry } = load();
    entries = { now: new Entry(KEYRING_SERVICE, account), old: new Entry(LEGACY_KEYRING_SERVICE, account) };
    return entries;
  };
  const missing = (err: unknown) => /no (matching )?entry|not found/i.test((err as Error).message);
  const read = (e: KeyringEntry) => {
    try {
      return e.getPassword() ?? null;
    } catch (err) {
      if (missing(err)) return null;
      throw err;
    }
  };
  const remove = (e: KeyringEntry) => {
    try {
      e.deletePassword();
    } catch (err) {
      // ما فيه مفتاح أصلاً: الحذف نجح فعلياً
      if (!missing(err)) throw err;
    }
  };
  return {
    get: () => {
      const { now, old } = open();
      const value = read(now);
      if (value !== null) return value;
      const saved = read(old);
      if (saved === null) return null;
      try {
        now.setPassword(saved);
        // ما نحذف القديم إلا بعد ما نتأكد إن الجديد انحفظ
        if (read(now) === saved) remove(old);
      } catch (err) {
        log.warn("تعذّر نقل المفتاح المحفوظ إلى الاسم الجديد؛ سنكمل بالمفتاح المحفوظ", { err });
      }
      return saved;
    },
    set: (v) => {
      const { now, old } = open();
      now.setPassword(v);
      remove(old);
    },
    delete: () => {
      const { now, old } = open();
      remove(now);
      remove(old);
    },
  };
}

/** المخزن الافتراضي لما ما ينمرّر مخزن؛ الاختبارات تبدّله بمخزن في الذاكرة حتى ما تلمس مخزن كلمات المرور الحقيقي */
let defaultStore: () => SecretStore = () => systemKeyStore();
export function setDefaultKeyStore(make: () => SecretStore) {
  defaultStore = make;
}

/** ما تحتاجه عملية Claude لتشتغل: المفتاح (لو الطريقة apiKey) أو تسجيل الدخول الموجود */
export type ClaudeLaunch = { mode: "apiKey"; key: string | null } | { mode: "claudeLogin" };

export const NO_KEY_MESSAGE = "لا يوجد مفتاح API محفوظ لـ Claude. افتح الإعدادات وأدخل المفتاح، أو اختر طريقة اتصال أخرى.";

/** نص خطأ المخزن بدون أي تفاصيل حساسة */
const storeProblem = (err: unknown) => `تعذّر الوصول إلى مخزن كلمات المرور في النظام: ${String((err as Error)?.message ?? err).slice(0, 200)}`;

/** نداء GET /v1/models (مجاني) للتأكد من المفتاح */
export type KeyTester = (key: string) => Promise<{ result: ClaudeKeyTest; message: string }>;

export const testAnthropicKey: KeyTester = async (key) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/models?limit=1", {
      method: "GET",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      // إعادة التوجيه ترسل x-api-key للعنوان الجديد: نرفضها (fetch يرمي، فتطلع «تعذّر الاتصال»)
      redirect: "error",
      signal: ctrl.signal,
    });
    if (res.ok) return { result: "valid", message: "المفتاح صالح." };
    if (res.status === 401 || res.status === 403) return { result: "invalid", message: "المفتاح غير صالح أو لا يملك صلاحية (رفضته Anthropic)." };
    return { result: "unreachable", message: `تعذّر التحقق: ردّت Anthropic بالرمز ${res.status}. حاول بعد قليل.` };
  } catch {
    return { result: "unreachable", message: "تعذّر الاتصال بـ Anthropic. تأكد من الاتصال بالإنترنت وحاول مرة أخرى." };
  } finally {
    clearTimeout(timer);
  }
};

export interface ClaudeAuthOptions {
  store?: SecretStore;
  /** قراءة طبقات إعدادات Claude (لفحص عنوان API)؛ الافتراضي resolveSettings حق SDK */
  resolveSettings?: SettingsResolver;
  /** ملف حفظ الطريقة (بدون أي سر)؛ الافتراضي claude-auth.json في مجلد البيانات */
  file?: string;
  tester?: KeyTester;
}

export class ClaudeAuth {
  private readonly store: SecretStore;
  private readonly file: string;
  private readonly tester: KeyTester;
  /** undefined = الافتراضي وقت الفحص (setDefaultSettingsResolver) */
  private readonly resolveSettings: SettingsResolver | undefined;
  private mode: ClaudeAuthMode;
  private key: string | null = null;
  private storeError: string | undefined;

  constructor(opts: ClaudeAuthOptions = {}) {
    this.store = opts.store ?? defaultStore();
    this.file = opts.file ?? path.join(userDataDir(), "claude-auth.json");
    this.tester = opts.tester ?? testAnthropicKey;
    this.resolveSettings = opts.resolveSettings;
    this.mode = this.readMode();
    try {
      const k = this.store.get();
      this.key = k && ANTHROPIC_KEY_PATTERN.test(k) ? k : null;
    } catch (err) {
      this.storeError = storeProblem(err);
      log.warn("تعذّر قراءة مفتاح Claude من مخزن كلمات المرور", { data: { reason: this.storeError } });
    }
    // المفتاح لو تسرّب داخل أي نص في السجل ينمسح حرفياً
    if (this.key) getLogger().addSecret(this.key);
    log.info("إعداد Claude", { data: { mode: this.mode, keySaved: !!this.key } });
  }

  private readMode(): ClaudeAuthMode {
    try {
      if (!existsSync(this.file)) return "claudeLogin";
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as { mode?: unknown };
      return raw.mode === "apiKey" ? "apiKey" : "claudeLogin";
    } catch {
      return "claudeLogin";
    }
  }

  info(): ClaudeAuthInfo {
    return {
      mode: this.mode,
      keySaved: !!this.key,
      ...(this.key ? { keyHint: this.key.slice(-4) } : {}),
      ...(this.storeError ? { storeError: this.storeError } : {}),
    };
  }

  setMode(mode: unknown) {
    if (mode !== "apiKey" && mode !== "claudeLogin") throw new Error("طريقة الاتصال غير معروفة.");
    this.mode = mode;
    mkdirSync(path.dirname(this.file), { recursive: true });
    atomicWriteFileSync(this.file, JSON.stringify({ mode }));
    log.info("تغيّرت طريقة الاتصال بـ Claude", { data: { mode } });
  }

  saveKey(key: unknown) {
    const k = typeof key === "string" ? key.trim() : "";
    // رسالة الرفض ما فيها المفتاح ولا جزء منه
    if (!ANTHROPIC_KEY_PATTERN.test(k)) throw new Error("صيغة المفتاح غير صحيحة: يبدأ مفتاح Anthropic بـ sk-ant- وبدون مسافات.");
    getLogger().addSecret(k);
    try {
      this.store.set(k);
    } catch (err) {
      throw new Error(storeProblem(err));
    }
    this.key = k;
    this.storeError = undefined;
    log.info("حُفظ مفتاح Claude في مخزن كلمات المرور");
  }

  deleteKey() {
    try {
      this.store.delete();
    } catch (err) {
      throw new Error(storeProblem(err));
    }
    this.key = null;
    log.info("حُذف مفتاح Claude من مخزن كلمات المرور");
  }

  async testKey(): Promise<{ result: ClaudeKeyTest; message: string }> {
    if (!this.key) return { result: "invalid", message: "لا يوجد مفتاح محفوظ." };
    const r = await this.tester(this.key);
    log.info("اختبار مفتاح Claude", { data: { result: r.result } });
    return r;
  }

  /** طريقة المفتاح: سبب يمنع تشغيل Claude في cwd لأن المفتاح ممكن يروح لغير Anthropic (null = سليم أو طريقة الدخول) */
  endpointProblem(cwd: string): Promise<string | null> {
    if (this.mode !== "apiKey") return Promise.resolve(null);
    return anthropicEndpointProblem(cwd, this.resolveSettings);
  }

  /** لعملية Claude فقط (env حق SDK)؛ لا تمرره لأي مكان ثاني */
  launch(): ClaudeLaunch {
    return this.mode === "claudeLogin" ? { mode: "claudeLogin" } : { mode: "apiKey", key: this.key };
  }
}

/** متغيرات تتقدّم على ANTHROPIC_API_KEY (أو توجّه الطلبات لمكان ثاني) فنشيلها في طريقة المفتاح */
const AUTH_OVERRIDES = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL|ANTHROPIC_PROFILE|ANTHROPIC_FEDERATION_RULE_ID|ANTHROPIC_ORGANIZATION_ID|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX|CLAUDE_CODE_USE_FOUNDRY)$/i;

/**
 * توثيق Claude Code (env-vars، «What the subprocess environment scrub removes»): العمليات اللي يشغّلها Claude
 * (Bash والـ hooks وخوادم MCP) ترث بيئته، إلا مع هذا المتغيّر = 1: يشيل منها المفتاح وأي متغيّر شكله سر،
 * وClaude نفسه يحتفظ بالمفتاح لطلباته. يحتاج v2.1.251 أو أحدث (SDK فيه 2.1.299).
 */
export const SUBPROCESS_SCRUB = "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB";

/**
 * بيئة عملية Claude في طريقة المفتاح: نسخة من بيئة الخادم بدون أي مصدر مصادقة ثاني (توثيق Claude Code:
 * مزوّد سحابي وANTHROPIC_AUTH_TOKEN يتقدّمون على ANTHROPIC_API_KEY)، وفيها المفتاح، والأوامر اللي يشغّلها الوكيل
 * ما تشوفه (SUBPROCESS_SCRUB). process.env نفسه ما يتغيّر.
 */
export function claudeKeyEnv(source: NodeJS.ProcessEnv, key: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(ownClaudeEnv(source))) if (!AUTH_OVERRIDES.test(k)) env[k] = v;
  env.ANTHROPIC_API_KEY = key;
  env[SUBPROCESS_SCRUB] = "1";
  return env;
}

/** العنوان الوحيد اللي يروح له مفتاح API */
export const ANTHROPIC_API_URL = "https://api.anthropic.com";

/**
 * إعدادات طبقة --settings (خيار settings في SDK) لطريقة المفتاح. توثيق Claude Code (settings، «Settings precedence»
 * و settings-reference، «How env values interact with your shell»): env في ملف إعدادات يغلب بيئة العملية (env حق SDK)،
 * ولو أكثر من مستوى ضبط نفس المتغيّر يطبّق الأعلى؛ و--settings يغلب إعدادات المستخدم والمشروع، وما يغلبه إلا managed.
 * فنثبّت هنا العنوان وإخفاء الأسرار حتى لو ~/.claude/settings.json فيه قيمة ثانية؛ managed نفحصه بـ anthropicEndpointProblem.
 */
export function claudeKeySettings(): { env: Record<string, string> } {
  return { env: { [SUBPROCESS_SCRUB]: "1", ANTHROPIC_BASE_URL: ANTHROPIC_API_URL } };
}

/** العنوان هو api.anthropic.com نفسه (https، بدون منفذ ثاني)؛ القيمة الفاضية = الافتراضي */
export function isAnthropicUrl(value: string): boolean {
  if (!value.trim()) return true;
  try {
    const u = new URL(value.trim());
    return u.protocol === "https:" && u.hostname === "api.anthropic.com" && (u.port === "" || u.port === "443") && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** طبقات الإعدادات كما يقرأها Claude (من الأقل أولوية للأعلى)؛ يُستبدل في الاختبارات */
export type SettingsSources = { source: string; settings: { env?: Record<string, unknown> } }[];
export type SettingsResolver = (cwd: string) => Promise<SettingsSources>;

/**
 * resolveSettings حق SDK: نفس محرك دمج الإعدادات حق Claude، بدون ما يشغّله (يشمل managed من الملف والسجل وMDM).
 * بدون "user": يشتغل داخل الخادم فيقرأ ~/.claude مو مجلدنا، وقيمة المستخدم أصلاً تنغلب بطبقة --settings
 */
export const sdkSettingsResolver: SettingsResolver = async (cwd) => {
  const { resolveSettings } = await import("@anthropic-ai/claude-agent-sdk");
  const serverManagedSettings = ownRemoteSettings();
  return (await resolveSettings({ cwd, settingSources: [], ...(serverManagedSettings ? { serverManagedSettings } : {}) })).sources;
};
let defaultResolver: SettingsResolver = sdkSettingsResolver;
export function setDefaultSettingsResolver(r: SettingsResolver) {
  defaultResolver = r;
}

export const ENDPOINT_MANAGED_MESSAGE = (host: string) =>
  `لم يُشغَّل Claude: إعدادات Claude المُدارة على هذا الجهاز (من جهة عملك) توجّه الطلبات إلى عنوان غير Anthropic (${host})، وSeeWork لا يرسل مفتاح API إلا إلى api.anthropic.com. استخدم «تسجيل دخول Claude Code»، أو اطلب من مسؤول الأجهزة تعديل الإعدادات.`;
export const ENDPOINT_UNVERIFIED_MESSAGE =
  "لم يُشغَّل Claude: تعذّرت قراءة إعدادات Claude، فتعذّر التأكد من أن مفتاح API سيُرسل إلى api.anthropic.com فقط. حاول مرة أخرى، أو استخدم «تسجيل دخول Claude Code».";

/** اسم الخادم بس من العنوان (بدون مسار ولا بيانات دخول) للرسائل والسجل */
const hostOf = (v: string) => {
  try {
    return new URL(v.trim()).host || "عنوان غير صالح";
  } catch {
    return "عنوان غير صالح";
  }
};

/**
 * طريقة المفتاح: سبب يمنع التشغيل لو المفتاح ممكن يروح لغير Anthropic، وإلا null.
 * - المستخدم والمشروع: قيمتهم تنغلب بطبقة --settings (claudeKeySettings)، فنسجّل تحذير بس.
 * - managed يغلب --settings: عنوان غير Anthropic فيه = رفض. وتعذّر القراءة = رفض (ما نخاطر بالمفتاح).
 * ملاحظة: resolveSettings ما يشغّل policyHelper (لو المؤسسة تستخدمه لحقن الإعدادات)؛ هذا ما نقدر نكشفه.
 */
export async function anthropicEndpointProblem(cwd: string, resolve: SettingsResolver = defaultResolver): Promise<string | null> {
  let sources: SettingsSources;
  try {
    sources = await resolve(cwd);
  } catch (err) {
    log.warn("تعذّرت قراءة إعدادات Claude للتأكد من عنوان API", { err });
    return ENDPOINT_UNVERIFIED_MESSAGE;
  }
  for (const s of sources) {
    const v = s.settings?.env?.ANTHROPIC_BASE_URL;
    if (typeof v !== "string" || isAnthropicUrl(v)) continue;
    if (s.source === "managed") {
      log.warn("الإعدادات المُدارة توجّه Claude إلى عنوان غير Anthropic؛ رُفضت طريقة المفتاح", { data: { host: hostOf(v) } });
      return ENDPOINT_MANAGED_MESSAGE(hostOf(v));
    }
    log.warn("تحتوي إعدادات Claude على ANTHROPIC_BASE_URL غير Anthropic؛ تم تجاهله في طريقة المفتاح", { data: { source: s.source, host: hostOf(v) } });
  }
  return null;
}

/** متغيرات مفاتيح تتقدّم على تسجيل الدخول؛ نشيلها في طريقة تسجيل الدخول حتى لو معرّفة في النظام */
const LOGIN_OVERRIDES = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN)$/i;

/** بيئة عملية Claude في طريقة تسجيل الدخول: نسخة من بيئة الخادم بدون مفاتيح، فيستخدم Claude تسجيل الدخول فعلاً */
export function claudeLoginEnv(source: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(ownClaudeEnv(source))) if (!LOGIN_OVERRIDES.test(k)) env[k] = v;
  return env;
}
