import { useEffect, useRef } from "react";
import { inQuietHours, type SessionInfo } from "@seework/shared";
import { createSoundGate, playTone, showNotification, type AlertKind, type AlertSettings } from "./alerts";
import type { NotifTypes } from "./notificationsModel";
import { attentionNotice } from "./scheduleModel";
import { isBusy } from "./sessionUi";
import type { FeedItem, TaskAttention } from "./useServer";

export const BASE_TITLE = "SeeWork";

/** ساعات الهدوء (من الإعدادات): بدون صوت ولا إشعار سطح المكتب */
const quietNow = (s: AlertSettings & { quiet?: boolean; quietFrom?: string; quietTo?: string }) => !!s.quiet && inQuietHours(s.quietFrom ?? "", s.quietTo ?? "");

type DecisionItem = Extract<FeedItem, { kind: "edit" | "request" | "question" }>;
const isPending = (it: FeedItem): it is DecisionItem => (it.kind === "edit" || it.kind === "request" || it.kind === "question") && it.state === "pending";

/** نوع الطلب بكلمات قصيرة (في الإشعار) */
export function requestLabel(it: DecisionItem): string {
  if (it.kind === "question") return "سؤال من الوكيل ينتظر إجابتك";
  if (it.kind === "request") return `يطلب تشغيل ${it.request.tool}`;
  const n = 1 + (it.edit.more?.length ?? 0);
  return n === 1 ? "يطلب تعديل ملف" : `يطلب تعديل ${n} ملفات`;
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
  /** مهمة مجدولة وقفت على موافقة (من الخادم) */
  attention?: TaskAttention | null;
  /** أنواع التنبيهات المفعّلة (إعدادات «التنبيهات»)؛ المعطّل لا يصدر صوتاً ولا إشعار متصفح */
  types?: NotifTypes;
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
    if (quietNow(s)) return;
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
        const t = latest.current.types;
        if (t && !(it.kind === "question" ? t.questions : t.approvals)) continue;
        fresh.push({ sessionId, item: it });
      }
    }
    if (!fresh.length) return;
    sound("request");
    const { settings: s, sessions: list, titleOf, onOpenSession } = latest.current;
    if (!s.notify || quietNow(s) || document.visibilityState === "visible") return;
    const notified = new Set<string>();
    for (const { sessionId, item } of fresh) {
      if (notified.has(sessionId)) continue;
      notified.add(sessionId);
      const session = list.find((x) => x.id === sessionId);
      const many = fresh.filter((f) => f.sessionId === sessionId).length;
      showNotification(session ? titleOf(session) : BASE_TITLE, many > 1 ? `${many} طلبات تنتظرك` : requestLabel(item), `seework-${sessionId}`, () => onOpenSession(sessionId));
    }
  }, [feeds]); // eslint-disable-line react-hooks/exhaustive-deps

  // مهمة مجدولة وقفت على موافقة: نفس الصوت والإشعار؛ نفس وسم إشعار الجلسة فما يتكرر مع إشعار بطاقتها
  const attentionN = opts.attention?.n;
  useEffect(() => {
    const a = latest.current.attention;
    if (!a || latest.current.types?.approvals === false) return;
    sound("request");
    const { settings: s, onOpenSession } = latest.current;
    if (!s.notify || quietNow(s) || document.visibilityState === "visible") return;
    const n = attentionNotice(a);
    showNotification(n.title, n.body, `seework-${a.sessionId}`, () => onOpenSession(a.sessionId));
  }, [attentionN]); // eslint-disable-line react-hooks/exhaustive-deps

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
