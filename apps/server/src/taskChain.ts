import type { ProjectTask } from "@seework/shared";
import { clip, scope as logScope } from "./log.js";
import type { ServerCtx } from "./serverContext.js";
import { handleStartSession } from "./serverSession.js";
import { outcomeText, sessionActive, sessionOutcome } from "./sessionOutcome.js";
import { boardAnchor, boardOf } from "./taskBoards.js";
import { dropFailureLinks, failFollower, followersOf, readTasks, taskSessions } from "./tasks.js";

/**
 * المهام المترابطة: مهمة تبدأ لحالها بعد ما تخلص اللي قبلها: اندمجت أو علّمها المستخدم «تمت»،
 * أو نجحت بدون انتظار الدمج، أو فشلت (TaskAfter.when). الدمج نفسه دايماً بيد المستخدم.
 * تبدأ من نفس طريق «ابدأ جلستها» بالضبط، فكل فحوصه (المحرّك جاهز، والثقة، والمجلد) تنطبق.
 */
const log = logScope("server");

/** مهام يجري بدؤها الحين: إشارتين ورا بعض (دمج ثم «تمت») ما تبدأ المهمة مرتين */
const starting = new Set<string>();

/** اندمجت جلسة: المهمة المربوطة بها خلصت */
export async function sessionMerged(ctx: ServerCtx, scope: string, dir: string, sessionId: string): Promise<void> {
  const task = readTasks(scope).find((t) => taskSessions(t).includes(sessionId));
  if (task) await taskFinished(ctx, scope, dir, task.id);
}

function announce(ctx: ServerCtx, scope: string, dir: string, tasks: ProjectTask[] | null) {
  const anchor = boardAnchor(ctx.sessions.values(), scope);
  if (tasks && anchor) ctx.broadcast({ type: "tasks", sessionId: anchor.id, scope, dir, tasks });
}

/** خلصت فعلاً (اندمجت أو «تمت»): تبدأ كل اللي تنتظرها، واللي تنتظر فشلها ما عاد لها داعي فينشال ربطها */
export async function taskFinished(ctx: ServerCtx, scope: string, dir: string, taskId: string): Promise<void> {
  announce(ctx, scope, dir, dropFailureLinks(scope, dir, taskId));
  await startFollowers(ctx, scope, dir, taskId, followersOf(scope, taskId), true);
}

/** يبدأ المهام المنتظرة. الفشل ينحفظ على المهمة ويظهر في اللوحة، وما يوقف الباقي */
async function startFollowers(ctx: ServerCtx, scope: string, dir: string, taskId: string, followers: ProjectTask[], merged: boolean): Promise<void> {
  // وحدة ورا الثانية: إنشاء نسختين من نفس المستودع مع بعض يتزاحم على أقفال git
  for (const task of followers) {
    const key = `${scope}:${task.id}`;
    if (starting.has(key)) continue;
    starting.add(key);
    const { engine, model, approvalMode, lang, when } = task.after!;
    try {
      log.info("بدأت مهمة مربوطة بعد ما خلصت اللي قبلها", { data: { engine, when: when ?? "merged" } });
      const before = when ? previous(ctx, scope, taskId) : null;
      await handleStartSession(ctx, { type: "start-session", cwd: dir, engine, approvalMode, ...(model ? { model } : {}), task: { id: task.id, lang } }, undefined, before ? outcomeText(before.session, before.title, merged) : undefined);
    } catch (err) {
      const message = clip((err as Error).message, 300);
      log.warn("ما بدأت المهمة المربوطة", { data: { engine }, err });
      // الجلسة ممكن تكون بدأت وفشلت رسالتها: وقتها الربط انشال، والخطأ في محادثتها
      announce(ctx, scope, dir, failFollower(scope, dir, task.id, message));
    } finally {
      starting.delete(key);
    }
  }
}

/** جلسة المهمة السابقة اللي نعطي نتيجتها: اللي نجحت لو فيه أكثر من محاولة، وإلا آخر وحدة */
function previous(ctx: ServerCtx, scope: string, taskId: string) {
  const task = readTasks(scope).find((t) => t.id === taskId);
  const list = (task ? taskSessions(task) : []).flatMap((id) => ctx.sessions.get(id) ?? []);
  const session = list.find((s) => sessionOutcome(s) === "passed") ?? list.at(-1);
  return task && session ? { title: task.title, session } : null;
}

const TICK_MS = 200;

/** يراقب جلسات المهام اللي فيه مهمة تنتظر نجاحها أو فشلها */
export class TaskOutcomes {
  private readonly watching = new Set<string>();
  private stopped = false;

  /** quietMs: الفحوص التلقائية والإصلاح يبدون بعد الدور بلحظات، فننتظر الهدوء قبل الحكم */
  constructor(private readonly ctx: ServerCtx, private readonly quietMs = 1500) {}

  stop() {
    this.stopped = true;
  }

  /** بعد دور أو فحوص: نشوف لو فيه مهمة تنتظر نتيجة هذي الجلسة */
  watch(sessionId: string) {
    const s = this.ctx.sessions.get(sessionId);
    if (!s || this.watching.has(sessionId) || !this.waiting(boardOf(s).scope, sessionId)) return;
    this.watching.add(sessionId);
    void this.run(sessionId)
      .catch((err) => log.error("تعذّر بدء المهام المربوطة", { sessionId, err }))
      .finally(() => this.watching.delete(sessionId));
  }

  /** انربطت مهمة بمهمة ممكن تكون خلصت شغلها قبل الربط */
  linked(scope: string, taskId: unknown) {
    const after = readTasks(scope).find((t) => t.id === taskId)?.after;
    const first = after?.when && readTasks(scope).find((t) => t.id === after.task);
    if (first) for (const id of taskSessions(first)) this.watch(id);
  }

  /** المهمة اللي هذي جلستها، لو فيه مهمة تنتظر نتيجتها */
  private waiting(scope: string, sessionId: string): ProjectTask | undefined {
    const task = readTasks(scope).find((t) => !t.doneAt && taskSessions(t).includes(sessionId));
    return task && followersOf(scope, task.id).some((t) => t.after!.when && !t.after!.failed) ? task : undefined;
  }

  private async run(sessionId: string) {
    let quiet = Date.now();
    while (Date.now() - quiet < this.quietMs) {
      await new Promise((r) => setTimeout(r, TICK_MS).unref());
      const s = this.ctx.sessions.get(sessionId);
      if (this.stopped || !s || s.closed) return;
      if (sessionActive(s)) quiet = Date.now();
    }
    const { scope, dir } = this.ctx.sessions.get(sessionId)!.memory;
    const task = this.waiting(scope, sessionId);
    if (!task || !dir) return;
    // محاولات متوازية: وحدة تنجح تكفي، والفشل لما تفشل كلها
    const all = taskSessions(task).flatMap((id) => this.ctx.sessions.get(id) ?? []).map(sessionOutcome);
    const outcome = all.includes("passed") ? "passed" : all.every((x) => x === "failed") ? "failed" : null;
    if (outcome) await startFollowers(this.ctx, scope, dir, task.id, followersOf(scope, task.id).filter((t) => t.after!.when === outcome && !t.after!.failed), false);
  }
}
