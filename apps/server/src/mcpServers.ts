import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { McpDraft, ToolkitItem } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { systemKeyStore, type SecretStore } from "./claudeAuth.js";
import { userDataDir } from "./datadir.js";
import type { McpLaunch } from "./engines/types.js";
import { scope } from "./log.js";

/**
 * خوادم MCP اللي يضيفها المستخدم من صفحة التخصيص (من الكمبيوتر بس)، وتوصل لـ Claude وCodex في المحادثات الجديدة.
 * - Claude عند SeeWork له مجلد إعداد خاص، فخوادم ~/.claude.json ما توصله؛ وما نكتب في ملفات المحرّكات.
 * - المفاتيح في مخزن كلمات المرور حق النظام، وmcp.json فيه أسماءها بس.
 */
const log = scope("server");
const NAME = /^[a-z0-9](?:[a-z0-9]|[-_](?![-_])){0,31}$/;
const ENV = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
// مخزن ويندوز حده 2560 بايت، والنص ينحفظ فيه UTF-16
const MAX_SECRET = 1200;
const MAX_SERVERS = 30;

interface Saved {
  name: string;
  url?: string;
  command?: string;
  args?: string[];
  /** أسماء المتغيّرات السرية، أو ["token"] لرمز الدخول */
  secrets?: string[];
  off?: true;
}

let storeFor = (name: string): SecretStore => systemKeyStore(undefined, `mcp:${name}`);
/** للاختبارات: مخزن في الذاكرة */
export function setMcpSecretStore(make: (name: string) => SecretStore) {
  storeFor = make;
}

/** التطبيقات المربوطة بتسجيل دخول (connectors.ts)؛ خادم أضافه المستخدم بنفس الاسم له الأولوية */
let connectedApps: () => McpLaunch[] = () => [];
export function setConnectedApps(fn: () => McpLaunch[]) {
  connectedApps = fn;
}

export const secretStoreFor = (name: string) => storeFor(name);

export const mcpFile = () => path.join(userDataDir(), "mcp.json");

function read(): Saved[] {
  if (!existsSync(mcpFile())) return [];
  try {
    const v = JSON.parse(readFileSync(mcpFile(), "utf8")) as { servers?: unknown };
    if (!Array.isArray(v.servers)) throw new Error("servers");
    return (v.servers as Saved[]).filter((s) => s && typeof s.name === "string" && NAME.test(s.name) && (typeof s.url === "string" || typeof s.command === "string"));
  } catch {
    // ما نكتب فوق ملف تالف: ممكن ينصلح باليد
    throw new Error("ملف خوادم MCP تالف، فلا يمكن قراءته.");
  }
}
const write = (servers: Saved[]) => atomicWriteFileSync(mcpFile(), JSON.stringify({ v: 1, servers }, null, 2));

/** سطر أمر ← البرنامج ووسائطه؛ المسافات داخل "" أو '' تبقى، والشرطة المائلة حرف عادي (مسارات ويندوز) */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)) out.push(m[0].replace(/"([^"]*)"|'([^']*)'/g, (_, a: string | undefined, b: string | undefined) => a ?? b ?? ""));
  return out;
}

function checkUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("رابط الخادم غير صالح.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new Error("يجب أن يبدأ الرابط بـ https، إلا إذا كان الخادم على جهازك.");
  if (u.username || u.password) throw new Error("لا تكتب كلمة المرور في الرابط. ضعها في رمز الدخول.");
  return u.href;
}

