import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import path from "node:path";
import { CUSTOM_PROVIDER_PREFIX, MAX_CUSTOM_PROVIDERS, MAX_PROVIDER_NAME, MODEL_ID, type ModelChoice, type ModelProvider, type ProviderModel } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { systemKeyStore, type SecretStore } from "./claudeAuth.js";
import { userDataDir } from "./datadir.js";
import { getLogger, scope } from "./log.js";

/**
 * مزوّدو النماذج: مفاتيح الخدمات، والخوادم المحلية، والخوادم المخصصة. الصفحة والتخزين ملك SeeWork وما ترتبط بمحرّك؛
 * OpenCode هو اللي يشغّلها الحين، وopenCodeProviders يحوّلها لصيغته.
 *
 * - المفاتيح في مخزن كلمات المرور حق النظام، وproviders.json فيه الأسماء والعناوين بس. المفتاح ما يرجع للواجهة ولا ينكتب في سجل.
 * - LM Studio وOllama يكتشفهم OpenCode 2.4.4 لحاله (جرّبناه)، فنقرأهم للعرض بس. llama.cpp والمخصص نكتشف نماذجهم
 *   ونمررها صراحة: خيار discovery في إعدادات OpenCode ما أظهر أي نموذج في التجربة.
 */
const log = scope("server");

let storeFor = (id: string): SecretStore => systemKeyStore(undefined, `provider:${id}`);
let doFetch: typeof fetch = (...args) => fetch(...args);
/** للاختبارات: مخزن في الذاكرة، وشبكة وهمية */
export function setProviderBackends(b: { store?: typeof storeFor; fetch?: typeof fetch }) {
  if (b.store) storeFor = b.store;
  if (b.fetch) doFetch = b.fetch;
  results.clear();
}

export class ProviderError extends Error {}

interface Custom {
  id: string;
  name: string;
  baseUrl: string;
}
/** ref = اسم النموذج عند خادمه، لو ما يصلح معرّفاً عندنا */
type Found = ProviderModel & { ref?: string };
interface Def {
  id: string;
  name: string;
  kind: ModelProvider["kind"];
  baseUrl?: string;
  timeoutMs: number;
  models(key: string | null): Promise<Found[] | null>;
}

// ------------------------------------------------------------------ التخزين

const file = () => path.join(userDataDir(), "providers.json");

function customs(): Custom[] {
  let raw: unknown;
  try {
    raw = (JSON.parse(readFileSync(file(), "utf8")) as { custom?: unknown }).custom;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("تعذّرت قراءة ملف المزوّدين", { err });
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return (raw as Partial<Custom>[]).flatMap((c) => {
    try {
      return typeof c?.id === "string" && /^sw-[a-z0-9]{4,16}$/.test(c.id) ? [{ id: c.id, name: cleanName(c.name), baseUrl: cleanUrl(c.baseUrl) }] : [];
    } catch {
      return [];
    }
  });
}

function writeCustoms(list: Custom[]) {
  mkdirSync(path.dirname(file()), { recursive: true });
  atomicWriteFileSync(file(), JSON.stringify({ v: 1, custom: list }, null, 1));
}

function readKey(id: string): string | null {
  try {
    const key = storeFor(id).get() || null;
    if (key) getLogger().addSecret(key);
    return key;
  } catch (err) {
    log.warn("تعذّر قراءة مفتاح المزوّد", { err, data: { provider: id } });
    return null;
  }
}

function cleanName(v: unknown): string {
  const name = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > MAX_PROVIDER_NAME || /\p{Cc}/u.test(name)) throw new ProviderError(`يجب أن يكون اسم المزوّد من 1 إلى ${MAX_PROVIDER_NAME} حرف.`);
  return name;
}

/** عنوان على هذا الجهاز أو شبكته الخاصة: http مقبول. برا كذا المفتاح والكود يمشون مكشوفين */
export function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || (isIPv4(h) && h.startsWith("127."));
}
/** isIPv4 أولاً: ‎10.evil.example.com اسم عام مو عنوان داخلي */
const isPrivateHost = (h: string) => isLocalHost(h) || (isIPv4(h) && /^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h));

