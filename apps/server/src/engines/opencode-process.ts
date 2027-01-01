import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import type { ScopedLogger } from "../log.js";
import { clip, stderrLevel, stripAnsi } from "../log.js";
import { confirmProcessIdentity, killProcessTree, trackProcess } from "../procs.js";
import { resolveCommand } from "./check.js";
import { OpenCodeClient } from "./opencode-client.js";
import { openCodeConfig, openCodeEnvironment, openCodeProfile } from "./opencode-profile.js";
import type { PermissionRule, ServerInfo } from "./opencode-protocol.js";
import type { DelegateStdio } from "./types.js";
import { MIN_OPENCODE_VERSION } from "./versions.js";

/**
 * تشغيل `opencode serve` لجلسة SeeWork وحدة: على 127.0.0.1 فقط، بمنفذ فاضي عشوائي، وبكلمة سر عشوائية
 * لكل عملية (OPENCODE_SERVER_PASSWORD) تبقى في الذاكرة. العملية مسجّلة في procs.ts وتنقتل بشجرتها.
 */

/** كيف نشغّل opencode: ملف ووسائط ثابتة، بدون shell */
export interface OpenCodeLaunchSpec {
  file: string;
  args: string[];
  verifyVersion?: boolean;
}

/**
 * على ويندوز opencode المثبّت بـ npm هو shim (opencode.cmd)، والحزمة @opencode/cli فيها الملف التنفيذي نفسه
 * (bin/opencode.exe): نشغّله مباشرة بدون cmd.exe حتى نقدر نتحقق من معرّف العملية.
 */
export function opencodeLaunchSpec(platform: NodeJS.Platform = process.platform): OpenCodeLaunchSpec | null {
  const resolved = resolveCommand("opencode", platform);
  if (!resolved || !path.isAbsolute(resolved)) return null;
  if (platform === "win32" && /\.(cmd|bat|ps1)$/i.test(resolved)) {
    const exe = path.join(path.dirname(resolved), "node_modules", "@opencode", "cli", "bin", "opencode.exe");
    if (existsSync(exe)) return { file: exe, args: [], verifyVersion: true };
    return null;
  }
  return { file: resolved, args: [], verifyVersion: true };
}

export const versionMessage = (v: string) => `إصدار OpenCode المثبّت (${v}) غير مدعوم. إصدار سياسة الموافقات المعتمد هو ${MIN_OPENCODE_VERSION}.`;

/**
 * قواعد صلاحيات SeeWork على مستوى جلسة OpenCode. التجربة (docs/opencode-compat.md القسم 5): هذي الطبقة الوحيدة
 * اللي غلبت opencode.json حق المشروع لما يحط كل شي allow. كل تعديل وأمر وجلب ويب وما برا المجلد = ask،
 * فيوصل SeeWork كطلب موافقة. الوكلاء الفرعيون ممنوعون: ما تأكدنا إنهم يرثون قواعد الجلسة.
 */
export const SEEWORK_RULES: PermissionRule[] = [
  { action: "*", resource: "*", effect: "deny" },
  ...["read", "glob", "grep", "list", "question", "todowrite", "todoread"].map((action): PermissionRule => ({ action, resource: "*", effect: "allow" })),
  { action: "edit", resource: "*", effect: "ask" },
  { action: "shell", resource: "*", effect: "ask" },
  { action: "webfetch", resource: "*", effect: "ask" },
  { action: "websearch", resource: "*", effect: "ask" },
  { action: "external_directory", resource: "*", effect: "ask" },
  { action: "subagent", resource: "*", effect: "deny" },
  // أدوات خادم seework (الخادم الوحيد المسموح، seeworkMcpConfig): اللي تحتاج موافقة منها تطلع بطاقتها من SeeWork نفسه
  { action: "seework_*", resource: "*", effect: "allow" },
];

/** وضع التخطيط: قراءة فقط داخل المجلد؛ أي كتابة أو أمر أو شبكة أو مسار برا = deny (ما يوصل حتى كطلب) */
export const PLAN_RULES: PermissionRule[] = SEEWORK_RULES.map((r) => r.effect === "ask" || r.action === "seework_*" ? { ...r, effect: "deny" } : r);

/** القواعد موجودة كلها في صلاحيات الجلسة كما رجّعها OpenCode (ما انحذفت ولا تغيّرت) */
export function hasRules(actual: PermissionRule[] | undefined, wanted: PermissionRule[]): boolean {
  return Array.isArray(actual) && actual.length === wanted.length &&
    wanted.every((w, i) => actual[i]?.action === w.action && actual[i]?.resource === w.resource && actual[i]?.effect === w.effect);
}

/**
 * متغيرات ما نورثها لـ opencode: إعدادات SeeWork الداخلية، وكلمات سر/إعدادات OpenCode اللي نحددها نحن
 * (حتى ما يطغى عليها شي من بيئة المستخدم، مثل OPENCODE_CONFIG_PROJECT_DISABLE=0 اللي له الأولوية في opencode)
 */
