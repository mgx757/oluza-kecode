import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ClaudeAccount, ClaudeLoginState } from "@kecode/shared";
import { claudeLoginEnv } from "./claudeAuth.js";
import { killTree, resolveCommand } from "./engines/check.js";
import { scope } from "./log.js";

/**
 * تسجيل دخول Claude Code من داخل Kecode بدون طرفية: نشغّل «claude auth login» (أمر Claude Code الرسمي)،
 * فيفتح المتصفح ويحفظ تسجيل الدخول في مكانه المعتاد (~/.claude)، ونفس تسجيل الدخول تستخدمه الجلسات.
 * ما نقرأ أي توكن ولا نحفظ شي: نعرض الرابط، ونمرّر الرمز لو المستخدم لصقه، ونقرأ الحالة بـ «claude auth status».
 * البريد واسم المنظمة يروحون للواجهة بس (عشان يعرف المستخدم أي حساب مسجّل)، وما يُكتبون في السجل.
 */

const log = scope("server");

/** مهلة تسجيل الدخول كاملة (المستخدم يحتاج وقت في المتصفح) */
export const LOGIN_TIMEOUT_MS = 10 * 60_000;
const STATUS_TIMEOUT_MS = 15_000;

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
  // ملفات cmd/bat تحتاج shell؛ ما نشغّلها هنا
  return found && !/\.(cmd|bat|ps1)$/i.test(found) ? found : null;
}

export type SpawnCli = (args: string[]) => ChildProcessWithoutNullStreams;

const realSpawn: SpawnCli = (args) => {
  const bin = claudeCliPath();
  if (!bin) throw new Error("ما لقينا Claude على هذا الجهاز.");
  return spawn(bin, args, {
    env: claudeLoginEnv(process.env) as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
};

let defaultSpawn: SpawnCli = realSpawn;
/** الاختبارات تبدّله بأمر وهمي حتى ما يشتغل Claude الحقيقي */
export function setDefaultClaudeCli(s: SpawnCli) {
  defaultSpawn = s;
}

const ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g;
/** أول رابط تسجيل دخول في مخرجات الأمر */
export function findLoginUrl(text: string): string | undefined {
  const m = text.replace(ANSI, " ").match(/https:\/\/[^\s"'<>]+/);
  if (!m) return undefined;
  try {
    const u = new URL(m[0]);
    // روابط Anthropic بس: ما نفتح أي رابط ثاني يطلع في المخرجات
    return /(^|\.)(claude\.com|claude\.ai|anthropic\.com)$/.test(u.hostname) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** نص قصير إذا فيه بس ما يدل على سر (للسجل) */
const short = (s: string) => s.replace(ANSI, " ").replace(/https:\/\/\S+/g, "<url>").replace(/\s+/g, " ").trim().slice(0, 200);

/** نتيجة «claude auth status --json» بالحقول اللي نعرضها فقط */
export function parseAccount(stdout: string): ClaudeAccount | null {
  try {
    const raw = JSON.parse(stdout) as Record<string, unknown>;
    if (typeof raw.loggedIn !== "boolean") return null;
    const str = (k: string) => (typeof raw[k] === "string" && raw[k] ? String(raw[k]).slice(0, 200) : undefined);
    const account: ClaudeAccount = { loggedIn: raw.loggedIn };
    for (const [key, field] of [["email", "email"], ["orgName", "orgName"], ["subscriptionType", "subscriptionType"], ["authMethod", "authMethod"]] as const) {
      const v = str(field);
      if (v) account[key] = v;
    }
    return account;
  } catch {
    return null;
  }
}

export class ClaudeLogin {
  private child: ChildProcessWithoutNullStreams | null = null;
  private state: ClaudeLoginState = { state: "idle" };

  constructor(
    private readonly onState: (s: ClaudeLoginState) => void,
    private readonly spawnCli: SpawnCli = defaultSpawn,
    private readonly timeoutMs = LOGIN_TIMEOUT_MS,
  ) {}

  current(): ClaudeLoginState {
    return this.state;
  }

  private set(s: ClaudeLoginState) {
    this.state = s;
    this.onState(s);
  }

  /** يبدأ تسجيل الدخول (أو يرجّع الحالة لو شغّال). onDone ينادى بعد نجاحه */
  start(onDone: () => void) {
    if (this.child) return this.onState(this.state);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnCli(["auth", "login", "--claudeai"]);
    } catch (err) {
      return this.set({ state: "failed", message: (err as Error).message });
    }
    this.child = child;
    log.info("بدأ تسجيل دخول Claude من Kecode");
    this.set({ state: "waiting" });
    let out = "";
    let tail = "";
    const timer = setTimeout(() => {
      log.warn("انتهت مهلة تسجيل دخول Claude");
      this.kill(child);
      finish({ state: "failed", message: "انتهت مهلة تسجيل الدخول. جرّب مرة ثانية." });
    }, this.timeoutMs);
    const finish = (s: ClaudeLoginState) => {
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
      out += text;
      const url = findLoginUrl(out);
      if (url) this.set({ state: "waiting", url });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (err) => finish({ state: "failed", message: `تعذّر تشغيل Claude: ${err.message}` }));
    child.on("close", (code) => {
      if (code === 0) {
        log.info("نجح تسجيل دخول Claude");
        return finish({ state: "done" });
      }
      log.warn("فشل تسجيل دخول Claude", { data: { code, output: short(tail) } });
      finish(this.state.state === "cancelled" ? { state: "cancelled" } : { state: "failed", message: "ما اكتمل تسجيل الدخول. جرّب مرة ثانية، ولو طلب منك رمزاً الصقه هنا." });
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
    this.kill(child);
  }

  private kill(child: ChildProcessWithoutNullStreams) {
    // الشجرة كاملة (المتصفح المساعد وغيره)، والعملية نفسها لو ما كانت قائدة مجموعة
    if (child.pid) killTree(child.pid);
    child.kill();
  }

  /** يشغّل أمر Claude قصير ويرجّع مخرجاته (null لو فشل التشغيل أو انتهت المهلة) */
  private run(args: string[]): Promise<{ code: number; stdout: string } | null> {
    return new Promise((resolve) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = this.spawnCli(args);
      } catch {
        return resolve(null);
      }
      let stdout = "";
      const timer = setTimeout(() => {
        this.kill(child);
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

  /** الحساب المسجّل حالياً في Claude Code (null = ما قدرنا نعرف) */
  async account(): Promise<ClaudeAccount | null> {
    const r = await this.run(["auth", "status", "--json"]);
    return r ? parseAccount(r.stdout) : null;
  }

  async logout(): Promise<void> {
    const r = await this.run(["auth", "logout"]);
    if (!r || r.code !== 0) throw new Error("تعذّر تسجيل الخروج من Claude.");
    log.info("سجّل المستخدم الخروج من Claude");
  }
}
