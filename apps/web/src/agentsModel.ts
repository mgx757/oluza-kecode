import { APPROVAL_MODE_LABEL, type SessionInfo } from "@seework/shared";
import type { FeedItem } from "./useServer";
import { pendingOf } from "./projectsModel";
import { engineName, isBusy, sessionStatus, type StatusKind } from "./sessionUi";

/** بيانات لوحة الوكلاء (بدون React): صف لكل جلسة من جلسات المشروع، وآخر مخرجاتها */

const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const lastLine = (t: string) => t.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
const firstLine = (t: string) => t.split("\n").map((l) => l.trim()).find(Boolean) ?? "";

/** نص سطر واحد لبند من السجل (null = ما يُعرض كمخرجات) */
export function feedLine(it: FeedItem): string | null {
  switch (it.kind) {
    case "assistant":
      return lastLine(it.text) || null;
    case "tool":
      return `${it.tool}: ${it.summary}`;
    case "error":
    case "notice":
      return firstLine(it.text) || null;
    default:
      return null;
  }
}

/** آخر سطر مخرجات في السجل */
export function lastOutputLine(feed: FeedItem[] | undefined): string {
  for (let i = (feed?.length ?? 0) - 1; i >= 0; i--) {
    const l = feedLine(feed![i]);
    if (l) return clip(l);
  }
  return "";
}

/** المهمة الحالية: مهمة الجلسة، وإلا أول سطر من آخر طلب للمستخدم */
export function currentTask(s: SessionInfo, feed: FeedItem[] | undefined): string {
  if (s.task) return s.task.title;
  const u = [...(feed ?? [])].reverse().find((f): f is Extract<FeedItem, { kind: "user" }> => f.kind === "user");
  return u ? clip(firstLine(u.text), 100) : "";
}

export interface AgentRow {
  id: string;
  title: string;
  engine: string;
  engineLabel: string;
  modeLabel: string;
  protectedMode: boolean;
  status: { label: string; kind: StatusKind };
  task: string;
  last: string;
  pending: number;
  /** زر «إيقاف» يشتغل فقط والدور شغّال */
  canStop: boolean;
}

export function agentRows(sessions: SessionInfo[], feeds: Record<string, FeedItem[]>, lost: Record<string, true>, titleOf: (s: SessionInfo) => string): AgentRow[] {
  return [...sessions]
    .sort((a, b) => b.lastActivity - a.lastActivity)
    .map((s) => ({
      id: s.id,
      title: titleOf(s),
      engine: s.engine,
      engineLabel: engineName(s.engine),
      modeLabel: APPROVAL_MODE_LABEL[s.approvalMode ?? "manual"],
      protectedMode: s.approvalMode === "protected",
      status: sessionStatus(s, !!lost[s.id]),
      task: currentTask(s, feeds[s.id]),
      last: lastOutputLine(feeds[s.id]),
      pending: pendingOf(s, feeds[s.id]),
      canStop: isBusy(s.status) && !lost[s.id],
    }));
}

/** آخر n سطر مخرجات (للعرض الحي جنباً إلى جنب) */
export function liveTail(feed: FeedItem[] | undefined, n = 40): { key: string; kind: FeedItem["kind"]; text: string }[] {
  const out: { key: string; kind: FeedItem["kind"]; text: string }[] = [];
  for (const it of feed ?? []) {
    const l = feedLine(it);
    if (l) out.push({ key: it.key, kind: it.kind, text: clip(l, 400) });
  }
  return out.slice(-n);
}

// ---------------------------------------------------------------- اللوحة السفلية (من سجل الجلسة الموجود)

export interface LogLine {
  key: string;
  kind: FeedItem["kind"];
  text: string;
}

/** سجل الجلسة: رسائل المستخدم والوكيل والأدوات والتنبيهات والأخطاء */
export function sessionLog(feed: FeedItem[] | undefined): LogLine[] {
  const out: LogLine[] = [];
  for (const it of feed ?? []) {
    if (it.kind === "user") out.push({ key: it.key, kind: it.kind, text: `> ${clip(firstLine(it.text), 400)}` });
    else if (it.kind === "assistant") out.push({ key: it.key, kind: it.kind, text: clip(it.text.trim(), 2000) });
    else {
      const l = feedLine(it);
      if (l) out.push({ key: it.key, kind: it.kind, text: clip(l, 400) });
    }
  }
  return out;
}

const TEST_CMD = /\b(vitest|jest|pytest|mocha|playwright|cargo test|go test|(pnpm|npm|yarn|bun)( run)? test|test)\b/i;

/** أمر shell انتهى: رمز الخروج والمدة والمخرجات */
export interface CommandRun {
  key: string;
  command: string;
  ok: boolean;
  /** رمز الخروج؛ null = المحرّك ما بلّغ به */
  exitCode: number | null;
  durationMs: number;
  output: string;
  truncated: boolean;
}

const asRun = (it: Extract<FeedItem, { kind: "command" }>): CommandRun => ({
  key: it.key,
  command: it.command,
  ok: !it.failed && it.exitCode === 0,
  exitCode: it.exitCode,
  durationMs: it.durationMs,
  output: it.output,
  truncated: !!it.truncated,
});

const commandItems = (feed: FeedItem[] | undefined) => (feed ?? []).filter((it): it is Extract<FeedItem, { kind: "command" }> => it.kind === "command");

/** أوامر الاختبار المنتهية (نجاح/فشل بحسب رمز الخروج) */
export function testCommands(feed: FeedItem[] | undefined): CommandRun[] {
  return commandItems(feed).filter((it) => TEST_CMD.test(it.command)).map(asRun);
}

/** كل الأوامر اللي فشلت (رمز خروج غير صفر، أو المحرّك بلّغ بفشل) */
export function failedCommands(feed: FeedItem[] | undefined): CommandRun[] {
  return commandItems(feed).map(asRun).filter((r) => !r.ok);
}

/** «1.2ث» أو «850م.ث» */
export const formatDuration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}ث` : `${Math.round(ms)}م.ث`);

/** تشغيلات الاختبار القديمة: أوامر الأدوات اللي شكلها اختبار (سجلات قبل ما نحفظ المخرجات؛ نعرض الأمر نفسه) */
export function testRuns(feed: FeedItem[] | undefined): LogLine[] {
  // الجلسة فيها نتائج أوامر: الأفضل منها (testCommands) بدل تكرار نفس التشغيل كسطر بلا نتيجة
  if (commandItems(feed).length) return [];
  return (feed ?? []).filter((it): it is Extract<FeedItem, { kind: "tool" }> => it.kind === "tool" && TEST_CMD.test(it.summary)).map((it) => ({ key: it.key, kind: it.kind, text: `${it.tool}: ${it.summary}` }));
}

/** الأخطاء المبلَّغ عنها في السجل */
export function reportedErrors(feed: FeedItem[] | undefined): LogLine[] {
  return (feed ?? []).filter((it): it is Extract<FeedItem, { kind: "error" }> => it.kind === "error").map((it) => ({ key: it.key, kind: it.kind, text: it.text }));
}
