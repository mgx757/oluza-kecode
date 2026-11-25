import { useCallback, useMemo, useRef, useState } from "react";
import type { ClientCommand, ServerEvent, TeamCommand, TeamEvent, TeamRespondAction } from "@seework/shared";
import { OFFLINE_MESSAGE } from "./promptAck";
import { applyTeam, emptyTeam, failOutgoing, type Outgoing } from "./teamModel";

const ACK_TIMEOUT_MS = 15_000;
const NO_ACK = "ما وصل تأكيد من الخادم.";
const CUT = "انقطع الاتصال قبل تأكيد الإرسال.";

let seq = 0;
const newId = (p: string) => `${p}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++seq}`;

type WithReqId = Extract<TeamCommand, { reqId: string }>;
type Command = WithReqId extends infer C ? (C extends WithReqId ? Omit<C, "reqId"> : never) : never;

/** حالة «الفريق» وأوامرها. الواجهة ما تعرف مصدر البيانات: كل شي يمر على الخادم المحلي */
export function useTeam(send: (cmd: ClientCommand) => boolean) {
  const [state, setState] = useState(emptyTeam);
  const waiters = useRef(new Map<string, { resolve: (e: TeamEvent) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>());

  /** true = حدث فريق (ما يمر على باقي الواجهة) */
  const handle = useCallback((event: ServerEvent): boolean => {
    if (event.type !== "team-state" && event.type !== "team-message" && event.type !== "team-request" && event.type !== "team-conversation" && event.type !== "team-error") return false;
    setState((s) => applyTeam(s, event));
    const reqId = "reqId" in event ? event.reqId : undefined;
    const w = reqId ? waiters.current.get(reqId) : undefined;
    if (w) {
      waiters.current.delete(reqId!);
      clearTimeout(w.timer);
      if (event.type === "team-error") w.reject(new Error(event.message));
      else w.resolve(event);
    }
    return true;
  }, []);

  const disconnected = useCallback(() => {
    setState((s) => failOutgoing(s, () => true, CUT));
    for (const w of waiters.current.values()) {
      clearTimeout(w.timer);
      w.reject(new Error("انقطع الاتصال بالخادم."));
    }
    waiters.current.clear();
  }, []);

  /** ينحل برد الخادم على نفس الأمر، ويُرفض بسبب عربي */
  const ask = useCallback(
    (cmd: Command): Promise<TeamEvent> =>
      new Promise((resolve, reject) => {
        const reqId = newId("t");
        if (!send({ ...cmd, reqId } as ClientCommand)) return reject(new Error(OFFLINE_MESSAGE));
        const timer = setTimeout(() => {
          waiters.current.delete(reqId);
          reject(new Error(NO_ACK));
        }, ACK_TIMEOUT_MS);
        waiters.current.set(reqId, { resolve, reject, timer });
      }),
    [send],
  );

  const deliver = useCallback(
    (o: Outgoing) => {
      const ok = send({ type: "team-send", conversationId: o.conversationId, body: o.body, clientId: o.clientId, ...(o.replyTo ? { replyTo: o.replyTo } : {}) });
      if (!ok) return setState((s) => failOutgoing(s, (x) => x.clientId === o.clientId, OFFLINE_MESSAGE));
      // محاولة أقدم لنفس الرسالة ما تُفشل الحالية: نقارن وقت المحاولة
      setTimeout(() => setState((s) => failOutgoing(s, (x) => x.clientId === o.clientId && x.createdAt === o.createdAt, NO_ACK)), ACK_TIMEOUT_MS);
    },
    [send],
  );

  const actions = useMemo(
    () => ({
      load: (conversationId: string, before?: string) => send({ type: "team-state", conversationId, ...(before ? { before } : {}) }),
      markRead: (conversationId: string) => send({ type: "team-read", conversationId }),
      sendMessage: (conversationId: string, body: string, replyTo?: string) => {
        const o: Outgoing = { clientId: newId("c"), conversationId, body, ...(replyTo ? { replyTo } : {}), createdAt: Date.now(), status: "sending" };
        setState((s) => ({ ...s, outbox: [...s.outbox, o] }));
        deliver(o);
      },
      /** نفس clientId: لو كانت وصلت فعلاً ما تتكرر */
      retry: (out: Outgoing) => {
        const { error: _old, ...rest } = out;
        const o: Outgoing = { ...rest, createdAt: Date.now(), status: "sending" };
        setState((s) => ({ ...s, outbox: [...s.outbox.filter((x) => x.clientId !== o.clientId), o] }));
        deliver(o);
      },
      discard: (clientId: string) => setState((s) => ({ ...s, outbox: s.outbox.filter((x) => x.clientId !== clientId) })),
      request: (publicId: string) => ask({ type: "team-request", publicId }),
      respond: (requestId: string, action: TeamRespondAction) => ask({ type: "team-respond", requestId, action }),
      createRoom: (title: string, members: string[]) => ask({ type: "team-create-room", title, members }),
    }),
    [send, deliver, ask],
  );

  return { state, handle, disconnected, ...actions };
}

export type Team = ReturnType<typeof useTeam>;
