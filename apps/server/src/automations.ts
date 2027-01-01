import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { AUTOMATION_EVENTS, AUTOMATION_PER_DAY, ENGINES, MAX_AUTOMATIONS, toApprovalMode, type AutomationEvent, type AutomationRule, type AutomationRun } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { localDate } from "./schedules.js";
import { normalizeModel } from "./sessionSupport.js";
import { MAX_TASK_DETAIL, TasksError } from "./tasks.js";
import { parseLimits } from "./workLimits.js";

/**
 * قواعد الأحداث لكل مشروع (<مجلد البيانات>/automations/<مفتاح المشروع>.json، مو في المستودع: ملف من المستودع ما يقدر
 * يشغّل وكيلاً على جهازك). هنا التخزين بس؛ المتابعة والتشغيل في automationWatch.ts
 */

/** since: اللي صار قبله ما ينحسب (الإضافة أو التكملة بعد إيقاف). handled: أحداث بدأت مهمتها. day: عددها اليوم */
export type StoredRule = AutomationRule & { since: number; handled: string[]; day?: { date: string; count: number }; /** vuln: وقت آخر فحص كامل، والثغرات اللي نعرفها (الأول يسجّلها بس) */ checkedAt?: number; seen?: string[] };

interface RulesFile {
  dir: string;
  rules: StoredRule[];
}

const MAX_HANDLED = 200;
const rulesDir = () => path.join(userDataDir(), "automations");
const fileFor = (scope: string) => path.join(rulesDir(), `${scope}.json`);

const isRule = (x: unknown): x is StoredRule => {
  const r = x as StoredRule;
  return !!r && typeof r.id === "string" && (AUTOMATION_EVENTS as readonly string[]).includes(r.event) && typeof r.since === "number" && Array.isArray(r.handled) && typeof r.perDay === "number";
};

function readFile(file: string): RulesFile | null {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as RulesFile;
    return typeof raw.dir === "string" && Array.isArray(raw.rules) ? { dir: raw.dir, rules: raw.rules.filter(isRule) } : null;
  } catch {
    return null;
  }
}

export const readRules = (scope: string): StoredRule[] => readFile(fileFor(scope))?.rules ?? [];

