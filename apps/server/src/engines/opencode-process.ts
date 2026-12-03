import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import type { ScopedLogger } from "../log.js";
import { clip, stderrLevel, stripAnsi } from "../log.js";
import { killProcessTree, trackProcess } from "../procs.js";
import { resolveCommand } from "./check.js";
import { OpenCodeClient } from "./opencode-client.js";
import type { PermissionRule, ServerInfo } from "./opencode-protocol.js";

/**
 * تشغيل `opencode serve` لجلسة Kecode وحدة: على 127.0.0.1 فقط، بمنفذ فاضي عشوائي، وبكلمة سر عشوائية
 * لكل عملية (OPENCODE_SERVER_PASSWORD) تبقى في الذاكرة. العملية مسجّلة في procs.ts وتنقتل بشجرتها.
 */

/** كيف نشغّل opencode: ملف ووسائط ثابتة، بدون shell */
export interface OpenCodeLaunchSpec {
  file: string;
  args: string[];
  /** لـ cmd.exe فقط: الوسائط ثابتة من عندنا */
  verbatim?: boolean;
}

/**
 * على ويندوز opencode المثبّت بـ npm هو shim (opencode.cmd)، والحزمة @opencode/cli فيها الملف التنفيذي نفسه
 * (bin/opencode.exe): نشغّله مباشرة بدون cmd.exe. ما لقيناه = نمرّر الـ shim لـ cmd.exe بوسائط ثابتة.
 */
export function opencodeLaunchSpec(platform: NodeJS.Platform = process.platform): OpenCodeLaunchSpec | null {
  const resolved = resolveCommand("opencode", platform);
  if (!resolved) return null;
  if (platform === "win32" && /\.(cmd|bat|ps1)$/i.test(resolved)) {
    const exe = path.join(path.dirname(resolved), "node_modules", "@opencode", "cli", "bin", "opencode.exe");
    if (existsSync(exe)) return { file: exe, args: [] };
    const cmd = resolved.replace(/\.ps1$/i, ".cmd");
    if (!existsSync(cmd)) return null;
    return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${cmd}"`], verbatim: true };
  }
  return { file: resolved, args: [] };
}

/**
 * قواعد صلاحيات Kecode على مستوى جلسة OpenCode. التجربة (docs/opencode-compat.md القسم 5): هذي الطبقة الوحيدة
 * اللي غلبت opencode.json حق المشروع لما يحط كل شي allow. كل تعديل وأمر وجلب ويب وما برا المجلد = ask،
 * فيوصل Kecode كطلب موافقة. الوكلاء الفرعيون ممنوعون: ما تأكدنا إنهم يرثون قواعد الجلسة.
 */
export const KECODE_RULES: PermissionRule[] = [
  { action: "edit", resource: "*", effect: "ask" },
  { action: "shell", resource: "*", effect: "ask" },
  { action: "webfetch", resource: "*", effect: "ask" },
  { action: "websearch", resource: "*", effect: "ask" },
  { action: "external_directory", resource: "*", effect: "ask" },
  { action: "subagent", resource: "*", effect: "deny" },
];

/** وضع التخطيط: قراءة فقط داخل المجلد؛ أي كتابة أو أمر أو شبكة أو مسار برا = deny (ما يوصل حتى كطلب) */
export const PLAN_RULES: PermissionRule[] = KECODE_RULES.map((r) => ({ ...r, effect: "deny" }));

/** القواعد موجودة كلها في صلاحيات الجلسة كما رجّعها OpenCode (ما انحذفت ولا تغيّرت) */
export function hasRules(actual: PermissionRule[] | undefined, wanted: PermissionRule[]): boolean {
  if (!actual) return false;
  return wanted.every((w) => actual.some((a) => a.action === w.action && a.resource === w.resource && a.effect === w.effect));
}

/**
 * متغيرات ما نورثها لـ opencode: إعدادات Kecode الداخلية، وكلمات سر/إعدادات OpenCode اللي نحددها نحن
 * (حتى ما يطغى عليها شي من بيئة المستخدم، مثل OPENCODE_CONFIG_PROJECT_DISABLE=0 اللي له الأولوية في opencode)
 */
const STRIP_ENV = /^(KECODE_.*|ELECTRON_RUN_AS_NODE|OPENCODE_(SERVER_)?PASSWORD|OPENCODE_CONFIG|OPENCODE_CONFIG_CONTENT|OPENCODE_CONFIG_PROJECT_DISABLE|OPENCODE_DISABLE_PROJECT_CONFIG|OPENCODE_DISABLE_CLAUDE_CODE.*|OPENCODE_SERVER_.*|OPENCODE_CLIENT|OPENCODE_SESSION_ID)$/i;

/**
 * بيئة عملية opencode: بيئة الخادم بدون أسرار Kecode (أسماء المتغيرات في ويندوز ما تفرّق بين الحروف)،
 * زائد كلمة سر العملية والقواعد. مفاتيح المزوّدين في بيئة المستخدم نفسه ما نلمسها: OpenCode يدير مزوّديه بنفسه.
 * المجلد غير الموثوق: بدون إعدادات المشروع (opencode.json و.opencode/ وإضافاته وخوادم MCP) ولا .claude/.
 */
