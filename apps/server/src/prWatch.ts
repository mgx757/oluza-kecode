import { prOutcome, type PrCheck, type PrStatus, type SessionInfo } from "@seework/shared";
import { prAutoStep } from "./prAutoFix.js";
import { errorLines, type GhRunner } from "./pr.js";
import { scope } from "./log.js";
import type { Session } from "./session.js";

const log = scope("server");

/**
 * يتابع حالة طلب الدمج وفحوصه على GitHub بأداة gh حقت المستخدم، قراءة بس.
 * - الفحوص شغّالة أو الطلب جديد: كل 30 ثانية. خلصت: كل 5 دقايق (ممكن تنعاد من GitHub).
 * - يوقف لما يندمج الطلب أو ينقفل، أو تبقى المحادثة أسبوعين بدون نشاط.
 */
const TICK_MS = 10_000;
const FAST_MS = 30_000;
const SLOW_MS = 5 * 60_000;
/** GitHub ياخذ وقت لين يسجّل الفحوص بعد الرفع: «ما فيه فحوص» في البداية مو نتيجة نهائية */
const FRESH_MS = 10 * 60_000;
const IDLE_MS = 14 * 24 * 60 * 60_000;
/** أقل وقت بين طلبين لو المستخدم كرر «حدّث» */
const MIN_GAP_MS = 3_000;
const MAX_FAILED = 10;
const GH_TIMEOUT_MS = 30_000;

const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;
const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

interface RawCheck {
  name?: string;
  workflowName?: string;
  status?: string;
  conclusion?: string;
  detailsUrl?: string;
  startedAt?: string;
  /** StatusContext (خدمات قديمة مثل بعض أنظمة CI الخارجية) */
  context?: string;
  state?: string;
  targetUrl?: string;
}

