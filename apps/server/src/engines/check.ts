import { spawn, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { MIN_GIT_VERSION, type Engine, type EngineSetupAction, type EngineStatus, type GitStatus } from "@seework/shared";
import { scope } from "../log.js";
import { engineProvider, PROVIDERS, type EngineProvider } from "./providers.js";
import { compareVersions } from "./versions.js";
import { refreshSearchPath } from "../searchPath.js";
import { useStoreNpm } from "../storeTools.js";
import { openCodeEnvironment, openCodeProfile } from "./opencode-profile.js";
import { acpProbe, probeAcpLogin, type AcpProbe } from "./acp-probe.js";
import { allAcpAgents, customLaunch, type AcpAgentSpec } from "./acp-agents.js";

const log = scope("check");

/**
 * فحص المحرّكات: هل الأداة مثبّتة؟ وما إصدارها؟ وهل المستخدم مسجّل دخول؟
 *
 * نستخدم أوامر الأدوات الرسمية فقط. ما نقرأ أي ملف توكن أو إعدادات حساب،
 * وما نحتفظ بمخرجات الأوامر (قد تحوي بريداً أو اسم حساب): نستخرج منها الحالة فقط.
 */

const TIMEOUT_MS = 10_000;
/** مهلة الإعادة لأمر ما رد في وقته: على جهاز مضغوط (مضاد فيروسات يفحص مثلاً) الأمر السليم ياخذ أكثر من 10 ثواني */
const PATIENT_TIMEOUT_MS = 40_000;
const PATIENT_PROBE_TIMEOUT_MS = 60_000;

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

/**
 * يقتل العملية وأبناءها فقط، بمعرّفها. مع العملية نفسها (ChildProcess): لو خرجت ما نسوي شي، لأن ويندوز
 * يعيد الأرقام بسرعة وtaskkill /T على رقم انعاد استخدامه يقتل برنامجاً غريباً وشجرته
 */
export function killTree(target: number | { pid?: number; exitCode: number | null; signalCode: NodeJS.Signals | null }) {
  const pid = typeof target === "number" ? target : target.exitCode === null && target.signalCode === null ? target.pid : undefined;
  if (!pid) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => {});
  } else {
    // العملية بدأت كقائد مجموعة (detached)، فالسالب يستهدف مجموعتها هي فقط
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* انتهت قبل القتل */
      log.debug("انتهت العملية قبل إيقافها", { data: { pid } });
    }
  }
}

/** المشغّل الحقيقي: بدون shell، ومهلة 10 ثواني تقتل الأمر وأبناءه */
export const realRunner: Runner = (command, args) => runWithTimeout(command, args, TIMEOUT_MS);

/** نفس المشغّل بمهلة أطول، لإعادة فحص اللي ما رد في وقته */
const patientRunner: Runner = (command, args) => runWithTimeout(command, args, PATIENT_TIMEOUT_MS);

/** مثل realRunner بمهلة محددة (الاختبارات تقصّرها): بعدها يقتل الأمر بشجرته ويرجّع timeout حتى لو ابن ماسك المخرجات */
export const runWithTimeout = async (command: string, args: readonly string[], timeoutMs: number): Promise<RunResult> => {
  if (!SAFE_ARG.test(command) || !args.every((a) => SAFE_ARG.test(a))) {
    return { kind: "failed", message: "وسائط غير آمنة" };
  }
  let resolved = resolveCommand(command);
  if (!resolved) return { kind: "not-found" };
  let profile: ReturnType<typeof openCodeProfile> | undefined;
  if (command === "opencode") {
    if (!path.isAbsolute(resolved)) return { kind: "not-found" };
    if (process.platform === "win32" && /\.(cmd|bat|ps1)$/i.test(resolved)) {
      resolved = path.join(path.dirname(resolved), "node_modules", "@opencode", "cli", "bin", "opencode.exe");
      if (!existsSync(resolved)) return { kind: "failed", message: "يلزم ملف OpenCode التنفيذي المباشر." };
    }
    profile = openCodeProfile();
  }

  return new Promise((resolve) => {
    // ملفات .cmd/.bat (مثل shims الـ npm) لا تُشغَّل مباشرة في Node الحديث؛ نمرّرها عبر cmd.exe
    // بوسائط ثابتة تحققنا منها أعلاه، ولا يدخل فيها أي نص من المستخدم
    // حالة دخول Claude = حالة مجلد SeeWork المستقل (اللي تشتغل به الجلسات)، مو ~/.claude
    const cliEnv = PROVIDERS.find((p) => p.commands.includes(command))?.cliEnv;
    const ownEnv = cliEnv ? { env: cliEnv() } : {};
    const isBatch = process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved);
    const child = isBatch
      ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${resolved}" ${args.join(" ")}`], {
          ...ownEnv,
          windowsVerbatimArguments: true,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : spawn(resolved, [...args], {
          ...(profile ? { cwd: profile.cwd, env: { ...openCodeEnvironment(), ...profile.env } } : ownEnv),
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
      killTree(child);
      finish({ kind: "timeout" });
    }, timeoutMs);

    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    child.on("error", (err) => finish((err as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "not-found" } : { kind: "failed", message: err.message }));
    child.on("close", (code) => {
      try {
        profile?.dispose();
      } catch (err) {
        log.warn("تعذّر حذف مجلد إعدادات OpenCode المؤقت", { err });
      }
      // stderr لأمر فاشل فقط، مقطوع وفي debug (قد يحوي معلومات حساب)
      if (code && stderr.trim()) log.stderr(stderr.slice(0, 600), { data: { command, code } }, "debug");
      finish({ kind: "done", code: code ?? -1, stdout, stderr });
    });
  });
};