export function addMcp(d: McpDraft): void {
  const name = String(d.name ?? "").trim();
  if (!NAME.test(name) || name === "seework") throw new Error("يتكون اسم الخادم من حروف إنجليزية صغيرة وأرقام وشرطات فقط، مثل figma.");
  const servers = read();
  if (servers.some((s) => s.name === name)) throw new Error("يوجد خادم بالاسم نفسه. احذفه أولاً أو اختر اسماً آخر.");
  if (servers.length >= MAX_SERVERS) throw new Error("وصلت إلى الحد الأعلى لخوادم MCP.");
  const saved: Saved = { name };
  const secrets: Record<string, string> = {};
  if (d.url !== undefined) {
    saved.url = checkUrl(String(d.url).trim());
    const token = String(d.token ?? "").trim();
    if (/\s/.test(token)) throw new Error("لا يجوز أن يحتوي رمز الدخول على مسافات.");
    if (token) secrets.token = token;
  } else {
    const [command, ...args] = splitCommand(String(d.command ?? ""));
    if (!command) throw new Error("اكتب أمر التشغيل.");
    saved.command = command;
    saved.args = args;
    for (const line of String(d.env ?? "").split(/\r?\n/)) {
      if (!line.trim()) continue;
      const at = line.indexOf("=");
      const key = line.slice(0, at).trim();
      if (at < 1 || !ENV.test(key)) throw new Error("اكتب كل متغيّر في سطر، مثل API_KEY=القيمة.");
      secrets[key] = line.slice(at + 1).trim();
    }
  }
  if (Object.keys(secrets).length) {
    const text = JSON.stringify(secrets);
    if (text.length > MAX_SECRET) throw new Error("المفاتيح أطول مما يقبله مخزن كلمات المرور.");
    try {
      storeFor(name).set(text);
    } catch {
      throw new Error("تعذّر حفظ المفتاح في مخزن كلمات المرور.");
    }
    saved.secrets = Object.keys(secrets);
  }
  write([...servers, saved]);
}

export function setMcp(name: string, on: boolean): void {
  write(read().map((s) => {
    if (s.name !== name) return s;
    const { off: _, ...rest } = s;
    return on ? rest : { ...rest, off: true as const };
  }));
}

export function removeMcp(name: string): void {
  const servers = read();
  const found = servers.find((s) => s.name === name);
  if (!found) return;
  // المفتاح أول: لو فشل حذفه يبقى الخادم في القائمة وتنعاد المحاولة
  if (found.secrets?.length) {
    try {
      storeFor(name).delete();
    } catch {
      throw new Error("تعذّر حذف المفتاح من مخزن كلمات المرور.");
    }
  }
  write(servers.filter((s) => s !== found));
}

/** للصفحة: بدون وسائط ولا مفاتيح */
export function listMcp(): ToolkitItem[] {
  try {
    return read().map((s) => ({
      kind: "mcp" as const, name: s.name, engine: "claude-code" as const, scope: "user" as const, file: mcpFile(), own: true as const,
      description: s.url ? new URL(s.url).host : s.command!.split(/[\\/]/).pop()!,
      ...(s.off ? { off: true as const } : {}),
    }));
  } catch (err) {
    log.warn("تعذّرت قراءة خوادم MCP", { err });
    return [];
  }
}

/** للمحرّك وقت التشغيل. خادم مفتاحه ما ينقرا ينترك، والمحادثة تكمل بدونه */
export function launchMcp(): McpLaunch[] {
  const own = launchOwn();
  return [...own, ...connectedApps().filter((a) => !own.some((o) => o.name === a.name))];
}

function launchOwn(): McpLaunch[] {
  let servers: Saved[];
  try {
    servers = read().filter((s) => !s.off);
  } catch (err) {
    log.warn("تعذّرت قراءة خوادم MCP", { err });
    return [];
  }
  return servers.flatMap((s): McpLaunch[] => {
    let secrets: Record<string, string> = {};
    if (s.secrets?.length) {
      try {
        const text = storeFor(s.name).get();
        if (!text) throw new Error("missing");
        secrets = JSON.parse(text) as Record<string, string>;
      } catch {
        log.warn("تعذّرت قراءة مفتاح خادم MCP، فشُغّلت المحادثة بدونه", { data: { server: s.name } });
        return [];
      }
    }
    if (s.url) return [{ name: s.name, url: s.url, headers: secrets.token ? { Authorization: `Bearer ${secrets.token}` } : {} }];
    return [{ name: s.name, command: s.command!, args: s.args ?? [], env: secrets }];
  });
}
