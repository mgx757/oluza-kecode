import type { ScheduleRun } from "@seework/shared";
import { clip, scope as logScope } from "./log.js";
import { allSchedules, deleteSchedule, lastSlot, localDate, publicSchedules, readSchedules, recordRun, type StoredSchedule } from "./schedules.js";
import type { ServerCtx } from "./serverContext.js";
import type { QueueHooks, QueueOwner } from "./taskQueue.js";
import { removeSession } from "./serverSession.js";
import { boardAnchor } from "./taskBoards.js";
import { hasUnmerged } from "./sessionOutcome.js";
import { addTasks, deleteTask, readTasks, setTaskLimits, TasksError, taskSessions, updateTask } from "./tasks.js";

/**
 * يشغّل المهام المجدولة: كل موعد يضيف مهمة في لوحة المشروع ويبدأ جلستها من نفس طريق «ابدأ جلستها»،
 * فكل فحوصها (المحرّك، والثقة، والنسخة المستقلة، وسقف التكلفة) تنطبق. SeeWork لازم يكون شغّال.
 * التذكير (remind) إشعار بس: ما يبدأ وكيل ولا محادثة.
 */
const log = logScope("server");

const TICK_MS = 10_000;
/** تأخير مقبول عن الموعد (الجهاز مشغول أو توّه صحى)؛ بعده الموعد فات، إلا لو الجدولة تعوّض */
const GRACE_MS = 10 * 60_000;