/**
 * أمر التثبيت أو الدخول أو التحديث لمحرّك معروف، من تعريفه (providers.ts) فقط (نفس الأوامر اللي تطلع في حالة الفحص).
 * null = المحرّك مو من المعروفين (الوكلاء المضافين من الإعدادات ما لهم مواصفات هنا) أو ما له أمر لهذا الإجراء.
 * هذا المصدر الوحيد لأمر «تثبيت/تسجيل الدخول/تحديث» من الواجهة: الواجهة ترسل المحرّك والإجراء بس.
 */
export function setupCommand(engine: string, action: EngineSetupAction, platform: NodeJS.Platform = process.platform): string | null {
  const spec = engineProvider(engine);
  if (!spec) return null;
  const command = action === "install" ? spec.installCommand(platform) : action === "login" ? spec.loginCommand : spec.updateCommand;
  return command?.trim() ? command : null;
}

/** يستخرج رقم الإصدار من أول سطر يحويه */
function parseVersion(text: string): string | undefined {
  return text.match(/\d+\.\d+\.\d+[\w.+-]*/)?.[0];
}

async function checkOne(spec: EngineProvider, run: Runner, platform: NodeJS.Platform, probe: AcpProbe): Promise<EngineStatus> {
  const base = {
    engine: spec.engine,
    installCommand: spec.installCommand(platform),
    loginCommand: spec.loginCommand,
  };
  try {
    for (const command of spec.commands) {
      const v = await run(command, ["--version"]);
      if (v.kind === "not-found") continue;
      if (v.kind === "timeout") return { ...base, state: "error", slow: true, message: `انتهت مهلة تشغيل ${command} (10 ثوانٍ).` };
      if (v.kind === "failed") return { ...base, state: "error", message: `تعذّر تشغيل ${command}: ${v.message}` };
      if (v.code !== 0) return { ...base, state: "error", message: `أرجع ${command} --version الرمز ${v.code}.` };
      const version = parseVersion(v.stdout) ?? parseVersion(v.stderr);
      if (spec.exactVersion && version && version !== spec.minVersion) {
        return { ...base, version, state: "unsupported", installCommand: spec.updateCommand ?? base.installCommand, message: spec.exactVersion };
      }
      if (spec.minVersion && (!version || compareVersions(version, spec.minVersion) < 0)) {
        return {
          ...base,
          version,
          state: "unsupported",
          installCommand: spec.updateCommand ?? base.installCommand,
          message: version ? `إصدار غير مدعوم: ${version} أقدم من أقل إصدار مدعوم (${spec.minVersion}).` : `إصدار غير مدعوم: تعذّر معرفة الإصدار (أقل إصدار مدعوم ${spec.minVersion}).`,
        };
      }
      const login = spec.acp ? await probe(spec.engine) : spec.login ? await spec.login((args) => run(command, args)) : { state: "ready" as const };
      return { ...base, version, ...login };
    }
    return { ...base, state: "not-installed" };
  } catch (err) {
    log.error("فشل فحص المحرّك", { engine: spec.engine, err });
    return { ...base, state: "error", message: (err as Error).message };
  }
}

