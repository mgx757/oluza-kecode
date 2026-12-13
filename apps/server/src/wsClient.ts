import type { HistoryEvent, ServerEvent } from "@kecode/shared";
import type { WebSocket } from "ws";
import type { ScopedLogger } from "./log.js";

/** حدود الضغط لكل اتصال */
export interface WsLimits {
  /** فوقه يتعلّم الاتصال «متأخر» ويوقف عنه البث الحي */
  highWater: number;
  /** تحته يرجع حي بعد ما يلحق */
  lowWater: number;
  /** كل كم نفحص هل فضى المخزن */
  drainCheckMs: number;
  /** متأخر أطول من كذا: نقطعه، والواجهة ترجع وتكمّل بـ resume */
  maxLagMs: number;
  /** حد الأحداث غير الجلسات المؤجّلة (اللي ما تنجمع) بالبايت؛ فوقه نقطع */
  maxPendingBytes: number;
}

export const DEFAULT_WS_LIMITS: WsLimits = { highWater: 4 * 1024 * 1024, lowWater: 512 * 1024, drainCheckMs: 250, maxLagMs: 60_000, maxPendingBytes: 8 * 1024 * 1024 };

/** أقصى مخرجات طرفية مجمّعة لاتصال متأخر (الأحدث يبقى) */
const MAX_TERMINAL_COALESCE = 1024 * 1024;

type Sequenced = ServerEvent & { sessionId: string; seq: number };
const isSequenced = (e: ServerEvent): e is Sequenced => typeof (e as { seq?: unknown }).seq === "number" && typeof (e as { sessionId?: unknown }).sessionId === "string";

/**
 * لقطات حالة: الأحدث يغلب، فالمتأخر ياخذ آخر وحدة بس. المفتاح يميّز اللي تتعايش (جلسة لكل معرّف، قائمة نماذج لكل محرّك)
 */
function snapshotKey(e: ServerEvent): string | null {
  switch (e.type) {
    case "session":
      return `session:${e.session.id}`;
    case "models":
      return `models:${e.engine}`;
    case "engines-status":
    case "updates":
    case "preferences":
    case "acp-agents":
    case "claude-auth":
      return e.type;
    case "commands":
    case "memory":
      return `${e.type}:${e.sessionId}`;
    default:
      return null;
  }
}

/**
 * حالة اتصال واحد: آخر seq انرسل له من كل جلسة، والجلسات اللي فتحها (watched)، والضغط.
 * المتأخر ما ياخذ أحداث الجلسات حيّة: تنعاد من المخزن من آخر seq لما يفضى. اللقطات تنجمع (الأحدث)،
 * ومخرجات نفس الطرفية تنضم في مقطع واحد، والباقي ينحجز بترتيبه بحد
 */
export class WsClient {
  /** آخر seq انرسل لهذا الاتصال من كل جلسة */
  readonly sent = new Map<string, number>();
  /** جلسات طلب سجلها أو كمّلها (له نافذة مفتوحة عليها) */
  readonly watched = new Set<string>();
  private lagging = false;
  /**
   * اتصال جديد: أحداث الجلسات الحية تنحجز لين أول أمر منه (resume عادةً)، حتى ما توصل قبل الإعادة اللي تسبقها.
   * بعدها تنعاد من آخر seq انرسل له بالترتيب
   */
  private ready = false;
  private lagStart = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** جلسات فاتته أحداثها وهو متأخر */
  private skipped = new Set<string>();
  /** المؤجّل بترتيبه: لقطات (بمفتاح) ومخرجات طرفيات وأحداث ثانية */
  private pending = new Map<string, ServerEvent>();
  private pendingBytes = 0;
  private extra = 0;

  constructor(
    private readonly ws: WebSocket,
    readonly conn: number,
    private readonly limits: WsLimits,
    private readonly eventsSince: (sessionId: string, seq: number) => { events: HistoryEvent[] | null; lastSeq: number } | null,
    private readonly log: ScopedLogger,
  ) {}

  get isLagging() {
    return this.lagging;
  }

  private open() {
    return this.ws.readyState === this.ws.OPEN;
  }

  /** إرسال مباشر (ردود على طلبات هذا الاتصال، وما يمر بالبث) */
  sendNow(event: ServerEvent, data = JSON.stringify(event)) {
    if (!this.open()) return;
    if (isSequenced(event)) this.sent.set(event.sessionId, Math.max(this.sent.get(event.sessionId) ?? 0, event.seq));
    this.ws.send(data);
  }

  /** حدث من البث */
  deliver(event: ServerEvent, data: string) {
    if (!this.open()) return;
    if (!this.ready && isSequenced(event)) {
      this.skipped.add(event.sessionId);
      return;
    }
    if (!this.lagging) {
      if (isSequenced(event)) {
        // وصل قبل كذا (إعادة سبقت البث)؛ ما نكرره
        if ((this.sent.get(event.sessionId) ?? 0) >= event.seq) return;
        this.sent.set(event.sessionId, event.seq);
      }
      this.ws.send(data);
      if (this.ws.bufferedAmount > this.limits.highWater) this.startLag();
      return;
    }
    if (isSequenced(event)) {
      this.skipped.add(event.sessionId);
      return;
    }
    this.defer(event, data.length);
  }

