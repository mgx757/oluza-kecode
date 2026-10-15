import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { setClientLogSink, reportClientError } from "./clientLog";
import { DEV_TOKEN_PATH, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, EngineStatus, PendingEdit, PendingTool, ServerEvent, SessionInfo } from "@kecode/shared";

export interface EnginesInfo {
  statuses: EngineStatus[];
  checkedAt: number;
}

export type DirListing = Extract<ServerEvent, { type: "dir-listing" }>;

const WS_URL = import.meta.env.VITE_KECODE_WS ?? "ws://127.0.0.1:4317";

/**
 * رمز الاتصال: في Electron تمرره العملية الرئيسية عبر preload (window.kecode.token)،
 * وفي وضع التطوير نجيبه من middleware حق Vite. نجيبه من جديد مع كل محاولة اتصال
 * لأن إعادة تشغيل الخادم تغيّر الرمز.
 */
async function fetchToken(): Promise<string> {
  const injected = (window as { kecode?: { token?: string } }).kecode?.token;
  if (injected) return injected;
  const res = await fetch(DEV_TOKEN_PATH, { cache: "no-store" });
  if (!res.ok) throw new Error(`تعذّر جلب رمز الاتصال (${res.status})`);
  return ((await res.json()) as { token: string }).token;
}

export type FeedItem =
  | { kind: "user"; key: string; text: string; files?: string[] }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "tool"; key: string; tool: string; summary: string }
  | { kind: "edit"; key: string; edit: PendingEdit; state: Decision }
  | { kind: "request"; key: string; request: PendingTool; state: Decision }
  | { kind: "turn"; key: string; costUsd?: number }
  | { kind: "error"; key: string; text: string };

/** cancelled = أُلغي الطلب من المحرّك أو بانتهاء الجلسة (لا أن المستخدم رفضه) */
export type Decision = "pending" | "approved" | "rejected" | "cancelled";

export interface State {
  sessions: Record<string, SessionInfo>;
  feeds: Record<string, FeedItem[]>;
  /** جلسات ضاعت بإعادة تشغيل الخادم: نعرضها منقطعة ونعطّل الإرسال فيها */
  lost: Record<string, true>;
}

export const LOST_MESSAGE = "انقطعت الجلسة بسبب إعادة تشغيل الخادم";

export type Action = { type: "event"; event: ServerEvent } | { type: "local-user"; sessionId: string; text: string; files?: string[] };

let seq = 0;
const key = () => `k${++seq}`;

function push(state: State, sessionId: string, item: FeedItem): State {
  return { ...state, feeds: { ...state.feeds, [sessionId]: [...(state.feeds[sessionId] ?? []), item] } };
}

export function reducer(state: State, action: Action): State {
  if (action.type === "local-user") return push(state, action.sessionId, { kind: "user", key: key(), text: action.text, files: action.files });

  const e = action.event;
  switch (e.type) {
    case "session":
      if (state.lost[e.session.id]) return state;
      return { ...state, sessions: { ...state.sessions, [e.session.id]: e.session } };
    case "assistant-text":
      return push(state, e.sessionId, { kind: "assistant", key: key(), text: e.text });
    case "tool-use":
      // أدوات التعديل تظهر كبطاقة diff مستقلة، فلا نكررها
      if (["Edit", "MultiEdit", "Write"].includes(e.tool)) return state;
      return push(state, e.sessionId, { kind: "tool", key: key(), tool: e.tool, summary: e.summary });
    case "edit-request":
      return push(state, e.sessionId, { kind: "edit", key: e.edit.id, edit: e.edit, state: "pending" });
    case "tool-request":
      return push(state, e.sessionId, { kind: "request", key: e.request.id, request: e.request, state: "pending" });
    case "approval-resolved": {
      const feed = (state.feeds[e.sessionId] ?? []).map((it) =>
        (it.kind === "edit" || it.kind === "request") && it.key === e.id
          ? { ...it, state: (e.cancelled ? "cancelled" : e.approved ? "approved" : "rejected") as Decision }
          : it,
      );
      return { ...state, feeds: { ...state.feeds, [e.sessionId]: feed } };
    }
    case "turn-done": {
      const s = state.sessions[e.sessionId];
      const next = s ? { ...state, sessions: { ...state.sessions, [e.sessionId]: { ...s, usage: e.usage } } } : state;
      return push(next, e.sessionId, { kind: "turn", key: key(), costUsd: e.turnCostUsd });
    }
    case "error":
      return e.sessionId ? push(state, e.sessionId, { kind: "error", key: key(), text: e.message }) : state;
    case "sync": {
      // الجلسات التي تعرفها الواجهة وما رجعت من الخادم: الخادم أُعيد تشغيله وضاعت
      const alive = new Set(e.sessionIds);
      const gone = Object.keys(state.sessions).filter((id) => !alive.has(id) && !state.lost[id]);
      if (!gone.length) return state;
      let next: State = { ...state, lost: { ...state.lost }, sessions: { ...state.sessions }, feeds: { ...state.feeds } };
      for (const id of gone) {
        next.lost[id] = true;
        // نوقف مؤشر "يعمل…" ونقفل الموافقات المعلّقة (ما عاد في أحد ينتظر قرارها)
        next.sessions[id] = { ...state.sessions[id], status: "idle" };
        const feed = (state.feeds[id] ?? []).map((it) => ((it.kind === "edit" || it.kind === "request") && it.state === "pending" ? { ...it, state: "cancelled" as Decision } : it));
        next.feeds[id] = [...feed, { kind: "error", key: key(), text: LOST_MESSAGE }];
      }
      return next;
    }
    case "dir-listing":
    case "engines-status":
      return state;
  }
}

