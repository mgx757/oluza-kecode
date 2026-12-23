import { clip, scope as logScope } from "./log.js";
import type { ServerCtx } from "./serverContext.js";
import { handleStartSession } from "./serverSession.js";
import { failFollower, followersOf, readTasks, taskSessions } from "./tasks.js";

/**
 * المهام المترابطة: مهمة تبدأ لحالها بعد ما تخلص اللي قبلها (اندمجت جلستها، أو علّمها المستخدم «تمت»).
 * تبدأ من نفس طريق «ابدأ جلستها» بالضبط، فكل فحوصه (المحرّك جاهز، والثقة، والمجلد) تنطبق عليها.
 */
const log = logScope("server");

/** مهام يجري بدؤها الحين: إشارتين ورا بعض (دمج ثم «تمت») ما تبدأ المهمة مرتين */
const starting = new Set<string>();

/** اندمجت جلسة: المهمة المربوطة بها خلصت */
export async function sessionMerged(ctx: ServerCtx, scope: string, dir: string, sessionId: string): Promise<void> {
  const task = readTasks(scope).find((t) => taskSessions(t).includes(sessionId));
  if (task) await taskFinished(ctx, scope, dir, task.id);
}

/** يبدأ المهام اللي تنتظر هذي المهمة. الفشل ينحفظ على المهمة ويظهر في اللوحة، وما يأثر على اللي خلّصها */
export async function taskFinished(ctx: ServerCtx, scope: string, dir: string, taskId: string): Promise<void> {
  // وحدة ورا الثانية: إنشاء نسختين من نفس المستودع مع بعض يتزاحم على أقفال git
  for (const task of followersOf(scope, taskId)) {
    const key = `${scope}:${task.id}`;
    if (starting.has(key)) continue;
    starting.add(key);
    const { engine, model, approvalMode, lang } = task.after!;
    try {
      log.info("بدأت مهمة مربوطة بعد ما خلصت اللي قبلها", { data: { engine } });
      await handleStartSession(ctx, { type: "start-session", cwd: dir, engine, approvalMode, ...(model ? { model } : {}), task: { id: task.id, lang } });
    } catch (err) {
      const message = clip((err as Error).message, 300);
      log.warn("ما بدأت المهمة المربوطة", { data: { engine }, err });
      // الجلسة ممكن تكون بدأت وفشلت رسالتها: وقتها الربط انشال، والخطأ في محادثتها
      const tasks = failFollower(scope, dir, task.id, message);
      const anchor = [...ctx.sessions.values()].find((s) => s.memory.scope === scope);
      if (tasks && anchor) ctx.broadcast({ type: "tasks", sessionId: anchor.id, scope, dir, tasks });
    } finally {
      starting.delete(key);
    }
  }
}