  /** بداية الجلسة لهذا الاتصال: أحداثها لين lastSeq وصلته (أو بيطلبها بالسجل) */
  baseline(sessionId: string, lastSeq: number) {
    if (!this.sent.has(sessionId)) this.sent.set(sessionId, lastSeq);
  }

  /** الواجهة فتحت الجلسة (سجل كامل لين lastSeq) */
  loaded(sessionId: string, lastSeq: number) {
    this.watched.add(sessionId);
    this.sent.set(sessionId, lastSeq);
  }

  /**
   * resume: يعيد أحداث الجلسة بعد lastSeq ثم «resumed». متزامن، فأي حدث حي بعده يوصل بعده بالترتيب.
   * false = ما نقدر نسد الفجوة (أرسلنا resync)
   */
  resume(sessionId: string, lastSeq: number): boolean {
    const r = this.eventsSince(sessionId, lastSeq);
    if (!r) return false;
    this.watched.add(sessionId);
    if (!r.events) {
      this.sent.set(sessionId, r.lastSeq);
      this.skipped.delete(sessionId);
      this.sendNow({ type: "resync", sessionId });
      return false;
    }
    this.sent.set(sessionId, lastSeq);
    this.skipped.delete(sessionId);
    for (const e of r.events) this.sendNow(e);
    this.sent.set(sessionId, Math.max(this.sent.get(sessionId) ?? 0, r.lastSeq));
    this.sendNow({ type: "resumed", sessionId, lastSeq: r.lastSeq });
    return true;
  }

  /** أول أمر من الاتصال (أو مهلة): أحداث الجلسات المحجوزة من آخر seq، وبعدها البث الحي */
  markReady() {
    if (this.ready) return;
    this.ready = true;
    if (!this.lagging) this.replaySkipped();
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private defer(event: ServerEvent, bytes: number) {
    const key = snapshotKey(event);
    if (key) {
      const prev = this.pending.get(key);
      if (prev) this.pending.delete(key);
      this.pending.set(key, event);
      return;
    }
    if (event.type === "terminal-output") {
      const k = `terminal-output:${event.terminalId}`;
      const prev = this.pending.get(k) as Extract<ServerEvent, { type: "terminal-output" }> | undefined;
      const data = ((prev?.data ?? "") + event.data).slice(-MAX_TERMINAL_COALESCE);
      // يبقى بمكانه الأول (قبل أي terminal-exit بعده)
      this.pending.set(k, { type: "terminal-output", terminalId: event.terminalId, data });
      return;
    }
    this.pendingBytes += bytes;
    this.pending.set(`#${++this.extra}`, event);
    if (this.pendingBytes > this.limits.maxPendingBytes) {
      this.log.warn("اتصال متأخر تجاوز حد المؤجّل؛ قطعناه ليرجع ويكمّل", { data: { conn: this.conn, bytes: this.pendingBytes } });
      this.ws.terminate();
    }
  }

  private startLag() {
    this.lagging = true;
    this.lagStart = Date.now();
    this.log.info("اتصال متأخر؛ وقّفنا البث الحي عنه", { data: { conn: this.conn, buffered: this.ws.bufferedAmount } });
    this.timer ??= setInterval(() => this.check(), this.limits.drainCheckMs);
  }

  private check() {
    if (!this.open()) return this.close();
    if (this.ws.bufferedAmount <= this.limits.lowWater) return this.catchUp();
    if (Date.now() - this.lagStart > this.limits.maxLagMs) {
      this.log.warn("اتصال بقي متأخر فوق المهلة؛ قطعناه ليرجع ويكمّل", { data: { conn: this.conn, buffered: this.ws.bufferedAmount } });
      this.close();
      this.ws.terminate();
    }
  }

  /** أحداث الجلسات اللي فاتته من آخر seq انرسل له (resync لو الفجوة ما تنسد)؛ يرجع كم حدث انعاد */
  private replaySkipped(): number {
    let replayed = 0;
    for (const sessionId of this.skipped) {
      const r = this.eventsSince(sessionId, this.sent.get(sessionId) ?? 0);
      if (!r) continue;
      if (!r.events) {
        this.sent.set(sessionId, r.lastSeq);
        this.sendNow({ type: "resync", sessionId });
        continue;
      }
      for (const e of r.events) this.sendNow(e);
      replayed += r.events.length;
    }
    this.skipped.clear();
    return replayed;
  }

  /** فضى المخزن: أحداث الجلسات من آخر seq، ثم المؤجّل بترتيبه، ويرجع حي */
  private catchUp() {
    this.close();
    const replayed = this.ready ? this.replaySkipped() : 0;
    const deferred = this.pending.size;
    for (const e of this.pending.values()) this.sendNow(e);
    this.pending.clear();
    this.pendingBytes = 0;
    this.lagging = false;
    this.log.info("لحق الاتصال المتأخر؛ رجع البث الحي", { data: { conn: this.conn, replayed, deferred, lagMs: Date.now() - this.lagStart } });
    if (this.ws.bufferedAmount > this.limits.highWater) this.startLag();
  }
}