export function useServer() {
  const [state, dispatch] = useReducer(reducer, { sessions: {}, feeds: {}, lost: {} });
  const [connected, setConnected] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [dirListing, setDirListing] = useState<DirListing | null>(null);
  const [engines, setEngines] = useState<EnginesInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const lostRef = useRef(state.lost);
  lostRef.current = state.lost;

  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    let tokenFailing = false;
    const connect = async () => {
      let token: string;
      try {
        token = await fetchToken();
      } catch (err) {
        // الخادم يعيد التشغيل أو لسا ما كتب الرمز؛ نحاول مرة ثانية. نبلّغ عن أول فشل في كل سلسلة فقط
        if (!tokenFailing) reportClientError("fetch-token", err, { level: "warn" });
        tokenFailing = true;
        if (!stopped) retry = setTimeout(connect, 1500);
        return;
      }
      tokenFailing = false;
      if (stopped) return;
      // الرمز في Sec-WebSocket-Protocol مو في الرابط، لأن الروابط تنحفظ في السجلات
      const ws = new WebSocket(WS_URL, [WS_PROTOCOL, WS_TOKEN_PREFIX + token]);
      wsRef.current = ws;
      ws.onopen = () => {
        setConnected(true);
        setClientLogSink((cmd) => ws.send(JSON.stringify(cmd)));
      };
      ws.onclose = () => {
        setConnected(false);
        setClientLogSink(null);
        if (!stopped) retry = setTimeout(connect, 1500);
      };
      ws.onmessage = (m) => {
        const event = JSON.parse(m.data) as ServerEvent;
        if (event.type === "error" && !event.sessionId) setLastError(event.message);
        if (event.type === "dir-listing") return setDirListing(event);
        if (event.type === "engines-status") {
          setChecking(false);
          return setEngines({ statuses: event.statuses, checkedAt: event.checkedAt });
        }
        dispatch({ type: "event", event });
      };
    };
    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      wsRef.current?.close();
    };
  }, []);

  const send = useCallback((cmd: ClientCommand) => {
    // الجلسة المنقطعة ما عاد لها وجود في الخادم؛ لا نرسل لها شي
    if ("sessionId" in cmd && lostRef.current[cmd.sessionId]) return;
    if (cmd.type === "prompt")
      dispatch({ type: "local-user", sessionId: cmd.sessionId, text: cmd.text, files: cmd.attachments?.map((a) => a.name) });
    if (cmd.type === "start-session") setLastError(null);
    if (cmd.type === "check-engines") setChecking(true);
    wsRef.current?.send(JSON.stringify(cmd));
  }, []);

  return { ...state, connected, lastError, dirListing, engines, checking, send };
}
