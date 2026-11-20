import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ACTIVITY_ACTOR_LABEL, ACTIVITY_CATEGORIES, type ActivityFilter, type ActivityRecord, type ClientCommand } from "@kecode/shared";
import { archiveLabel, bytesLabel, exportFileName, hasFilter, setPaused, startActivity, startMore, withRange } from "./activityModel";
import { ActivityRail } from "./ActivityRail";
import { ActivityTimeline } from "./ActivityTimeline";
import { ActivityDrawer } from "./ActivityDrawer";
import { buildAuditHtml } from "./activityAudit";
import { ActivityHeader, ActivitySummary } from "./ActivityHeader";
import { Modal } from "./Modal";
import "./activity.css";
import { NavIcon } from "./icons";
import { filterToQuery, type ActivityRange, type Route } from "./nav";
import type { useServer } from "./useServer";

type Server = ReturnType<typeof useServer>;

/** وصف الفترة للتقرير */
function rangeLabel(range: ActivityRange, f: ActivityFilter): string {
  const d = (ms: number | undefined) => (ms === undefined ? "…" : new Date(ms).toLocaleDateString("ar", { year: "numeric", month: "long", day: "numeric" }));
  if (range === "today") return `اليوم (${d(f.from)})`;
  if (range === "7d") return `آخر 7 أيام (من ${d(f.from)})`;
  if (range === "30d") return `آخر 30 يوم (من ${d(f.from)})`;
  return `من ${d(f.from)} إلى ${d(f.to)}`;
}
/** المرشّحات المفعّلة كنص للتقرير */
function filterLabels(f: ActivityFilter): string[] {
  const out: string[] = [];
  for (const g of f.groups ?? []) {
    const c = ACTIVITY_CATEGORIES.find((x) => x.id === g);
    if (c) out.push(c.parent ? `الموافقات ${c.label}` : c.label);
  }
  if (f.actor) out.push(`الفاعل: ${ACTIVITY_ACTOR_LABEL[f.actor]}`);
  if (f.engine) out.push(`المحرّك: ${f.engine}`);
  if (f.session) out.push(`الجلسة: ${f.session.slice(0, 8)}`);
  if (f.task) out.push(`المهمة: ${f.task.slice(0, 8)}`);
  if (f.q) out.push(`بحث: «${f.q}»`);
  return out;
}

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
  const range: ActivityRange = props.route.range ?? "7d";
  /** المرشّح الفعلي: المرشّحات + الفترة (الجاهزة تنحسب من الحين؛ «مخصص» = from/to) */
  const effective = useMemo(() => withRange(filter, range), [filterToQuery(filter), range]); // eslint-disable-line react-hooks/exhaustive-deps
  const filterKey = `${range}|${filterToQuery(filter)}`;
  const [q, setQ] = useState(filter.q ?? "");
  const [open, setOpen] = useState<string | null>(null);
  const [keep, setKeep] = useState(String(st.keepDays));
  const [exportNote, setExportNote] = useState("");
  const [archive, setArchive] = useState<string | null>(null);
  const [retention, setRetention] = useState(false);
  const openRow = open ? st.rows.find((r) => r.id === open) : undefined;
  const closeDrawer = useCallback(() => {
    const id = open;
    setOpen(null);
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`.act-row2[data-id="${CSS.escape(id)}"]`)?.focus());
  }, [open]);
  const exportReq = useRef("");
  const setFilter = (patch: Partial<ActivityFilter>) => {
    const next = { ...filter, ...patch } as ActivityFilter;
    for (const k of Object.keys(next) as (keyof ActivityFilter)[]) if (next[k] === undefined || next[k] === "") delete next[k];
    props.onNavigate({ page: "activity", ...(hasFilter(next) ? { filter: next } : {}), ...(range !== "7d" ? { range } : {}) });
  };

  // تحميل أول صفحة عند تغيّر المرشّحات/الأرشيف أو الاتصال
  useEffect(() => {
    if (!connected) return;
    server.activityFilterRef.current = effective;
    const reqId = nextReq();
    server.setActivity((a) => startActivity(a, reqId, archive));
    send({ type: "activity-get", reqId, filter: effective, counts: true, ...(archive ? { archive } : {}) });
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
    if (ex && ex.reqId === auditReq.current) {
      auditReq.current = "";
      const w = auditWin.current;
      auditWin.current = null;
      let recs: ActivityRecord[] = [];
      try {
        recs = JSON.parse(ex.content) as ActivityRecord[];
      } catch {
        recs = [];
      }
      const projectNames = (filter.projects ?? (filter.project ? [filter.project] : [])).map((k) => st.projects[k]?.name ?? k);
      const html = buildAuditHtml({ recs, rangeLabel: rangeLabel(range, effective), projects: projectNames, filters: filterLabels(filter), truncated: ex.truncated });
      if (w && !w.closed) {
        w.document.open();
        w.document.write(html);
        w.document.close();
        w.focus();
      }
      setExportNote(`تقرير التدقيق: ${ex.count} حدث${ex.truncated ? " (انقطع عند السقف)" : ""}.`);
      server.clearActivityExport();
      return;
    }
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
    send({ type: "activity-get", reqId, filter: effective, cursor: st.next, ...(archive ? { archive } : {}) });
  };
  const doExport = (format: "json" | "csv") => {
    exportReq.current = nextReq();
    setExportNote("جارٍ التصدير…");
    send({ type: "activity-export", reqId: exportReq.current, format, filter: effective, ...(archive ? { archive } : {}) });
  };
  // «تقرير تدقيق»: النافذة تنفتح فوراً (عشان ما يمنعها المتصفح) وتتعبّى لما يوصل التصدير
  const auditReq = useRef("");
  const auditWin = useRef<Window | null>(null);
  const doAudit = () => {
    const w = window.open("", "_blank");
    if (!w) return setExportNote("المتصفح منع النافذة الجديدة؛ اسمح بالنوافذ المنبثقة لهذي الصفحة.");
    w.document.write('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>تقرير تدقيق</title><body style="font-family:sans-serif;padding:24px">جارٍ تحضير التقرير…</body></html>');
    w.document.close();
    auditWin.current = w;
    auditReq.current = nextReq();
    setExportNote("جارٍ تحضير تقرير التدقيق…");
    send({ type: "activity-export", reqId: auditReq.current, format: "json", filter: effective, ...(archive ? { archive } : {}) });
  };
  const headerTitle = (() => {
    const g = filter.groups ?? [];
    if (!g.length) return "النشاط";
    const names = g.map((id) => ACTIVITY_CATEGORIES.find((c) => c.id === id)).filter(Boolean).map((c) => (c!.parent ? `الموافقات ${c!.label}` : c!.label));
    return names.length > 2 ? `${names.slice(0, 2).join("، ")} +${names.length - 2}` : names.join("، ");
  })();
  const keepNum = Number(keep);
  const keepValid = Number.isInteger(keepNum) && keepNum >= 1 && keepNum <= 3650;

  return (
    <div className={`act-page ${openRow ? "with-drawer" : ""}`} data-page="activity">
      <ActivityRail counts={st.counts} groups={filter.groups ?? []} projects={filter.projects ?? []} projectNames={st.projects} onGroups={(g) => setFilter({ groups: g.length ? g : undefined, group: undefined, type: undefined })} onProjects={(p) => setFilter({ projects: p.length ? p : undefined, project: undefined })} />
      <section className="act-center" aria-label="الخط الزمني">
      <ActivityHeader
        title={headerTitle}
        total={st.counts?.total}
        range={range}
        onRange={(r) => props.onNavigate({ page: "activity", ...(hasFilter(r === "custom" ? filter : { ...filter, from: undefined, to: undefined }) ? { filter: r === "custom" ? filter : (({ from: _f, to: _t, ...x }) => x)(filter) } : {}), ...(r !== "7d" ? { range: r } : {}) })}
        filter={filter}
        onFilter={setFilter}
        q={q}
        onQ={setQ}
        paused={st.paused}
        buffered={st.buffer.length}
        onPause={() => server.setActivity((a) => setPaused(a, !a.paused))}
        onExport={(k) => (k === "audit" ? doAudit() : doExport(k))}
        onRetention={() => setRetention(true)}
        connected={connected}
      />
      <ActivitySummary counts={st.counts} groups={filter.groups ?? []} onToggle={(id) => { const g = filter.groups ?? []; const next = g.includes(id) ? g.filter((x) => x !== id) : [...g, id]; setFilter({ groups: next.length ? next : undefined }); }} />
      <div className="act-scroll">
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

      {st.rows.length === 0 ? (
        <div className="empty act-empty" role="status">
          <div className="empty-icon">
            <NavIcon name="activity" size={20} />
          </div>
          <h2>{st.loading ? "جارٍ التحميل…" : hasFilter(filter) ? "ما فيه أحداث تطابق المرشّحات في هذي الفترة" : "ما فيه نشاط في هذي الفترة"}</h2>
          {!st.loading && <p>تظهر هنا الموافقات وقرارات المراجعة والدمج وتغيّر حالة المهام وتعديلات العقل أول بأول.</p>}
        </div>
      ) : (
        <ActivityTimeline rows={st.rows} projects={st.projects} selected={open} onSelect={setOpen} onOpen={(id) => setOpen(id)} hasMore={!!st.next} loading={st.loading} onMore={more} />
      )}

      </div>
      </section>
      {openRow && <ActivityDrawer key={openRow.id} row={openRow} projects={st.projects} onClose={closeDrawer} onFilter={(p) => setFilter(p)} />}
      {retention && (
      <Modal title="الاحتفاظ والأرشيف" onClose={() => setRetention(false)} className="act-retention-dialog">
        <div className="modal-body act-retention">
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
      </div>
      </Modal>
      )}
    </div>
  );
}
