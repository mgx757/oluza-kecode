import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { CodexAuthInfo, CodexAuthMode } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { systemKeyStore, type SecretStore } from "./claudeAuth.js";
import { userDataDir } from "./datadir.js";
import { getLogger, scope } from "./log.js";

/**
 * طريقة اتصال Codex: حساب ChatGPT (الافتراضي، دخول codex نفسه) أو مفتاح OpenAI API من إعدادات SeeWork.
 * المفتاح في مخزن كلمات المرور حق النظام بس. يوصل لعملية Codex عبر stdin (account/login/start) ويبقى في ذاكرتها:
 * ما ينكتب في auth.json، وما يدخل بيئتها، فالأوامر اللي يشغّلها الوكيل ما تشوفه، ودخول المستخدم في الطرفية ما يتغيّر.
 */
const log = scope("engine:codex");

export type CodexLaunchAuth = { mode: "chatgpt" } | { mode: "apiKey"; key: string | null };

const KEY = /^sk-[A-Za-z0-9_-]{20,400}$/;
const file = () => path.join(userDataDir(), "codex-auth.json");

let store: SecretStore = systemKeyStore(undefined, "openai-api-key");
/** للاختبارات: مخزن في الذاكرة بدل مخزن النظام */
export function setCodexKeyStore(s: SecretStore) {
  store = s;
}

export function codexAuthMode(): CodexAuthMode {
  try {
    if (!existsSync(file())) return "chatgpt";
    return (JSON.parse(readFileSync(file(), "utf8")) as { mode?: unknown }).mode === "apiKey" ? "apiKey" : "chatgpt";
  } catch {
    return "chatgpt";
  }
}

export function setCodexAuthMode(mode: unknown): void {
  if (mode !== "apiKey" && mode !== "chatgpt") throw new Error("طريقة الاتصال غير معروفة.");
  mkdirSync(userDataDir(), { recursive: true });
  atomicWriteFileSync(file(), JSON.stringify({ mode }));
  log.info("تغيّرت طريقة الاتصال بـ Codex", { data: { mode } });
}

function codexKey(): string | null {
  try {
    const key = store.get();
    if (!key || !KEY.test(key)) return null;
    getLogger().addSecret(key);
    return key;
  } catch (err) {
    log.warn("تعذّرت قراءة مفتاح OpenAI من مخزن كلمات المرور", { err });
    return null;
  }
}

export function saveCodexKey(key: unknown): void {
  const text = typeof key === "string" ? key.trim() : "";
  // رسالة الرفض ما فيها المفتاح ولا جزء منه
  if (!KEY.test(text)) throw new Error("مفتاح OpenAI غير صحيح. يبدأ بـ sk- ويُنسخ كاملاً بدون مسافات.");
  getLogger().addSecret(text);
  store.set(text);
}

export const deleteCodexKey = (): void => store.delete();

export function codexAuthInfo(): CodexAuthInfo {
  const key = codexKey();
  return { mode: codexAuthMode(), keySaved: !!key, ...(key ? { keyHint: key.slice(-4) } : {}) };
}

/** لعملية Codex فقط؛ لا تمرره لأي مكان ثاني */
export const codexLaunchAuth = (): CodexLaunchAuth => (codexAuthMode() === "apiKey" ? { mode: "apiKey", key: codexKey() } : { mode: "chatgpt" });
