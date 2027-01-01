import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { isKnownEngine, type AutomationSource, type ClientCommand, type Engine, type QueuedTask } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { clip, scope as logScope } from "./log.js";
import { userDataDir } from "./datadir.js";
import type { ServerCtx } from "./serverContext.js";
import { handleStartSession } from "./serverSession.js";
import { boardAnchor, boardAt } from "./taskBoards.js";
import { readTasks, taskSessions, unlinkTask } from "./tasks.js";

/**
 * «أقصى مهام مع بعض لكل وكيل» (الإعداد maxParallelTasks): المهام اللي تبدأ بدون ما يتابعها أحد (الخلفية، والمحاولات المتوازية،
 * والمربوطة، والمجدولة، واللي بدأها الوكيل) تنتظر دورها لو المحرّك عنده العدد كامل، وتبدأ لحالها أول ما يفضى.
 * المحادثات العادية ما تنتظر أبداً، بس الشغّالة منها تنحسب. القائمة محفوظة في مجلد البيانات
 * (task-queue.json): بعد إعادة التشغيل ترجع وتبدأ لحالها بنفس ترتيبها.
 */
const log = logScope("server");
type StartCommand = Extract<ClientCommand, { type: "start-session" }>;
interface Item extends QueuedTask {
  cmd: StartCommand;
  context: string | undefined;
  on: QueueHooks;
}
export type QueueOwner = { scope: string; dir: string; task: string } & (
  | { kind: "chain"; after: string }
  /** date: موعدها الواحد لما انحطت في الدور (null = متكررة). تعديله وهي تنتظر موعد ثاني ما ينحذف معها */
  | { kind: "schedule"; id: string; at: number; date?: string | null }
  | { kind: "event"; lock: string; engine: Engine; at: number; rule?: string; source?: AutomationSource }
);
type Saved = Pick<Item, "scope" | "id" | "engine" | "at" | "cmd" | "context"> & { owner?: QueueOwner };
/** بعد إعادة التشغيل ننتظر الواجهة تتصل، فاللي يفشل يوصل سببه للمستخدم. بدون واجهة نبدأ بعدها */
const HOLD_MS = 30_000;

/** وش صار باللي انتظرت دورها، لصاحب الطلب. اللي بدأت بدون انتظار نتيجتها ترجع من run نفسها */
export interface QueueHooks {
  /** صاحب الطلب كما ينحفظ: منه ترجع بقية الدوال بعد إعادة التشغيل. بدونه المهمة تبدأ وما ينتظر نتيجتها أحد */
  owner?: QueueOwner;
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
  /** وصل دورها وتبدأ الحين: تبقى محفوظة لين تنشأ جلستها، فإغلاق SeeWork وسط البداية ما يضيّعها */
  private readonly launching = new Set<Item>();
  private timer: NodeJS.Timeout | undefined;
  private hold: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly ctx: ServerCtx,
    private readonly limit: () => number,
    private readonly start: typeof handleStartSession = handleStartSession,
  ) {}

  list = (): QueuedTask[] => this.items.map(({ scope, id, engine, at }) => ({ scope, id, engine, at }));

  private file = () => path.join(userDataDir(), "task-queue.json");

  private save() {
    // الإيقاف يفضّي القائمة من الذاكرة بس
    if (this.stopped) return;
    const rows = [...this.launching, ...this.items].map(({ scope, id, engine, at, cmd, context, on }): Saved => ({ scope, id, engine, at, cmd, context, ...(on.owner ? { owner: on.owner } : {}) }));
    try {
      if (rows.length) atomicWriteFileSync(this.file(), JSON.stringify(rows));
      else rmSync(this.file(), { force: true });
    } catch (err) {
      log.warn("تعذّر حفظ المهام المنتظرة", { err });
    }
  }

  /** مرة عند تشغيل الخادم، قبل أي بداية جديدة. hooks: يرجّع دوال صاحب الطلب */
  restore(hooks: (owner: QueueOwner) => QueueHooks) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file(), "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("تعذّرت قراءة المهام المنتظرة", { err });
      return;
    }
    for (const r of Array.isArray(raw) ? (raw as Partial<Saved>[]) : []) {
      // الأمر نفسه يتحقق منه البدء مثل أي طلب من الواجهة
      if (!r || typeof r.scope !== "string" || typeof r.id !== "string" || !isKnownEngine(r.engine) || r.cmd?.type !== "start-session" || r.cmd.task?.id !== r.id) continue;
      try {
        if (typeof r.cmd.cwd !== "string" || boardAt(r.cmd.cwd).scope !== r.scope) continue;
        this.items.push({ scope: r.scope, id: r.id, engine: r.engine, at: Number(r.at) || Date.now(), cmd: r.cmd, context: typeof r.context === "string" ? r.context : undefined, on: r.owner ? { ...hooks(r.owner), owner: r.owner } : {} });
      } catch (err) {
        log.warn("لم ترجع مهمة منتظرة", { err });
      }
    }
    if (!this.items.length) return;
    log.info("رجعت المهام المنتظرة بعد إعادة التشغيل", { data: { waiting: this.items.length } });
    this.hold = setTimeout(this.release, HOLD_MS);
    this.hold.unref();
  }

  /** اتصلت الواجهة: اللي رجعت من التشغيل السابق تبدأ */
  release = () => {
    if (!this.hold) return;
    clearTimeout(this.hold);
    this.hold = undefined;
    this.wake();
  };

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.hold);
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
    if (same && same.on.valid?.() === false) {
      this.items[this.items.indexOf(same)] = { ...same, cmd, context, on };
      this.save();
    }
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
    if (action === "start") this.take(mine);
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

  private take(list: readonly Item[]) {
    // المحاولة الزايدة ما نعرف بعد إعادة التشغيل هل بدأت، فما نخاطر بمحاولتين
    for (const x of list) if (!x.cmd.task?.attempt) this.launching.add(x);
  }

  /** دورها وصل. فشل وحدة ما يوقف اللي بعدها */
  private async begin(x: Item): Promise<void> {
    try {
      await this.launch(x.engine, x.cmd, x.context);
    } catch (err) {
      // SeeWork ينطفي: هي محفوظة وتبدأ المرة الجاية، مو فشل
      if (this.stopped) return;
      log.warn("لم تبدأ المهمة عندما حان دورها", { data: { engine: x.engine }, err });
      if (x.on.failed) await x.on.failed(err);
      else this.ctx.broadcast({ type: "error", message: clip((err as Error).message, 300) });
      return;
    } finally {
      if (this.launching.delete(x)) this.save();
    }
    await x.on.started?.();
  }

  /** شي تغيّر (دور خلص، محادثة انحذفت، الحد تغيّر): نشوف من وصل دوره */
  wake() {
    if (this.stopped || this.hold || !this.items.length || this.timer) return;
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
    this.take(ready);
    if (!same) this.changed();
    for (const x of gone) void x.on.dropped?.();
    for (const x of ready) void this.begin(x).catch((err) => log.error("تعذّر إنهاء بدء المهمة", { err }));
  }

  private changed() {
    this.save();
    this.ctx.broadcast({ type: "task-queue", waiting: this.list() });
  }
}
