import { ENGINES, requestCommand, requestPath, requestRisks, riskLevel, type SessionInfo } from "@kecode/shared";
import { isReadTool, isSearchTool } from "./chatModel";
import { diffCounts } from "./DiffView";
import { unusableReason } from "./sessionUi";
import type { FeedItem } from "./useServer";
import type { CardStatus } from "./parallelQuery";

export * from "./parallelQuery";

/**
 * «الجلسات المتوازية» كغرفة تحكّم (بدون React، تُختبر لوحدها):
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

/** ملخص الطلب المعلّق للبطاقة: الأداة والهدف ومستوى الخطر (نفس مصنّف بطاقة الموافقة) */
export function pendingSummary(item: Exclude<PendingItem, { kind: "question" }>, cwd: string): { tool: string; target: string; risk: "danger" | "outside" | null } {
  if (item.kind === "edit") {
    const files = [item.edit, ...(item.edit.more ?? [])];
    return { tool: item.edit.tool, target: files.length > 1 ? `${item.edit.filePath} +${files.length - 1}` : item.edit.filePath, risk: null };
  }
  const r = item.request;
  return { tool: r.tool, target: requestCommand(r) ?? requestPath(r) ?? JSON.stringify(r.input), risk: riskLevel(requestRisks(r, cwd)) };
}

export type EventRow =
  | { key: string; type: "edit"; path: string; added?: number; removed?: number }
  | { key: string; type: "command"; command: string; ok?: boolean }
  | { key: string; type: "read"; text: string }
  | { key: string; type: "tool"; text: string }
  | { key: string; type: "question"; text: string }
  | { key: string; type: "text"; text: string };

/** سطر حدث مختصر من عنصر السجل، أو null لو ما يُعرض في الشريط الحي */
function toRow(it: FeedItem, withText: boolean): EventRow | null {
  switch (it.kind) {
    case "edit": {
      const f = it.edit;
      const c = f.truncated ? f.truncated : f.raw === undefined ? diffCounts(f.before, f.after) : undefined;
      return { key: it.key, type: "edit", path: f.filePath, added: c?.added, removed: c?.removed };
    }
    case "request": {
      const cmd = requestCommand(it.request);
      if (cmd) return { key: it.key, type: "command", command: cmd };
      const target = requestPath(it.request) ?? it.request.tool;
      return { key: it.key, type: isReadTool(it.request.tool) || isSearchTool(it.request.tool) ? "read" : "tool", text: target };
    }
    case "command":
      return { key: it.key, type: "command", command: it.command, ok: !(it.failed || (it.exitCode !== null && it.exitCode !== 0)) };
    case "tool":
      return { key: it.key, type: isReadTool(it.tool) || isSearchTool(it.tool) ? "read" : "tool", text: it.summary || it.tool };
    case "question":
      return { key: it.key, type: "question", text: it.questions[0]?.question ?? "" };
    case "assistant":
      return withText ? { key: it.key, type: "text", text: it.text } : null;
    default:
      return null;
  }
}

/**
 * آخر n أحداث. أمر انطلب ثم انتهى (command-result بعد طلبه) يندمج في سطر واحد بنتيجته ✓/✗.
 * withText: يضم ردود المساعد (عمود «جنباً إلى جنب»).
 */
export function lastEvents(feed: FeedItem[] | undefined, n: number, withText = false): EventRow[] {
  const rows: EventRow[] = [];
  for (const it of feed ?? []) {
    const row = toRow(it, withText);
    if (!row) continue;
    const prev = rows[rows.length - 1];
    if (row.type === "command" && row.ok !== undefined && prev?.type === "command" && prev.ok === undefined && prev.command === row.command) {
      rows[rows.length - 1] = { ...prev, ok: row.ok };
      continue;
    }
    rows.push(row);
  }
  return rows.slice(-n);
}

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

// ---------------------------------------------------------------- نصوص

/** يقص المسار من الوسط: بداية ونهاية المسار تبقى ظاهرة */
export function truncateMiddle(s: string, max = 44): string {
  if (s.length <= max) return s;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.35);
  return `${s.slice(0, head)}…${s.slice(s.length - (keep - head))}`;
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
