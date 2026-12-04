import { useEffect, useRef } from "react";
import type { SessionInfo } from "@kecode/shared";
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

export const tabTitle = (count: number) => (count > 0 ? `(${count}) ${BASE_TITLE}` : BASE_TITLE);

/**
 * التنبيهات: صوت لما توصل بطاقة موافقة أو سؤال، وصوت أخف لما يخلص دور جلسة (بحد صوت واحد كل ثانيتين)،
 * وإشعار متصفح لما النافذة مو ظاهرة، وعدد الطلبات المعلّقة في عنوان التبويب.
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

  // دور خلص: الجلسة كانت تعمل أو تنتظر، وصارت جاهزة أو خطأ
  useEffect(() => {
    let done = false;
    for (const s of sessions) {
      const before = prevStatus.current.get(s.id);
      if (before && isBusy(before) && !isBusy(s.status) && !lost[s.id]) done = true;
      prevStatus.current.set(s.id, s.status);
    }
    if (done) sound("done");
  }, [sessions]); // eslint-disable-line react-hooks/exhaustive-deps

  return { count };
}
