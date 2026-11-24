import { spawn, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { MIN_GIT_VERSION, type Engine, type EngineStatus, type GitStatus } from "@seework/shared";
import { scope } from "../log.js";
import { compareVersions, MIN_CODEX_VERSION } from "./versions.js";
import { refreshToolPaths, toolPath, type ToolName } from "../toolPath.js";

const log = scope("check");

/**
 * فحص المحرّكات: هل الأداة مثبّتة؟ وما إصدارها؟ وهل المستخدم مسجّل دخول؟
 *
 * نستخدم أوامر الأدوات الرسمية فقط. ما نقرأ أي ملف توكن أو إعدادات حساب،
 * وما نحتفظ بمخرجات الأوامر (قد تحوي بريداً أو اسم حساب): نستخرج منها الحالة فقط.
 */

const TIMEOUT_MS = 10_000;

/** نتيجة تشغيل أمر واحد */
export type RunResult =
  | { kind: "done"; code: number; stdout: string; stderr: string }
  | { kind: "not-found" }
  | { kind: "timeout" }
  | { kind: "failed"; message: string };

/** يشغّل أمراً بوسائط ثابتة. يُحقن في الاختبارات بدل التشغيل الحقيقي */
export type Runner = (command: string, args: readonly string[]) => Promise<RunResult>;

/** كل الوسائط ثوابت من عندنا، ونتحقق منها كذلك قبل تمريرها لـ cmd.exe */
const SAFE_ARG = /^[\w.:-]+$/;

/** نبحث عن الأمر في PATH بأنفسنا (مع PATHEXT في ويندوز) حتى لا نحتاج shell للبحث */
export function resolveCommand(command: string, platform: NodeJS.Platform = process.platform): string | null {
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter).filter(Boolean);
  const exts = platform === "win32" ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, command + ext);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

/** يقتل العملية وأبناءها فقط، بمعرّفها */
export function killTree(pid: number) {
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => {});
  } else {
    // العملية بدأت كقائد مجموعة (detached)، فالسالب يستهدف مجموعتها هي فقط
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* انتهت قبل القتل */
      log.debug("العملية انتهت قبل قتلها", { data: { pid } });
    }
  }
}

/** المشغّل الحقيقي: بدون shell، ومهلة 10 ثواني تقتل الأمر وأبناءه */
export const realRunner: Runner = (command, args) =>
  new Promise((resolve) => {
    if (!SAFE_ARG.test(command) || !args.every((a) => SAFE_ARG.test(a))) {
      return resolve({ kind: "failed", message: "وسائط غير آمنة" });
    }
    // المسار المحلول بـ PATH حديث (لو الأداة انثبّتت وSeeWork شغّال)، وإلا PATH العملية
    const resolved = toolPath(command as ToolName) ?? resolveCommand(command);
    if (!resolved) return resolve({ kind: "not-found" });

    // ملفات .cmd/.bat (مثل shims الـ npm) لا تُشغَّل مباشرة في Node الحديث؛ نمرّرها عبر cmd.exe
    // بوسائط ثابتة تحققنا منها أعلاه، ولا يدخل فيها أي نص من المستخدم
    const isBatch = process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved);
    const child = isBatch
      ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${resolved}" ${args.join(" ")}`], {
          windowsVerbatimArguments: true,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : spawn(resolved, [...args], {
          windowsHide: true,
          detached: process.platform !== "win32",
          stdio: ["ignore", "pipe", "pipe"],
        });

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (r: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      if (child.pid) killTree(child.pid);
      finish({ kind: "timeout" });
    }, TIMEOUT_MS);

    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    child.on("error", (err) => finish((err as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "not-found" } : { kind: "failed", message: err.message }));
    child.on("close", (code) => {
      // stderr لأمر فاشل فقط، مقطوع وفي debug (قد يحوي معلومات حساب)
      if (code && stderr.trim()) log.stderr(stderr.slice(0, 600), { data: { command, code } }, "debug");
      finish({ kind: "done", code: code ?? -1, stdout, stderr });
    });
  });

interface EngineSpec {
  engine: Engine;
  /** أسماء الأمر بالترتيب؛ أول واحد مثبّت هو المعتمد */
  commands: string[];
  /** يفحص الدخول بأمر الأداة الرسمي؛ يرجع الحالة فقط */
  login(run: (args: string[]) => Promise<RunResult>): Promise<Pick<EngineStatus, "state" | "message" | "account" | "loginVia">>;
  installCommand(platform: NodeJS.Platform): string;
  loginCommand: string;
  /** أقل إصدار مدعوم؛ الأقدم منه حالته unsupported (بروتوكول تجريبي يتغير بين الإصدارات) */
  minVersion?: string;
  /** أمر التحديث للإصدار الأحدث (يظهر مع unsupported) */
  updateCommand?: string;
}

