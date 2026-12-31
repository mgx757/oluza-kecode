import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { MAX_PROJECT_SECRETS, MAX_SECRET_CHARS, SECRET_NAME, type ProjectSecret } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { systemKeyStore, type SecretStore } from "./claudeAuth.js";
import { userDataDir } from "./datadir.js";
import { getLogger, scope as logScope } from "./log.js";

/**
 * أسرار المشروع: متغيّرات بيئة قيمها في مخزن كلمات المرور حق النظام، وملف المشروع فيه الأسماء بس.
 * القيمة ما ترجع للواجهة بعد الحفظ، وما تنكتب في ملف ولا سجل.
 *
 * مين يشوفها:
 *   - الطرفية اللي يفتحها المستخدم في المحادثة: كل الأسرار.
 *   - المحرّك وأوامره والعمليات اللي يشغّلها: اللي المستخدم سمح للوكيل فيها بس (agent)، ومو في التخطيط.
 */
const log = logScope("server");

let storeFor = (scope: string, name: string): SecretStore => systemKeyStore(undefined, `project:${scope}:${name}`);
/** للاختبارات: مخزن في الذاكرة بدل مخزن النظام */
export function setProjectSecretStore(make: typeof storeFor) {
  storeFor = make;
}

export class SecretError extends Error {}

/** تغيّر أي برنامج يشتغل أو وين يتصل، فما تنحفظ كسر */
const SYSTEM_NAMES = /^(PATH|PATHEXT|COMSPEC|SHELL|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES.*|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|IFS|ENV|BASH_ENV|PSMODULEPATH|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|ELECTRON_.*|PYTHONSTARTUP|PYTHONPATH|LD_.*|DYLD_.*|GIT_.*|NPM_CONFIG_.*|SEEWORK_.*|CLAUDE.*|(HTTPS?|ALL|NO)_PROXY)$/;
/** المحرّكات نفسها تقرأها لدخولها: لو وصلت لها يتغيّر الحساب اللي تشتغل به */
const ENGINE_NAMES = /^(ANTHROPIC_|OPENAI_|AZURE_OPENAI_|CODEX_|OPENCODE_|GEMINI_|GOOGLE_API_KEY$|GOOGLE_GENAI_|GOOGLE_GEMINI_|XAI_|GROK_|CURSOR_|COPILOT_|KIRO_|(GH|GITHUB)_TOKEN$)/;

const fileFor = (scope: string) => path.join(userDataDir(), "project-secrets", `${scope}.json`);

export function listSecrets(scope: string): ProjectSecret[] {
  const file = fileFor(scope);
  if (!existsSync(file)) return [];
  const raw = JSON.parse(readFileSync(file, "utf8")) as { secrets?: unknown };
  if (!Array.isArray(raw.secrets)) return [];
  return (raw.secrets as Partial<ProjectSecret>[])
    .filter((s) => typeof s?.name === "string" && SECRET_NAME.test(s.name) && !SYSTEM_NAMES.test(s.name))
    .map((s) => ({ name: s.name!, agent: s.agent === true && !ENGINE_NAMES.test(s.name!) }));
}

function write(scope: string, dir: string, secrets: ProjectSecret[]) {
  const file = fileFor(scope);
  mkdirSync(path.dirname(file), { recursive: true });
  atomicWriteFileSync(file, JSON.stringify({ dir, secrets }, null, 1));
}

/** value بدون قيمة = تغيير السماح للوكيل بس */
export function saveSecret(scope: string, dir: string, raw: { name: unknown; value?: unknown; agent?: unknown }): void {
  const name = typeof raw.name === "string" ? raw.name.trim().toUpperCase() : "";
  if (!SECRET_NAME.test(name)) throw new SecretError("يتكون اسم السر من حروف إنجليزية وأرقام و _ فقط، ويبدأ بحرف. مثل DATABASE_URL.");
  if (SYSTEM_NAMES.test(name)) throw new SecretError("هذا الاسم يستخدمه النظام أو أدواته، فلا يمكن حفظه كسر. اختر اسماً آخر.");
  const agent = raw.agent === true;
  if (agent && ENGINE_NAMES.test(name)) throw new SecretError("هذا الاسم يستخدمه المحرّك لدخوله، فلا يُعطى للوكيل. احفظه للطرفية فقط، أو غيّر اسمه.");
  const secrets = listSecrets(scope);
  const known = secrets.find((s) => s.name === name);
  if (raw.value === undefined) {
    if (!known) throw new SecretError("السر غير موجود.");
  } else {
    if (typeof raw.value !== "string" || !raw.value || raw.value.length > MAX_SECRET_CHARS || raw.value.includes("\0")) throw new SecretError(`يجب أن تكون قيمة السر من 1 إلى ${MAX_SECRET_CHARS} حرف.`);
    if (!known && secrets.length >= MAX_PROJECT_SECRETS) throw new SecretError(`الحد ${MAX_PROJECT_SECRETS} سر لكل مشروع.`);
    getLogger().addSecret(raw.value);
    storeFor(scope, name).set(raw.value);
  }
  write(scope, dir, [...secrets.filter((s) => s.name !== name), { name, agent }].sort((a, b) => a.name.localeCompare(b.name)));
  log.info("حُفظ سر للمشروع", { data: { name, agent, value: raw.value !== undefined } });
}

export function deleteSecret(scope: string, dir: string, name: unknown): void {
  const secrets = listSecrets(scope);
  const known = secrets.find((s) => s.name === name);
  if (!known) throw new SecretError("السر غير موجود.");
  // القيمة أول: لو فشل حذفها يبقى الاسم ظاهر ويقدر يعيد المحاولة
  storeFor(scope, known.name).delete();
  write(scope, dir, secrets.filter((s) => s !== known));
  log.info("حُذف سر من المشروع", { data: { name: known.name } });
}

/** متغيّرات البيئة لعملية في المشروع. سر ما انقرأ ينقص لحاله بدون ما يوقف التشغيل */
export function secretEnv(scope: string, who: "user" | "agent"): Record<string, string> {
  const env: Record<string, string> = {};
  let secrets: ProjectSecret[];
  try {
    secrets = listSecrets(scope);
  } catch (err) {
    log.warn("تعذّرت قراءة قائمة أسرار المشروع", { err });
    return env;
  }
  for (const s of secrets) {
    if (who === "agent" && !s.agent) continue;
    try {
      const value = storeFor(scope, s.name).get();
      if (value === null) continue;
      getLogger().addSecret(value);
      env[s.name] = value;
    } catch (err) {
      log.warn("تعذّرت قراءة سر من مخزن كلمات المرور", { err, data: { name: s.name } });
    }
  }
  return env;
}

/** ويندوز ما يفرّق بين حالة الأحرف في الأسماء: النسخة القديمة تنشال قبل الجديدة */
export function withVars<T extends string | undefined>(env: Record<string, T>, vars: Record<string, string>): Record<string, T | string> {
  const taken = new Set(Object.keys(vars));
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => !taken.has(process.platform === "win32" ? k.toUpperCase() : k))), ...vars };
}
