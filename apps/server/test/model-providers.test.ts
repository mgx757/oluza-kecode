import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { modelFit, remoteAllowed } from "@seework/shared";
import { checkProviders, deleteProvider, hasSavedProviders, listProviders, localModelsVersion, openCodeProviders, providersVersion, saveProvider, setProviderBackends } from "../src/providers.js";

const KEY = "sk-provider-test-123456";
let keys: Map<string, string>;
let routes: Record<string, unknown>;
let calls: { url: string; auth: string | null; redirect: RequestRedirect | undefined }[];

beforeEach(() => {
  keys = new Map();
  routes = {};
  calls = [];
  setProviderBackends({
    store: (id) => ({ get: () => keys.get(id) ?? null, set: (v) => void keys.set(id, v), delete: () => void keys.delete(id) }),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, auth: new Headers(init?.headers).get("authorization"), redirect: init?.redirect });
      const r = routes[url];
      if (r === undefined) throw new TypeError("fetch failed");
      return typeof r === "number" ? new Response("no", { status: r }) : typeof r === "string" ? new Response(r) : Response.json(r);
    }) as typeof fetch,
  });
});
afterEach(() => {
  for (const p of listProviders()) if (p.kind === "custom") deleteProvider(p.id);
});
const one = (id: string) => listProviders().find((p) => p.id === id)!;