const WIN_INSTALL = (platform: NodeJS.Platform) => platform === "win32";

const SPECS: EngineSpec[] = [
  {
    engine: "claude-code",
    commands: ["claude"],
    // المصدر: https://code.claude.com/docs/en/cli-reference (claude auth status: exit 0 مسجّل، 1 غير مسجّل)
    async login(run) {
      const r = await run(["auth", "status"]);
      if (r.kind === "timeout") return { state: "error", message: "انتهت مهلة فحص تسجيل الدخول (10 ثواني)." };
      if (r.kind !== "done") return { state: "error", message: "تعذّر تشغيل أمر فحص تسجيل الدخول." };
      if (r.code === 0) {
        const account = claudeAccount(r.stdout);
        return { state: "ready", ...(account ? { account } : {}) };
      }
      if (r.code === 1) return { state: "needs-login" };
      return { state: "unknown", message: `أمر الحالة رجع كوداً غير متوقع (${r.code}).` };
    },
    installCommand: (p) => (WIN_INSTALL(p) ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash"),
    loginCommand: "claude auth login",
  },
  {
    engine: "codex",
    commands: ["codex"],
    // المصدر: توثيق Codex CLI: «codex login status» يخرج بكود 0 عند وجود بيانات دخول.
    // كود الفشل عند عدم الدخول غير موثّق، فأي كود غير صفر نسمّيه «غير معروف» ولا نخمّن
    async login(run) {
      const r = await run(["login", "status"]);
      if (r.kind === "timeout") return { state: "error", message: "انتهت مهلة فحص تسجيل الدخول (10 ثواني)." };
      if (r.kind !== "done") return { state: "error", message: "تعذّر تشغيل أمر فحص تسجيل الدخول." };
      if (r.code === 0) {
        const loginVia = codexLoginVia(`${r.stdout}
${r.stderr}`);
        return { state: "ready", ...(loginVia ? { loginVia } : {}) };
      }
      return { state: "unknown", message: `التوثيق الرسمي لا يحدد معنى الكود ${r.code}؛ سجّل الدخول بالأمر أدناه إن لم تكن مسجّلاً.` };
    },
    installCommand: () => "npm install -g @openai/codex",
    loginCommand: "codex login",
    minVersion: MIN_CODEX_VERSION,
    updateCommand: "npm install -g @openai/codex@latest",
  },
  {
    engine: "cursor",
    commands: ["agent", "cursor-agent"],
    // المصدر: https://cursor.com/docs/cli/reference/parameters : «agent status» موجود، لكن كود الخروج
    // وصيغة المخرجات غير موثّقين، فلا توجد طريقة رسمية موثوقة لاستنتاج الحالة آلياً
    async login() {
      return { state: "unknown", message: "لا توجد طريقة رسمية موثّقة لمعرفة تسجيل الدخول آلياً؛ شغّل agent status في الطرفية." };
    },
    installCommand: (p) => (WIN_INSTALL(p) ? "irm 'https://cursor.com/install?win32=true' | iex" : "curl https://cursor.com/install -fsS | bash"),
    loginCommand: "agent login",
  },
];

const EMAIL = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;

/** بريد الحساب من JSON «claude auth status» (حقل email فقط؛ بقية المخرجات ما تطلع) */
export function claudeAccount(stdout: string): string | undefined {
  const start = stdout.indexOf("{");
  if (start < 0) return undefined;
  try {
    const email = (JSON.parse(stdout.slice(start)) as { email?: unknown }).email;
    return typeof email === "string" && email.length <= 254 && EMAIL.test(email) ? email : undefined;
  } catch {
    return undefined;
  }
}

/** «Logged in using ChatGPT» أو «… using an API key …»؛ غير ذلك ما نخمّن */
export function codexLoginVia(out: string): EngineStatus["loginVia"] {
  if (/using\s+ChatGPT/i.test(out)) return "account";
  if (/using\s+an?\s+API\s+key/i.test(out)) return "apiKey";
  return undefined;
}

/** يستخرج رقم الإصدار من أول سطر يحويه */
function parseVersion(text: string): string | undefined {
  return text.match(/\d+\.\d+\.\d+[\w.+-]*/)?.[0];
}

async function checkOne(spec: EngineSpec, run: Runner, platform: NodeJS.Platform, locate?: (command: string) => string | null): Promise<EngineStatus> {
  const base = {
    engine: spec.engine,
    installCommand: spec.installCommand(platform),
    loginCommand: spec.loginCommand,
  };
  try {
    for (const command of spec.commands) {
      const v = await run(command, ["--version"]);
      if (v.kind === "not-found") continue;
      if (v.kind === "timeout") return { ...base, state: "error", message: `انتهت مهلة تشغيل ${command} (10 ثواني).` };
      if (v.kind === "failed") return { ...base, state: "error", message: `تعذّر تشغيل ${command}: ${v.message}` };
      if (v.code !== 0) return { ...base, state: "error", message: `${command} --version رجع الكود ${v.code}.` };
      const version = parseVersion(v.stdout) ?? parseVersion(v.stderr);
      if (spec.minVersion && (!version || compareVersions(version, spec.minVersion) < 0)) {
        return {
          ...base,
          version,
          state: "unsupported",
          installCommand: spec.updateCommand ?? base.installCommand,
          message: version ? `إصدار غير مدعوم: ${version} أقدم من أقل إصدار مدعوم (${spec.minVersion}).` : `إصدار غير مدعوم: تعذّر معرفة الإصدار (أقل إصدار مدعوم ${spec.minVersion}).`,
        };
      }
      const login = await spec.login((args) => run(command, args));
      const where = locate?.(command);
      return { ...base, version, ...login, ...(where ? { path: where } : {}) };
    }
    return { ...base, state: "not-installed" };
  } catch (err) {
    log.error("فشل فحص المحرّك", { engine: spec.engine, err });
    return { ...base, state: "error", message: (err as Error).message };
  }
}

/** يسجّل نتيجة الفحص: الحالة والإصدار فقط، والسبب لما تكون الحالة خطأ أو غير معروفة */
function logResult(s: EngineStatus) {
  const data = { state: s.state, version: s.version };
  if (s.state === "error" || s.state === "unsupported") log.warn("نتيجة فحص المحرّك", { engine: s.engine, data: { ...data, message: s.message } });
  else log.info("نتيجة فحص المحرّك", { engine: s.engine, data });
}

/**
 * يفحص git (مثبّت والإصدار)؛ بدونه أو بإصدار أقدم من MIN_GIT_VERSION تتعطل نسخ الجلسات ولقطات الأوامر
 * وتشتغل الجلسات مباشرة في المجلد. لا يرمي أبداً.
 */
export async function checkGit(run: Runner = realRunner): Promise<GitStatus> {
  let status: GitStatus;
  try {
    const r = await run("git", ["--version"]);
    if (r.kind === "not-found") status = { installed: false, message: "git غير مثبّت على هذا الجهاز، فنسخة الجلسة المستقلة (worktree) ولقطات الأوامر معطّلة. ثبّته من https://git-scm.com ثم اضغط «إعادة الفحص»." };
    else if (r.kind !== "done" || r.code !== 0) status = { installed: false, message: "تعذّر تشغيل git --version، فنسخة الجلسة المستقلة معطّلة." };
    else {
      const version = parseVersion(r.stdout);
      if (!version || compareVersions(version, MIN_GIT_VERSION) < 0) {
        status = { installed: true, version, message: `إصدار git ${version ?? "غير معروف"} أقدم من أقل إصدار مدعوم (${MIN_GIT_VERSION})، فنسخة الجلسة المستقلة معطّلة. حدّث git ثم اضغط «إعادة الفحص».` };
      } else status = { installed: true, version };
    }
  } catch (err) {
    status = { installed: false, message: `تعذّر فحص git: ${(err as Error).message}` };
  }
  if (status.message) log.warn("نتيجة فحص git", { data: { installed: status.installed, version: status.version } });
  else log.info("نتيجة فحص git", { data: { version: status.version } });
  return status;
}

/** git جاهز للنسخ واللقطات؛ وإلا يرجع السبب */
export const gitProblem = (s: GitStatus | null | undefined): string | undefined => (s && (!s.installed || s.message) ? s.message ?? "git غير متوفر." : undefined);

/** يفحص المحرّكات كلها بالتوازي؛ لا يرمي أبداً (كل خطأ يصير حالة error لمحرّكه) */
export async function checkEngines(run: Runner = realRunner, platform: NodeJS.Platform = process.platform): Promise<EngineStatus[]> {
  log.debug("بدأ فحص المحرّكات");
  // المشغّل الحقيقي: نعيد حلّ المسارات بـ PATH حديث عند كل فحص (أداة انثبّتت وSeeWork شغّال)
  const real = run === realRunner;
  if (real) await refreshToolPaths(SPECS.flatMap((s) => s.commands) as ToolName[]);
  const statuses = await Promise.all(SPECS.map((s) => checkOne(s, run, platform, real ? (c) => toolPath(c as ToolName) ?? resolveCommand(c) : undefined)));
  statuses.forEach(logResult);
  return statuses;
}