export function safeEnv(opts: { password: string; rules: PermissionRule[]; source?: NodeJS.ProcessEnv; seework?: DelegateStdio | null; goKey?: string | null; providers?: Record<string, object> }): NodeJS.ProcessEnv {
  const env = openCodeEnvironment(opts.source);
  env.OPENCODE_SERVER_PASSWORD = opts.password;
  const providers = { ...opts.providers, ...(opts.goKey ? { "opencode-go": { settings: { apiKey: opts.goKey } } } : {}) };
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...openCodeConfig, ...seeworkMcpConfig(opts.seework ?? null), ...(Object.keys(providers).length ? { providers } : {}), permissions: opts.rules });
  return env;
}

/**
 * أدوات SeeWork لـ OpenCode: خادم MCP المحلي (seework-mcp.mjs) باسم seework، وخوادم المستخدم عبر وسيطنا
 * باسم seework_<الاسم> (فأدواتها seework_* مثله: موافقتها من SeeWork). السياسة تسمح بـ mcp.use لهم بس
 * (بعد الرفض العام في openCodeConfig: آخر قاعدة مطابقة تحكم). أي خادم MCP ثاني يبقى مرفوض.
 */
export function seeworkMcpConfig(d: DelegateStdio | null): { mcp?: object; policies?: object[] } {
  if (!d) return {};
  const servers = { seework: d.env, ...Object.fromEntries((d.gates ?? []).map((g) => [`seework_${g}`, { ...d.env, SEEWORK_MCP_SERVER: g }])) };
  return {
    mcp: { servers: Object.fromEntries(Object.entries(servers).map(([name, environment]) => [name, { type: "local", command: [d.command, ...d.args], environment }])) },
    policies: [...openCodeConfig.policies, ...Object.keys(servers).map((resource) => ({ action: "mcp.use", resource, effect: "allow" }))],
  };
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
      s.close(() => (port ? resolve(port) : reject(new Error("لم نعثر على منفذ متاح"))));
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
  log: ScopedLogger;
  signal: AbortSignal;
  readyTimeoutMs?: number;
  /** بيئة إضافية (الاختبارات بس) */
  extraEnv?: NodeJS.ProcessEnv;
  /** مفتاح OpenCode Go من الإعدادات */
  goKey?: string | null;
  /** مزوّدو المستخدم بصيغة إعدادات OpenCode (providers.ts) */
  providers?: Record<string, object>;
  /** خادم أدوات SeeWork لهذي الجلسة (null = بدون أدوات، مثل وضع التخطيط) */
  seework?: DelegateStdio | null;
  /** مهلة `opencode --version` (الافتراضي VERSION_TIMEOUT_MS؛ الاختبارات تقصّرها) */
  versionTimeoutMs?: number;
}

export const VERSION_TIMEOUT_MS = 10_000;
export const versionTimeoutMessage = (ms: number) => `انتهت مهلة فحص إصدار OpenCode (${Math.round(ms / 1000)} ثوانٍ)، فأُوقف الأمر. جرّب opencode --version في الطرفية، وأعد الفحص من الإعدادات.`;

/**
 * يشغّل `opencode --version` ويرجّع رقم الإصدار. لو علّق الأمر بعد المهلة: يقتله بشجرته
 * (مو العملية المباشرة بس، عشان أي ابن يمسك المخرجات ما يبقى) ويرمي ServerStartError برسالة واضحة.
 * ما ننتظر إغلاق المخرجات بعد خروج العملية إلا لحظات: ابن معلّق ممكن يمسكها للأبد.
 */
async function readVersion(spec: OpenCodeLaunchSpec, signal: AbortSignal, timeoutMs: number, log: ScopedLogger): Promise<string> {
  signal.throwIfAborted();
  const profile = openCodeProfile();
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(spec.file, [...spec.args, "--version"], {
        cwd: profile.cwd,
        env: { ...openCodeEnvironment(), ...profile.env },
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
      trackProcess(child, spec.file, "--version");
      let out = "";
      let done = false;
      let grace: NodeJS.Timeout | undefined;
      let timedOut = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(grace);
        signal.removeEventListener("abort", onAbort);
        fn();
      };
      const kill = (): Promise<void> =>
        child.pid ? killProcessTree(child.pid).catch((err) => log.warn("تعذّر إيقاف opencode --version", { err })) : Promise.resolve();
      const timer = setTimeout(() => {
        log.warn("انتهت مهلة opencode --version فأُوقف", { data: { timeoutMs } });
        // ننتظر القتل (عشان مجلد الإعدادات المؤقت ينحذف بعدها)، بس مو أكثر من 5 ثواني
        timedOut = true;
        setTimeout(settle, 5000).unref();
        void kill().then(settle);
      }, timeoutMs);
      const onAbort = () => {
        void kill();
        finish(() => reject(signal.reason ?? new Error("aborted")));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const parse = () => out.match(/\d+\.\d+\.\d+[\w.+-]*/)?.[0] ?? "";
      // بعد المهلة: خروج العملية (لأننا قتلناها) ما يعني إنها ردّت؛ النتيجة خطأ المهلة
      const settle = () => finish(() => (timedOut ? reject(new ServerStartError(versionTimeoutMessage(timeoutMs))) : resolve(parse())));
      child.stdout?.on("data", (d: Buffer) => {
        if (out.length < 4096) out += d.toString("utf8");
      });
      child.on("error", (err: NodeJS.ErrnoException) => finish(() => reject(new ServerStartError(err.message, err.code === "ENOENT"))));
      child.on("exit", () => {
        grace = setTimeout(() => {
          void kill();
          settle();
        }, 500);
      });
      child.on("close", settle);
    });
  } finally {
    try {
      profile.dispose();
    } catch (err) {
      log.warn("تعذّر حذف مجلد إعدادات OpenCode المؤقت", { err });
    }
  }
}

