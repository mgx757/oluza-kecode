import type { ProjectTask } from "@seework/shared";
import { clip, scope as logScope } from "./log.js";
import type { ServerCtx } from "./serverContext.js";
import type { QueueOwner } from "./taskQueue.js";
import type { Session } from "./session.js";
import { endsWithQuestion, hasUnmerged, outcomeText, sessionActive } from "./sessionOutcome.js";
import { needsReminder, remind, taskOutcome } from "./taskCheck.js";
import { boardAnchor, boardOf } from "./taskBoards.js";
import { dropFailureLinks, failFollower, followersOf, readTasks, releaseWaits, taskSessions, updateTask } from "./tasks.js";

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
  // خطوات الفريق في المشاريع المربوطة
  for (const b of readTasks(scope).find((t) => t.id === taskId)?.team?.boards ?? [])
    if (b.scope !== scope) await startFollowers(ctx, b.scope, b.dir, taskId, followersOf(b.scope, taskId), true);
}

/** متابعة مهمة مربوطة تنتظر دورها؛ نفسها للي رجعت بعد إعادة التشغيل */
export function chainHooks(ctx: ServerCtx, owner: Extract<QueueOwner, { kind: "chain" }>) {
  const { scope, dir, task, after } = owner;
  return {
    owner,
    failed: (err: unknown) => {
      log.warn("لم تبدأ المهمة المربوطة", { err });
      // الجلسة ممكن تكون بدأت وفشلت رسالتها: وقتها الربط انشال، والخطأ في محادثتها
      announce(ctx, scope, dir, failFollower(scope, dir, task, clip((err as Error).message, 300)));
    },
    valid: () => readTasks(scope).find((t) => t.id === task)?.after?.task === after,
  };
}

/** يبدأ المهام المنتظرة. الفشل ينحفظ على المهمة ويظهر في اللوحة، وما يوقف الباقي */
async function startFollowers(ctx: ServerCtx, scope: string, dir: string, taskId: string, waiting: ProjectTask[], merged: boolean): Promise<void> {
  // اللي تنتظر غيرها معها ما تبدأ الحين: ينشال انتظار هذي بس
  const followers = waiting.filter((t) => !t.after!.also?.length);
  announce(ctx, scope, dir, releaseWaits(scope, dir, taskId, waiting.map((t) => t.id)));
  // وحدة ورا الثانية: إنشاء نسختين من نفس المستودع مع بعض يتزاحم على أقفال git
  for (const task of followers) {
    const key = `${scope}:${task.id}`;
    if (starting.has(key)) continue;
    starting.add(key);
    const { engine, model, approvalMode, lang, when } = task.after!;
    const hooks = chainHooks(ctx, { kind: "chain", scope, dir, task: task.id, after: taskId });
    try {
      log.info("بدأت مهمة مربوطة بعد انتهاء المهمة التي قبلها", { data: { engine, when: when ?? "merged" } });
      // خطوة الفريق في نسختها دائماً: لو تعذّرت النسخة تفشل البداية، وما تشتغل في المجلد الأصلي
      const before = when ? previous(ctx, scope, taskId) : null;
      await ctx.taskQueue.run({ type: "start-session", cwd: dir, engine, approvalMode, ...(task.team ? { isolation: "worktree" as const } : {}), ...(model ? { model } : {}), task: { id: task.id, lang } }, before ? outcomeText(before.session, before.title, merged) : undefined, hooks);
    } catch (err) {
      hooks.failed(err);
    } finally {
      starting.delete(key);
    }
  }
}

/** جلسة المهمة السابقة اللي نعطي نتيجتها: اللي نجحت لو فيه أكثر من محاولة، وإلا آخر وحدة */
function previous(ctx: ServerCtx, scope: string, taskId: string) {
  const task = readTasks(scope).find((t) => t.id === taskId);
  const list = (task ? taskSessions(task) : []).flatMap((id) => ctx.sessions.get(id) ?? []);
  const session = list.find((s) => taskOutcome(s, task!) === "passed") ?? list.at(-1);
  return task && session ? { title: task.title, session } : null;
}

const TICK_MS = 200;

/** يراقب جلسات المهام: تكتمل المهمة لو نجحت وما بقى شي يندمج، وتبدأ اللي تنتظر نجاحها أو فشلها */
export class TaskOutcomes {
  private readonly watching = new Set<string>();
  /** فحوص النتيجة الشغّالة (git): الإيقاف ينتظرها، فما تبقى عملية بعد إغلاق الخادم */
  private readonly checking = new Set<Promise<void>>();
  private stopped = false;

