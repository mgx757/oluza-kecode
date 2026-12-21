import {
  AGENT_PLAN_STATUSES,
  engineCaps,
  MAX_AGENT_PLAN_STEP_CHARS,
  MAX_AGENT_PLAN_STEPS,
  PLAN_READ_ONLY,
  type AgentPlanStep,
  type CheckRun,
} from "@kecode/shared";
import { MAX_LOG_LINES, MAX_PROC_COMMAND, MAX_PROC_WAIT_SEC, MAX_AGENT_PROCS, type ProcExit } from "./agentProcs.js";
import { DELEGATE_TOOL_SCHEMA, delegateToolDescription } from "./delegation.js";
import type { KecodeToolSchema, KecodeToolSpec, KecodeTools } from "./engines/types.js";
import { redactSecrets } from "./log.js";
import { askApproval } from "./sessionAsk.js";
import type { Session } from "./session.js";

/**
 * أدوات Kecode للوكيل (خادم MCP اسمه kecode): كل أداة تتنفّذ هنا في الجلسة، وتنعرض لكل المحرّكات اللي تدعم الخادم
 * (Claude داخل العملية، وCodex ووكلاء ACP عبر kecode-mcp.mjs ونقطة /delegate).
 * - delegate: تفويض لمحرّك ثاني (لو التفويض مفعّل في الإعدادات).
 * - run_checks: فحوص المشروع؛ أوامر المستخدم تنشغّل مباشرة، والمقترحة (من ملفات المستودع) تمر على بطاقة.
 * - update_plan: خطة الوكيل الحية، تنعرض في المحادثة.
 * - proc_start وproc_logs وproc_stop وproc_list: عمليات في الخلفية (proc_start يمر على بطاقة أمر مثل أي أمر shell).
 * ما فيه أي أداة في وضع التخطيط (القراءة فقط). النصوص للنموذج بالإنجليزي.
 */

type Reply = { text: string; isError: boolean };
const ok = (text: string): Reply => ({ text, isError: false });
const fail = (text: string): Reply => ({ text, isError: true });

/** أقصى مخرجات أمر فاشل ترجع للوكيل من run_checks */
const CHECK_OUTPUT_CHARS = 3000;

const empty: KecodeToolSchema = { type: "object", properties: {}, additionalProperties: false };

const shellName = () => (process.platform === "win32" ? "PowerShell" : "sh");

