import type { ClientCommand, Engine, QueuedTask } from "@seework/shared";
import { clip, scope as logScope } from "./log.js";
import type { ServerCtx } from "./serverContext.js";
import { handleStartSession } from "./serverSession.js";
import { boardAnchor, boardAt } from "./taskBoards.js";
import { readTasks, taskSessions, unlinkTask } from "./tasks.js";

/**
 * «أقصى مهام مع بعض لكل وكيل» (الإعداد maxParallelTasks): المهام اللي تبدأ بدون ما يتابعها أحد (الخلفية، والمحاولات المتوازية،
 * والمربوطة، والمجدولة، واللي بدأها الوكيل) تنتظر دورها لو المحرّك عنده العدد كامل، وتبدأ لحالها أول ما يفضى.
 * المحادثات العادية ما تنتظر أبداً، بس الشغّالة منها تنحسب. الانتظار في الذاكرة: إعادة تشغيل SeeWork ترجّع المهمة «ما بدأت».
 */
const log = logScope("server");
type StartCommand = Extract<ClientCommand, { type: "start-session" }>;
interface Item extends QueuedTask {
  cmd: StartCommand;
  context: string | undefined;
  on: QueueHooks;
}
/** وش صار باللي انتظرت دورها، لصاحب الطلب. اللي بدأت بدون انتظار نتيجتها ترجع من run نفسها */
export interface QueueHooks {
  started?: () => unknown;
  /** لسا لها داعي؟ (المستخدم فك ربطها وهي تنتظر = لا) */
  valid?: () => boolean;
  failed?: (err: unknown) => unknown;
  /** المستخدم شالها من الدور، أو انحذفت مهمتها، أو بدأها بيده */
  dropped?: () => unknown;
}

export class TaskQueue {
  private items: Item[] = [];
  /** بدأت وجلستها لسا ما صارت شغّالة */
  private readonly starting = new Map<Engine, number>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly ctx: ServerCtx,
    private readonly limit: () => number,
    private readonly start: typeof handleStartSession = handleStartSession,
  ) {}

  list = (): QueuedTask[] => this.items.map(({ scope, id, engine, at }) => ({ scope, id, engine, at }));

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.items = [];
  }

  private running(engine: Engine): number {
    // تنتظر موافقتك أو جوابك: ما تستهلك الحين، فما تاخذ دور غيرها
    const chats = [...this.ctx.sessions.values()].filter((s) => !s.closed && s.engine === engine && s.status === "running").length;
    return chats + (this.starting.get(engine) ?? 0);
  }

  private full(engine: Engine): boolean {
    const max = this.limit();
    return max > 0 && this.running(engine) >= max;
  }

  /** يبدأ المهمة، أو يحطها في الدور (يرجّع undefined) */
  async run(cmd: StartCommand, context?: string, on: QueueHooks = {}): Promise<string | undefined> {
    const engine = cmd.engine ?? "claude-code";
    const id = cmd.task!.id;
    const { scope } = boardAt(cmd.cwd);
    if (!this.full(engine) && !this.items.some((x) => x.engine === engine)) return this.launch(engine, cmd, context);
    if (!readTasks(scope).some((t) => t.id === id)) throw new Error("المهمة غير موجودة في لوحة هذا المشروع.");
    const same = this.items.find((x) => x.scope === scope && x.id === id && x.engine === engine);
    // طلب قديم ما عاد له داعي (انربطت بمهمة ثانية وهي تنتظر): الجديد ياخذ مكانه
    if (same && same.on.valid?.() === false) this.items[this.items.indexOf(same)] = { ...same, cmd, context, on };
    // نفس المهمة على نفس المحرّك مرتين: ضغطة مكررة
    else if (!same) {
      this.items.push({ scope, id, engine, at: Date.now(), cmd, context, on });
      log.info("المهمة تنتظر دورها", { data: { engine, waiting: this.items.length, max: this.limit() } });
      this.changed();
    }
    return undefined;
  }

  private async launch(engine: Engine, cmd: StartCommand, context?: string): Promise<string | undefined> {
    this.starting.set(engine, (this.starting.get(engine) ?? 0) + 1);
    try {
      return await this.start(this.ctx, cmd, undefined, context);
    } finally {
      this.starting.set(engine, this.starting.get(engine)! - 1);
      this.wake();
    }
  }

  /** «ابدأ الحين» يتخطى الدور، و«شيلها» يرجّعها مهمة عادية */
  async decide(scope: unknown, id: unknown, action: unknown): Promise<void> {
    const mine = this.items.filter((x) => x.scope === scope && x.id === id);
    if (!mine.length || (action !== "start" && action !== "cancel")) return;
    this.items = this.items.filter((x) => !mine.includes(x));
    this.changed();
    if (action === "cancel") {
      // المربوطة بمهمة ثانية: بدون هذا ترجع تبدأ لحالها لما تندمج اللي قبلها
      const { scope, dir } = boardAt(mine[0]!.cmd.cwd);
      const tasks = unlinkTask(scope, dir, mine[0]!.id);
      const anchor = tasks && boardAnchor(this.ctx.sessions.values(), scope);
      if (anchor) this.ctx.broadcast({ type: "tasks", sessionId: anchor.id, scope, dir, tasks });
      for (const x of mine) void x.on.dropped?.();
    } else for (const x of mine) await this.begin(x);
  }

  /** دورها وصل. فشل وحدة ما يوقف اللي بعدها */
  private async begin(x: Item): Promise<void> {
    try {
      await this.launch(x.engine, x.cmd, x.context);
    } catch (err) {
      log.warn("لم تبدأ المهمة عندما حان دورها", { data: { engine: x.engine }, err });
      if (x.on.failed) await x.on.failed(err);
      else this.ctx.broadcast({ type: "error", message: clip((err as Error).message, 300) });
      return;
    }
    await x.on.started?.();
  }

  /** شي تغيّر (دور خلص، محادثة انحذفت، الحد تغيّر): نشوف من وصل دوره */
  wake() {
    if (this.stopped || !this.items.length || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.next();
    }, 300);
    this.timer.unref();
  }

  private next() {
    // مهمة انحذفت أو تعلّمت «تمت» أو بدأها المستخدم بيده وهي تنتظر
    const live = this.items.filter((x) => (x.on.valid?.() ?? true) && readTasks(x.scope).some((t) => t.id === x.id && !t.doneAt && (x.cmd.task?.attempt || !taskSessions(t).some((s) => this.ctx.sessions.has(s)))));
    const ready: Item[] = [];
    for (const x of live) if (!this.full(x.engine)) {
      ready.push(x);
      // نحجز مكانها قبل ما نفحص اللي بعدها
      this.starting.set(x.engine, (this.starting.get(x.engine) ?? 0) + 1);
    }
    for (const x of ready) this.starting.set(x.engine, this.starting.get(x.engine)! - 1);
    const left = live.filter((x) => !ready.includes(x));
    const same = left.length === this.items.length;
    const gone = this.items.filter((x) => !live.includes(x));
    this.items = left;
    if (!same) this.changed();
    for (const x of gone) void x.on.dropped?.();
    for (const x of ready) void this.begin(x).catch((err) => log.error("تعذّر إنهاء بدء المهمة", { err }));
  }

  private changed() {
    this.ctx.broadcast({ type: "task-queue", waiting: this.list() });
  }
}