function cleanUrl(v: unknown): string {
  let u: URL;
  try {
    u = new URL(typeof v === "string" ? v.trim() : "");
  } catch {
    throw new ProviderError("العنوان غير صحيح. مثال: http://127.0.0.1:8080/v1");
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || u.search || u.hash) throw new ProviderError("العنوان غير صحيح. مثال: http://127.0.0.1:8080/v1");
  if (u.protocol === "http:" && !isPrivateHost(u.hostname)) throw new ProviderError("العنوان خارج شبكتك يجب أن يبدأ بـ https، حتى لا يُرسل المفتاح والكود مكشوفين.");
  return u.href.replace(/\/+$/, "");
}

const KEY = /^[\x21-\x7e]{8,400}$/;

let version = 0;
/** يزيد مع كل حفظ أو حذف: المحادثة تعرف إن خادم محرّكها اشتغل بإعداد قديم */
export const providersVersion = (): number => version;
let seenModels = 0;
/** يتغيّر لما تتغيّر نماذج خادم محلي أو مخصص: عملية OpenCode الشغّالة ما تعرفها لين تنعاد */
export const localModelsVersion = (): number => seenModels;

/** يحفظ مفتاح خدمة معروفة، أو يضيف مزوّداً مخصصاً أو يعدّله. key: undefined = يبقى، "" = ينحذف */
export function saveProvider(raw: { id?: unknown; name?: unknown; baseUrl?: unknown; key?: unknown }): string {
  const key = raw.key === undefined ? undefined : typeof raw.key === "string" ? raw.key.trim() : null;
  if (key === null || (key && !KEY.test(key))) throw new ProviderError("المفتاح غير صحيح. انسخه كاملاً بدون مسافات.");
  if (key) getLogger().addSecret(key);
  const setKey = (id: string) => {
    if (key) storeFor(id).set(key);
    else if (key === "") storeFor(id).delete();
  };
  const cloud = CLOUD.find((c) => c.id === raw.id);
  if (cloud) {
    if (!key) throw new ProviderError("المفتاح غير صحيح. انسخه كاملاً بدون مسافات.");
    setKey(cloud.id);
    changed(cloud.id);
    return cloud.id;
  }
  const list = customs();
  const old = raw.id === undefined ? undefined : list.find((c) => c.id === raw.id);
  if (raw.id !== undefined && !old) throw new ProviderError("المزوّد غير موجود.");
  if (!old && list.length >= MAX_CUSTOM_PROVIDERS) throw new ProviderError(`الحد ${MAX_CUSTOM_PROVIDERS} مزوّداً مخصصاً.`);
  const next: Custom = { id: old?.id ?? CUSTOM_PROVIDER_PREFIX + randomBytes(4).toString("hex"), name: cleanName(raw.name), baseUrl: cleanUrl(raw.baseUrl) };
  // عنوان جديد بمفتاح قديم: المفتاح ما يروح لخادم ثاني إلا لو كتبه المستخدم معه
  if (old && old.baseUrl !== next.baseUrl && key === undefined) storeFor(old.id).delete();
  setKey(next.id);
  writeCustoms(old ? list.map((c) => (c === old ? next : c)) : [...list, next]);
  changed(next.id);
  return next.id;
}

/** يحذف مفتاح الخدمة، أو المزوّد المخصص بمفتاحه */
export function deleteProvider(id: unknown): void {
  const list = customs();
  const known = list.find((c) => c.id === id);
  if (!known && !CLOUD.some((c) => c.id === id)) throw new ProviderError("المزوّد غير موجود.");
  // المفتاح أول: لو فشل حذفه يبقى المزوّد ظاهر ويقدر يعيد المحاولة
  storeFor(id as string).delete();
  if (known) writeCustoms(list.filter((c) => c !== known));
  changed(id as string);
}

/** لكل مزوّد: يتبدّل مع كل حفظ أو حذف، فنتيجة فحص بدأ قبله ما تنحفظ */
const stamps = new Map<string, object>();

function changed(id: string) {
  results.delete(id);
  stamps.set(id, {});
  version++;
}

// ------------------------------------------------------------------ قراءة النماذج

const MAX_BODY = 12_000_000;
const MAX_MODELS = 1000;

