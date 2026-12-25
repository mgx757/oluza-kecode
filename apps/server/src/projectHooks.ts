import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { HookCallback, HookCallbackMatcher, HookEvent, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { resolveCommand } from "./engines/check.js";
import { getLogger, scope } from "./log.js";
import { killProcessTree } from "./procs.js";
import { setupShell, terminalEnv } from "./terminal.js";

/**
 * hooks المشروع: أوامر مكتوبة في .claude/settings.json حق المستودع، تشتغل لحالها مع شغل Claude.
 *
 * Claude ما يقرأ ملف المستودع أبداً (projectTrust.ts). نقرأ الـ hooks بأنفسنا، وكل أمر يحتاج موافقة المستخدم،
 * ونشغّل الموافَق عليه بس. والموافقة على الأمر ومحتوى السكربت اللي يشغّله: لو تغيّر واحد منهم ما يشتغل.
 * نتأكد من السكربت قبل كل تشغيل، لأن الوكيل يقدر يعدّله في نص المحادثة. الملفات اللي يستدعيها السكربت ما نتبعها.
 *
 * الـ hook يقدر يمنع أو يسأل أو يضيف كلاماً للوكيل، وما يقدر يوافق على شي بدال المستخدم ولا يغيّر مدخلات أداة.
 */

const log = scope("trust");

const EVENTS = ["PreToolUse", "PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "SessionStart", "Stop", "SubagentStop", "PreCompact"] as const;
type Event = (typeof EVENTS)[number];
/** أحداث كلامها العادي (بدون JSON) ينضاف للمحادثة، مثل Claude Code */
const TEXT_CONTEXT = new Set<string>(["UserPromptSubmit", "SessionStart"]);
const CAN_BLOCK = new Set<string>(["PostToolUse", "UserPromptSubmit", "Stop", "SubagentStop"]);
const HAS_CONTEXT = new Set<string>(["PreToolUse", "PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "SessionStart"]);

const MAX_SETTINGS_BYTES = 1024 * 1024;
const MAX_SCRIPT_BYTES = 2 * 1024 * 1024;
export const MAX_HOOKS = 50;
const MAX_TIMEOUT_SEC = 600;
const MAX_OUTPUT = 256 * 1024;
const MAX_CONTEXT = 10_000;

export interface HookDef {
  /** نفس الأمر في نفس المكان */
  id: string;
  /** id مع محتوى السكربت: عليه الموافقة */
  key: string;
  event: Event;
  matcher?: string;
  command: string;
  shell: "bash" | "powershell";
  timeoutSec: number;
  /** يكمّل في الخلفية وما ننتظر رده */
  background: boolean;
  /** ملفات المشروع اللي يشغّلها (داخلة في الموافقة) */
  files: string[];
}

const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

/** السكربتات اللي يذكرها الأمر داخل المشروع، ومعها سكربتات package.json لو يشغّلها */
function scriptsOf(command: string, dir: string): { files: string[]; content: string[] } {
  // متغيّر المجلد يصير «.» قبل التقسيم، فمسار مشروع فيه مسافة ما يتقطّع
  const text = command.replace(/\$\{CLAUDE_PROJECT_DIR\}|\$env:CLAUDE_PROJECT_DIR|\$CLAUDE_PROJECT_DIR|%CLAUDE_PROJECT_DIR%/gi, ".");
  const words = [...[...text.matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => m[1] ?? m[2]!), ...text.replace(/["']/g, "").split(/[\s;&|<>()=]+/)];
  const files: string[] = [];
  const content: string[] = [];
  for (const w of new Set(words.filter(Boolean))) {
    const abs = path.resolve(dir, w);
    const rel = path.relative(dir, abs).split(path.sep).join("/");
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || files.includes(rel)) continue;
    try {
      const st = statSync(abs);
      if (!st.isFile()) continue;
      files.push(rel);
      // نهاية السطر تختلف بين نسخ git على ويندوز
      content.push(st.size > MAX_SCRIPT_BYTES ? `size:${st.size}:${st.mtimeMs}` : readFileSync(abs, "latin1").replace(/\r\n/g, "\n"));
    } catch {
      // مو ملف
    }
  }
  if (words.some((w) => /^(npm|pnpm|yarn|bun)(\.cmd)?$/i.test(w))) {
    try {
      content.push(JSON.stringify((JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { scripts?: unknown }).scripts ?? null));
      files.push("package.json");
    } catch {
      // بدون package.json
    }
  }
  return { files, content };
}

export interface ProjectHooks {
  hooks: HookDef[];
  /** hooks بنوع أو حدث ما ندعمه */
  unsupported: number;
  error?: string;
}

/** hooks المشروع من .claude/settings.json (المشترك بس؛ settings.local.json ملف شخصي) */
export function readProjectHooks(dir: string): ProjectHooks {
  const file = path.join(dir, ".claude", "settings.json");
  if (!existsSync(file)) return { hooks: [], unsupported: 0 };
  let raw: unknown;
  try {
    if (statSync(file).size > MAX_SETTINGS_BYTES) throw new Error("size");
    raw = (JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as { hooks?: unknown } | null)?.hooks;
  } catch {
    return { hooks: [], unsupported: 0, error: "تعذّرت قراءة ‎.claude/settings.json، فما شغّلنا hooks المشروع." };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { hooks: [], unsupported: 0 };
  const found = new Map<string, HookDef>();
  let unsupported = 0;
  for (const [event, groups] of Object.entries(raw as Record<string, unknown>)) {
    for (const g of Array.isArray(groups) ? (groups as Record<string, unknown>[]) : []) {
      for (const h of Array.isArray(g?.hooks) ? (g.hooks as Record<string, unknown>[]) : []) {
        // if وargs يغيّران متى وكيف يشتغل الأمر: تشغيله بدونهما غير اللي كتبه المشروع
        const ok = (EVENTS as readonly string[]).includes(event) && h?.type === "command" && typeof h.command === "string" && h.command.trim() && h.if === undefined && h.args === undefined;
        if (!ok || found.size >= MAX_HOOKS) {
          unsupported++;
          continue;
        }
        const command = h.command as string;
        const matcher = typeof g.matcher === "string" && g.matcher ? g.matcher : undefined;
        const shell = h.shell === "powershell" ? "powershell" : "bash";
        const timeoutSec = typeof h.timeout === "number" && h.timeout > 0 ? Math.min(h.timeout, MAX_TIMEOUT_SEC) : MAX_TIMEOUT_SEC;
        const background = h.async === true || h.asyncRewake === true;
        const id = sha([event, matcher ?? "", command, shell]);
        const { files, content } = scriptsOf(command, dir);
        found.set(id, { id, key: sha([id, timeoutSec, background, files, content]), event: event as Event, ...(matcher ? { matcher } : {}), command, shell, timeoutSec, background, files });
      }
    }
  }
  return { hooks: [...found.values()], unsupported };
}

/** bash حق Git على ويندوز (مو bash حق WSL في System32: يشوف مسارات ثانية) */
export function findBash(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | null {
  if (platform !== "win32") return existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
  const git = resolveCommand("git", platform);
  const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs")].filter((r): r is string => !!r);
  const places = [env.CLAUDE_CODE_GIT_BASH_PATH, ...(git ? [path.resolve(path.dirname(git), "..", "bin", "bash.exe")] : []), ...roots.map((r) => path.join(r, "Git", "bin", "bash.exe"))];
  return places.find((p): p is string => !!p && existsSync(p)) ?? null;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

function runCommand(hook: HookDef, input: unknown, cwd: string, signal: AbortSignal): Promise<RunResult> {
  const bash = hook.shell === "bash" ? findBash() : null;
  if (hook.shell === "bash" && !bash) return Promise.resolve({ code: null, stdout: "", stderr: "Git Bash is not installed." });
  const cmd = bash ? { file: bash, args: ["-c", hook.command] } : setupShell(hook.command);
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn(cmd.file, cmd.args, {
      cwd,
      env: { ...terminalEnv(process.env, getLogger().secretValues()), CLAUDE_PROJECT_DIR: cwd.split(path.sep).join("/") },
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    const kill = () => child.pid && void killProcessTree(child.pid);
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, hook.timeoutSec * 1000);
    const finish = (r: Partial<RunResult>) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", kill);
      resolve({ code: null, stdout, stderr, timedOut, ...r });
    };
    if (signal.aborted) kill();
    signal.addEventListener("abort", kill);
    child.stdout.setEncoding("utf8").on("data", (d: string) => { if (stdout.length < MAX_OUTPUT) stdout += d; });
    child.stderr.setEncoding("utf8").on("data", (d: string) => { if (stderr.length < MAX_OUTPUT) stderr += d; });
    child.on("error", (err) => finish({ stderr: err.message }));
    child.on("close", (code) => finish({ code }));
    // أمر ما يقرأ المدخلات يقفلها قبلنا
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, MAX_CONTEXT) : undefined);

/** رد الأمر بصيغة SDK، بالحقول اللي نسمح بها بس: الموافقة وتغيير المدخلات ينشالان */
export function hookOutput(event: string, r: RunResult): HookJSONOutput {
  if (r.code === 2) {
    const reason = text(r.stderr) ?? "Blocked by a project hook.";
    if (event === "PreToolUse") return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
    return CAN_BLOCK.has(event) ? { decision: "block", reason } : {};
  }
  if (r.code !== 0) return {};
  let j: Record<string, unknown> | null = null;
  if (r.stdout.trim().startsWith("{")) {
    try {
      j = JSON.parse(r.stdout) as Record<string, unknown>;
    } catch {
      // نص عادي يبدأ بقوس
    }
  }
  const context = (additionalContext: string) => ({ hookSpecificOutput: { hookEventName: event, additionalContext } }) as HookJSONOutput;
  if (!j) {
    const plain = TEXT_CONTEXT.has(event) ? text(r.stdout) : undefined;
    return plain ? context(plain) : {};
  }
  const out: Record<string, unknown> = {};
  if (j.continue === false) Object.assign(out, { continue: false, ...(text(j.stopReason) ? { stopReason: text(j.stopReason) } : {}) });
  if (text(j.systemMessage)) out.systemMessage = text(j.systemMessage);
  const reason = text(j.reason);
  const own = (j.hookSpecificOutput && typeof j.hookSpecificOutput === "object" ? j.hookSpecificOutput : {}) as Record<string, unknown>;
  const specific: Record<string, unknown> = {};
  if (event === "PreToolUse") {
    const decision = own.permissionDecision ?? (j.decision === "block" ? "deny" : undefined);
    if (decision === "deny" || decision === "ask") {
      specific.permissionDecision = decision;
      const why = text(own.permissionDecisionReason) ?? reason;
      if (why) specific.permissionDecisionReason = why;
    }
  } else if (j.decision === "block" && CAN_BLOCK.has(event)) {
    out.decision = "block";
    out.reason = reason ?? "Blocked by a project hook.";
  }
  if (HAS_CONTEXT.has(event) && text(own.additionalContext)) specific.additionalContext = text(own.additionalContext);
  if (Object.keys(specific).length) out.hookSpecificOutput = { hookEventName: event, ...specific };
  return out as HookJSONOutput;
}

const short = (command: string) => (command.length > 80 ? `${command.slice(0, 80)}…` : command).replace(/\s+/g, " ");

/** الـ hooks الموافَق عليها كدوال SDK؛ onNotice = سطر للمستخدم، مرة لكل hook */
export function hookMatchers(hooks: readonly HookDef[], cwd: string, onNotice: (text: string) => void): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const told = new Set<string>();
  const tell = (id: string, notice: string) => {
    if (told.has(id)) return;
    told.add(id);
    onNotice(notice);
  };
  const out: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {};
  for (const hook of hooks) {
    const callback: HookCallback = async (input, _id, { signal }) => {
      // نقرأ السكربت من جديد: الموافقة على محتواه وقتها، مو على اسمه
      const now = sha([hook.id, hook.timeoutSec, hook.background, ...Object.values(scriptsOf(hook.command, cwd))]);
      if (now !== hook.key) {
        tell(hook.id, `تغيّر السكربت اللي يشغّله hook المشروع بعد موافقتك، فما شغّلناه: ${short(hook.command)}`);
        return {};
      }
      const run = runCommand(hook, input, cwd, signal).then((r) => {
        log.info("اشتغل hook من المشروع", { data: { event: hook.event, code: r.code ?? "none", timedOut: !!r.timedOut } });
        if (r.code !== 0 && r.code !== 2 && !signal.aborted) tell(hook.id, `فشل hook المشروع (${r.timedOut ? "تعدّى وقته" : r.code ?? "ما اشتغل"}): ${short(hook.command)}`);
        return r;
      });
      return hook.background ? {} : hookOutput(hook.event, await run);
    };
    (out[hook.event] ??= []).push({ ...(hook.matcher ? { matcher: hook.matcher } : {}), hooks: [callback], timeout: hook.timeoutSec + 10 });
  }
  return out;
}