function specs(s: Session): KecodeToolSpec[] {
  const out: KecodeToolSpec[] = [];
  const deps = s.delegationDeps;
  if (deps?.prefs().allow) {
    out.push({ name: "delegate", description: delegateToolDescription(s), inputSchema: DELEGATE_TOOL_SCHEMA });
  }
  if (!s.workspace.scratch) {
    out.push({
      name: "run_checks",
      description: [
        "Run this project's checks (the commands the user set up in Kecode, such as typecheck, lint and tests) in the session folder.",
        "Returns pass or fail for each command, with the end of the output of the ones that failed. The user also sees the result in the chat.",
        "Use it after you change code and before you say the work is done; fix failures and run it again.",
        "If the user has not set up checks yet, Kecode suggests commands from the project files and asks the user to approve them first.",
      ].join(" "),
      inputSchema: empty,
    });
  }
  out.push({
    name: "update_plan",
    description: [
      "Show the user your plan for the current task and keep it up to date: Kecode displays it as a checklist in the chat.",
      "Send the whole list every time. Keep exactly one step in_progress while you work, and mark finished steps completed.",
      `Use it for tasks with three or more steps. Up to ${MAX_AGENT_PLAN_STEPS} short steps.`,
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          description: "The full plan, in order.",
          items: {
            type: "object",
            description: "One step.",
            properties: {
              step: { type: "string", description: `What the step does, in a few words (up to ${MAX_AGENT_PLAN_STEP_CHARS} characters).` },
              status: { type: "string", enum: AGENT_PLAN_STATUSES, description: "pending, in_progress or completed." },
            },
            required: ["step", "status"],
            additionalProperties: false,
          },
        },
        explanation: { type: "string", description: "Optional: one sentence on why the plan changed." },
      },
      required: ["steps"],
      additionalProperties: false,
    },
  });
  out.push(
    {
      name: "proc_start",
      description: [
        "Start a long-running command in the background, such as a dev server, a watcher, or a slow build, so it does not block you.",
        `It runs in the session folder through ${shellName()} and needs the user's approval like any command.`,
        `Optionally wait until its output contains wait_for (case-insensitive), for up to timeout_sec seconds (max ${MAX_PROC_WAIT_SEC}).`,
        `Returns an id and the latest output. Read more with proc_logs, and stop it with proc_stop when you are done. Up to ${MAX_AGENT_PROCS} at once; they all stop when the session ends.`,
        "For short commands that finish on their own, use your normal shell tool instead.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          command: { type: "string", description: `The command line (up to ${MAX_PROC_COMMAND} characters).` },
          wait_for: { type: "string", description: 'Text to wait for in the output, for example "ready" or "Local:".' },
          timeout_sec: { type: "integer", description: `How long to wait, in seconds (default 30 with wait_for, otherwise 5; max ${MAX_PROC_WAIT_SEC}).` },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
    {
      name: "proc_logs",
      description: "Read the latest output of a background process started with proc_start, and whether it is still running.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "The id from proc_start, for example p1." },
          lines: { type: "integer", description: `How many of the last lines to return (default 60, max ${MAX_LOG_LINES}).` },
          filter: { type: "string", description: "Only lines that contain this text (case-insensitive), for example error." },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    {
      name: "proc_stop",
      description: "Stop a background process started with proc_start, together with every process it started.",
      inputSchema: { type: "object", properties: { id: { type: "string", description: "The id from proc_start." } }, required: ["id"], additionalProperties: false },
    },
    { name: "proc_list", description: "List the background processes of this session, with their status.", inputSchema: empty },
  );
  return out;
}

/**
 * الأدوات لتشغيل جديد لعملية محرّك الجلسة؛ null = بدونها: وضع التخطيط، أو المحرّك ما يدعم خادم kecode (caps.delegateTool)،
 * أو الجلسة انقفلت
 */
export function kecodeToolsFor(s: Session): KecodeTools | null {
  if (s.closed || s.planning || !engineCaps(s.engine).delegateTool) return null;
  return {
    tools: specs(s),
    call: (name, args, signal) => callKecodeTool(s, name, args, signal),
    stdio: () => s.delegationDeps?.stdio?.(s) ?? null,
  };
}

/** وصف الأدوات لخادم MCP المحلي (نقطة /delegate) */
export function kecodeToolList(s: Session): KecodeToolSpec[] {
  return kecodeToolsFor(s)?.tools ?? [];
}

const obj = (args: unknown): Record<string, unknown> => (args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : undefined);

/** ينفّذ أداة؛ ما يرمي (أي فشل يرجع نصاً للوكيل) */
export async function callKecodeTool(s: Session, name: string, args: unknown, signal: AbortSignal): Promise<Reply> {
  if (s.closed) return fail("The session is closed.");
  if (s.planning) return fail(PLAN_READ_ONLY);
  if (!specs(s).some((t) => t.name === name)) return fail(`Unknown or unavailable Kecode tool: ${name}`);
  s.log.info("استدعاء أداة Kecode من الوكيل", { data: { tool: name } });
  try {
    switch (name) {
      case "delegate":
        return await s.delegateTool(args, signal);
      case "run_checks":
        return await runChecksTool(s, signal);
      case "update_plan":
        return updatePlan(s, obj(args));
      case "proc_start":
        return await procStart(s, obj(args), signal);
      case "proc_logs":
        return procLogs(s, obj(args));
      case "proc_stop":
        return await procStop(s, obj(args));
      case "proc_list":
        return procList(s);
    }
  } catch (err) {
    s.log.warn("فشلت أداة Kecode", { data: { tool: name }, err });
    return fail((err as Error).message);
  }
  return fail(`Unknown Kecode tool: ${name}`);
}

/** بطاقة أمر shell عادية (نفس بطاقة Bash): تمشي مع وضع الموافقات (تسأل في اليدوي والجزئي، وما تسأل في الوصول الكامل) */
function askCommand(s: Session, command: string, description: string, signal: AbortSignal) {
  return askApproval(s, { kind: "tool", tool: "Bash", input: { command, description }, signal }, {
    engine: s.engine,
    planning: () => s.planning,
    active: () => !s.closed,
    engineSessionId: () => s.engineSessionId,
  });
}

// ------------------------------------------------------------------ run_checks

function formatChecks(r: { ok: boolean; results: CheckRun[]; durationMs: number }): string {
  const lines = [`Checks ${r.ok ? "passed" : "failed"} (${Math.round(r.durationMs / 1000)}s).`];
  for (const c of r.results) {
    const status = c.ok ? "pass" : `FAIL${c.code !== undefined ? ` (exit ${c.code})` : ""}${c.message ? `: ${c.message}` : ""}`;
    lines.push(`- ${c.command}: ${status}`);
  }
  for (const c of r.results.filter((x) => !x.ok && x.output.trim())) {
    const out = c.output.trim();
    lines.push("", `Output of \`${c.command}\` (end):`, out.length > CHECK_OUTPUT_CHARS ? `…${out.slice(out.length - CHECK_OUTPUT_CHARS)}` : out);
  }
  return lines.join("\n");
}

async function runChecksTool(s: Session, signal: AbortSignal): Promise<Reply> {
  const config = s.checksConfig();
  let commands = config.configured ? config.commands : [];
  if (!commands.length) {
    if (!config.suggested.length) return fail("This project has no checks set up, and Kecode found none to suggest. The user can add them in Kecode's check settings.");
    // المقترحة جاية من ملفات المستودع والمستخدم ما شافها: بطاقة أمر
    const decision = await askCommand(s, config.suggested.join("\n"), "Project checks suggested by Kecode (not set up yet)", signal);
    if (!decision.approved) return fail(`The user did not approve running the suggested checks${decision.reason ? `: ${decision.reason}` : "."}`);
    commands = config.suggested;
  }
  const r = await s.runChecks({ agent: { commands } });
  if (!r) return fail("The session closed while the checks were running.");
  return { text: formatChecks(r), isError: false };
}

// ------------------------------------------------------------------ update_plan

function updatePlan(s: Session, a: Record<string, unknown>): Reply {
  if (!Array.isArray(a.steps) || !a.steps.length) return fail("steps must be a non-empty list.");
  if (a.steps.length > MAX_AGENT_PLAN_STEPS) return fail(`Up to ${MAX_AGENT_PLAN_STEPS} steps.`);
  const steps: AgentPlanStep[] = [];
  for (const raw of a.steps) {
    const x = obj(raw);
    const step = str(x.step)?.trim().replace(/\s+/g, " ");
    const status = x.status;
    if (!step) return fail("Every step needs a non-empty step text.");
    if (!AGENT_PLAN_STATUSES.includes(status as AgentPlanStep["status"])) return fail('status must be "pending", "in_progress" or "completed".');
    steps.push({ step: redactSecrets(step.slice(0, MAX_AGENT_PLAN_STEP_CHARS)), status: status as AgentPlanStep["status"] });
  }
  if (steps.filter((x) => x.status === "in_progress").length > 1) return fail("Keep at most one step in_progress.");
  const explanation = str(a.explanation)?.trim().slice(0, 300);
  s.publish({ type: "agent-plan", sessionId: s.id, steps, ...(explanation ? { explanation: redactSecrets(explanation) } : {}) });
  const done = steps.filter((x) => x.status === "completed").length;
  return ok(`Plan updated (${done}/${steps.length} done).`);
}

// ------------------------------------------------------------------ proc_*

const exitText = (e: ProcExit | null) => (!e ? "running" : e.stopped ? "stopped" : `exited with code ${e.code ?? "unknown"}`);

async function procStart(s: Session, a: Record<string, unknown>, signal: AbortSignal): Promise<Reply> {
  const command = str(a.command)?.trim() ?? "";
  if (!command) return fail("command is required.");
  if (command.length > MAX_PROC_COMMAND) return fail(`command is longer than ${MAX_PROC_COMMAND} characters.`);
  if (s.agentProcs.running() >= MAX_AGENT_PROCS) return fail(`Up to ${MAX_AGENT_PROCS} background processes can run at once. Stop one with proc_stop first.`);
  const waitFor = str(a.wait_for)?.trim() || undefined;
  const decision = await askCommand(s, command, `Background process (Kecode)${waitFor ? `, waits for "${waitFor}"` : ""}`, signal);
  if (!decision.approved) return fail(`The user did not approve this command${decision.reason ? `: ${decision.reason}` : "."}`);
  const timeoutSec = int(a.timeout_sec);
  const r = await s.agentProcs.start(command, { ...(waitFor ? { waitFor } : {}), ...(timeoutSec !== undefined ? { timeoutSec } : {}), signal });
  const head = [
    `Started ${r.id}: ${r.status === "running" ? "running in the background" : exitText(r.exit)}.`,
    waitFor ? (r.matched ? `Found "${waitFor}" after ${(r.waitedMs / 1000).toFixed(1)}s.` : `Did not see "${waitFor}" within ${Math.round(r.waitedMs / 1000)}s.`) : "",
  ].filter(Boolean).join(" ");
  return { text: `${head}\nLatest output:\n${r.tail || "(no output yet)"}`, isError: r.status === "exited" && !!r.exit && r.exit.code !== 0 };
}

function procLogs(s: Session, a: Record<string, unknown>): Reply {
  const id = str(a.id) ?? "";
  const r = s.agentProcs.logs(id, int(a.lines) ?? 60, str(a.filter)?.trim() || undefined);
  if (!r) return fail(`No background process with id "${id}". Use proc_list.`);
  const header = `${id} (${exitText(r.exit)}): ${r.command}\nShowing ${r.shown} of ${r.total} line(s)${a.filter ? ` matching "${String(a.filter)}"` : ""}:`;
  return ok(`${header}\n${r.text || "(no output)"}`);
}

async function procStop(s: Session, a: Record<string, unknown>): Promise<Reply> {
  const id = str(a.id) ?? "";
  const r = await s.agentProcs.stop(id);
  if (!r) return fail(`No background process with id "${id}". Use proc_list.`);
  return ok(`${id} ${r.wasRunning ? "stopped" : `had already ${exitText(r.exit)}`}.${r.tail ? `\nLast output:\n${r.tail}` : ""}`);
}

function procList(s: Session): Reply {
  const list = s.agentProcs.list();
  if (!list.length) return ok("No background processes in this session.");
  return ok(list.map((p) => `- ${p.id} (${exitText(p.exit)}, started ${Math.round((Date.now() - p.startedAt) / 1000)}s ago): ${p.command}`).join("\n"));
}