/** رد gh pr view --json state,mergeable,statusCheckRollup */
export function parsePrStatus(json: string): PrStatus {
  const raw = JSON.parse(json) as { state?: unknown; mergeable?: unknown; statusCheckRollup?: unknown; headRefOid?: unknown };
  const state = raw.state === "MERGED" ? "merged" : raw.state === "CLOSED" ? "closed" : raw.state === "OPEN" ? "open" : null;
  if (!state) throw new Error("unexpected gh reply");
  // إعادة التشغيل تترك المحاولة القديمة في نفس الـ run: ناخذ الأحدث. نفس الاسم في run ثاني فحص لحاله
  const latest = new Map<string, RawCheck>();
  for (const c of Array.isArray(raw.statusCheckRollup) ? (raw.statusCheckRollup as RawCheck[]) : []) {
    const key = [c.workflowName, c.name ?? c.context, /\/runs\/(\d+)/.exec(c.detailsUrl ?? "")?.[1]].join("|");
    const old = latest.get(key);
    if (!old || (c.startedAt ?? "") >= (old.startedAt ?? "")) latest.set(key, c);
  }
  const status: PrStatus = { state, passed: 0, failed: 0, pending: 0, failures: [] };
  for (const c of latest.values()) {
    const old = c.context !== undefined;
    const running = old ? c.state === "PENDING" || c.state === "EXPECTED" : c.status !== "COMPLETED";
    if (running) status.pending++;
    else if (PASSED.has((old ? c.state : c.conclusion) ?? "")) status.passed++;
    else {
      status.failed++;
      const url = old ? c.targetUrl : c.detailsUrl;
      const check: PrCheck = { name: String(c.name ?? c.context ?? "?").slice(0, 200), ...(url && /^https:\/\//.test(url) ? { url } : {}) };
      if (status.failures.length < MAX_FAILED) status.failures.push(check);
    }
  }
  if (state === "open" && raw.mergeable === "CONFLICTING") status.conflicts = true;
  if (typeof raw.headRefOid === "string" && /^[0-9a-f]{40,64}$/.test(raw.headRefOid)) status.head = raw.headRefOid;
  return status;
}

export class PrWatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private ticking = false;
  /** لكل جلسة: الطلب اللي نتابعه، ومتى بدينا، وآخر طلب، والموعد الجاي */
  private readonly watched = new Map<string, { pr: object; since: number; last: number; due: number }>();

  constructor(private readonly ctx: { sessions: Map<string, Session>; gh: GhRunner; onOutcome?: (s: SessionInfo, outcome: "passed" | "failed") => void }, private readonly now: () => number = Date.now) {}

  start(tickMs = TICK_MS) {
    this.timer = setInterval(() => void this.tick(), tickMs);
    this.timer.unref();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** وحدة ورا الثانية، فما نفتح عمليات gh كثيرة مع بعض */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      for (const id of this.watched.keys()) if (!this.ctx.sessions.has(id)) this.watched.delete(id);
      for (const s of [...this.ctx.sessions.values()]) {
        if (this.stopped) return;
        const pr = s.workspace.pr;
        if (!pr || !s.hasActiveWorktree) continue;
        // بدون انتظار: الرفع ممكن يطوّل، وباقي الجلسات ما تنتظره
        if (pr.auto) void prAutoStep(s, this.ctx.gh);
        if (pr.status && pr.status.state !== "open") continue;
        if (this.now() - s.lastActivity > IDLE_MS) continue;
        if (this.now() >= this.entry(s, pr).due) await this.check(s);
      }
    } finally {
      this.ticking = false;
    }
  }

  /** المستخدم ضغط «حدّث» */
  async refresh(s: Session): Promise<void> {
    const pr = s.workspace.pr;
    if (!pr || !s.hasActiveWorktree || this.now() - this.entry(s, pr).last < MIN_GAP_MS) return;
    await this.check(s);
  }

  private entry(s: Session, pr: object) {
    const old = this.watched.get(s.id);
    // الطلب انفتح أو تحدّث من جديد (createPr يحط كائن جديد)
    if (old?.pr === pr) return old;
    const e = { pr, since: this.now(), last: 0, due: 0 };
    this.watched.set(s.id, e);
    return e;
  }

  private async check(s: Session): Promise<void> {
    const pr = s.workspace.pr!;
    const e = this.entry(s, pr);
    e.last = this.now();
    e.due = e.last + SLOW_MS;
    if (!PR_URL.test(pr.url)) return;
    let status: PrStatus | null = null;
    try {
      const r = await this.ctx.gh(["pr", "view", pr.url, "--json", "state,mergeable,statusCheckRollup,headRefOid"], { cwd: s.workspace.worktreePath!, timeoutMs: GH_TIMEOUT_MS });
      if (r.code !== 0) throw new Error(errorLines(r.stderr) || `gh exit ${r.code}`);
      status = parsePrStatus(r.stdout);
    } catch (err) {
      log.warn("تعذّر جلب حالة طلب الدمج", { sessionId: s.id, err });
    }
    // انفتح طلب جديد أو انحذفت المحادثة وإحنا ننتظر الرد
    if (this.stopped || s.closed || s.workspace.pr !== pr) return;
    if (status) {
      const fresh = this.now() - e.since < FRESH_MS && status.passed + status.failed === 0;
      if (status.pending || fresh) e.due = this.now() + FAST_MS;
    }
    // فشل الجلب: نبقي آخر حالة معروفة ونقول إنها ما تحدّثت
    const next: PrStatus = status ?? { ...(pr.status ?? { state: "open", passed: 0, failed: 0, pending: 0, failures: [] }), stale: true };
    if (JSON.stringify(next) === JSON.stringify(pr.status)) return;
    const before = prOutcome(pr.status);
    pr.status = next;
    s.saveMeta();
    s.emitLive({ type: "session", session: s.info() });
    const outcome = prOutcome(next);
    if (outcome && outcome !== before) this.ctx.onOutcome?.(s.info(), outcome);
  }
}
