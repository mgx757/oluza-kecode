import { useEffect, useRef } from "react";
import { prOutcome, type SessionInfo } from "@kecode/shared";
import { createSoundGate, playTone, showNotification, type AlertKind, type AlertSettings } from "./alerts";
import { isBusy } from "./sessionUi";
import type { FeedItem } from "./useServer";
import { composerText as tx } from "./composerLocale";

export const BASE_TITLE = "Kecode";

type DecisionItem = Extract<FeedItem, { kind: "edit" | "request" | "question" }>;
const isPending = (it: FeedItem): it is DecisionItem => (it.kind === "edit" || it.kind === "request" || it.kind === "question") && it.state === "pending";

/** نوع الطلب بكلمات قصيرة (في الإشعار) */
export function requestLabel(it: DecisionItem): string {
  if (it.kind === "question") return tx("سؤال من الوكيل ينتظر إجابتك", "A question from the agent is waiting for your answer");
  if (it.kind === "request") return tx(`يطلب تشغيل ${it.request.tool}`, `Wants to run ${it.request.tool}`);
  const n = 1 + (it.edit.more?.length ?? 0);
  return n === 1 ? tx("يطلب تعديل ملف", "Wants to edit a file") : tx(`يطلب تعديل ${n} ملفات`, `Wants to edit ${n} files`);
}

/**
 * عدد الطلبات المعلّقة لعنوان التبويب. جلسة تنتظر وسجلها ما انحمّل (ما انفتحت) نحسبها طلباً واحداً على الأقل.
 */
export function pendingCount(sessions: SessionInfo[], feeds: Record<string, FeedItem[]>, lost: Record<string, true>): number {
  let n = 0;
  for (const s of sessions) {
    if (lost[s.id]) continue;
    const inFeed = (feeds[s.id] ?? []).filter(isPending).length;
    const waiting = s.status === "awaiting-approval" || s.status === "awaiting-answer";
    n += Math.max(inFeed, waiting ? 1 : 0);
  }
  return n;
}

const isWaiting = (st: SessionInfo["status"]) => st === "awaiting-approval" || st === "awaiting-answer";

/** إشعار جلسة تنتظرك وسجلها مو محمّل (ما نعرف تفاصيل الطلب) */
export const waitingLabel = (s: SessionInfo) =>
  s.status === "awaiting-answer" ? tx("سؤال من الوكيل ينتظر إجابتك", "A question from the agent is waiting for your answer") : tx("طلب ينتظر موافقتك", "A request is waiting for your approval");

/** إشعار نهاية الدور */
export const finishedLabel = (s: SessionInfo) => (s.limitHit ? tx("وقف عند سقف التكلفة أو الوقت", "Stopped at the cost or time limit") : s.status === "error" ? tx("توقف الدور بخطأ", "The turn stopped with an error") : tx("خلص الدور", "Finished its turn"));

/**
 * تغيّرات الحالة اللي تستاهل تنبيه (ويحدّث prev): finished = دور خلص؛ waiting = جلسة سجلها مو محمّل صارت تنتظرك
 * (الجلسة المحمّلة تنبّه من بطاقتها في feeds). أول ظهور للجلسة ما ينبّه.
 */
export function statusAlerts(prev: Map<string, SessionInfo["status"]>, sessions: SessionInfo[], feeds: Record<string, FeedItem[]>, lost: Record<string, true>) {
  const finished: SessionInfo[] = [];
  const waiting: SessionInfo[] = [];
  for (const s of sessions) {
    const before = prev.get(s.id);
    // الإصلاح التلقائي شغّال: نهاية الدور مو نهاية الشغل، فننبّه لما تخلص الحلقة كلها
    const status = s.fix && s.status === "idle" ? "running" : s.status;
    prev.set(s.id, status);
    if (!before || lost[s.id] || before === status) continue;
    if (isBusy(before) && !isBusy(status)) finished.push(s);
    else if (isWaiting(status) && !feeds[s.id]) waiting.push(s);
  }
  return { finished, waiting };
}

/** إشعار دور ساكت */
export const quietLabel = () => tx("ما وصل منه شي لفترة. ممكن يكون معلّق", "No activity for a while. It may be stuck");

/** جلسات سكت دورها الحين (ويحدّث prev). كل سكتة تنبّه مرة وحدة، وأول ظهور للجلسة ما ينبّه */
export function quietAlerts(prev: Map<string, number | null>, sessions: SessionInfo[], lost: Record<string, true>): SessionInfo[] {
  const out: SessionInfo[] = [];
  for (const s of sessions) {
    const before = prev.get(s.id);
    const now = s.quietSince ?? null;
    prev.set(s.id, now);
    if (before !== undefined && now !== null && now !== before && !lost[s.id]) out.push(s);
  }
  return out;
}

