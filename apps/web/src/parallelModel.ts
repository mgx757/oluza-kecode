import { ENGINES, type SessionInfo } from "@seework/shared";
import { unusableReason } from "./sessionUi";
import type { FeedItem } from "./useServer";
import type { CardStatus } from "./parallelQuery";

export * from "./parallelQuery";

/**
 * «الجلسات» (بدون React، تُختبر لوحدها):
 * الحالة المعروضة لكل بطاقة، الترتيب، آخر الأحداث، الطلب المعلّق، واستعلام الرابط (العرض والمرشّحات).
 */

/** حالة البطاقة: run يعمل، wait ينتظرك، idle جاهز (ما بدأ)، done اكتمل، failed فشل، stopped أُوقف */
export const CARD_STATUS_LABEL: Record<CardStatus, string> = { wait: "تنتظرك", run: "يعمل", idle: "جاهز", done: "اكتمل", failed: "فشل", stopped: "أُوقف" };
export const CARD_STATUS_TONE: Record<CardStatus, "accent" | "warning" | "neutral" | "success" | "danger"> = { run: "accent", wait: "warning", idle: "neutral", done: "success", failed: "danger", stopped: "neutral" };
/** ترتيب الشبكة: تنتظرك ← يعمل ← جاهز ← اكتمل ← فشل (أُوقف مع الجاهز) */
const ORDER: Record<CardStatus, number> = { wait: 0, run: 1, idle: 2, stopped: 2, done: 3, failed: 4 };

export function cardStatus(s: SessionInfo, feed: FeedItem[] | undefined, lost: boolean): CardStatus {
  if (lost || s.workspace?.missing || s.status === "error") return "failed";
  if (s.status === "awaiting-approval" || s.status === "awaiting-answer" || pendingItems(feed).length) return "wait";
  if (s.status === "running") return "run";
  if (unusableReason(s)) return "done";
  // آخر علامة نهاية دور: turn = اكتمل، error = فشل، رسالة مستخدم بلا turn بعدها والجلسة واقفة = أُوقفت
  for (let i = (feed?.length ?? 0) - 1; i >= 0; i--) {
    const k = feed![i].kind;
    if (k === "turn") return "done";
    if (k === "error") return "failed";
    if (k === "user") return "stopped";
  }
  return "idle";
}

export function sortSessions<T extends { status: CardStatus; session: SessionInfo }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.session.lastActivity - a.session.lastActivity);
}

// ---------------------------------------------------------------- الطلبات المعلّقة والأحداث

export type PendingItem = Extract<FeedItem, { kind: "edit" | "request" | "question" }>;

export const pendingItems = (feed: FeedItem[] | undefined): PendingItem[] =>
  (feed ?? []).filter((f): f is PendingItem => (f.kind === "edit" || f.kind === "request" || f.kind === "question") && f.state === "pending");

/** عدد الملفات المتغيّرة: من لوحة التغييرات لو انجابت، وإلا من التعديلات الموافق عليها وأوامر shell في السجل */
export function changedCount(feed: FeedItem[] | undefined, fromChanges?: number): number {
  if (fromChanges !== undefined) return fromChanges;
  const paths = new Set<string>();
  for (const it of feed ?? []) {
    if (it.kind === "edit" && it.state === "approved") [it.edit, ...(it.edit.more ?? [])].forEach((f) => paths.add(f.filePath));
    if (it.kind === "shell" && !it.undo?.ok) it.files.forEach((f) => paths.add(f.path));
  }
  return paths.size;
}

export function duration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return "أقل من دقيقة";
  if (m < 60) return `${m} د`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} س ${m % 60} د` : `${h} س`;
}

const startOfDay = (now: number) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** تكلفة اليوم: محرّكات الدولار (Claude) للجلسات اللي نشطت اليوم؛ subscription = فيه جلسة اشتراك (Codex) نشطت اليوم */
export function todayCost(sessions: SessionInfo[], now = Date.now()): { usd: number; subscription: boolean } {
  const from = startOfDay(now);
  let usd = 0;
  let subscription = false;
  for (const s of sessions) {
    if (s.lastActivity < from) continue;
    if (ENGINES.find((e) => e.id === s.engine)?.reportsCost === false) subscription = true;
    else usd += s.usage.costUsd ?? 0;
  }
  return { usd, subscription };
}
