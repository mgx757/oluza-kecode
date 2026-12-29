import type { ProjectTask } from "@seework/shared";
import type { SeeWorkToolResult, SeeWorkToolSpec } from "./engines/types.js";
import { clip, redactSecrets } from "./log.js";
import type { Session } from "./session.js";
import { endsWithQuestion, messageCount, sessionOutcome } from "./sessionOutcome.js";
import { boardOf } from "./taskBoards.js";
import { criteriaId, criteriaText, readTasks, setReport, taskSessions } from "./tasks.js";

/**
 * «متى تعتبر خلصت؟»: شروط يكتبها المستخدم على المهمة. الوكيل يستلمها مع المهمة ويرجّع نتيجة كل شرط بأداة task_check،
 * والمهمة ما تكتمل لحالها إلا لو تحققت كلها. نسي؟ نذكّره مرة وحدة لكل محادثة، وبعدها القرار للمستخدم.
 */
export const TASK_CHECK = "task_check";
const MAX_HOW = 300;

/** المهمة المفتوحة اللي هذي المحادثة تشتغل عليها */
export const taskOfChat = (s: Pick<Session, "id" | "memory">): ProjectTask | undefined => readTasks(boardOf(s).scope).find((t) => !t.doneAt && taskSessions(t).includes(s.id));

export const taskCheckSpec = (): SeeWorkToolSpec => ({
  name: TASK_CHECK,
  description: [
    "Report whether each of this task's \"done when\" conditions is met. The user wrote them, and SeeWork closes the task by itself only when all are met.",
    "Call it at the end of the work, after you checked every condition for real: run the command, open the page, read the output. Don't report a condition as met because it should be.",
    "If one is not met, keep working on it and call this again. If you can't meet it, report it as not met and tell the user why. Call it again if later work in this chat could change a result.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      conditions_id: { type: "string", description: "The conditions_id written under the task's conditions." },
      results: {
        type: "array",
        description: "One entry per condition, for all of them.",
        items: {
          type: "object",
          description: "The result of one condition.",
          properties: {
            number: { type: "integer", description: "The condition's number in the task." },
            met: { type: "boolean", description: "true only if you checked it and it holds." },
            how: { type: "string", description: `How you checked it and what you saw, or why it is not met. One short sentence in the user's language, up to ${MAX_HOW} characters.` },
          },
          required: ["number", "met", "how"],
          additionalProperties: false,
        },
      },
    },
    required: ["conditions_id", "results"],
    additionalProperties: false,
  },
});

export function taskCheckTool(s: Session, args: Record<string, unknown>): SeeWorkToolResult {
  const fail = (text: string): SeeWorkToolResult => ({ text, isError: true });
  const task = taskOfChat(s);
  if (!task) return fail("This chat has no open task.");
  const { criteria } = task;
  if (!criteria?.length) return { text: "This task has no \"done when\" conditions, so there is nothing to report.", isError: false };
  const list = Array.isArray(args.results) ? args.results : [];
  const results = criteria.map((_, i) => {
    const all = list.filter((r) => (r as Record<string, unknown> | null)?.number === i + 1) as Record<string, unknown>[];
    const how = typeof all[0]?.how === "string" ? clip(redactSecrets(all[0].how.replace(/\s+/g, " ").trim()), MAX_HOW) : "";
    return all.length === 1 && typeof all[0]!.met === "boolean" && how ? { met: all[0]!.met, how } : null;
  });
  // المستخدم ممكن عدّل الشروط بعد ما بدأت المحادثة: نرجّعها كما هي الحين
  if (args.conditions_id !== criteriaId(criteria)) return fail(`conditions_id is missing or the user changed the conditions. Check the conditions below, then report them with this conditions_id:\n${criteriaText(criteria)}`);
  if (list.length !== criteria.length || results.includes(null)) return fail(`Report every condition exactly once, with number, met and how. The conditions now:\n${criteriaText(criteria)}`);
  const board = boardOf(s);
  setReport(board.scope, board.dir, task.id, s.id, { at: Date.now(), turn: messageCount(s), results: results.filter((r) => r !== null) });
  s.delegationDeps?.tasksChanged?.(board, s);
  const unmet = criteria.filter((_, i) => !results[i]!.met);
  s.log.info("بلّغ الوكيل عن شروط المهمة", { data: { total: criteria.length, unmet: unmet.length } });
  return {
    text: unmet.length ? `Saved. ${criteria.length - unmet.length} of ${criteria.length} met. Not met:\n${unmet.map((c) => `- ${c}`).join("\n")}\nKeep working on them and report again, or tell the user why they can't be met.` : `Saved. All ${criteria.length} met.`,
    isError: false,
  };
}

/** نتيجة محادثة المهمة مع شروطها: بدون بلاغ عن آخر شغل ما نقدر نحكم، وشرط ما تحقق = ما نجحت (إلا لو الوكيل ينتظر جواب) */
export function taskOutcome(s: Session, task: ProjectTask): ReturnType<typeof sessionOutcome> {
  const outcome = sessionOutcome(s);
  if (outcome !== "passed" || !task.criteria?.length) return outcome;
  const report = task.reports?.[s.id];
  if (!report?.results.length || report.turn !== messageCount(s)) return null;
  const { results } = report;
  return results.every((r) => r.met) ? "passed" : endsWithQuestion(s) ? null : "failed";
}

/** خلص شغله وما بلّغ عن الشروط: نذكّره مرة وحدة. دوره فشل أو وقف أو ينتظر جواب: ما نزاحم */
export const needsReminder = (s: Session, task: ProjectTask): boolean =>
  !!task.criteria?.length && !task.reports?.[s.id] && !s.queue.length && !s.unusable && !s.planning && sessionOutcome(s) === "passed" && !endsWithQuestion(s);

export function reminderPrompt(criteria: readonly string[]): string {
  return /\p{Script=Arabic}/u.test(criteria.join())
    ? `قبل ما نقفل المهمة، تأكد من شروطها:\n${criteriaText(criteria)}\n\nتأكد من كل شرط فعلياً (شغّل الأمر أو افتح الصفحة أو اقرأ النتيجة)، وكمّل الناقص، وبعدها بلّغ عن نتيجتها كلها بأداة ${TASK_CHECK}.`
    : `Before this task is closed, check its "done when" conditions:\n${criteriaText(criteria)}\n\nCheck each one for real (run the command, open the page, read the output), finish anything missing, then report all the results with the ${TASK_CHECK} tool.`;
}

/** يرسل التذكير كرسالة عادية تظهر في المحادثة وتمر بنفس الموافقات والسقف */
export async function remind(s: Session, task: ProjectTask): Promise<void> {
  const { scope, dir } = boardOf(s);
  const prompt = reminderPrompt(task.criteria!);
  // نعلّمها قبل الإرسال: فشل أو إعادة تشغيل وسطه ما يكرّرها
  setReport(scope, dir, task.id, s.id, { at: Date.now(), results: [] });
  s.taskReminder = prompt;
  s.publish({ type: "notice", sessionId: s.id, text: "المهمة لها شروط والوكيل ما بلّغ عنها، فطلبنا منه يتأكد." });
  try {
    await s.send(prompt);
  } catch (err) {
    s.taskReminder = undefined;
    s.log.warn("ما انرسل تذكير شروط المهمة", { err });
  }
}
