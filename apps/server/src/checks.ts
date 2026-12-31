import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MAX_CHECK_COMMANDS, type ChecksConfig, type HistoryEvent } from "@seework/shared";
import { userDataDir } from "./datadir.js";

/**
 * فحوص المشروع («شغّل الفحوص»): أوامر يحددها المستخدم لكل مشروع (مثل pnpm typecheck وpnpm test)
 * تنشغّل في مجلد الجلسة بطلبه فقط، أو بعد كل دور غيّر ملفات لو فعّل التشغيل التلقائي (مطفأ افتراضياً).
 *   المكان: <مجلد البيانات>/checks/<مفتاح المشروع>.json (مو داخل المستودع)
 * الأوامر تنشغّل بدون shell: كل أمر برنامج ووسائط بسيطة (بدون علامات تنصيص ولا | & > ; ولا متغيرات)،
 * فما فيه سلسلة أوامر ولا تحويل مخرجات. لو المشروع ما له إعداد نقترح أوامر من package.json أو Cargo.toml أو go.mod،
 * والمستخدم يشوفها قبل ما يضغط.
 */

export class ChecksError extends Error {}

const MAX_COMMAND_LENGTH = 200;
/** وسيط آمن لتشغيل بدون shell (وcmd.exe لملفات .cmd في ويندوز): بدون مسافات ولا رموز تحكم أو توسيع */
export const CHECK_ARG = /^[\w.:=@/+,\\-]+$/;

const checksDir = () => path.join(userDataDir(), "checks");
const fileFor = (scope: string) => path.join(checksDir(), `${scope}.json`);

/** يفكك الأمر لبرنامج ووسائط؛ يرمي ChecksError برسالة لو فيه شي يحتاج shell */
export function parseCheck(raw: string): string[] {
  const text = String(raw ?? "").trim();
  if (!text) throw new ChecksError("أمر الفحص فارغ.");
  if (text.length > MAX_COMMAND_LENGTH) throw new ChecksError(`أمر الفحص أطول من ${MAX_COMMAND_LENGTH} حرف.`);
  const argv = text.split(/\s+/);
  const bad = argv.find((a) => !CHECK_ARG.test(a));
  if (bad !== undefined)
    throw new ChecksError(`«${text}»: الجزء «${bad}» غير صالح. يُشغَّل الفحص بدون shell: برنامج ووسائط بسيطة بدون علامات تنصيص ولا | & > ; ولا متغيرات. لسلسلة أوامر اكتب كل أمر في سطر.`);
  return argv;
}

/** يتحقق من قائمة الأوامر ويوحّدها (مسافة وحدة بين الأجزاء، بدون تكرار ولا أسطر فاضية) */
export function normalizeChecks(list: unknown): string[] {
  if (!Array.isArray(list)) throw new ChecksError("قائمة الفحوص غير صالحة.");
  const out = [...new Set(list.map((c) => String(c ?? "").trim()).filter(Boolean).map((c) => parseCheck(c).join(" ")))];
  if (out.length > MAX_CHECK_COMMANDS) throw new ChecksError(`أقصى عدد ${MAX_CHECK_COMMANDS} أوامر فحص.`);
  return out;
}

export function readChecks(scope: string): ChecksConfig | null {
  try {
    const raw = JSON.parse(readFileSync(fileFor(scope), "utf8")) as Partial<ChecksConfig>;
    const commands = Array.isArray(raw.commands) ? raw.commands.filter((c): c is string => typeof c === "string") : [];
    return { commands, auto: raw.auto === true, ...(raw.fix === true ? { fix: true } : {}), ...(raw.lang === "en" ? { lang: "en" as const } : {}) };
  } catch {
    return null;
  }
}

export function writeChecks(scope: string, dir: string, commands: unknown, auto: unknown, extra: { fix?: unknown; lang?: unknown } = {}): ChecksConfig {
  if (typeof auto !== "boolean") throw new ChecksError("قيمة التشغيل التلقائي غير صالحة.");
  if (extra.fix !== undefined && typeof extra.fix !== "boolean") throw new ChecksError("قيمة الإصلاح التلقائي غير صالحة.");
  // الإصلاح يشتغل بعد الفحص التلقائي بس
  const config: ChecksConfig = { commands: normalizeChecks(commands), auto, ...(auto && extra.fix ? { fix: true } : {}), ...(extra.lang === "en" ? { lang: "en" as const } : {}) };
  mkdirSync(checksDir(), { recursive: true });
  const file = fileFor(scope);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ dir, ...config, updatedAt: Date.now() }, null, 1));
  renameSync(tmp, file);
  return config;
}

/** سكربتات package.json اللي نقترحها بالترتيب */
const SCRIPT_ORDER = ["typecheck", "check", "lint", "test"];

/** اقتراح أوامر فحص من ملفات المشروع في مجلد الجلسة (ما ينشغّل شي) */
export function suggestChecks(cwd: string): string[] {
  const out: string[] = [];
  const pkg = path.join(cwd, "package.json");
  if (existsSync(pkg)) {
    try {
      const scripts = (JSON.parse(readFileSync(pkg, "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
      const pm =
        existsSync(path.join(cwd, "pnpm-lock.yaml")) || existsSync(path.join(cwd, "pnpm-workspace.yaml")) ? "pnpm"
        : existsSync(path.join(cwd, "yarn.lock")) ? "yarn"
        : existsSync(path.join(cwd, "bun.lockb")) || existsSync(path.join(cwd, "bun.lock")) ? "bun"
        : "npm";
      for (const name of SCRIPT_ORDER) if (typeof scripts[name] === "string" && CHECK_ARG.test(name)) out.push(`${pm} run ${name}`);
    } catch {
      // package.json تالف: ما نقترح منه
    }
  }
  if (existsSync(path.join(cwd, "Cargo.toml"))) out.push("cargo test");
  if (existsSync(path.join(cwd, "go.mod"))) out.push("go test ./...");
  return out.slice(0, MAX_CHECK_COMMANDS);
}

/** آخر دور (من آخر رسالة مستخدم) غيّر ملفات: تعديل وافق عليه المستخدم أو أمر shell غيّر ملفات */
export function turnChangedFiles(events: readonly HistoryEvent[]): boolean {
  const start = events.map((e) => e.type).lastIndexOf("user-text");
  const turn = start < 0 ? events : events.slice(start);
  const edits = new Set(turn.flatMap((e) => (e.type === "edit-request" ? [e.edit.id] : [])));
  return turn.some((e) => (e.type === "shell-changes" && e.files.length > 0) || (e.type === "approval-resolved" && e.approved && edits.has(e.id)));
}