/**
 * وكيل مضاف من الإعدادات: ما نعرف له أمر إصدار ولا تثبيت، فالفحص = الأمر موجود ويشتغل بدون shell،
 * ثم نفس فحص الدخول بجلسة ACP فاضية مثل الوكلاء المعروفين.
 */
async function checkCustom(spec: AcpAgentSpec, platform: NodeJS.Platform, probe: AcpProbe): Promise<EngineStatus> {
  try {
    const launch = customLaunch(spec, platform);
    if ("message" in launch) return { engine: spec.engine, state: launch.state, message: launch.message };
    return { engine: spec.engine, ...(await probe(spec.engine)) };
  } catch (err) {
    log.error("فشل فحص المحرّك", { engine: spec.engine, err });
    return { engine: spec.engine, state: "error", message: (err as Error).message };
  }
}

/** يفحص وكيلاً مضافاً واحداً (بعد إضافته أو تعديله)؛ null لو ما عاد موجوداً. لا يرمي أبداً */
export async function checkCustomEngine(engine: Engine, platform: NodeJS.Platform = process.platform, probe: AcpProbe = probeAcpLogin): Promise<EngineStatus | null> {
  const spec = allAcpAgents().find((a) => a.custom && a.engine === engine);
  if (!spec) return null;
  const status = await checkCustom(spec, platform, probe);
  logResult(status);
  return status;
}

/** يعيد فحص محرّك واحد ما رد في وقته، بمهلة أطول؛ null لو ما عاد موجوداً. لا يرمي أبداً */
export async function recheckEngine(engine: Engine, run: Runner = patientRunner, platform: NodeJS.Platform = process.platform, probe: AcpProbe = acpProbe({ timeoutMs: PATIENT_PROBE_TIMEOUT_MS })): Promise<EngineStatus | null> {
  if (run === patientRunner) await refreshSearchPath(platform);
  const spec = engineProvider(engine);
  if (!spec) return checkCustomEngine(engine, platform, probe);
  let status = await checkOne(spec, run, platform, probe);
  if (status.slow) status = { ...status, message: "لم يردّ المحرّك على الفحص حتى بعد إعادة المحاولة بمهلة أطول. إذا كان الجهاز مشغولاً فانتظر قليلاً، ثم اضغط «إعادة الفحص»." };
  logResult(status);
  return status;
}

/** يسجّل نتيجة الفحص: الحالة والإصدار فقط، والسبب لما تكون الحالة خطأ أو غير معروفة. المثبّت وغير الجاهز تحذير (يطلع في pnpm logs --warn) */
function logResult(s: EngineStatus) {
  const data = { state: s.state, version: s.version };
  if (s.state === "error" || s.state === "unsupported" || s.state === "unknown") log.warn("نتيجة فحص المحرّك", { engine: s.engine, data: { ...data, message: s.message } });
  else if (s.state === "needs-login" || s.state === "needs-api-key") log.warn("نتيجة فحص المحرّك", { engine: s.engine, data });
  else log.info("نتيجة فحص المحرّك", { engine: s.engine, data });
}

/**
 * يفحص git (مثبّت والإصدار)؛ بدونه أو بإصدار أقدم من MIN_GIT_VERSION تتعطل نسخ الجلسات ولقطات الأوامر
 * وتشتغل الجلسات مباشرة في المجلد. لا يرمي أبداً.
 */
export async function checkGit(run: Runner = realRunner, retry: Runner = run === realRunner ? patientRunner : run): Promise<GitStatus> {
  let status: GitStatus;
  try {
    let r = await run("git", ["--version"]);
    // بدون git تتعطل نسخ الجلسات، فما نحكم عليه من تأخير واحد
    if (r.kind === "timeout") r = await retry("git", ["--version"]);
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
export async function checkEngines(run: Runner = realRunner, platform: NodeJS.Platform = process.platform, probe: AcpProbe = probeAcpLogin): Promise<EngineStatus[]> {
  log.debug("بدأ فحص المحرّكات");
  if (run === realRunner) {
    await refreshSearchPath(platform);
    await useStoreNpm();
  }
  const custom = allAcpAgents().filter((a) => a.custom);
  const statuses = await Promise.all([...PROVIDERS.map((s) => checkOne(s, run, platform, probe)), ...custom.map((a) => checkCustom(a, platform, probe))]);
  statuses.forEach(logResult);
  return statuses;
}