  /** quietMs: الفحوص التلقائية والإصلاح يبدون بعد الدور بلحظات، فننتظر الهدوء قبل الحكم */
  constructor(private readonly ctx: ServerCtx, private readonly quietMs = 1500) {}

  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled(this.checking);
  }

  /** بعد دور أو فحوص: المهمة خلصت؟ وفيه مهمة تنتظر نتيجتها؟ */
  watch(sessionId: string) {
    const s = this.ctx.sessions.get(sessionId);
    if (!s || this.watching.has(sessionId) || !this.task(boardOf(s).scope, sessionId)) return;
    this.watching.add(sessionId);
    void this.run(sessionId)
      .catch((err) => log.error("تعذّر بدء المهام المربوطة", { sessionId, err }))
      .finally(() => this.watching.delete(sessionId))
      .then(() => this.remind(sessionId))
      .catch((err) => log.error("تعذّر تذكير الوكيل بشروط المهمة", { sessionId, err }));
  }

  /** بعد ما يفك المراقبة: دور التذكير ممكن يخلص بسرعة، ونهايته لازم تنشاف */
  private async remind(sessionId: string) {
    const s = this.ctx.sessions.get(sessionId);
    if (this.stopped || !s || s.closed) return;
    const { scope, dir } = boardOf(s);
    const task = this.task(scope, sessionId);
    if (!task || !needsReminder(s, task)) return;
    log.info("جارٍ تذكير الوكيل بشروط المهمة", { sessionId, data: { criteria: task.criteria!.length } });
    await remind(s, task);
    announce(this.ctx, scope, dir, readTasks(scope));
  }

  /** انربطت مهمة بمهمة ممكن تكون خلصت شغلها قبل الربط */
  linked(scope: string, taskId: unknown) {
    const after = readTasks(scope).find((t) => t.id === taskId)?.after;
    const first = after?.when && readTasks(scope).find((t) => t.id === after.task);
    if (first) for (const id of taskSessions(first)) this.watch(id);
  }

  /** المهمة المفتوحة اللي هذي جلستها */
  private task(scope: string, sessionId: string): ProjectTask | undefined {
    return readTasks(scope).find((t) => !t.doneAt && taskSessions(t).includes(sessionId));
  }

  private async run(sessionId: string) {
    let quiet = Date.now();
    while (Date.now() - quiet < this.quietMs) {
      await new Promise((r) => setTimeout(r, TICK_MS).unref());
      const s = this.ctx.sessions.get(sessionId);
      if (this.stopped || !s || s.closed) return;
      if (sessionActive(s)) quiet = Date.now();
    }
    const work = this.check(sessionId);
    this.checking.add(work);
    await work.finally(() => this.checking.delete(work));
  }

  private async check(sessionId: string) {
    const { scope, dir } = boardOf(this.ctx.sessions.get(sessionId)!);
    const task = this.task(scope, sessionId);
    if (!task) return;
    // محاولات متوازية: وحدة تنجح تكفي، والفشل لما تفشل كلها
    const sessions = taskSessions(task).flatMap((id) => this.ctx.sessions.get(id) ?? []);
    const all = sessions.map((s) => taskOutcome(s, task));
    const outcome = all.includes("passed") ? "passed" : all.every((x) => x === "failed") ? "failed" : null;
    if (outcome) await startFollowers(this.ctx, scope, dir, task.id, followersOf(scope, task.id).filter((t) => t.after!.when === outcome && !t.after!.failed), false);
    if (outcome === "passed") await this.complete(scope, dir, task.id, sessions);
  }

  /** نجحت وما بقى شي يندمج: تنتقل لـ «مكتملة» لحالها. اللي فيها تعديلات تكتمل بالدمج، والدمج بيد المستخدم */
  private async complete(scope: string, dir: string, id: string, sessions: Session[]) {
    for (const s of sessions) if (sessionActive(s) || endsWithQuestion(s) || (await hasUnmerged(s))) return;
    // الفحص أخذ وقت: المهمة ممكن انحذفت أو تعلّمت «تمت»
    const now = readTasks(scope).find((t) => t.id === id && !t.doneAt);
    // والمستخدم ممكن غيّر الشروط أو كتب رسالة جديدة
    if (this.stopped || !now || sessions.some((s) => sessionActive(s) || endsWithQuestion(s)) || !sessions.some((s) => taskOutcome(s, now) === "passed")) return;
    announce(this.ctx, scope, dir, updateTask(scope, dir, id, { done: true }));
    await taskFinished(this.ctx, scope, dir, id);
  }
}