export class TaskScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private stopped = false;
  /** جدولات يجري بدؤها: «شغّلها الحين» مع الموعد ما تبدأ مرتين */
  private readonly starting = new Set<string>();

  constructor(private readonly ctx: ServerCtx, private readonly now: () => number = Date.now) {}

  start(tickMs = TICK_MS) {
    this.timer = setInterval(() => void this.tick(), tickMs);
    this.timer.unref();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** يمر على كل المشاريع. وحدة ورا الثانية: نسختين من نفس المستودع مع بعض يتزاحمون على أقفال git */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      for (const { scope, dir, schedules } of allSchedules()) {
        for (const s of schedules) {
          if (this.stopped) return;
          const now = this.now();
          const slot = s.paused ? null : lastSlot(s, now);
          if (slot === null || slot <= s.handled) continue;
          // قبل البدء: لو وقف SeeWork في النص، ما يعيد نفس الموعد
          recordRun(scope, dir, s.id, { handled: slot });
          if (s.remind) {
            this.remind(scope, dir, s, slot);
            continue;
          }
          if (now - slot > GRACE_MS && !s.catchUp) {
            this.finish(scope, dir, s, { at: slot, result: "missed" });
            continue;
          }
          await this.run(scope, dir, s);
        }
      }
    } catch (err) {
      log.error("تعذّر المرور على المهام المجدولة", { err });
    } finally {
      this.ticking = false;
    }
  }

  /** «شغّلها الحين» */
  async runNow(scope: string, dir: string, id: unknown): Promise<void> {
    const s = readSchedules(scope).find((x) => x.id === id);
    if (!s) throw new TasksError("الجدولة غير موجودة (ربما حُذفت من نافذة أخرى).");
    // تجربة: الإشعار يطلع والموعد يبقى
    if (s.remind) return this.ctx.remind(this.reminder(s, this.now()));
    await this.run(scope, dir, s);
  }

  private reminder(s: StoredSchedule, at: number) {
    return { id: s.id, title: s.title, ...(s.detail ? { detail: s.detail } : {}), lang: s.lang, at };
  }

  /** وصل موعد تذكير. اللي لمرة وحدة ينتقل من الجدولة لـ «مكتملة» */
  private remind(scope: string, dir: string, s: StoredSchedule, slot: number) {
    const at = this.now();
    this.ctx.remind({ ...this.reminder(s, slot), ...(at - slot > GRACE_MS ? { late: true as const } : {}) });
    log.info("عُرض تذكير", { data: { once: !!s.date } });
    if (s.date) {
      try {
        const id = addTasks(scope, dir, [{ title: s.title, detail: s.detail }]).at(-1)!.id;
        updateTask(scope, dir, id, { done: true });
      } catch (err) {
        // اللوحة ممتلية: التذكير وصل، فما نعيده
        log.warn("لم يُضف التذكير إلى المكتملة", { err });
      }
      deleteSchedule(scope, dir, s.id);
    }
    this.finish(scope, dir, s, { at, result: "reminded" });
  }

  /** متابعة مهمة موعد: النتيجة تنكتب على الجدولة، والموعد محجوز لين تبدأ أو تفشل */
  private follow(scope: string, dir: string, s: StoredSchedule, added: string, at: number, date: string | null = s.date ?? null) {
    const key = `${scope}:${s.id}`;
    const session = () => readTasks(scope).find((t) => t.id === added)?.sessionId;
    /** لسا نفس الموعد الواحد؟ المستخدم ممكن خلاها متكررة وهي تنتظر دورها */
    const once = () => !!date && readSchedules(scope).find((x) => x.id === s.id)?.date === date;
    const settle = async (then: () => unknown) => {
      try { await then(); } finally { this.starting.delete(key); }
    };
    const started = async () => {
      const sessionId = session();
      const last: ScheduleRun = { at, result: "started", ...(sessionId ? { sessionId } : {}) };
      this.finish(scope, dir, s, last);
      // مرة وحدة وبدأت: مهمتها في اللوحة، والجدولة خلص دورها
      if (once()) {
        deleteSchedule(scope, dir, s.id);
        return this.finish(scope, dir, s, last);
      }
      const cleaned = await this.clean(scope, s.id);
      if (cleaned) this.finish(scope, dir, s, { ...last, cleaned });
    };
    const failed = (err: unknown) => {
      log.warn("لم تبدأ المهمة المجدولة", { data: { engine: s.engine }, err });
      // الجلسة ممكن تكون بدأت وفشلت رسالتها: مهمتها تبقى، والخطأ في محادثتها
      const sessionId = session();
      if (!sessionId) deleteTask(scope, dir, added);
      this.finish(scope, dir, s, { at, result: "failed", message: clip((err as Error).message, 300), ...(sessionId ? { sessionId } : {}) });
    };
    const hooks: QueueHooks = {
      owner: { kind: "schedule", scope, dir, task: added, id: s.id, at, date },
      started: () => settle(started),
      failed: (err) => settle(() => failed(err)),
      // مهمتها رجعت مهمة عادية في اللوحة، أو بدأها المستخدم بيده
      dropped: () => settle(() => {
        if (session()) return started();
        if (once()) deleteSchedule(scope, dir, s.id);
        this.finish(scope, dir, s, { at, result: "failed", message: "أُزيلت من الدور قبل أن تبدأ." });
      }),
    };
    return hooks;
  }

  /** مهمة موعد كانت تنتظر دورها قبل إعادة التشغيل. جدولتها انحذفت: تبدأ وما فيه وين نكتب نتيجتها */
  resume(o: Extract<QueueOwner, { kind: "schedule" }>): QueueHooks {
    const s = readSchedules(o.scope).find((x) => x.id === o.id);
    if (!s) return {};
    this.starting.add(`${o.scope}:${s.id}`);
    return this.follow(o.scope, o.dir, s, o.task, o.at, o.date);
  }

  private async run(scope: string, dir: string, s: StoredSchedule): Promise<void> {
    const key = `${scope}:${s.id}`;
    if (this.starting.has(key)) return;
    this.starting.add(key);
    const at = this.now();
    let hooks: QueueHooks | undefined;
    try {
      const earlier = readTasks(scope).filter((t) => t.schedule === s.id);
      const waiting = await this.unfinished(earlier.flatMap((t) => taskSessions(t)));
      if (waiting) {
        this.starting.delete(key);
        return this.finish(scope, dir, s, { at, result: "skipped", sessionId: waiting });
      }
      // مهمة وحدة لكل جدولة في اللوحة: السابقة خلصت أو ما غيّرت شي، ومحادثتها باقية في القائمة
      for (const t of earlier) deleteTask(scope, dir, t.id);
      const added = addTasks(scope, dir, [{ title: s.date ? s.title : `${s.title} · ${localDate(at)}`, detail: s.detail }], undefined, s.id).at(-1)!.id;
      hooks = this.follow(scope, dir, s, added, at);
      if (s.limits) setTaskLimits(scope, dir, added, s.limits);
      log.info("بدأت مهمة مجدولة", { data: { engine: s.engine } });
      await this.ctx.taskQueue.run({ type: "start-session", cwd: dir, engine: s.engine, approvalMode: s.approvalMode, ...(s.model ? { model: s.model } : {}), task: { id: added, lang: s.lang } }, undefined, hooks);
      if (!this.ctx.taskQueue.list().some((x) => x.scope === scope && x.id === added)) await hooks.started!();
    } catch (err) {
      if (hooks) return void (await hooks.failed!(err));
      this.starting.delete(key);
      log.warn("لم تبدأ المهمة المجدولة", { data: { engine: s.engine }, err });
      this.finish(scope, dir, s, { at, result: "failed", message: clip((err as Error).message, 300) });
    }
  }

  /**
   * يحذف محادثات المواعيد الأقدم من آخر keep مع نسخها. يبقى اللي لسه يشتغل، أو كتب فيه المستخدم أو ثبّته أو سمّاه،
   * أو في نسخته تعديلات ما اندمجت (نفس فحص الحذف اليدوي، وبدون تأكيد ما ينحذف شي).
   */
  private async clean(scope: string, id: string): Promise<number> {
    // الجدولة ممكن تعدّلت أو انحذفت أثناء البدء
    const keep = readSchedules(scope).find((x) => x.id === id)?.keep;
    if (!keep) return 0;
    const runs = [...this.ctx.sessions.values()].filter((x) => x.schedule?.id === id).sort((a, b) => b.createdAt - a.createdAt);
    let cleaned = 0;
    for (const x of runs.slice(keep)) {
      if (this.stopped) break;
      if (x.schedule?.kept || x.schedule?.replied || x.queue.length || x.checksRun || x.delegationRun || x.fix) continue;
      if (x.status !== "idle" && x.status !== "error") continue;
      try {
        if ((await removeSession(this.ctx, x)) === 0) cleaned++;
      } catch (err) {
        log.warn("تعذّر حذف محادثة قديمة لمهمة مجدولة", { sessionId: x.id, err });
      }
    }
    if (cleaned) log.info("حُذفت محادثات قديمة لمهمة مجدولة", { data: { cleaned, keep } });
    return cleaned;
  }

  /** جلسة من مرة سابقة لسه تشتغل، أو نسختها فيها تعديلات ما اندمجت: ما نكوّم شغل فوق شغل ما انراجع */
  private async unfinished(ids: string[]): Promise<string | undefined> {
    for (const id of ids) {
      const s = this.ctx.sessions.get(id);
      if (!s) continue;
      const info = s.info();
      if (info.status !== "idle" && info.status !== "error") return id;
      if (await hasUnmerged(s)) return id;
    }
    return undefined;
  }

  private finish(scope: string, dir: string, s: StoredSchedule, last: ScheduleRun) {
    recordRun(scope, dir, s.id, { last });
    const anchor = boardAnchor(this.ctx.sessions.values(), scope);
    if (!anchor) return;
    this.ctx.broadcast({ type: "tasks", sessionId: anchor.id, scope, dir, tasks: readTasks(scope) });
    this.ctx.broadcast({ type: "schedules", sessionId: anchor.id, scope, dir, schedules: publicSchedules(scope, this.now()) });
  }
}
