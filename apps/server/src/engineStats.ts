import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { classifyEngineError, type CheckRun, type Engine, type EngineStats } from "@kecode/shared";
import { userDataDir } from "./datadir.js";
import type { Session } from "./session.js";
import { sessionsDir } from "./store.js";

/**
 * إحصائيات المحرّكات: سطر لكل دور خلص، ولأول فحص بعده، ولكل دمج
 * (<مجلد البيانات>/engine-stats.jsonl). مستقل عن سجلات الجلسات، فحذف المحادثة ما ينقص الأرقام.
 * فيه المحرّك والنتيجة والوقت والتكلفة بس، بدون نص الرسائل أو أسماء المشاريع.
 */

/** blocked: وقف لسبب مو من شغل المحرّك (حد الاشتراك، الدخول، الشبكة…) */
type Outcome = "ok" | "failed" | "blocked" | "stopped";
type StatRecord =
  | { at: number; engine: Engine; kind: "turn"; outcome: Outcome; ms: number; costUsd?: number }
  | { at: number; engine: Engine; kind: "checks"; ok: boolean }
  | { at: number; engine: Engine; kind: "merge" };

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 90;
const PRUNE_BYTES = 1024 * 1024;
export const STAT_DAYS = [7, 30] as const;

const statsFile = () => path.join(userDataDir(), "engine-stats.jsonl");

function readRecords(): StatRecord[] {
  let text: string;
  try {
    text = readFileSync(statsFile(), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    try {
      const r = JSON.parse(line) as StatRecord;
      return typeof r?.at === "number" && typeof r.engine === "string" ? [r] : [];
    } catch {
      return []; // سطر فاضي أو انقطع وسط الكتابة
    }
  });
}

/** عند بدء الخادم: يشيل الأقدم من 90 يوم لو كبر الملف */
export function pruneStats(now = Date.now()) {
  try {
    if (statSync(statsFile()).size < PRUNE_BYTES) return;
    const keep = readRecords().filter((r) => r.at >= now - KEEP_DAYS * DAY_MS);
    const tmp = `${statsFile()}.tmp`;
    writeFileSync(tmp, keep.map((r) => `${JSON.stringify(r)}\n`).join(""));
    renameSync(tmp, statsFile());
  } catch {
    // ما فيه ملف بعد، أو تعذّر التنظيف: نعيده في التشغيل الجاي
  }
}

function add(s: Session, record: StatRecord) {
  // جلسة بدون تخزين (أو بمجلد غير مجلد البيانات) ما تدخل الإحصائيات
  if (s.store?.dir !== sessionsDir()) return;
  try {
    mkdirSync(userDataDir(), { recursive: true });
    appendFileSync(statsFile(), `${JSON.stringify(record)}\n`);
  } catch (err) {
    s.log.warn("تعذّر حفظ إحصائيات المحرّك", { err });
  }
}

/** الدور الحالي: وقت العمل الفعلي (بدون انتظار المستخدم أو الشبكة) والتكلفة عند بدايته */
export interface TurnClock {
  ms: number;
  since: number | null;
  costStart: number;
}

/** مع كل تغيّر حالة */
export function trackTurnTime(s: Session) {
  const c = s.turnClock;
  if (c && c.since !== null) c.ms += Date.now() - c.since;
  if (c) c.since = null;
  if (s.turnStartedAt === null) {
    if (s.status !== "running" && !s.networkWait) s.turnClock = null;
    return;
  }
  if (s.status !== "running" || s.networkWait) return;
  s.turnClock ??= { ms: 0, since: null, costStart: s.usage.costUsd ?? 0 };
  s.turnClock.since = Date.now();
}

function outcomeOf(s: Session, error: { message?: string; code?: string } | null): Outcome {
  if (s.stopRequested) return "stopped";
  if (!error) return "ok";
  const kind = classifyEngineError(error.message ?? "", error.code);
  return !kind || kind === "unexpected_engine_error" ? "failed" : "blocked";
}

