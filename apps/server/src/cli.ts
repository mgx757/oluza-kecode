import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ENGINES, localizeServerText, type ApprovalMode, type Engine, type ServerEvent } from "@seework/shared";
import { runHeadless, type HeadlessOptions, type HeadlessResult } from "./headless.js";
import { existingDataDir } from "./datadir.js";
import { killTrackedProcesses } from "./procs.js";
import { parseLimits } from "./workLimits.js";

/** `seework run`: المخرجات إنجليزية لأن أغلب الطرفيات ما ترتّب العربي */

const HELP = `Run one SeeWork task from the command line, without opening the app.

Usage: seework run "<task>" [options]

  --engine <id>         ${ENGINES.map((e) => e.id).join(", ")} (default: claude-code)
  --model <name>        Model to use (default: the engine's default)
  --cwd <folder>        Project folder (default: the current folder)
  --mode <mode>         partial or full (default: partial)
                          partial  edits inside the project are allowed, other commands are refused
                          full     everything is allowed, also outside the project folder
  --direct              Work in the folder itself. Without it, a git project gets a separate copy
  --max-cost <usd>      Stop at this cost, for engines that report it
  --max-minutes <n>     Stop after this many minutes of work
  --prompt-file <file>  Read the task from a file; use - to read it from standard input
  --json                Print one JSON result at the end, and nothing else on standard output
  --help                Show this help

Nobody is there to answer, so anything that needs approval is refused and listed at the end.
The chat appears in the app when the task is finished.

Exit codes: 0 done, 1 failed, 2 wrong usage, 3 finished but something needed approval,
4 stopped at the cost or time limit, 130 cancelled.`;

export const EXIT: Record<HeadlessResult["status"], number> = { done: 0, failed: 1, refused: 3, limit: 4, cancelled: 130 };

export type CliArgs = { help: true } | (Omit<HeadlessOptions, "signal" | "onEvent"> & { json: boolean });

/** يرمي برسالة إنجليزية لو الاستخدام غلط */
export function parseCli(argv: string[], readFile: (file: string) => string = (f) => readFileSync(f === "-" ? 0 : f, "utf8")): CliArgs {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      engine: { type: "string" }, model: { type: "string" }, cwd: { type: "string" }, mode: { type: "string" }, direct: { type: "boolean" },
      "max-cost": { type: "string" }, "max-minutes": { type: "string" }, "prompt-file": { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
    },
  });
  if (v.help || !argv.length || positionals[0] === "help") return { help: true };
  if (positionals[0] !== "run") throw new Error(`Unknown command: ${positionals[0] ?? "(none)"}`);
  if (positionals.length > 2) throw new Error("Put the task between quotes.");
  if (positionals[1] !== undefined && v["prompt-file"] !== undefined) throw new Error("Give the task or --prompt-file, not both.");
  const prompt = (v["prompt-file"] !== undefined ? readFile(v["prompt-file"]) : (positionals[1] ?? "")).trim();
  if (!prompt) throw new Error("The task is missing.");
  const engine = v.engine ?? "claude-code";
  // الوكلاء المضافين (acp-…) ينفحصون وقت البدء
  if (!ENGINES.some((e) => e.id === engine) && !engine.startsWith("acp-")) throw new Error(`Unknown engine: ${engine}`);
  const mode = v.mode ?? "partial";
  // يوقف بدل ما يتحوّل جزئي: سكربت كان يعتمد إنه يقرأ بس ما لازم يبدأ يعدّل
  if (mode === "ask") throw new Error("--mode ask was removed. Use partial (edits inside the project) or full.");
  if (mode !== "partial" && mode !== "full") throw new Error(`Unknown mode: ${mode}`);
  const limits: Record<string, number> = {};
  for (const [flag, key] of [["max-cost", "costUsd"], ["max-minutes", "minutes"]] as const) {
    const raw = v[flag];
    if (raw === undefined) continue;
    if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error(`--${flag} needs a number.`);
    limits[key] = Number(raw);
  }
  return { prompt, cwd: path.resolve(v.cwd ?? "."), engine: engine as Engine, mode: mode as ApprovalMode, limits: parseLimits(limits), direct: !!v.direct, json: !!v.json, ...(v.model ? { model: v.model } : {}) };
}

const en = (text: string) => localizeServerText(text, "en");

export function summary(r: HeadlessResult): string {
  const list = (title: string, items: string[]) => (items.length ? `${title} (${items.length}):\n${items.slice(0, 30).map((x) => `  ${x}`).join("\n")}${items.length > 30 ? `\n  and ${items.length - 30} more` : ""}` : "");
  const status = { done: "Done.", failed: "Failed.", refused: "Finished, but some steps needed approval and were refused.", limit: "Stopped at the limit.", cancelled: "Cancelled." }[r.status];
  return [
    status + (r.error ? ` ${en(r.error)}` : ""),
    r.checks ? `Project checks: ${r.checks}` : "",
    list("Refused", r.refused),
    list("Changed files", r.files),
    r.branch ? `Branch: ${r.branch}` : "",
    r.folder ? `Folder: ${r.folder}` : "",
    r.usage?.costUsd !== undefined ? `Cost: $${r.usage.costUsd.toFixed(2)}` : "",
  ].filter(Boolean).join("\n");
}

/** تقدّم الشغل على stderr، والرد على stdout */
function progress(e: ServerEvent) {
  if (e.type === "assistant-text" && !e.sub) process.stdout.write(`${e.text}\n`);
  else if (e.type === "tool-use" && !e.sub) process.stderr.write(`> ${e.tool} ${e.summary.replace(/\s+/g, " ").slice(0, 160)}\n`);
  else if (e.type === "error") process.stderr.write(`! ${en(e.message)}\n`);
}

export async function main(argv: string[]): Promise<number> {
  let args: CliArgs;
  try {
    args = parseCli(argv);
  } catch (err) {
    process.stderr.write(`${en((err as Error).message)}\nRun "seework --help" for the options.\n`);
    return 2;
  }
  if ("help" in args) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  // السجل في ملفه بس
  process.env.SEEWORK_LOG_CONSOLE = "0";
  // نفس مجلد التطبيق، ولو بياناته من قبل تغيير الاسم
  if (process.env.SEEWORK_DATA_DIR) process.env.SEEWORK_DATA_DIR = existingDataDir(process.env.SEEWORK_DATA_DIR);
  const { json, ...options } = args;
  const cancel = new AbortController();
  let asked = 0;
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const)
    process.on(sig, () => {
      cancel.abort();
      // ثاني مرة: طلع بدون انتظار
      if (++asked > 1) void killTrackedProcesses().finally(() => process.exit(130));
    });
  const r = await runHeadless({ ...options, signal: cancel.signal, ...(json ? {} : { onEvent: progress }) });
  await killTrackedProcesses().catch(() => {});
  if (json) process.stdout.write(`${JSON.stringify({ ...r, ...(r.error ? { error: en(r.error) } : {}) })}\n`);
  else process.stderr.write(`\n${summary(r)}\n`);
  return EXIT[r.status];
}
