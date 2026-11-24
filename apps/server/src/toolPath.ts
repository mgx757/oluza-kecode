import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * مسارات الأدوات (gh وclaude وcodex) بـ PATH حديث: المستخدم ممكن يثبّت أداة وSeeWork شغّال، وPATH حق عملية
 * الخادم يبقى على قيمته وقت التشغيل. عند كل فحص (وإعادة الفحص و«تحقق من الكل») نعيد البناء من:
 *  - ويندوز: Path الجهاز والمستخدم من السجل (HKLM وHKCU) بعد توسيع %VARS%، مدموجاً مع PATH العملية؛
 *  - macOS/Linux: PATH صدفة الدخول (مرة، ومخزّن 60 ثانية)؛
 *  - مواقع التثبيت المعروفة (GitHub CLI، بادئة npm العامة، المثبّت الرسمي لـ Claude).
 * المسار المطلق الناتج يُستخدم لكل تشغيل لاحق لهذه الأداة (spawn مباشر بوسائط مصفوفة، بدون shell).
 */

export type ToolName = "gh" | "claude" | "codex" | "agent" | "cursor-agent";

export interface PathDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists(p: string): boolean;
  /** قيمة Path الخام من مفتاح سجل (ويندوز)، أو null */
  readRegistryPath(key: string): Promise<string | null>;
  /** PATH من صدفة دخول (macOS/Linux)، أو null */
  loginShellPath(): Promise<string | null>;
  /** ناتج «npm prefix -g»، أو null */
  npmPrefix(): Promise<string | null>;
  now(): number;
}

export const REG_MACHINE_ENV = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";
export const REG_USER_ENV = "HKCU\\Environment";
const CACHE_MS = 60_000;
const QUICK_TIMEOUT_MS = 5_000;

/** قيمة متغير بيئة بدون حساسية لحالة الأحرف (ويندوز) */
function envGet(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== "win32") return env[name];
  const k = Object.keys(env).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? env[k] : undefined;
}

/** %VAR% → قيمته من البيئة؛ المتغير غير المعروف يبقى كما هو */
export function expandWinVars(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/%([^%;]+)%/g, (m, name: string) => envGet(env, name, "win32") ?? m);
}

/** سطر «Path    REG_EXPAND_SZ    …» من مخرجات reg query */
export function parseRegQuery(out: string): string | null {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(out);
  return m ? m[1]!.trim() : null;
}

const splitPath = (value: string | undefined, platform: NodeJS.Platform) => (value ?? "").split(platform === "win32" ? ";" : ":").map((d) => d.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);

/** يدمج قوائم مجلدات بالترتيب بدون تكرار (ويندوز بدون حساسية لحالة الأحرف) */
export function mergeDirs(lists: string[][], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists)
    for (const d of list) {
      const key = platform === "win32" ? d.toLowerCase().replace(/[\\/]+$/, "") : d.replace(/\/+$/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(d);
    }
  return out;
}

const pathOf = (platform: NodeJS.Platform) => (platform === "win32" ? path.win32 : path.posix);

/** يبحث عن الأمر في مجلدات محددة (مع PATHEXT في ويندوز) */
export function findIn(command: string, dirs: string[], deps: Pick<PathDeps, "platform" | "env" | "exists">): string | null {
  const p = pathOf(deps.platform);
  const exts = deps.platform === "win32" ? (envGet(deps.env, "PATHEXT", "win32") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase()) : [""];
  for (const dir of dirs)
    for (const ext of exts) {
      const full = p.join(dir, command + ext);
      if (deps.exists(full)) return full;
    }
  return null;
}

/** مواقع التثبيت المعروفة لكل أداة (تُفحص بعد PATH) */
export function knownDirs(tool: ToolName, deps: Pick<PathDeps, "platform" | "env">, npmPrefix: string | null): string[] {
  const win = deps.platform === "win32";
  const p = pathOf(deps.platform);
  const env = (n: string) => envGet(deps.env, n, deps.platform);
  const home = env(win ? "USERPROFILE" : "HOME") ?? os.homedir();
  const unixCommon = ["/opt/homebrew/bin", "/usr/local/bin"];
  if (tool === "gh") {
    if (!win) return unixCommon;
    return [env("ProgramFiles") && p.join(env("ProgramFiles")!, "GitHub CLI"), env("LOCALAPPDATA") && p.join(env("LOCALAPPDATA")!, "Programs", "GitHub CLI")].filter((x): x is string => !!x);
  }
  // shims الـ npm: في ويندوز داخل البادئة نفسها، وغيرها في bin
  const npmDirs = npmPrefix ? [win ? npmPrefix : p.join(npmPrefix, "bin")] : [];
  if (win && env("APPDATA")) npmDirs.push(p.join(env("APPDATA")!, "npm"));
  // المثبّت الرسمي لـ Claude (install.sh / install.ps1) يحط الأمر في ~/.local/bin
  const local = home ? [p.join(home, ".local", "bin")] : [];
  return mergeDirs([npmDirs, local, win ? [] : unixCommon], deps.platform);
}

// ---------------------------------------------------------------- التنفيذ الحقيقي

