import { useEffect, useRef, useState } from "react";
import type { SessionInfo, UsageTotals } from "@sanad/shared";
import { DiffView } from "./DiffView";
import { RichText } from "./RichText";
import { useServer, type Decision, type FeedItem } from "./useServer";

const STATUS_LABEL: Record<SessionInfo["status"], string> = {
  idle: "جاهز",
  running: "يعمل…",
  "awaiting-approval": "ينتظر موافقتك",
  error: "خطأ",
};

const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;
const num = (n: number) => n.toLocaleString("en-US");
const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export function App() {
  const { sessions, feeds, connected, lastError, send } = useServer();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [cwd, setCwd] = useState(() => localStorageGet("sanad.cwd") ?? "");
  const list = Object.values(sessions);
  const active = activeId ? sessions[activeId] : undefined;

  // نفتح أحدث جلسة تلقائياً عند إنشائها
  const count = useRef(0);
  useEffect(() => {
    if (list.length > count.current) setActiveId(list[list.length - 1].id);
    count.current = list.length;
  }, [list.length]);

  const startSession = () => {
    if (!cwd.trim()) return;
    localStorageSet("sanad.cwd", cwd.trim());
    send({ type: "start-session", cwd: cwd.trim() });
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo">سند</span>
          <span className={`dot ${connected ? "on" : "off"}`} title={connected ? "متصل بالخادم" : "غير متصل"} />
        </div>

        <form
          className="new-session"
          onSubmit={(e) => {
            e.preventDefault();
            startSession();
          }}
        >
          <label htmlFor="cwd">مجلد المشروع</label>
          <input id="cwd" dir="ltr" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="D:\myprojects2\my-app" />
          <button type="submit" disabled={!connected || !cwd.trim()}>
            جلسة جديدة
          </button>
          {lastError && <p className="form-error">{lastError}</p>}
        </form>

        <nav className="session-list">
          {list.map((s) => (
            <button key={s.id} className={`session-item ${s.id === activeId ? "active" : ""}`} onClick={() => setActiveId(s.id)}>
              <span className="name">{folderName(s.cwd)}</span>
              <span className={`status ${s.status}`}>{STATUS_LABEL[s.status]}</span>
              <span className="cost">{usd(s.usage.costUsd)}</span>
            </button>
          ))}
        </nav>

        <TotalCost sessions={list} />
      </aside>

      <main className="main">
        {active ? (
          <SessionView key={active.id} session={active} feed={feeds[active.id] ?? []} send={send} />
        ) : (
          <div className="empty">
            <h1>أهلاً بك في سند</h1>
            <p>اختر مجلد مشروع وابدأ جلسة جديدة. كل تعديل يقترحه Claude يظهر لك كـ diff، وما يتطبق إلا بموافقتك.</p>
            {!connected && (
              <p className="hint">
                الخادم غير متصل. شغّله بالأمر <code dir="ltr">pnpm dev</code> من مجلد المشروع.
              </p>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function SessionView({ session, feed, send }: { session: SessionInfo; feed: FeedItem[]; send: ReturnType<typeof useServer>["send"] }) {
  const [text, setText] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const busy = session.status === "running" || session.status === "awaiting-approval";

  useEffect(() => endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }), [feed.length]);

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    send({ type: "prompt", sessionId: session.id, text: t });
    setText("");
  };

  const pending = feed.filter((f) => (f.kind === "edit" || f.kind === "request") && f.state === "pending");

  return (
    <>
      <header className="session-header">
        <div>
          <h2>{folderName(session.cwd)}</h2>
          <span className="path" dir="ltr">
            {session.cwd}
          </span>
        </div>
        <UsageBar usage={session.usage} />
      </header>

      <section className="feed">
        {feed.map((item) => (
          <FeedEntry key={item.key} item={item} sessionId={session.id} send={send} />
        ))}
        {session.status === "running" && <div className="thinking">Claude يعمل…</div>}
        <div ref={endRef} />
      </section>

      <footer className="composer">
        {pending.length > 1 && (
          <div className="bulk">
            <span>{num(pending.length)} طلبات بانتظارك</span>
            <button className="approve" onClick={() => pending.forEach((p) => send({ type: "approve", sessionId: session.id, id: p.key }))}>
              موافقة على الكل
            </button>
          </div>
        )}
        <div className="composer-row">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="اكتب طلبك…  ·  Enter للإرسال  ·  Shift+Enter لسطر جديد"
            dir="auto"
            rows={3}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="composer-actions">
            <button className="primary" onClick={submit} disabled={!text.trim()}>
              إرسال
            </button>
            {busy && (
              <button className="ghost" onClick={() => send({ type: "interrupt", sessionId: session.id })}>
                إيقاف
              </button>
            )}
          </div>
        </div>
      </footer>
    </>
  );
}

function FeedEntry({ item, sessionId, send }: { item: FeedItem; sessionId: string; send: ReturnType<typeof useServer>["send"] }) {
  switch (item.kind) {
    case "user":
      return <div className="msg user" dir="auto">{item.text}</div>;
    case "assistant":
      return (
        <div className="msg assistant">
          <RichText text={item.text} />
        </div>
      );
    case "tool":
      return (
        <div className="tool-line">
          <span className="tool-name">{item.tool}</span>
          <span className="tool-summary" dir="ltr">{item.summary}</span>
        </div>
      );
    case "turn":
      return <div className="turn-sep">انتهى الدور · {usd(item.costUsd)}</div>;
    case "error":
      return <div className="msg error">{item.text}</div>;
    case "edit":
      return (
        <ApprovalCard
          state={item.state}
          title={item.edit.before ? "تعديل ملف" : "ملف جديد"}
          subtitle={item.edit.filePath}
          onApprove={() => send({ type: "approve", sessionId, id: item.key })}
          onReject={(reason) => send({ type: "reject", sessionId, id: item.key, reason })}
        >
          <DiffView before={item.edit.before} after={item.edit.after} />
        </ApprovalCard>
      );
    case "request":
      return (
        <ApprovalCard
          state={item.state}
          title={`يطلب تشغيل ${item.request.tool}`}
          subtitle={String(item.request.input.description ?? "")}
          onApprove={() => send({ type: "approve", sessionId, id: item.key })}
          onReject={(reason) => send({ type: "reject", sessionId, id: item.key, reason })}
        >
          <pre className="tool-input" dir="ltr">
            {typeof item.request.input.command === "string" ? item.request.input.command : JSON.stringify(item.request.input, null, 2)}
          </pre>
        </ApprovalCard>
      );
  }
}

function ApprovalCard(props: {
  state: Decision;
  title: string;
  subtitle: string;
  onApprove: () => void;
  onReject: (reason?: string) => void;
  children: React.ReactNode;
}) {
  const [reason, setReason] = useState("");
  const [askReason, setAskReason] = useState(false);
  return (
    <div className={`card ${props.state}`}>
      <div className="card-head">
        <div>
          <strong>{props.title}</strong>
          {props.subtitle && <span className="card-sub" dir="auto">{props.subtitle}</span>}
        </div>
        {props.state !== "pending" && <span className={`badge ${props.state}`}>{props.state === "approved" ? "تمت الموافقة" : "مرفوض"}</span>}
      </div>
      {props.children}
      {props.state === "pending" && (
        <div className="card-actions">
          {askReason ? (
            <>
              <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="وش تبيه يسوي بدلاً من ذلك؟ (اختياري)" dir="auto" />
              <button className="reject" onClick={() => props.onReject(reason)}>
                رفض
              </button>
            </>
          ) : (
            <>
              <button className="approve" onClick={props.onApprove}>
                موافقة
              </button>
              <button className="reject" onClick={() => setAskReason(true)}>
                رفض…
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function UsageBar({ usage }: { usage: UsageTotals }) {
  return (
    <div className="usage">
      <Stat label="التكلفة" value={usd(usage.costUsd)} strong />
      <Stat label="مدخلات" value={num(usage.inputTokens)} />
      <Stat label="مخرجات" value={num(usage.outputTokens)} />
      <Stat label="من الكاش" value={num(usage.cacheReadTokens)} />
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`stat ${strong ? "strong" : ""}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  );
}

function TotalCost({ sessions }: { sessions: SessionInfo[] }) {
  if (!sessions.length) return null;
  const total = sessions.reduce((a, s) => a + s.usage.costUsd, 0);
  return (
    <div className="total-cost">
      <span>إجمالي الجلسات</span>
      <strong>{usd(total)}</strong>
    </div>
  );
}

function localStorageGet(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function localStorageSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* المتصفح يمنع التخزين */
  }
}
