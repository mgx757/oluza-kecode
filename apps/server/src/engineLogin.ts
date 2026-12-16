import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ClaudeAccount, EngineLoginState, LoginEngine } from "@kecode/shared";
import { claudeLoginEnv } from "./claudeAuth.js";
import { killTree, resolveCommand } from "./engines/check.js";
import { scope } from "./log.js";

/**
 * تسجيل دخول المحرّكات من داخل Kecode بدون طرفية، بأوامرها الرسمية:
 * - Claude: «claude auth login» (النسخة المرفقة مع SDK، وهي نفسها اللي تشغّل الجلسات)
 * - Codex: «codex login»
 * الأمر يفتح المتصفح ويحفظ تسجيل الدخول في مكانه (Claude: مجلد Kecode المستقل، فما يتغيّر حساب Claude Code على الجهاز)،
 * فالجلسات تستخدمه مباشرة.
 * ما نقرأ أي توكن ولا نحفظ شي: نعرض الرابط، ونمرّر الرمز لو المستخدم لصقه، ونقرأ حالة Claude بـ «claude auth status».
 * البريد واسم المنظمة يروحون للواجهة بس (عشان يعرف المستخدم أي حساب مسجّل)، وما يُكتبون في السجل.
 */

const log = scope("server");

/** مهلة تسجيل الدخول كاملة (المستخدم يحتاج وقت في المتصفح) */
export const LOGIN_TIMEOUT_MS = 10 * 60_000;
const STATUS_TIMEOUT_MS = 15_000;

const LABEL: Record<LoginEngine, string> = { "claude-code": "Claude", codex: "Codex" };
const LOGIN_ARGS: Record<LoginEngine, string[]> = { "claude-code": ["auth", "login", "--claudeai"], codex: ["login"] };
/** روابط تسجيل الدخول المقبولة لكل محرّك: ما نعرض أي رابط ثاني يطلع في المخرجات */
const LOGIN_HOSTS: Record<LoginEngine, RegExp> = {
  "claude-code": /(^|\.)(claude\.com|claude\.ai|anthropic\.com)$/,
  codex: /(^|\.)(openai\.com|chatgpt\.com)$/,
};

/** ملف Claude Code المرفق مع SDK (نفس اللي تشغّله الجلسات)، وإلا claude من PATH */
export function claudeCliPath(): string | null {
  try {
    const pkg = createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
    const bin = path.join(path.dirname(pkg), process.platform === "win32" ? "claude.exe" : "claude");
    if (existsSync(bin)) return bin;
  } catch {
    // ما فيه نسخة مرفقة لهذا النظام: نرجع لـ PATH
  }
  const found = resolveCommand("claude");
  return found && !/\.(cmd|bat|ps1)$/i.test(found) ? found : null;
}

/** أمر تشغيل codex بوسائط ثابتة (مثل codexLaunchSpec: في ويندوز npm يثبّت codex.cmd، فنشغّل ملف JS حقه بـ node) */
export function codexCommand(args: string[]): { file: string; args: string[]; verbatim?: boolean } | null {
  const resolved = resolveCommand("codex");
  if (!resolved) return null;
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved)) {
    const js = path.join(path.dirname(resolved), "node_modules", "@openai", "codex", "bin", "codex.js");
    if (existsSync(js)) return { file: process.execPath, args: [js, ...args] };
    return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${resolved}" ${args.join(" ")}`], verbatim: true };
  }
  return { file: resolved, args };
}

export type SpawnCli = (engine: LoginEngine, args: string[]) => ChildProcessWithoutNullStreams;

const realSpawn: SpawnCli = (engine, args) => {
  const options = { stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" };
  if (engine === "claude-code") {
    const bin = claudeCliPath();
    if (!bin) throw new Error("ما لقينا Claude على هذا الجهاز.");
    return spawn(bin, args, { ...options, env: claudeLoginEnv(process.env) as NodeJS.ProcessEnv });
  }
  const cmd = codexCommand(args);
  if (!cmd) throw new Error("Codex غير مثبّت على هذا الجهاز.");
  const env = { ...process.env, ...(process.versions.electron && cmd.file === process.execPath ? { ELECTRON_RUN_AS_NODE: "1" } : {}) };
  return spawn(cmd.file, cmd.args, { ...options, env, windowsVerbatimArguments: !!cmd.verbatim });
};

let defaultSpawn: SpawnCli = realSpawn;
/** الاختبارات تبدّله بأمر وهمي حتى ما تشتغل الأدوات الحقيقية */
export function setDefaultEngineCli(s: SpawnCli) {
  defaultSpawn = s;
}

const ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g;
/** أول رابط تسجيل دخول (https ولموقع المحرّك) في مخرجات الأمر */
export function findLoginUrl(text: string, engine: LoginEngine = "claude-code"): string | undefined {
  for (const m of text.replace(ANSI, " ").matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const u = new URL(m[0]);
      if (LOGIN_HOSTS[engine].test(u.hostname)) return u.toString();
    } catch {
      // رابط غير صالح: نكمل
    }
  }
  return undefined;
}

/** نص قصير بدون روابط (للسجل) */
const short = (s: string) => s.replace(ANSI, " ").replace(/https?:\/\/\S+/g, "<url>").replace(/\s+/g, " ").trim().slice(0, 200);