const run = (file: string, args: string[]) =>
  new Promise<string | null>((resolve) => {
    try {
      execFile(file, args, { windowsHide: true, timeout: QUICK_TIMEOUT_MS, encoding: "utf8", shell: false }, (err, stdout) => resolve(err ? null : String(stdout)));
    } catch {
      resolve(null);
    }
  });

const regExe = () => path.join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "reg.exe");

export const realPathDeps: PathDeps = {
  platform: process.platform,
  env: process.env,
  exists: (p) => existsSync(p),
  readRegistryPath: async (key) => {
    const out = await run(regExe(), ["query", key, "/v", "Path"]);
    return out ? parseRegQuery(out) : null;
  },
  // صدفة الدخول نفسها (بوسائط ثابتة) هي الطريقة الوحيدة لمعرفة PATH اللي يضبطه ملف ~/.zprofile وأشباهه
  loginShellPath: async () => {
    const shellFile = process.env.SHELL && path.isAbsolute(process.env.SHELL) ? process.env.SHELL : "/bin/sh";
    const out = await run(shellFile, ["-lc", 'printf "%s" "$PATH"']);
    return out?.trim() || null;
  },
  npmPrefix: async () => {
    const npm = findIn("npm", splitPath(envGet(process.env, "PATH", process.platform), process.platform), realPathDeps);
    if (!npm) return null;
    // npm في ويندوز npm.cmd، وهذا ما يشتغل إلا عبر cmd.exe؛ الوسائط ثابتة من عندنا
    const out =
      process.platform === "win32" && /\.(cmd|bat)$/i.test(npm)
        ? await new Promise<string | null>((resolve) =>
            execFile(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `""${npm}" prefix -g"`], { windowsHide: true, windowsVerbatimArguments: true, timeout: QUICK_TIMEOUT_MS, encoding: "utf8" }, (err, stdout) => resolve(err ? null : String(stdout))),
          )
        : await run(npm, ["prefix", "-g"]);
    const prefix = out?.trim().split(/\r?\n/).pop()?.trim();
    return prefix && path.isAbsolute(prefix) ? prefix : null;
  },
  now: () => Date.now(),
};

// ---------------------------------------------------------------- الحالة (لكل تشغيل للخادم)

let deps: PathDeps = realPathDeps;
const resolved = new Map<ToolName, string>();
let freshDirs: string[] | null = null;
let loginCache: { at: number; dirs: string[] } | null = null;
let npmCache: { at: number; prefix: string | null } | null = null;

/** للاختبارات فقط */
export function setPathDepsForTests(d?: Partial<PathDeps>) {
  deps = d ? { ...realPathDeps, ...d } : realPathDeps;
  resolved.clear();
  freshDirs = null;
  loginCache = null;
  npmCache = null;
}

/** مجلدات PATH الحديثة: PATH العملية + السجل (ويندوز) أو صدفة الدخول (غيره) */
export async function freshPathDirs(): Promise<string[]> {
  const { platform, env } = deps;
  const proc = splitPath(envGet(env, "PATH", platform), platform);
  let extra: string[] = [];
  if (platform === "win32") {
    const [machine, user] = await Promise.all([deps.readRegistryPath(REG_MACHINE_ENV), deps.readRegistryPath(REG_USER_ENV)]);
    extra = [...splitPath(machine ? expandWinVars(machine, env) : "", platform), ...splitPath(user ? expandWinVars(user, env) : "", platform)];
  } else {
    if (!loginCache || deps.now() - loginCache.at > CACHE_MS) loginCache = { at: deps.now(), dirs: splitPath((await deps.loginShellPath()) ?? "", platform) };
    extra = loginCache.dirs;
  }
  return (freshDirs = mergeDirs([proc, extra], platform));
}

async function cachedNpmPrefix() {
  if (!npmCache || deps.now() - npmCache.at > CACHE_MS) npmCache = { at: deps.now(), prefix: await deps.npmPrefix() };
  return npmCache.prefix;
}

/**
 * يعيد حلّ مسارات الأدوات بـ PATH حديث ثم المواقع المعروفة. يُستدعى عند كل فحص؛ الأداة اللي ما انلقت تنشال
 * (لو انحذفت). يرجّع المسارات المحلولة.
 */
export async function refreshToolPaths(tools: ToolName[]): Promise<Partial<Record<ToolName, string>>> {
  const dirs = await freshPathDirs();
  const out: Partial<Record<ToolName, string>> = {};
  let prefix: string | null | undefined;
  for (const tool of tools) {
    let found = findIn(tool, dirs, deps);
    if (!found) {
      if (tool !== "gh" && prefix === undefined) prefix = await cachedNpmPrefix();
      found = findIn(tool, knownDirs(tool, deps, prefix ?? null), deps);
    }
    if (found) {
      resolved.set(tool, found);
      out[tool] = found;
    } else resolved.delete(tool);
  }
  return out;
}

/** المسار المطلق المحلول آخر مرة للأداة، أو null لو ما انحلّت بعد */
export const toolPath = (tool: ToolName): string | null => resolved.get(tool) ?? null;

/** PATH الحديث كنص (لبيئة أبناء gh: يحتاج git اللي ممكن انثبّت بعد التشغيل)، أو null قبل أول فحص */
export const freshPathValue = (): string | null => (freshDirs ? freshDirs.join(deps.platform === "win32" ? ";" : ":") : null);