/** جلسات طلعت نتيجة فحوص طلب دمجها الحين (ويحدّث prev). أول ظهور للجلسة ما ينبّه */
export function prAlerts(prev: Map<string, ReturnType<typeof prOutcome>>, sessions: SessionInfo[], lost: Record<string, true>): SessionInfo[] {
  const out: SessionInfo[] = [];
  for (const s of sessions) {
    const before = prev.get(s.id);
    const now = prOutcome(s.workspace?.pr?.status);
    prev.set(s.id, now);
    if (before !== undefined && now && now !== before && !lost[s.id]) out.push(s);
  }
  return out;
}

export const prLabel = (s: SessionInfo) =>
  prOutcome(s.workspace?.pr?.status) === "failed" ? tx("فشلت فحوص طلب الدمج", "Pull request checks failed") : tx("نجحت فحوص طلب الدمج", "Pull request checks passed");

export const tabTitle = (count: number) => (count > 0 ? `(${count}) ${BASE_TITLE}` : BASE_TITLE);

/**
 * التنبيهات: صوت لما توصل بطاقة موافقة أو سؤال، وصوت أخف لما يخلص دور جلسة (بحد صوت واحد كل ثانيتين)،
 * وإشعار متصفح لما النافذة مو ظاهرة (طلب جديد، أو دور خلص، أو جلسة في الخلفية صارت تنتظرك)، وعدد الطلبات المعلّقة في عنوان التبويب.
 */
export function useAlerts(opts: {
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  settings: AlertSettings;
  titleOf: (s: SessionInfo) => string;
  onOpenSession: (id: string) => void;
}) {
  const { sessions, feeds, lost, settings } = opts;
  const gate = useRef(createSoundGate());
  /** طلبات نبّهنا عليها (كل طلب مرة وحدة) */
  const seen = useRef(new Set<string>());
  const prevStatus = useRef(new Map<string, SessionInfo["status"]>());
  const prevQuiet = useRef(new Map<string, number | null>());
  const prevPr = useRef(new Map<string, ReturnType<typeof prOutcome>>());
  const latest = useRef(opts);
  latest.current = opts;

  const sound = (kind: AlertKind) => {
    const s = latest.current.settings;
    // الإيقاف ما يستهلك البوابة
    if (s.sound && gate.current.allow()) playTone(kind, s.volume);
  };

  const count = pendingCount(sessions, feeds, lost);
  useEffect(() => {
    document.title = tabTitle(count);
  }, [count]);

  // طلبات جديدة: صوت واحد للدفعة كلها، وإشعار لكل جلسة لو النافذة مو ظاهرة
  useEffect(() => {
    const fresh: { sessionId: string; item: DecisionItem }[] = [];
    for (const [sessionId, feed] of Object.entries(feeds)) {
      if (lost[sessionId]) continue;
      for (const it of feed) {
        if (!isPending(it) || seen.current.has(it.key)) continue;
        seen.current.add(it.key);
        fresh.push({ sessionId, item: it });
      }
    }
    if (!fresh.length) return;
    sound("request");
    const { settings: s, sessions: list, titleOf, onOpenSession } = latest.current;
    if (!s.notify || document.visibilityState === "visible") return;
    const notified = new Set<string>();
    for (const { sessionId, item } of fresh) {
      if (notified.has(sessionId)) continue;
      notified.add(sessionId);
      const session = list.find((x) => x.id === sessionId);
      const many = fresh.filter((f) => f.sessionId === sessionId).length;
      showNotification(session ? titleOf(session) : BASE_TITLE, many > 1 ? tx(`${many} طلبات تنتظرك`, `${many} requests are waiting for you`) : requestLabel(item), `kecode-${sessionId}`, () => onOpenSession(sessionId));
    }
  }, [feeds]); // eslint-disable-line react-hooks/exhaustive-deps

  // دور خلص: الجلسة كانت تعمل أو تنتظر، وصارت جاهزة أو خطأ.
  // وجلسة سجلها مو محمّل (مهمة في الخلفية) صارت تنتظر موافقة: بطاقتها ما توصل feeds، فالتنبيه من حالتها
  useEffect(() => {
    const { finished, waiting } = statusAlerts(prevStatus.current, sessions, feeds, lost);
    const quiet = quietAlerts(prevQuiet.current, sessions, lost);
    const prs = prAlerts(prevPr.current, sessions, lost);
    if (!finished.length && !waiting.length && !quiet.length && !prs.length) return;
    sound(waiting.length || quiet.length || prs.some((s) => prOutcome(s.workspace?.pr?.status) === "failed") ? "request" : "done");
    const { settings: st, titleOf, onOpenSession } = latest.current;
    if (!st.notify || document.visibilityState === "visible") return;
    for (const s of waiting) showNotification(titleOf(s), waitingLabel(s), `kecode-${s.id}`, () => onOpenSession(s.id));
    for (const s of quiet) showNotification(titleOf(s), quietLabel(), `kecode-${s.id}`, () => onOpenSession(s.id));
    for (const s of prs) showNotification(titleOf(s), prLabel(s), `kecode-pr-${s.id}`, () => onOpenSession(s.id));
    for (const s of finished) showNotification(titleOf(s), finishedLabel(s), `kecode-${s.id}`, () => onOpenSession(s.id));
  }, [sessions]); // eslint-disable-line react-hooks/exhaustive-deps

  return { count };
}