export function safeEnv(opts: { password: string; rules: PermissionRule[]; trusted: boolean; source?: NodeJS.ProcessEnv }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(opts.source ?? process.env)) if (!STRIP_ENV.test(k)) env[k] = v;
  env.OPENCODE_SERVER_PASSWORD = opts.password;
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ permissions: opts.rules, share: "disabled" });
  env.OPENCODE_DISABLE_AUTOUPDATE = "1";
  if (!opts.trusted) {
    env.OPENCODE_DISABLE_PROJECT_CONFIG = "1";
    env.OPENCODE_CONFIG_PROJECT_DISABLE = "1";
    env.OPENCODE_DISABLE_CLAUDE_CODE = "1";
  }
  return env;
}

/** منفذ فاضي على 127.0.0.1 (ممكن ينأخذ قبل ما يستخدمه opencode؛ startServer يعيد المحاولة) */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => (port ? resolve(port) : reject(new Error("ما لقينا منفذاً فاضياً"))));
    });
  });
}

export interface RunningServer {
  child: ChildProcess;
  client: OpenCodeClient;
  version: string;
  /** يقتل العملية بشجرتها وينتظر */
  kill(): Promise<void>;
}

export class ServerStartError extends Error {
  constructor(
    message: string,
    readonly notFound = false,
  ) {
    super(message);
  }
}

export interface StartOptions {
  spec: OpenCodeLaunchSpec;
  cwd: string;
  rules: PermissionRule[];
  trusted: boolean;
  log: ScopedLogger;
  readyTimeoutMs?: number;
  /** بيئة إضافية (الاختبارات بس) */
  extraEnv?: NodeJS.ProcessEnv;
}

/** يشغّل opencode serve وينتظر لين يرد /api/info بكلمة السر. يرمي ServerStartError برسالة واضحة */
export async function startServer(opts: StartOptions): Promise<RunningServer> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await startOnce(opts, await freePort());
    } catch (err) {
      lastErr = err;
      // المنفذ انأخذ بين ما حجزناه وما فتحه opencode: نجرب منفذاً ثانياً. غيره نرميه على طول
      if (!(err instanceof ServerStartError) || !/EADDRINUSE|address already in use|port/i.test(err.message)) throw err;
    }
  }
  throw lastErr;
}

async function startOnce(opts: StartOptions, port: number): Promise<RunningServer> {
  const password = randomBytes(32).toString("base64url");
  const { spec } = opts;
  const args = [...spec.args, "serve", "--hostname", "127.0.0.1", "--port", String(port)];
  const child = spawn(spec.file, spec.verbatim ? [...spec.args.slice(0, -1), `${spec.args.at(-1)} ${args.slice(spec.args.length).join(" ")}`] : args, {
    cwd: opts.cwd,
    env: { ...safeEnv({ password, rules: opts.rules, trusted: opts.trusted }), ...opts.extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    windowsVerbatimArguments: spec.verbatim,
    // خارج ويندوز: قائد مجموعة حتى نقتل الشجرة كاملة بمعرّفها
    detached: process.platform !== "win32",
  });
  trackProcess(child, spec.file);
  let exited: string | null = null;
  let spawnErr: NodeJS.ErrnoException | null = null;
  let tail = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (d: string) => opts.log.debug("opencode stdout", { data: { line: clip(stripAnsi(d).trim(), 300) } }));
  child.stderr?.on("data", (d: string) => {
    const text = stripAnsi(d);
    tail = (tail + text).slice(-2000);
    opts.log.stderr(text, undefined, stderrLevel);
  });
  child.once("error", (err) => (spawnErr = err as NodeJS.ErrnoException));
  child.once("exit", (code, signal) => (exited = signal ? `الإشارة ${signal}` : `الكود ${code}`));
  const kill = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) await killProcessTree(child.pid);
  };

  const client = new OpenCodeClient(`http://127.0.0.1:${port}`, password, opts.log);
  const until = Date.now() + (opts.readyTimeoutMs ?? 20_000);
  for (;;) {
    if (spawnErr) {
      await kill();
      const e = spawnErr as NodeJS.ErrnoException;
      throw new ServerStartError(e.code === "ENOENT" ? "opencode غير موجود" : e.message, e.code === "ENOENT");
    }
    if (exited) throw new ServerStartError(`opencode serve توقف قبل ما يجهز (${exited}): ${clip(tail.trim(), 300)}`);
    try {
      const info = await client.request<ServerInfo>("GET", "/api/info", { timeoutMs: 2000 });
      if (info && typeof info.version === "string") {
        opts.log.info("شُغّل opencode serve", { data: { pid: child.pid, port, version: info.version } });
        return { child, client, version: info.version, kill };
      }
    } catch {
      /* لسا ما جهز */
    }
    if (Date.now() > until) {
      await kill();
      throw new ServerStartError("انتهت مهلة تشغيل opencode serve (ما رد على /api/info).");
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}