async function getJson(url: string, opts: { key?: string | null; timeoutMs: number; body?: object }): Promise<any> {
  // redirect: المفتاح ما يلحق تحويلة لخادم ثاني
  const res = await doFetch(url, {
    method: opts.body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(opts.timeoutMs),
    headers: { accept: "application/json", ...(opts.body ? { "content-type": "application/json" } : {}), ...(opts.key ? { authorization: `Bearer ${opts.key}` } : {}) },
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    throw new HttpError(res.status);
  }
  const text = await res.text();
  if (text.length > MAX_BODY) throw new Error("too large");
  return JSON.parse(text);
}
class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 150) : undefined);
/** llama.cpp يسمّي النموذج بمسار ملفه، والمسار ممكن فيه مسافات أو اسم المستخدم */
const fileName = (id: string) => (/\.gguf$/i.test(id) ? id.split(/[\\/]/).at(-1)!.slice(0, -5) : undefined);
/** نص من خادم خارجي: المعرّف لازم يطابق شكل النموذج، والباقي ينقص */
function model(id: unknown, rest: { name?: unknown; context?: unknown; loaded?: boolean | undefined; tools?: boolean | undefined; vision?: boolean | undefined; free?: boolean }): Found[] {
  if (typeof id !== "string" || !id || id.length > 1000) return [];
  const file = fileName(id);
  const own = file ? file.replace(/[^\w.-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 100) : id;
  if (!MODEL_ID.test(own)) return [];
  const context = num(rest.context);
  return [{ id: own, ...(own === id ? {} : { ref: id }), name: str(rest.name) ?? file ?? id, ...(context ? { context } : {}), ...(rest.loaded === undefined ? {} : { loaded: rest.loaded }), ...(rest.tools === undefined ? {} : { tools: rest.tools }), ...(rest.vision === undefined ? {} : { vision: rest.vision }), ...(rest.free ? { free: true as const } : {}) }];
}
/** كل خادم يقولها بطريقته: أنواع المدخلات (OpenRouter)، أو قائمة قدرات */
function sees(m: any): boolean | undefined {
  const inputs = m?.architecture?.input_modalities ?? m?.input_modalities;
  if (Array.isArray(inputs)) return inputs.includes("image");
  return Array.isArray(m?.capabilities) && m.capabilities.includes("vision") ? true : undefined;
}
const rows = (v: unknown): any[] => {
  if (!Array.isArray(v)) throw new Error("no model list");
  return v.filter((x) => x && typeof x === "object").slice(0, MAX_MODELS);
};
const isChat = (id: unknown) => typeof id === "string" && !/embed|whisper|rerank|(^|[-/])tts|guard/i.test(id);

const CLOUD_TIMEOUT = 12_000;
/** المنفذ المقفول على ويندوز ياخذ ثواني لين يرفض، والخادم الشغّال على نفس الجهاز يرد فوراً */
const LOCAL_TIMEOUT = 900;

const CLOUD: Def[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    kind: "cloud",
    timeoutMs: CLOUD_TIMEOUT,
    async models(key) {
      // قائمة النماذج عامة وتنجح بأي مفتاح، فالمفتاح نفسه ينفحص هنا
      const [list] = await Promise.all([
        getJson("https://openrouter.ai/api/v1/models", { timeoutMs: CLOUD_TIMEOUT }),
        getJson("https://openrouter.ai/api/v1/key", { key, timeoutMs: CLOUD_TIMEOUT }),
      ]);
      return rows(list.data).flatMap((m) => model(m.id, {
        name: m.name,
        context: m.context_length,
        tools: Array.isArray(m.supported_parameters) ? m.supported_parameters.includes("tools") : undefined,
        vision: sees(m),
        free: Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0,
      }));
    },
  },
  {
    id: "groq",
    name: "Groq",
    kind: "cloud",
    timeoutMs: CLOUD_TIMEOUT,
    async models(key) {
      const list = await getJson("https://api.groq.com/openai/v1/models", { key, timeoutMs: CLOUD_TIMEOUT });
      return rows(list.data).filter((m) => m.active !== false && isChat(m.id)).flatMap((m) => model(m.id, { context: m.context_window }));
    },
  },
];

const LMSTUDIO = "http://127.0.0.1:1234";
const OLLAMA = "http://127.0.0.1:11434";
const LLAMACPP = "http://127.0.0.1:8080";
const LLAMACPP_ID = `${CUSTOM_PROVIDER_PREFIX}llamacpp`;