/** نتيجة «claude auth status --json» بالحقول اللي نعرضها فقط */
export function parseAccount(stdout: string): ClaudeAccount | null {
  try {
    const raw = JSON.parse(stdout) as Record<string, unknown>;
    if (typeof raw.loggedIn !== "boolean") return null;
    const account: ClaudeAccount = { loggedIn: raw.loggedIn };
    for (const key of ["email", "orgName", "subscriptionType", "authMethod"] as const) {
      const v = raw[key];
      if (typeof v === "string" && v) account[key] = v.slice(0, 200);
    }
    return account;
  } catch {
    return null;
  }
}

function kill(child: ChildProcessWithoutNullStreams) {
  // الشجرة كاملة، والعملية نفسها لو ما كانت قائدة مجموعة
  if (child.pid) killTree(child.pid);
  child.kill();
}

/** تسجيل دخول محرّك واحد؛ عملية وحدة بالكثير في نفس الوقت */
export class EngineLogin {
  private child: ChildProcessWithoutNullStreams | null = null;
  private state: EngineLoginState = { state: "idle" };

  constructor(
    readonly engine: LoginEngine,
    private readonly onState: (s: EngineLoginState) => void,
    private readonly spawnCli: SpawnCli = defaultSpawn,
    private readonly timeoutMs = LOGIN_TIMEOUT_MS,
  ) {}

  current(): EngineLoginState {
    return this.state;
  }

  private set(s: EngineLoginState) {
    this.state = s;
    this.onState(s);
  }

  /** يبدأ تسجيل الدخول (أو يعيد بث الحالة لو شغّال). onDone ينادى بعد نجاحه */
  start(onDone: () => void) {
    if (this.child) return this.onState(this.state);
    const label = LABEL[this.engine];
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnCli(this.engine, LOGIN_ARGS[this.engine]);
    } catch (err) {
      return this.set({ state: "failed", message: (err as Error).message });
    }
    this.child = child;
    log.info("بدأ تسجيل دخول محرّك من Kecode", { engine: this.engine });
    this.set({ state: "waiting" });
    let out = "";
    let tail = "";
    const timer = setTimeout(() => {
      log.warn("انتهت مهلة تسجيل الدخول", { engine: this.engine });
      kill(child);
      finish({ state: "failed", message: "انتهت مهلة تسجيل الدخول. جرّب مرة ثانية." });
    }, this.timeoutMs);
    const finish = (s: EngineLoginState) => {
      clearTimeout(timer);
      if (this.child !== child) return;
      this.child = null;
      this.set(s);
      if (s.state === "done") onDone();
    };
    const onData = (d: Buffer | string) => {
      const text = String(d);
      tail = (tail + text).slice(-2000);
      if (this.state.state !== "waiting" || this.state.url) return;
      out = (out + text).slice(-8000);
      const url = findLoginUrl(out, this.engine);
      if (url) this.set({ state: "waiting", url });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (err) => finish({ state: "failed", message: `تعذّر تشغيل ${label}: ${err.message}` }));
    child.on("close", (code) => {
      if (code === 0) {
        log.info("نجح تسجيل الدخول", { engine: this.engine });
        return finish({ state: "done" });
      }
      if (this.state.state === "cancelled") return finish({ state: "cancelled" });
      log.warn("فشل تسجيل الدخول", { engine: this.engine, data: { code, output: short(tail) } });
      finish({ state: "failed", message: this.engine === "claude-code" ? "ما اكتمل تسجيل الدخول. جرّب مرة ثانية، ولو طلب منك المتصفح رمزاً الصقه هنا." : "ما اكتمل تسجيل الدخول. جرّب مرة ثانية." });
    });
  }

  /** الرمز اللي يعطيه المتصفح لو ما رجع تلقائياً */
  submitCode(code: unknown) {
    const c = typeof code === "string" ? code.trim() : "";
    if (!this.child) throw new Error("ما فيه تسجيل دخول شغّال.");
    if (!c || c.length > 2000 || /[\r\n]/.test(c)) throw new Error("الرمز غير صحيح.");
    this.child.stdin.write(c + "\n");
  }

  cancel() {
    const child = this.child;
    if (!child) return;
    this.state = { state: "cancelled" };
    kill(child);
  }
}

/** يشغّل أمر محرّك قصير ويرجّع مخرجاته (null لو فشل التشغيل أو انتهت المهلة) */
function runCli(spawnCli: SpawnCli, engine: LoginEngine, args: string[]): Promise<{ code: number; stdout: string } | null> {
  return new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawnCli(engine, args);
    } catch {
      return resolve(null);
    }
    let stdout = "";
    const timer = setTimeout(() => {
      kill(child);
      resolve(null);
    }, STATUS_TIMEOUT_MS);
    child.stdin.end();
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", () => {});
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout });
    });
  });
}

/** الحساب المسجّل حالياً في Claude (null = ما قدرنا نعرف) */
export async function claudeAccount(spawnCli: SpawnCli = defaultSpawn): Promise<ClaudeAccount | null> {
  const r = await runCli(spawnCli, "claude-code", ["auth", "status", "--json"]);
  return r ? parseAccount(r.stdout) : null;
}

export async function claudeLogout(spawnCli: SpawnCli = defaultSpawn): Promise<void> {
  const r = await runCli(spawnCli, "claude-code", ["auth", "logout"]);
  if (!r || r.code !== 0) throw new Error("تعذّر تسجيل الخروج من Claude.");
  log.info("سجّل المستخدم الخروج من Claude");
}
