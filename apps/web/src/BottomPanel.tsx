import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "@kecode/shared";
import { reportedErrors, sessionLog, testRuns, type LogLine } from "./agentsModel";
import type { FeedItem } from "./useServer";

type Tab = "log" | "tests" | "errors";
const TABS: { id: Tab; label: string }[] = [
  { id: "log", label: "السجل" },
  { id: "tests", label: "الاختبارات" },
  { id: "errors", label: "الأخطاء" },
];

/** اللوحة السفلية: سجل الجلسة ونتائج الاختبارات والأخطاء، مع اختيار الجلسة (من بيانات السجل الموجودة) */
export function BottomPanel(props: { sessions: SessionInfo[]; feeds: Record<string, FeedItem[]>; titleOf: (s: SessionInfo) => string; /** الجلسة الافتراضية (جلسة المساحة المختارة) */ preferred?: string }) {
  const [tab, setTab] = useState<Tab>("log");
  const [picked, setPicked] = useState<string>("");
  const id = props.sessions.some((s) => s.id === picked) ? picked : props.sessions.some((s) => s.id === props.preferred) ? props.preferred! : (props.sessions[0]?.id ?? "");
  const session = props.sessions.find((s) => s.id === id);
  const feed = props.feeds[id];
  const lines: LogLine[] = tab === "log" ? sessionLog(feed) : tab === "tests" ? testRuns(feed) : reportedErrors(feed);
  const errs = reportedErrors(feed).length + (session?.status === "error" ? 1 : 0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length, tab, id]);

  return (
    <div className="bp">
      <div className="bp-bar">
        <div role="tablist" aria-label="اللوحة السفلية" className="bp-tabs">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`bp-tab ${tab === t.id ? "on" : ""}`} onClick={() => setTab(t.id)}>
              {t.label}
              {t.id === "errors" && errs > 0 && <span className="badge tone-danger">{errs}</span>}
            </button>
          ))}
        </div>
        <select className="input bp-pick" aria-label="الجلسة" value={id} disabled={!props.sessions.length} onChange={(e) => setPicked(e.target.value)}>
          {!props.sessions.length && <option value="">لا جلسات</option>}
          {props.sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {props.titleOf(s)}
            </option>
          ))}
        </select>
      </div>
      <div ref={box} className="bp-body" dir="auto">
        {!session && <p className="muted">اختر جلسة لعرض سجلها.</p>}
        {session && tab === "errors" && session.status === "error" && <div className="ag-line error">الجلسة بحالة خطأ.</div>}
        {session && lines.length === 0 && !(tab === "errors" && session.status === "error") && <p className="muted">{tab === "log" ? "ما فيه سجل بعد." : tab === "tests" ? "ما شُغّل اختبار في هذي الجلسة." : "ما فيه أخطاء."}</p>}
        {lines.map((l) => (
          <div key={l.key} className={`ag-line ${l.kind}`}>
            {l.text}
          </div>
        ))}
      </div>
    </div>
  );
}