const LOCAL: Def[] = [
  {
    id: "lmstudio",
    name: "LM Studio",
    kind: "local",
    baseUrl: LMSTUDIO,
    timeoutMs: LOCAL_TIMEOUT,
    async models() {
      const list = await getJson(`${LMSTUDIO}/api/v0/models`, { timeoutMs: LOCAL_TIMEOUT });
      return rows(list.data).filter((m) => m.type === "llm" || m.type === "vlm").flatMap((m) => {
        const loaded = m.state === "loaded";
        return model(m.id, { context: (loaded && num(m.loaded_context_length)) || m.max_context_length, loaded, tools: Array.isArray(m.capabilities) ? m.capabilities.includes("tool_use") : undefined, vision: m.type === "vlm" });
      });
    },
  },
  {
    id: "ollama",
    name: "Ollama",
    kind: "local",
    baseUrl: OLLAMA,
    timeoutMs: LOCAL_TIMEOUT,
    async models() {
      const [tags, ps] = await Promise.all([
        getJson(`${OLLAMA}/api/tags`, { timeoutMs: LOCAL_TIMEOUT }),
        getJson(`${OLLAMA}/api/ps`, { timeoutMs: LOCAL_TIMEOUT }).catch(() => ({ models: [] })),
      ]);
      const running = new Map<string, number | undefined>(rows(ps.models ?? []).map((m) => [String(m.model ?? m.name), num(m.context_length)]));
      return (await Promise.all(rows(tags.models).slice(0, 60).map(async (m) => {
        const id = m.model ?? m.name;
        const info = await getJson(`${OLLAMA}/api/show`, { timeoutMs: 3000, body: { model: id } }).catch(() => null);
        const caps: unknown = info?.capabilities ?? m.capabilities;
        if (Array.isArray(caps) && !caps.includes("completion")) return [];
        const max = Object.entries(info?.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1];
        return model(id, { context: running.get(id) ?? max, loaded: running.has(id), tools: Array.isArray(caps) ? caps.includes("tools") : undefined, vision: Array.isArray(caps) ? caps.includes("vision") : undefined });
      }))).flat();
    },
  },
  {
    id: LLAMACPP_ID,
    name: "llama.cpp",
    kind: "local",
    baseUrl: LLAMACPP,
    timeoutMs: LOCAL_TIMEOUT,
    async models() {
      const list = await getJson(`${LLAMACPP}/v1/models`, { timeoutMs: LOCAL_TIMEOUT });
      const mine = rows(list.data).filter((m) => m.owned_by === "llamacpp");
      // 8080 منفذ شائع: برنامج ثاني عليه مو llama.cpp
      if (!mine.length) return null;
      const props = await getJson(`${LLAMACPP}/props`, { timeoutMs: LOCAL_TIMEOUT }).catch(() => null);
      const caps = props?.chat_template_caps?.supports_tools;
      return mine.flatMap((m) => model(m.id, {
        context: props?.default_generation_settings?.n_ctx ?? m.meta?.n_ctx,
        loaded: true,
        tools: typeof caps === "boolean" ? caps : undefined,
        vision: typeof props?.modalities?.vision === "boolean" ? props.modalities.vision : undefined,
      }));
    },
  },
];

const customDef = (c: Custom): Def => {
  const timeoutMs = isLocalHost(new URL(c.baseUrl).hostname) ? 2000 : 8000;
  return {
    ...c,
    kind: "custom",
    timeoutMs,
    async models(key) {
      const list = await getJson(`${c.baseUrl}/models`, { key, timeoutMs });
      return rows(list.data).filter((m) => isChat(m.id)).flatMap((m) => model(m.id, { name: m.name, context: m.context_length ?? m.max_model_len ?? m.context_window ?? m.meta?.n_ctx, vision: sees(m) }));
    },
  };
};

type Result = Pick<ModelProvider, "state" | "error"> & { models: Found[]; at: number };
const results = new Map<string, Result>();

