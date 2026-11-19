import { useEffect, useRef, useState } from "react";
import { ACTIVITY_GROUPS, activityDetails, activitySummary, activityTone, isAutoDecision, isHumanDecision, type ActivityFilter, type ClientCommand } from "@kecode/shared";
import { archiveLabel, bytesLabel, dateToMs, exportFileName, groupByDay, hasFilter, msToDate, startActivity, startMore } from "./activityModel";
import { NavIcon } from "./icons";
import { filterToQuery, type Route } from "./nav";
import { PageHead } from "./PageParts";
import type { useServer } from "./useServer";

type Server = ReturnType<typeof useServer>;

const time = (at: number) => new Date(at).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
let seq = 0;
const nextReq = () => `act-${Date.now()}-${++seq}`;

function download(name: string, content: string, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ActivityPage(props: { route: Route; server: Server; connected: boolean; send: (c: ClientCommand) => boolean; onNavigate: (r: Route) => void }) {
  const { server, send, connected } = props;
  const st = server.activity;
  const filter: ActivityFilter = props.route.filter ?? {};
  const filterKey = filterToQuery(filter);
  const [q, setQ] = useState(filter.q ?? "");
  const [open, setOpen] = useState<string | null>(null);
  const [keep, setKeep] = useState(String(st.keepDays));
  const [exportNote, setExportNote] = useState("");
  const [archive, setArchive] = useState<string | null>(null);
  const exportReq = useRef("");
  const setFilter = (patch: Partial<ActivityFilter>) => {
    const next = { ...filter, ...patch } as ActivityFilter;
    for (const k of Object.keys(next) as (keyof ActivityFilter)[]) if (next[k] === undefined || next[k] === "") delete next[k];
    props.onNavigate({ page: "activity", ...(hasFilter(next) ? { filter: next } : {}) });
  };

  // تحميل أول صفحة عند تغيّر المرشّحات/الأرشيف أو الاتصال
  useEffect(() => {
    if (!connected) return;
    server.activityFilterRef.current = filter;
    const reqId = nextReq();
    server.setActivity((a) => startActivity(a, reqId, archive));
    send({ type: "activity-get", reqId, filter, ...(archive ? { archive } : {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, archive, connected]);

  // البحث النصي: ينتظر توقف الكتابة قبل ما يغيّر الرابط
  useEffect(() => {
    if ((filter.q ?? "") === q.trim()) return;
    const t = setTimeout(() => setFilter({ q: q.trim() || undefined }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  useEffect(() => setQ(filter.q ?? ""), [filter.q]);
  useEffect(() => setKeep(String(st.keepDays)), [st.keepDays]);

  // رد التصدير ينزل ملفاً
  const ex = server.activityExport;
  useEffect(() => {
    if (!ex || ex.reqId !== exportReq.current) return;
    exportReq.current = "";
    download(exportFileName(ex.format), ex.content, ex.format === "csv" ? "text/csv" : "application/json");
    setExportNote(`صُدِّر ${ex.count} حدث${ex.truncated ? " (انقطع عند السقف 20000؛ ضيّق المرشّحات للباقي)" : ""}.`);
    server.clearActivityExport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ex]);

  const more = () => {
    if (!st.next || st.loading) return;
    const reqId = nextReq();
    server.activityAppendRef.current.add(reqId);
    server.setActivity((a) => startMore(a, reqId));
    send({ type: "activity-get", reqId, filter, cursor: st.next, ...(archive ? { archive } : {}) });
  };
  const doExport = (format: "json" | "csv") => {
    exportReq.current = nextReq();
    setExportNote("جارٍ التصدير…");
    send({ type: "activity-export", reqId: exportReq.current, format, filter, ...(archive ? { archive } : {}) });
  };
  const keepNum = Number(keep);
  const keepValid = Number.isInteger(keepNum) && keepNum >= 1 && keepNum <= 3650;

  const groups = groupByDay(st.rows);
  const typesOfGroup = filter.group ? (ACTIVITY_GROUPS.find((g) => g.id === filter.group)?.types ?? []) : ACTIVITY_GROUPS.flatMap((g) => g.types);
  const projectEntries = Object.entries(st.projects);

  return (
    <div className="page" data-page="activity">
      <PageHead
        title="النشاط"
        sub="سجل الأحداث وقرارات المراجعة والدمج بترتيبها الزمني"
        actions={
          <>
            <button className="btn small" onClick={() => doExport("csv")} disabled={!connected}>
              تصدير CSV
            </button>
            <button className="btn small" onClick={() => doExport("json")} disabled={!connected}>
              تصدير JSON
            </button>
          </>
        }
      />
      <div className="act-filters" role="search">
        <label className="field">
          <span className="field-label">المشروع</span>
          <select value={filter.project ?? ""} onChange={(e) => setFilter({ project: e.target.value || undefined })}>
            <option value="">الكل</option>
            {projectEntries.map(([key, p]) => (
              <option key={key} value={key}>
                {p.name}
              </option>
            ))}
            {filter.project && !st.projects[filter.project] && <option value={filter.project}>{filter.project}</option>}
          </select>
        </label>
        <label className="field">
          <span className="field-label">الفئة</span>
          <select value={filter.group ?? ""} onChange={(e) => setFilter({ group: (e.target.value || undefined) as ActivityFilter["group"], type: undefined })}>
            <option value="">الكل</option>
            {ACTIVITY_GROUPS.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">النوع</span>
          <select value={filter.type ?? ""} onChange={(e) => setFilter({ type: e.target.value || undefined })}>
            <option value="">الكل</option>
            {typesOfGroup.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">من</span>
          <input type="date" value={msToDate(filter.from)} onChange={(e) => setFilter({ from: dateToMs(e.target.value, false) })} />
        </label>
        <label className="field">
          <span className="field-label">إلى</span>
          <input type="date" value={msToDate(filter.to)} onChange={(e) => setFilter({ to: dateToMs(e.target.value, true) })} />
        </label>
        <label className="field act-q">
          <span className="field-label">بحث</span>
          <input type="search" value={q} placeholder="في الملخص والتفاصيل" onChange={(e) => setQ(e.target.value)} />
        </label>
        {(filter.session || filter.task) && (
          <span className="badge tone-accent">
            {filter.session ? `جلسة ${filter.session.slice(0, 8)}` : `مهمة ${filter.task?.slice(0, 8)}`}
            <button className="act-x" aria-label="إزالة" onClick={() => setFilter({ session: undefined, task: undefined })}>
              ×
            </button>
          </span>
        )}
        {hasFilter(filter) && (
          <button className="btn small" onClick={() => props.onNavigate({ page: "activity" })}>
            مسح المرشّحات
          </button>
        )}
      </div>

      {exportNote && (
        <p className="act-note" role="status">
          {exportNote}
        </p>
      )}
      {archive && (
        <p className="act-note" role="status">
          تعرض أرشيف {archiveLabel(archive)} (للقراءة فقط).{" "}
          <button className="btn small" onClick={() => setArchive(null)}>
            الرجوع للسجل الحالي
          </button>
        </p>
      )}

      {groups.length === 0 ? (
        <div className="empty" role="status">
          <div className="empty-icon">
            <NavIcon name="activity" size={20} />
          </div>
          <h2>{st.loading ? "جارٍ التحميل…" : hasFilter(filter) ? "ما فيه أحداث تطابق المرشّحات" : "ما فيه نشاط مسجّل بعد"}</h2>
          {!st.loading && <p>تظهر هنا قرارات المراجعة والدمج وتغيّر حالة المهام وتعديلات العقل أول بأول.</p>}
        </div>
      ) : (
        <div className="act-timeline">
          {groups.map((g) => (
            <section key={g.key} className="act-day">
              <h3 className="act-day-h">{g.label}</h3>
              <ol className="act-list">
                {g.rows.map((r) => {
                  const tone = activityTone(r.rec);
                  const details = open === r.id ? activityDetails(r.rec) : [];
                  const project = typeof r.rec.project === "string" ? (st.projects[r.rec.project]?.name ?? r.rec.project) : "";
                  const sid = typeof r.rec.sessionId === "string" ? r.rec.sessionId : "";
                  return (
                    <li key={r.id} className={`act-item tone-${tone}`}>
                      <span className="act-dot" aria-hidden="true" />
                      <button className="act-row" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                        <span className="act-sum">{activitySummary(r.rec)}</span>
                        <span className="badges">
                          {isAutoDecision(r.rec) && <span className="badge tone-accent">آلي</span>}
                          {isHumanDecision(r.rec) && <span className="badge tone-success">بقرارك</span>}
                          {project && <span className="badge">{project}</span>}
                          {sid && (
                            <span
                              className="badge act-link"
                              role="link"
                              tabIndex={0}
                              onClick={(e) => {
                                e.stopPropagation();
                                setFilter({ session: sid });
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.stopPropagation();
                                  setFilter({ session: sid });
                                }
                              }}
                            >
                              {sid.slice(0, 8)}
                            </span>
                          )}
                        </span>
                        <time className="act-time" dateTime={new Date(r.rec.at).toISOString()}>
                          {time(r.rec.at)}
                        </time>
                      </button>
                      {open === r.id && (
                        <dl className="act-details">
                          <dt>النوع</dt>
                          <dd dir="ltr">{r.rec.type}</dd>
                          {details.map((d, i) => (
                            <div key={i} className="act-d">
                              <dt>{d.label}</dt>
                              <dd dir={d.ltr ? "ltr" : undefined}>{d.value}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
          {st.next && (
            <button className="btn" onClick={more} disabled={st.loading}>
              {st.loading ? "جارٍ التحميل…" : "تحميل الأقدم"}
            </button>
          )}
        </div>
      )}

      <section className="act-retention">
        <h3>الاحتفاظ والأرشيف</h3>
        <p className="page-sub">الأحداث الأقدم من المدة تُنقل تلقائياً إلى ملفات شهرية (ما ينحذف شي).</p>
        <div className="act-keep">
          <label className="field">
            <span className="field-label">الاحتفاظ بالسجل الحالي (أيام)</span>
            <input type="number" min={1} max={3650} value={keep} onChange={(e) => setKeep(e.target.value)} />
          </label>
          <button className="btn small primary" disabled={!connected || !keepValid || keepNum === st.keepDays} onClick={() => send({ type: "activity-settings-set", keepDays: keepNum })}>
            حفظ
          </button>
        </div>
        {st.settingsError && (
          <p className="act-note" role="alert">
            {st.settingsError}
          </p>
        )}
        {st.rotated > 0 && (
          <p className="act-note" role="status">
            أُرشف {st.rotated} حدث.
          </p>
        )}
        {st.archives.length > 0 && (
          <ul className="act-archives">
            {st.archives.map((a) => (
              <li key={a.month}>
                <button className="btn small" aria-pressed={archive === a.month} onClick={() => setArchive(archive === a.month ? null : a.month)}>
                  {archiveLabel(a.month)}
                </button>
                <span className="page-sub">{bytesLabel(a.bytes)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
