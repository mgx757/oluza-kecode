import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { InstallInfo, PackageManager } from "@seework/shared";
import { killTree, resolveCommand } from "./engines/check.js";
import { trackProcess } from "./procs.js";

/**
 * «تثبيت الحزم» في نسخة الجلسة. ما ينشغّل تلقائياً أبداً: الواجهة تعرض زراً بالأمر، وينشغّل لما المستخدم يضغط.
 * الأمر من جدول ثابت عندنا (ما يدخل فيه نص من المستخدم ولا من المشروع)، ويُشغَّل بنفس قواعد العمليات الآمنة:
 * بدون shell، وstdin مغلق، وإيقاف العملية وأبنائها بمعرّف العملية، وبيئة بدون متغيرات npm_* الموروثة من تشغيل الخادم.
 * تنبيه للمستخدم (يظهر في الواجهة): التثبيت يشغّل سكربتات الحزم (postinstall)، مثل ما لو شغّلته بنفسك.
 */

interface LockSpec {
  file: string;
  manager: PackageManager;
  args: string[];
}

/** الترتيب = الأولوية لو وُجد أكثر من ملف lock في نفس المجلد */
export const LOCKS: LockSpec[] = [
  { file: "pnpm-lock.yaml", manager: "pnpm", args: ["install", "--frozen-lockfile"] },
  { file: "package-lock.json", manager: "npm", args: ["ci"] },
  { file: "yarn.lock", manager: "yarn", args: ["install", "--frozen-lockfile"] },
  { file: "bun.lockb", manager: "bun", args: ["install", "--frozen-lockfile"] },
  { file: "bun.lock", manager: "bun", args: ["install", "--frozen-lockfile"] },
];

export interface InstallPlan extends InstallInfo {
  /** وسائط الأمر (ثابتة) */
  args: string[];
  /** مجلد التشغيل المطلق (داخل النسخة) */
  absDir: string;
  /** اسم ملف lock اللي حدد الأمر */
  lock: string;
}

/** يدوّر على ملف lock في مجلد الجلسة ثم جذر النسخة؛ null لو ما في */
export function detectInstall(worktreeRoot: string, cwd: string): InstallPlan | null {
  const dirs = [...new Set([path.resolve(cwd), path.resolve(worktreeRoot)])];
  for (const dir of dirs) {
    const rel = path.relative(path.resolve(worktreeRoot), dir);
    // ما نشغّل شي برا النسخة
    if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    for (const lock of LOCKS) {
      if (!existsSync(path.join(dir, lock.file))) continue;
      let args = lock.args;
      // pnpm يدوّر على pnpm-workspace.yaml في المجلدات الأعلى (حتى برا النسخة، مثل مجلد المستخدم) ويثبّت مشروعاً غريباً.
      // لو جذر النسخة ما فيه ملف workspace نعزله؛ الـ monorepo ملفه في الجذر فيثبّت عادي
      if (lock.manager === "pnpm" && !existsSync(path.join(path.resolve(worktreeRoot), "pnpm-workspace.yaml"))) args = [...args, "--ignore-workspace"];
      // yarn الحديث (berry) يسمّي الخيار --immutable
      if (lock.manager === "yarn" && existsSync(path.join(dir, ".yarnrc.yml"))) args = ["install", "--immutable"];
      return { manager: lock.manager, command: [lock.manager, ...args].join(" "), dir: rel || ".", args, absDir: dir, lock: lock.file };
    }
  }
  return null;
}

/** أمر إعادة بناء المكتبات الأصلية لنفس مدير الحزم (ثابت، مثل أوامر التثبيت) */
export function detectRebuild(worktreeRoot: string, plan: InstallPlan): { command: string; args: string[] } {
  const workspace = existsSync(path.join(path.resolve(worktreeRoot), "pnpm-workspace.yaml"));
  const berry = existsSync(path.join(plan.absDir, ".yarnrc.yml"));
  const args =
    plan.manager === "pnpm" ? (workspace ? ["-r", "rebuild"] : ["rebuild", "--ignore-workspace"])
    // yarn القديم وbun ما عندهم rebuild؛ --force يعيد البناء
    : (plan.manager === "yarn" && !berry) || plan.manager === "bun" ? ["install", "--force"]
    : ["rebuild"];
  return { command: [plan.manager, ...args].join(" "), args };
}

// ---------------------------------------------------------------- التشغيل

/** أقصى مخرجات نحتفظ بها في الذاكرة (آخر جزء) */
const KEEP_BYTES = 64 * 1024;
/** أقصى مخرجات تنحفظ في السجل وتنعرض */
export const MAX_INSTALL_OUTPUT = 8000;
export const INSTALL_TIMEOUT_MS = 10 * 60_000;