/** كل المشاريع اللي فيها قواعد، حتى اللي ما لها محادثة مفتوحة */
export function allRules(): Array<{ scope: string } & RulesFile> {
  let files: string[];
  try {
    files = readdirSync(rulesDir()).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return files.flatMap((f) => {
    const got = readFile(path.join(rulesDir(), f));
    return got?.rules.length ? [{ scope: f.slice(0, -5), ...got }] : [];
  });
}

function write(scope: string, dir: string, rules: StoredRule[]) {
  mkdirSync(rulesDir(), { recursive: true });
  atomicWriteFileSync(fileFor(scope), JSON.stringify({ dir, rules } satisfies RulesFile, null, 1));
}

export const publicRules = (scope: string): AutomationRule[] => readRules(scope).map(({ since: _s, handled: _h, day: _d, checkedAt: _c, seen: _v, ...r }) => r);

/** يضيف قاعدة أو يعدّلها (id). الجديدة، واللي رجعت من الإيقاف، تبدأ من الحين: ما تشتغل على القديم */
export function saveRule(scope: string, dir: string, input: unknown, now = Date.now()): StoredRule {
  const i = (input ?? {}) as Partial<Record<keyof AutomationRule, unknown>>;
  const rules = readRules(scope);
  const old = i.id === undefined ? undefined : rules.find((r) => r.id === i.id);
  if (i.id !== undefined && !old) throw new TasksError("القاعدة غير موجودة (ربما حُذفت من نافذة أخرى).");
  if (!old && rules.length >= MAX_AUTOMATIONS) throw new TasksError(`أقصى عدد ${MAX_AUTOMATIONS} قواعد في المشروع.`);
  const event = AUTOMATION_EVENTS.find((e) => e === i.event);
  if (!event) throw new TasksError("الحدث غير معروف.");
  const engine = ENGINES.find((e) => e.id === i.engine && e.available)?.id;
  if (!engine) throw new TasksError("المحرّك غير متاح.");
  if (toApprovalMode(i.approvalMode) !== "partial") throw new TasksError("المهمة التي تبدأ تلقائياً لا تقبل وضع «الوصول الكامل».");
  if (!Number.isInteger(i.perDay) || (i.perDay as number) < AUTOMATION_PER_DAY.min || (i.perDay as number) > AUTOMATION_PER_DAY.max) throw new TasksError(`يجب أن يكون حد اليوم من ${AUTOMATION_PER_DAY.min} إلى ${AUTOMATION_PER_DAY.max}.`);
  let model: string | undefined;
  // بدون الحقل (تعديل من الجوال أو إيقاف مؤقت) يبقى السقف السابق، والفاضي يشيله
  let limits = old?.limits;
  try {
    model = normalizeModel(i.model);
    if (i.limits !== undefined) limits = parseLimits(i.limits);
  } catch (err) {
    throw new TasksError((err as Error).message);
  }
  const detail = typeof i.detail === "string" ? i.detail.trim().slice(0, MAX_TASK_DETAIL) : "";
  const same = old && old.event === event && !old.paused;
  const next: StoredRule = {
    id: old?.id ?? randomUUID(),
    event,
    ...(detail ? { detail } : {}),
    engine,
    ...(model ? { model } : {}),
    approvalMode: "partial",
    lang: i.lang === "en" ? "en" : "ar",
    ...(i.forks === true && event === "pr" ? { forks: true as const } : {}),
    perDay: i.perDay as number,
    ...(limits && Object.keys(limits).length ? { limits } : {}),
    ...(i.paused === true ? { paused: true as const } : {}),
    createdAt: old?.createdAt ?? now,
    ...(old?.last && old.event === event ? { last: old.last } : {}),
    since: same ? old.since : now,
    handled: old?.event === event ? old.handled : [],
    ...(old?.day ? { day: old.day } : {}),
    ...(same && old.seen ? { seen: old.seen, ...(old.checkedAt ? { checkedAt: old.checkedAt } : {}) } : {}),
  };
  write(scope, dir, old ? rules.map((r) => (r.id === old.id ? next : r)) : [...rules, next]);
  return next;
}

export function deleteRule(scope: string, dir: string, id: unknown): void {
  write(scope, dir, readRules(scope).filter((r) => r.id !== id));
}

export const startedToday = (r: Pick<StoredRule, "day">, now: number): number => (r.day?.date === localDate(now) ? r.day.count : 0);

/**
 * يسجّل نتيجة. القاعدة ممكن تنحذف أو تتعدل أثناء البدء، فنقرأ الملف من جديد. error: null = ينشال.
 * claim = الحدث بدأت مهمته: ينكتب قبل البدء، فلو وقف SeeWork في النص ما يعيدها. يرجّع true لو تغيّر شي يشوفه المستخدم
 */
export function recordRule(scope: string, dir: string, id: string, patch: { claim?: string; charge?: true; last?: AutomationRun; error?: string | null; seen?: string[]; checkedAt?: number }, now = Date.now()): boolean {
  const rules = readRules(scope);
  const r = rules.find((x) => x.id === id);
  if (!r) return false;
  const before = JSON.stringify([r.last, r.error]);
  if (patch.claim !== undefined) {
    r.handled = [...r.handled.filter((k) => k !== patch.claim), patch.claim].slice(-MAX_HANDLED);
  }
  if (patch.claim !== undefined || patch.charge) {
    r.day = { date: localDate(now), count: startedToday(r, now) + 1 };
  }
  if (patch.last) r.last = patch.last;
  if (patch.seen) r.seen = patch.seen;
  if (patch.checkedAt) r.checkedAt = patch.checkedAt;
  if (patch.error === null) delete r.error;
  else if (patch.error !== undefined) r.error = patch.error;
  const seen = JSON.stringify([r.last, r.error]) !== before;
  if (seen || patch.claim !== undefined || patch.charge || patch.checkedAt) write(scope, dir, rules);
  return seen;
}

export const eventRules = (rules: readonly StoredRule[], events: readonly AutomationEvent[]) => rules.filter((r) => !r.paused && events.includes(r.event));
