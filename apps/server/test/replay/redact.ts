import os from "node:os";
import { redactSecrets } from "../../src/log.js";
import type { Wire } from "./run.js";

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
/** مفاتيح تعرّف الحساب أو الجهاز، بأي مكان في الرسالة */
const PRIVATE_KEY = /^(email|user_?name|login|account_?id|user_?id|org(anization)?_?(id|name)|team_?(id|name)|access_?token|refresh_?token|id_?token|api_?key|hostname|installation_?id)$/i;

/** يخفي المسارات والبريد والأسرار ومعرّفات الحساب من تسجيل قبل ما ينحفظ في المستودع (عام) */
export function redactWire(wire: Wire, cwd: string): Wire {
  const swap = (s: string, from: string, to: string) => s.replaceAll(from, to).replaceAll(from.replaceAll("\\", "/"), to);
  const user = os.userInfo().username;
  const text = (s: string) => {
    let t = swap(swap(s, cwd, "{{CWD}}"), os.homedir(), "{{HOME}}").replace(EMAIL, "user@example.com");
    if (user.length > 2) t = t.replaceAll(user, "user");
    return redactSecrets(t);
  };
  const walk = (v: unknown, key = ""): unknown => {
    if (typeof v === "string") return PRIVATE_KEY.test(key) ? (/email/i.test(key) ? "user@example.com" : "redacted") : text(v);
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x, k)]));
    return v;
  };
  return walk(wire) as Wire;
}