export interface ProcResult {
  /** done = انتهت بنفسها (code)، timeout = تجاوزت المهلة فقتلناها، stopped = المستخدم أوقفها، not-found = الأداة مو مثبّتة، failed = ما قدرنا نشغّلها */
  kind: "done" | "timeout" | "stopped" | "not-found" | "failed";
  code?: number;
  output: string;
  message?: string;
}

export interface RunningProc {
  done: Promise<ProcResult>;
  /** يوقف العملية وأبناءها بمعرّفها */
  stop(): void;
}

/** شيل رموز الألوان والتحكم، ووحّد نهايات الأسطر (التقدّم بـ \r يصير أسطر) */
export function cleanOutput(s: string): string {
  return (
    s
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
      .replace(/\n{3,}/g, "\n\n")
  );
}

/** آخر max حرف من المخرجات، مع علامة إنها مقطوعة */
export function tailOutput(s: string, max = MAX_INSTALL_OUTPUT): string {
  const c = cleanOutput(s).trim();
  if (c.length <= max) return c;
  const cut = c.slice(c.length - max);
  return `… (مقطوع، هذه آخر ${max} حرف)\n${cut.slice(cut.indexOf("\n") + 1)}`;
}

const SAFE_ARG = /^[\w.:=-]+$/;

/** بيئة التشغيل: بدون متغيرات npm_* وPNPM_* الموروثة (الخادم نفسه ممكن يكون شغّال من pnpm)، بدون ألوان ولا أسئلة */
function installEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(npm_|pnpm_|INIT_CWD$)/i.test(k)) continue;
    env[k] = v;
  }
  return { ...env, CI: "true", NO_COLOR: "1", FORCE_COLOR: "0" };
}

/**
 * يشغّل أمراً بوسائط ثابتة في مجلد معيّن: بدون shell (إلا cmd.exe لملفات .cmd في ويندوز بوسائط تحققنا منها)،
 * stdin مغلق، ومهلة. المخرجات (stdout+stderr) تتجمع وتُقص لآخر جزء.
 */
export function runProcess(command: string, args: readonly string[], cwd: string, timeoutMs = INSTALL_TIMEOUT_MS, argPattern: RegExp = SAFE_ARG, maxOutput = MAX_INSTALL_OUTPUT): RunningProc {
  let kill = () => {};
  const done = new Promise<ProcResult>((resolve) => {
    if (!argPattern.test(command) || !args.every((a) => argPattern.test(a))) return resolve({ kind: "failed", output: "", message: "وسائط غير آمنة" });
    const resolved = resolveCommand(command);
    if (!resolved) return resolve({ kind: "not-found", output: "", message: `${command} غير مثبّت على هذا الجهاز أو ليس في PATH.` });
    // shims الـ npm/pnpm في ويندوز ملفات .cmd: تمر عبر cmd.exe؛ التغليف بعلامتين يحمي مسار فيه مسافات
    const isBatch = process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved);
    const child = isBatch
      ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `""${resolved}" ${args.join(" ")}"`], {
          cwd,
          env: installEnv(),
          windowsVerbatimArguments: true,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : spawn(resolved, [...args], {
          cwd,
          env: installEnv(),
          shell: false,
          windowsHide: true,
          detached: process.platform !== "win32",
          stdio: ["ignore", "pipe", "pipe"],
        });

    // يتسجّل في سجل العمليات: لو الخادم مات والتثبيت شغّال، التشغيل التالي ينظّفه
    trackProcess(child, resolved);
    let out = "";
    const keep = Math.max(KEEP_BYTES, maxOutput);
    let settled = false;
    let reason: "timeout" | "stopped" | null = null;
    const append = (d: Buffer) => {
      out += d.toString("utf8");
      if (out.length > keep * 2) out = out.slice(out.length - keep);
    };
    const finish = (r: ProcResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const stopNow = (why: "timeout" | "stopped") => {
      reason ??= why;
      killTree(child);
    };
    const timer = setTimeout(() => stopNow("timeout"), timeoutMs);
    kill = () => stopNow("stopped");

    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (err) => finish((err as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "not-found", output: "", message: `${command} غير موجود.` } : { kind: "failed", output: tailOutput(out), message: err.message }));
    child.on("close", (code) => finish({ kind: reason ?? "done", code: code ?? -1, output: tailOutput(out, maxOutput) }));
  });
  return { done, stop: () => kill() };
}
