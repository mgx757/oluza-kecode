import { systemKeyStore, type SecretStore } from "./claudeAuth.js";
import { scope } from "./log.js";

/**
 * مفتاح OpenCode Go. حساب OpenCode نفسه ما نستخدمه: يقدر يرسل إعدادات وخوادم MCP تتخطى موافقات SeeWork
 * (docs/opencode-compat.md). المفتاح يعطي النماذج بس، وينحفظ في مخزن كلمات المرور حق النظام.
 */
const log = scope("engine:opencode");

let store: SecretStore = systemKeyStore(undefined, "opencode-go");
/** للاختبارات: مخزن في الذاكرة بدل مخزن النظام */
export function setOpenCodeKeyStore(s: SecretStore) {
  store = s;
}

export function openCodeKey(): string | null {
  try {
    return store.get() || null;
  } catch (err) {
    log.warn("تعذّر قراءة مفتاح OpenCode Go", { err });
    return null;
  }
}

export function saveOpenCodeKey(key: unknown): void {
  const text = typeof key === "string" ? key.trim() : "";
  if (!/^[\x21-\x7e]{16,400}$/.test(text)) throw new Error("مفتاح OpenCode Go غير صحيح. انسخه كاملاً بدون مسافات.");
  store.set(text);
  version++;
}

export function deleteOpenCodeKey(): void {
  store.delete();
  version++;
}

let version = 0;
/** يزيد مع كل حفظ أو حذف: المحادثة تعرف إن خادمها اشتغل بمفتاح قديم بدون ما تقرأ المخزن */
export const openCodeKeyVersion = (): number => version;
