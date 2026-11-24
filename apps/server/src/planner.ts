import path from "node:path";
import { PLAN_MAX_TASKS, TASK_ENGINES, parsePlanOutput, type PlanCheck, type TaskEngine } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import type { EngineAdapter, EngineHost } from "./engines/types.js";
import type { ScopedLogger } from "./log.js";

/**
 * «إنشاء خطة»: المخطّط يشتغل مباشرة على محوّل المحرّك (بدون جلسة ظاهرة ولا نسخة) في مجلد المشروع نفسه، قراءة فقط:
 *   - readOnly للمحوّل: Claude بـ permissionMode "plan"، وCodex بصندوق read-only
 *   - وكل طلب موافقة يُرفض هنا (أمر shell، تعديل، أو ExitPlanMode) فما يتنفذ شي يكتب
 * ومعه عقل المشروع (القواعد العامة ووثائق المشروع). الرد لازم JSON بالمخطط المطلوب، ويُتحقق منه بعد ما يخلص الدور.
 */

/** أقصى مدة للمخطّط قبل ما يُوقف */
export const PLANNER_TIMEOUT_MS = 10 * 60_000;

export const plannerUploadsDir = () => path.join(userDataDir(), "planner");

export function plannerPrompt(goal: string, defaultEngine: TaskEngine): string {
  return [
    "You are a planning assistant. Break the goal below into a small set of concrete, independently reviewable coding tasks for this repository.",
    "You are in READ-ONLY mode: you may read and search files to understand the codebase, but do not edit files, do not run commands that change anything, and do not call ExitPlanMode.",
    `## Goal\n\n${goal.trim()}`,
    [
      "## Output",
      "",
      "Reply with ONE JSON object and nothing else (a single ```json fenced block is fine). Schema:",
      "",
      "```",
      '{ "tasks": [ { "title": string, "description": string, "acceptanceCriteria": string[], "engine": "claude-code" | "codex", "dependsOn": number[] } ] }',
      "```",
      "",
      `- At most ${PLAN_MAX_TASKS} tasks; prefer fewer, well-scoped tasks. Each task runs in its own isolated git worktree, so it must be self-contained.`,
      "- title: short and imperative. description: what to change and where (files, context, constraints).",
      "- acceptanceCriteria: concrete, verifiable checks (tests pass, behavior X works, …).",
      `- engine: one of ${TASK_ENGINES.map((e) => `"${e}"`).join(", ")}; use "${defaultEngine}" unless another engine is clearly better for that task.`,
      "- dependsOn: 1-based positions of other tasks in this same array that must be finished first. No cycles, no self-dependency.",
      "- Write titles, descriptions and criteria in the same language as the goal.",
    ].join("\n"),
  ].join("\n\n");
}

export type PlannerResult = { text: string; plan: PlanCheck };

export interface PlannerRun {
  done: Promise<PlannerResult>;
  /** يوقف المخطّط؛ done ترفض بـ PlannerCancelled */
  cancel(): void;
}

export class PlannerCancelled extends Error {
  constructor() {
    super("أُلغي إنشاء الخطة.");
  }
}

const DENY_EXIT = "Do not exit plan mode. Reply with the JSON plan as your final message instead.";
const DENY_ALL = "The planner is read-only: no edits and no commands. Read and search only, then reply with the JSON plan.";

/**
 * يشغّل المخطّط على adapter جديد (يملكه المخطّط ويقفله بعد ما يخلص). يرجّع النص الكامل والخطة بعد التحقق.
 * فشل المحرّك أو انتهاء المهلة = done ترفض برسالة عربية.
 */
export function runPlanner(adapter: EngineAdapter, opts: { dir: string; goal: string; defaultEngine: TaskEngine; brain?: string | null; log: ScopedLogger; timeoutMs?: number }): PlannerRun {
  const texts: string[] = [];
  /** خطة جاءت في ExitPlanMode (Claude في وضع plan ممكن يحاول يقدّمها كذا) */
  let exitPlan: string | null = null;
  let denied = 0;
  let settled = false;
  let resolve!: (r: PlannerResult) => void;
  let reject!: (e: Error) => void;
  const done = new Promise<PlannerResult>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const finish = (fn: () => void) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    fn();
    void Promise.resolve(adapter.close()).catch(() => {});
  };
  const host: EngineHost = {
    onText: (t) => void texts.push(t),
    onToolUse: () => {},
    requestApproval: async (req) => {
      denied++;
      if (req.kind === "tool" && req.tool === "ExitPlanMode" && typeof req.input.plan === "string") {
        exitPlan = req.input.plan;
        return { approved: false, reason: DENY_EXIT };
      }
      opts.log.info("رفض المخطّط طلب أداة (قراءة فقط)", { data: { kind: req.kind, tool: req.kind === "tool" ? req.tool : "edit" } });
      return { approved: false, reason: DENY_ALL };
    },
    onToolDone: () => {},
    onTurnDone: (r) => {
      if (r.isError) return finish(() => reject(new Error(r.errorMessage ?? "فشل المخطّط.")));
      const text = [...texts, ...(exitPlan ? [exitPlan] : [])].join("\n\n").trim();
      const plan = parsePlanOutput(text, opts.defaultEngine);
      opts.log.info("انتهى المخطّط", { data: { ok: plan.ok, tasks: plan.ok ? plan.tasks.length : 0, denied, chars: text.length } });
      finish(() => resolve({ text, plan }));
    },
    onError: (m) => finish(() => reject(new Error(m))),
    onEnded: () => finish(() => reject(new Error("انتهى المخطّط بدون رد."))),
    onEngineSessionId: () => {},
    onResumeFailed: () => {},
  };
  const timer = setTimeout(() => {
    void adapter.interrupt().catch(() => {});
    finish(() => reject(new Error(`المخطّط تعدّى المهلة (${Math.round((opts.timeoutMs ?? PLANNER_TIMEOUT_MS) / 60_000)} دقائق) فأوقفته.`)));
  }, opts.timeoutMs ?? PLANNER_TIMEOUT_MS);
  void (async () => {
    adapter.start({ cwd: opts.dir, uploadsDir: plannerUploadsDir(), log: opts.log, readOnly: true, ...(opts.brain ? { brain: opts.brain } : {}) }, host);
    // نفس فحوص الجلسة قبل أول رسالة (مثل Claude بطريقة المفتاح بدون مفتاح)
    const problem = adapter.blocked?.() ?? (await adapter.preflight?.()) ?? null;
    if (problem) throw new Error(problem);
    if (!settled) adapter.send(plannerPrompt(opts.goal, opts.defaultEngine), []);
  })().catch((err: Error) => finish(() => reject(err)));
  return {
    done,
    cancel: () => {
      void adapter.interrupt().catch(() => {});
      finish(() => reject(new PlannerCancelled()));
    },
  };
}