describe("مزوّدو النماذج", () => {
  it("OpenRouter: المفتاح ينفحص، والمجاني والأدوات والسياق ينقرأون", async () => {
    expect(one("openrouter")).toMatchObject({ state: "off", keySaved: false });
    expect(hasSavedProviders()).toBe(false);
    routes["https://openrouter.ai/api/v1/key"] = { data: {} };
    routes["https://openrouter.ai/api/v1/models"] = { data: [
      { id: "a/free:free", name: "A", context_length: 65536, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"] },
      { id: "b/paid", name: "B", context_length: 8000, pricing: { prompt: "0.1", completion: "0" }, supported_parameters: [] },
      { id: "bad id with spaces" }, null,
    ] };
    saveProvider({ id: "openrouter", key: ` ${KEY} ` });
    await checkProviders(["openrouter"]);
    expect(one("openrouter")).toMatchObject({ state: "ok", keySaved: true, models: [
      { id: "a/free:free", name: "A", context: 65536, tools: true, free: true },
      { id: "b/paid", name: "B", context: 8000, tools: false },
    ] });
    expect(JSON.stringify(listProviders())).not.toContain(KEY);
    // القائمة العامة بدون مفتاح، وما فيه تحويل لخادم ثاني
    expect(calls.map((c) => [c.url.split("/").at(-1), c.auth])).toEqual([["models", null], ["key", `Bearer ${KEY}`]]);
    expect(calls.every((c) => c.redirect === "error")).toBe(true);
    expect(await openCodeProviders()).toEqual({ openrouter: { settings: { apiKey: KEY } } });
  });

  it("مفتاح مرفوض يطلع بسببه، والحذف يرجّعه مطفّى", async () => {
    routes["https://api.groq.com/openai/v1/models"] = 401;
    const before = providersVersion();
    saveProvider({ id: "groq", key: KEY });
    await checkProviders(["groq"]);
    expect(one("groq")).toMatchObject({ state: "error", error: expect.stringContaining("رفض Groq المفتاح") });
    deleteProvider("groq");
    expect(one("groq")).toMatchObject({ state: "off", keySaved: false });
    expect(providersVersion()).toBe(before + 2);
  });

  it("المحلي: سياق النموذج المحمّل هو اللي ينحسب، والمقفول ما هو خطأ", async () => {
    routes["http://127.0.0.1:1234/api/v0/models"] = { data: [
      { id: "q", type: "llm", state: "loaded", loaded_context_length: 4096, max_context_length: 262144, capabilities: ["tool_use"] },
      { id: "g", type: "vlm", state: "not-loaded", max_context_length: 131072 },
      { id: "e", type: "embeddings" },
    ] };
    await checkProviders();
    expect(one("lmstudio")).toMatchObject({ state: "ok", models: [{ id: "q", context: 4096, loaded: true, tools: true }, { id: "g", context: 131072, loaded: false }] });
    expect(one("ollama")).toMatchObject({ state: "off", models: [] });
    expect(one("ollama").error).toBeUndefined();
    expect(modelFit(one("lmstudio").models[0]!)).toBe("light");
    // OpenCode يكتشف LM Studio لحاله
    expect(await openCodeProviders()).toEqual({});
  });

  it("Ollama: الأدوات والسياق من show، ونماذج التضمين ما تطلع", async () => {
    routes["http://127.0.0.1:11434/api/tags"] = { models: [{ model: "qwen:9b" }] };
    routes["http://127.0.0.1:11434/api/ps"] = { models: [] };
    routes["http://127.0.0.1:11434/api/show"] = { capabilities: ["completion", "tools"], model_info: { "qwen.context_length": 40960 } };
    await checkProviders(["ollama"]);
    expect(one("ollama").models).toEqual([{ id: "qwen:9b", name: "qwen:9b", context: 40960, loaded: false, tools: true, vision: false }]);
    routes["http://127.0.0.1:11434/api/show"] = { capabilities: ["embedding"] };
    await checkProviders(["ollama"]);
    expect(one("ollama").models).toEqual([]);
  });

  it("llama.cpp: مسار الملف يصير معرّفاً نظيفاً، وبرنامج ثاني على 8080 ما ينحسب", async () => {
    const id = "C:/My Models/Qwen 9B.Q4.gguf";
    routes["http://127.0.0.1:8080/v1/models"] = { data: [{ id, owned_by: "llamacpp" }] };
    routes["http://127.0.0.1:8080/props"] = { default_generation_settings: { n_ctx: 32768 }, chat_template_caps: { supports_tools: true } };
    const before = localModelsVersion();
    await checkProviders(["sw-llamacpp"]);
    // نموذج جديد: المحادثة الشغّالة لازم تعرفه. نفس القائمة مرة ثانية ما تغيّر شي
    expect(localModelsVersion()).toBe(before + 1);
    await checkProviders(["sw-llamacpp"]);
    expect(localModelsVersion()).toBe(before + 1);
    expect(one("sw-llamacpp").models).toEqual([{ id: "Qwen-9B.Q4", name: "Qwen 9B.Q4", context: 32768, loaded: true, tools: true }]);
    expect(await openCodeProviders()).toMatchObject({ "sw-llamacpp": { settings: { baseURL: "http://127.0.0.1:8080/v1" }, models: { "Qwen-9B.Q4": { modelID: id, limit: { context: 32768, output: 8192 } } } } });
    routes["http://127.0.0.1:8080/v1/models"] = { data: [{ id: "x", owned_by: "other" }] };
    await checkProviders(["sw-llamacpp"]);
    expect(one("sw-llamacpp").state).toBe("off");
  });

  it("المخصص: ينحفظ بدون مفتاحه في الملف، وتغيير العنوان لحاله يحذف المفتاح", async () => {
    routes["https://models.example.com/v1/models"] = { data: [{ id: "big", max_model_len: 64000 }, { id: "text-embed-1" }] };
    const id = saveProvider({ name: " My  server ", baseUrl: "https://models.example.com/v1/", key: KEY });
    await checkProviders([id]);
    expect(one(id)).toMatchObject({ name: "My server", kind: "custom", baseUrl: "https://models.example.com/v1", keySaved: true, state: "ok", models: [{ id: "big", context: 64000 }] });
    expect(calls.at(-1)!.auth).toBe(`Bearer ${KEY}`);
    expect(readFileSync(path.join(process.env.SEEWORK_DATA_DIR!, "providers.json"), "utf8")).not.toContain(KEY);
    saveProvider({ id, name: "Renamed", baseUrl: "https://models.example.com/v1" });
    expect(one(id)).toMatchObject({ name: "Renamed", keySaved: true });
    saveProvider({ id, name: "Renamed", baseUrl: "https://other.example.com/v1" });
    expect(one(id).keySaved).toBe(false);
    await checkProviders([id]);
    expect(one(id)).toMatchObject({ state: "error", error: expect.stringContaining("تعذّر الاتصال بـ Renamed") });
    deleteProvider(id);
    expect(one(id)).toBeUndefined();
  });

  it("العنوان: http على الجهاز وشبكته بس، وبدون كلمة مرور فيه", () => {
    for (const baseUrl of ["http://example.com/v1", "ftp://127.0.0.1", "https://u:p@example.com/v1", "https://example.com/v1?k=1", "nonsense", undefined])
      expect(() => saveProvider({ name: "x", baseUrl }), String(baseUrl)).toThrow(/العنوان/);
    for (const host of ["10.evil.example.com", "127.evil.example.com", "8.8.8.8"]) expect(() => saveProvider({ name: "x", baseUrl: `http://${host}/v1` }), host).toThrow(/https/);
    expect(() => saveProvider({ name: "", baseUrl: "http://127.0.0.1:1/v1" })).toThrow(/اسم المزوّد/);
    expect(() => saveProvider({ id: "groq", key: "has space in it" })).toThrow(/المفتاح غير صحيح/);
    expect(() => saveProvider({ id: "sw-unknown", name: "x", baseUrl: "http://127.0.0.1:1/v1" })).toThrow(/غير موجود/);
    expect(saveProvider({ name: "lan", baseUrl: "http://192.168.1.5:8000/v1" })).toMatch(/^sw-/);
  });

  it("رد مو قائمة نماذج يقول راجع العنوان", async () => {
    routes["http://127.0.0.1:9/models"] = "<html>";
    const id = saveProvider({ name: "Web", baseUrl: "http://127.0.0.1:9" });
    await checkProviders([id]);
    expect(one(id).error).toContain("لم يُرجع Web قائمة نماذج");
  });

  it("من جهاز بعيد: ممنوع", () => {
    for (const cmd of [{ type: "providers-check" }, { type: "provider-save", id: "groq", key: KEY }, { type: "provider-delete", id: "groq" }]) expect(remoteAllowed(cmd)).toBe(false);
  });
});