async function check(def: Def, key: string | null): Promise<void> {
  const stamp = stamps.get(def.id);
  let r: Omit<Result, "at">;
  if (def.kind === "cloud" && !key) r = { state: "off", models: [] };
  else {
    try {
      const models = await def.models(key);
      r = models ? { state: "ok", models } : { state: "off", models: [] };
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 0;
      const code = (err as { cause?: { code?: unknown } }).cause?.code;
      log.debug("لم تُقرأ نماذج المزوّد", { data: { provider: def.id, status, code: String(code ?? (err as Error).name) } });
      // الخادم المحلي المقفول حالة عادية، مو خطأ
      if (def.kind === "local") r = { state: "off", models: [] };
      else r = {
        state: "error",
        models: [],
        error: status === 401 || status === 403 ? `رفض ${def.name} المفتاح. تأكد منه ثم احفظه من جديد.`
          : status || err instanceof SyntaxError || (err as Error).message === "no model list" ? `لم يُرجع ${def.name} قائمة نماذج. تأكد من العنوان، فغالباً ينتهي بـ /v1.`
          : `تعذّر الاتصال بـ ${def.name}. تأكد أن الخادم يعمل وأن الشبكة متصلة.`,
      };
    }
  }
  // انحفظ أو انحذف وسط الفحص: النتيجة لإعداد قديم
  if (stamp !== stamps.get(def.id)) return;
  const ids = (list: readonly Found[]) => list.map((m) => m.id).sort().join("\n");
  // الخطأ ما ينحسب اختفاءً: انقطاع لحظة ما يعيد تشغيل المحادثات
  if (def.kind !== "cloud" && r.state !== "error" && ids(results.get(def.id)?.models ?? []) !== ids(r.models)) seenModels++;
  results.set(def.id, { ...r, at: Date.now() });
}

export const LOCAL_PROVIDERS: readonly string[] = LOCAL.map((d) => d.id);
const defs = (): Def[] => [...CLOUD, ...LOCAL, ...customs().map(customDef)];

/** الحالة كما نعرفها الحين، بدون شبكة وبدون أي مفتاح */
export function listProviders(): ModelProvider[] {
  return defs().map((d) => {
    const keySaved = d.kind !== "local" && !!readKey(d.id);
    const r = results.get(d.id);
    return {
      id: d.id,
      name: d.name,
      kind: d.kind,
      ...(d.baseUrl ? { baseUrl: d.baseUrl } : {}),
      keySaved,
      state: r?.state ?? (d.kind === "cloud" && !keySaved ? "off" : "checking"),
      ...(r?.error ? { error: r.error } : {}),
      models: (r?.models ?? []).map(({ ref: _, ...m }) => m),
    };
  });
}

/** يسأل كل المزوّدين (أو اللي في ids) عن نماذجهم */
export async function checkProviders(ids?: readonly string[]): Promise<ModelProvider[]> {
  await Promise.all(defs().filter((d) => !ids || ids.includes(d.id)).map((d) => check(d, d.kind === "local" ? null : readKey(d.id))));
  return listProviders();
}

/** فيه مزوّد أضافه المستخدم؟ (المحلي ينكتشف لحاله وما ينحسب) */
export const hasSavedProviders = (): boolean => customs().length > 0 || CLOUD.some((c) => readKey(c.id));

// ------------------------------------------------------------------ OpenCode

const FRESH_MS = 30_000;

/** المزوّدون بصيغة إعدادات OpenCode (providers.<id>). فيه المفاتيح: ما ينطبع ولا ينكتب في ملف */
export async function openCodeProviders(): Promise<Record<string, object>> {
  const out: Record<string, object> = {};
  for (const c of CLOUD) {
    const apiKey = readKey(c.id);
    if (apiKey) out[c.id] = { settings: { apiKey } };
  }
  const listed = [...LOCAL.filter((d) => d.id === LLAMACPP_ID), ...customs().map(customDef)];
  await Promise.all(listed.map(async (d) => {
    const key = d.kind === "local" ? null : readKey(d.id);
    const old = results.get(d.id);
    if (!old || Date.now() - old.at > FRESH_MS || old.state === "error") await check(d, key);
    const models = results.get(d.id)?.models ?? [];
    if (!models.length) return;
    out[d.id] = {
      name: d.name,
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: d.kind === "local" ? `${d.baseUrl}/v1` : d.baseUrl, apiKey: key ?? "none" },
      models: Object.fromEntries(models.map((m) => [m.id, {
        name: m.name,
        ...(m.ref ? { modelID: m.ref } : {}),
        ...(m.tools === undefined ? {} : { capabilities: { tools: m.tools, input: ["text"], output: ["text"] } }),
        ...(m.context ? { limit: { context: m.context, output: Math.min(8192, Math.floor(m.context / 4)) } } : {}),
      }])),
    };
  }));
  return out;
}