/** يشغّل opencode serve وينتظر لين يرد /api/info بكلمة السر. يرمي ServerStartError برسالة واضحة */
export async function startServer(opts: StartOptions): Promise<RunningServer> {
  if (opts.spec.verifyVersion) {
    const version = await readVersion(opts.spec, opts.signal, opts.versionTimeoutMs ?? VERSION_TIMEOUT_MS, opts.log);
    if (version !== MIN_OPENCODE_VERSION) throw new ServerStartError(versionMessage(version || "غير معروف"));
  }
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await startOnce(opts, await freePort());
    } catch (err) {
      lastErr = err;
      // المنفذ انأخذ بين ما حجزناه وما فتحه opencode: نجرب منفذاً ثانياً. غيره نرميه على طول
      if (!(err instanceof ServerStartError) || !/EADDRINUSE|address already in use/i.test(err.message)) throw err;
    }
  }
  throw lastErr;
}

async function startOnce(opts: StartOptions, port: number): Promise<RunningServer> {
  opts.signal.throwIfAborted();
  const profile = openCodeProfile();
  const password = randomBytes(32).toString("base64url");
  const { spec } = opts;
  const args = [...spec.args, "serve", "--hostname", "127.0.0.1", "--port", String(port)];
  const child = spawn(spec.file, args, {
    cwd: opts.cwd,
    env: { ...safeEnv({ password, rules: opts.rules, source: { ...process.env, ...opts.extraEnv }, seework: opts.seework, goKey: opts.goKey, providers: opts.providers }), ...profile.env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    // خارج ويندوز: قائد مجموعة حتى نقتل الشجرة كاملة بمعرّفها
    detached: process.platform !== "win32",
  });
  trackProcess(child, spec.file, `serve --hostname 127.0.0.1 --port ${port}`);
  child.once("close", () => {
    try {
      profile.dispose();
    } catch (err) {
      opts.log.warn("تعذّر حذف مجلد إعدادات OpenCode المؤقت", { err });
    }
  });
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
  child.once("exit", (code, signal) => (exited = signal ? `الإشارة ${signal}` : `الرمز ${code}`));
  let killing: Promise<void> | undefined;
  const kill = () => (killing ??= (async () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    await killProcessTree(child.pid);
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        child.off("exit", done);
        reject(new Error("لم يؤكّد النظام إغلاق عملية OpenCode."));
      }, 3000);
      child.once("exit", done);
    });
  })());

  const client = new OpenCodeClient(`http://127.0.0.1:${port}`, password, opts.log);
  const until = Date.now() + (opts.readyTimeoutMs ?? 20_000);
  for (;;) {
    if (opts.signal.aborted) {
      await kill();
      opts.signal.throwIfAborted();
    }
    if (spawnErr) {
      await kill();
      const e = spawnErr as NodeJS.ErrnoException;
      throw new ServerStartError(e.code === "ENOENT" ? "opencode غير موجود" : e.message, e.code === "ENOENT");
    }
    if (exited) throw new ServerStartError(`توقف opencode serve قبل أن يجهز (${exited}): ${clip(tail.trim(), 300)}`);
    try {
      const info = await client.request<ServerInfo>("GET", "/api/info", { timeoutMs: 2000, signal: opts.signal });
      if (!exited && !opts.signal.aborted && typeof info?.pid === "number" && info.pid === child.pid && typeof info.version === "string") {
        if (spec.verifyVersion) void confirmProcessIdentity(info.pid).catch((err) => opts.log.warn("تعذّر تأكيد هوية عملية OpenCode المحفوظة", { err }));
        opts.log.info("شُغّل opencode serve", { data: { pid: child.pid, port, version: info.version } });
        return { child, client, version: info.version, kill };
      }
    } catch {
      /* لسا ما جهز */
    }
    if (Date.now() > until) {
      await kill();
      throw new ServerStartError("انتهت مهلة تشغيل opencode serve (لم يردّ على /api/info).");
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}
