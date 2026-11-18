import { useEffect, useRef, useState } from "react";
import type { ClientCommand, SessionInfo } from "@kecode/shared";
import { agentRows, liveTail, type AgentRow } from "./agentsModel";
import type { FeedItem } from "./useServer";

const TONE = { run: "accent", wait: "warning", err: "danger", idle: "neutral" } as const;

function LiveColumn(props: { row: AgentRow; feed: FeedItem[] | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const lines = liveTail(props.feed);
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length, lines.at(-1)?.text]);
  return (
    <div className="ag-live-col">
      <div className="ag-live-head small-text">
        <strong>{props.row.title}</strong> <span className="muted">· {props.row.engineLabel}</span>
      </div>
      <div ref={box} className="ag-live-body" dir="auto" aria-live="off">
        {lines.length ? lines.map((l) => <div key={l.key} className={`ag-line ${l.kind}`}>{l.text}</div>) : <span className="muted">ما فيه مخرجات بعد.</span>}
      </div>
    </div>
  );
}

/** لوحة الوكلاء: جلسات المشروع بحالتها ومهمتها وآخر مخرجاتها، وعرض جنباً إلى جنب لجلستين */
export function AgentsPanel(props: {
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost: Record<string, true>;
  titleOf: (s: SessionInfo) => string;
  send: (cmd: ClientCommand) => boolean;
  onOpenChat: (id: string) => void;
  /** يطلب توسيع اللوحة لما يشتغل العرض الجانبي */
  onSideBySide?: (on: boolean) => void;
}) {
  const rows = agentRows(props.sessions, props.feeds, props.lost, props.titleOf);
  const [side, setSide] = useState(false);
  const [pair, setPair] = useState<[string, string]>(["", ""]);
  const pick = (i: 0 | 1, id: string) => setPair((p) => (i === 0 ? [id, p[1]] : [p[0], id]));
  const a = rows.find((r) => r.id === (pair[0] || rows[0]?.id));
  const b = rows.find((r) => r.id === (pair[1] || rows[1]?.id));
  const toggle = (on: boolean) => {
    setSide(on);
    props.onSideBySide?.(on);
  };

  return (
    <div className="ag-panel">
      <div className="ed-panel-head">
        <strong className="small-text">الوكلاء</strong>
        <label className="small-text push ag-toggle">
          <input type="checkbox" checked={side} disabled={rows.length < 2} onChange={(e) => toggle(e.target.checked)} /> جنباً إلى جنب
        </label>
      </div>
      {rows.length === 0 ? (
        <p className="muted ed-pad">ما فيه جلسات لهذا المشروع. اضغط «تشغيل جديد».</p>
      ) : side && a && b ? (
        <div className="ag-side">
          <div className="ag-side-pick">
            {([a, b] as const).map((r, i) => (
              <select key={i} className="input" aria-label={i === 0 ? "الجلسة الأولى" : "الجلسة الثانية"} value={r.id} onChange={(e) => pick(i as 0 | 1, e.target.value)}>
                {rows.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </select>
            ))}
          </div>
          <div className="ag-side-cols">
            <LiveColumn row={a} feed={props.feeds[a.id]} />
            <LiveColumn row={b} feed={props.feeds[b.id]} />
          </div>
        </div>
      ) : (
        <ul className="ag-list">
          {rows.map((r) => (
            <li key={r.id} className="ag-card">
              <div className="ag-title">
                <strong>{r.title}</strong>
              </div>
              <div className="ag-meta">
                <span className="badge tone-neutral">{r.engineLabel}</span>
                <span className={`badge ${r.protectedMode ? "tone-success" : "tone-neutral"}`} title="وضع الموافقة">
                  {r.modeLabel}
                </span>
                <span className={`badge tone-${TONE[r.status.kind]}`}>
                  <span className="dot" aria-hidden="true" />
                  {r.status.label}
                </span>
                {r.pending > 0 && <span className="badge tone-warning">تنتظرك: {r.pending}</span>}
              </div>
              {r.task && <div className="small-text ag-task">المهمة: {r.task}</div>}
              {r.last && (
                <div className="small-text muted ag-last" dir="auto">
                  {r.last}
                </div>
              )}
              <div className="ag-actions">
                <button type="button" className="btn small" onClick={() => props.onOpenChat(r.id)}>
                  المحادثة
                </button>
                <button type="button" className="btn small danger" disabled={!r.canStop} title={r.canStop ? "إيقاف الدور الحالي" : "الجلسة ما تعمل الآن"} onClick={() => props.send({ type: "interrupt", sessionId: r.id })}>
                  إيقاف
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