/** الدور خلص نهائياً (مو محاولة تنعاد بعد انقطاع الشبكة) */
export function recordTurn(s: Session, error: { message?: string; code?: string } | null, reportsCost: boolean) {
  const c = s.turnClock;
  if (!c) return;
  s.turnClock = null;
  const outcome = outcomeOf(s, error);
  const cost = reportsCost ? s.usage.costUsd : undefined;
  add(s, {
    at: Date.now(), engine: s.engine, kind: "turn", outcome,
    ms: c.ms + (c.since === null ? 0 : Date.now() - c.since),
    ...(cost !== undefined ? { costUsd: Math.max(0, cost - c.costStart) } : {}),
  });
  // نحسب الفحص بعد شغل المحرّك بس: مو بعد إيقافه، ولا إعادة فحص بدون دور جديد
  s.checksPending = outcome === "ok" && !s.planning;
}

export function recordDelegation(s: Session, r: { engine: Engine; ok: boolean; cancelled?: true; error?: string; durationMs: number }) {
  const kind = r.error ? classifyEngineError(r.error) : undefined;
  const outcome: Outcome = r.cancelled ? "stopped" : r.ok ? "ok" : !kind || kind === "unexpected_engine_error" ? "failed" : "blocked";
  add(s, { at: Date.now(), engine: r.engine, kind: "turn", outcome, ms: r.durationMs });
}

/** أول فحص بعد الدور. الفحص بعد الإصلاح التلقائي ما ينحسب: المقياس هل نجح من أول مرة */
export function recordChecks(s: Session, results: readonly CheckRun[], ok: boolean) {
  if (!s.checksPending) return;
  s.checksPending = false;
  // أمر ما اشتغل أصلاً (مو موجود أو انتهت مهلته) مو نتيجة على المحرّك
  if (s.fix || (!ok && !results.some((r) => !r.ok && r.code !== undefined))) return;
  add(s, { at: Date.now(), engine: s.engine, kind: "checks", ok });
}

export function recordMerge(s: Session) {
  add(s, { at: Date.now(), engine: s.engine, kind: "merge" });
}

/** لكل محرّك له شغل في المدة، والأكثر استخداماً أولاً */
export function engineStats(days: unknown, now = Date.now()): { days: number; engines: EngineStats[] } {
  const span = STAT_DAYS.find((d) => d === days) ?? 30;
  const by = new Map<Engine, EngineStats & { ms: number; cost: number; costTurns: number }>();
  for (const r of readRecords()) {
    if (r.at < now - span * DAY_MS || r.at > now) continue;
    let e = by.get(r.engine);
    if (!e) by.set(r.engine, (e = { engine: r.engine, ok: 0, failed: 0, blocked: 0, stopped: 0, checks: 0, checksPassed: 0, merged: 0, ms: 0, cost: 0, costTurns: 0 }));
    if (r.kind === "merge") e.merged++;
    else if (r.kind === "checks") {
      e.checks++;
      if (r.ok) e.checksPassed++;
    } else if (r.kind === "turn") {
      e[r.outcome]++;
      // المتوسطات من الأدوار اللي خلصت بس: الموقوف في نصه يقلّلها بالغلط
      if (r.outcome !== "ok") continue;
      e.ms += r.ms;
      if (r.costUsd !== undefined) {
        e.cost += r.costUsd;
        e.costTurns++;
      }
    }
  }
  const engines = [...by.values()].map(({ ms, cost, costTurns, ...e }) => ({
    ...e,
    ...(e.ok ? { avgMs: Math.round(ms / e.ok) } : {}),
    ...(costTurns ? { avgCostUsd: cost / costTurns } : {}),
  }));
  const used = (e: EngineStats) => e.ok + e.failed + e.blocked + e.stopped;
  return { days: span, engines: engines.sort((a, b) => used(b) - used(a) || a.engine.localeCompare(b.engine)) };
}