// ------------------------------------------------------------------ محرّك HUOM

/** وين يكلّم محرّك HUOM نموذجاً، بدون OpenCode. key ما ينطبع */
export interface ChatTarget {
  provider: string;
  name: string;
  /** جذر الواجهة المتوافقة مع OpenAI، قبل ‎/chat/completions */
  base: string;
  key: string | null;
  /** اسم النموذج عند خادمه */
  model: string;
  local: boolean;
  free: boolean;
  context?: number;
  tools?: boolean;
  vision?: boolean;
  loaded?: boolean;
}

const CHAT_BASE: Record<string, string> = { openrouter: "https://openrouter.ai/api/v1", groq: "https://api.groq.com/openai/v1" };

/** كل النماذج اللي نعرفها الحين، من آخر فحص للمزوّدين. القيمة: مزوّد/نموذج */
export function chatTargets(): Map<string, ChatTarget> {
  const out = new Map<string, ChatTarget>();
  for (const d of defs()) {
    const r = results.get(d.id);
    if (r?.state !== "ok" || !r.models.length) continue;
    const base = CHAT_BASE[d.id] ?? (d.kind === "local" ? `${d.baseUrl}/v1` : d.baseUrl);
    if (!base) continue;
    const local = isLocalHost(new URL(base).hostname);
    const key = d.kind === "local" ? null : readKey(d.id);
    for (const m of r.models) {
      out.set(`${d.id}/${m.id}`, {
        provider: d.id, name: `${d.name} / ${m.name}`, base, key, model: m.ref ?? m.id, local, free: local || m.free === true,
        ...(m.context ? { context: m.context } : {}), ...(m.tools === undefined ? {} : { tools: m.tools }), ...(m.vision === undefined ? {} : { vision: m.vision }), ...(m.loaded === undefined ? {} : { loaded: m.loaded }),
      });
    }
  }
  return out;
}

/** أقل سياق تكفيه أدوات المساعد وتعليماته ومحادثة قصيرة */
const MIN_ASSISTANT_CONTEXT = 8_000;
/** والبرمجة: ملفات ونتائج أوامر */
export const MIN_CODING_CONTEXT = 32_000;
const fits = (t: ChatTarget, min = MIN_ASSISTANT_CONTEXT) => t.tools !== false && (t.context === undefined || t.context >= min);

/**
 * ترتيب «تلقائي»: نموذج محمّل على الجهاز (فوري وخاص)، ثم المجاني في السحابة (الأكبر سياقاً)، ثم محلي يحتاج تحميل.
 * المدفوع ما ينختار لحاله أبداً: المستخدم يحدده بنفسه
 */
export function autoTargets(all: ReadonlyMap<string, ChatTarget>, min = MIN_ASSISTANT_CONTEXT): string[] {
  const rank = (t: ChatTarget) => (t.local ? (t.loaded ? 0 : 2) : 1);
  return [...all].filter(([, t]) => t.free && t.tools === true && fits(t, min)).sort(([, a], [, b]) => rank(a) - rank(b) || (b.context ?? 0) - (a.context ?? 0)).map(([id]) => id);
}

/** للواجهة: النماذج اللي تصلح للمساعد أول، والباقي معلّم «خفيف» */
export function huomModels(): ModelChoice[] {
  const list = [...chatTargets()].map(([value, t]): ModelChoice => ({ value, label: t.name, ...(t.local ? { local: true as const } : {}), ...(t.free && !t.local ? { free: true as const } : {}), ...(t.vision ? { vision: true as const } : {}), ...(fits(t) ? {} : { light: true as const }) }));
  const rank = (m: ModelChoice) => (m.light ? 4 : 0) + (m.local ? 0 : m.free ? 1 : 2);
  return list.sort((a, b) => rank(a) - rank(b));
}

/** آخر فحص قديم أو ما صار: نفحص قبل ما نختار */
export async function freshProviders(): Promise<void> {
  const old = defs().filter((d) => {
    const r = results.get(d.id);
    return !r || r.state === "error" || Date.now() - r.at > (d.kind === "cloud" ? 10 * 60_000 : FRESH_MS);
  });
  if (old.length) await checkProviders(old.map((d) => d.id));
}
