import { useEffect, useRef, useState } from "react";
import { APPROVAL_MODE_LABEL, activityGroupOf, activitySummary, activityTone, type ActivityRecord, type ClientCommand, type Overview, type OverviewAgent, type OverviewAttention, type OverviewProject, type ProjectEntry, type SessionStatus } from "@kecode/shared";
import { EngineLogo } from "./engineLogos";
import { IconPlus, NavIcon, type NavIconName } from "./icons";
import { hashFor, type Route } from "./nav";
import { PageHead } from "./PageParts";
import { agoLabel, SOURCE_LABEL } from "./projectsModel";
import { ATTENTION_VIEW, attentionSlice, attentionTarget, greetingFor, kpiTiles, onboardingSteps, projectRoute, showOnboarding, sparkline } from "./overviewModel";
import { engineName } from "./sessionUi";

const STATUS_LABEL: Partial<Record<SessionStatus, { text: string; tone: string }>> = {
  running: { text: "يعمل", tone: "accent" },
  "awaiting-approval": { text: "ينتظر موافقتك", tone: "warning" },
  "awaiting-answer": { text: "ينتظر جوابك", tone: "warning" },
};

const GROUP_ICON: Record<string, NavIconName> = { approvals: "check", tasks: "tasks", review: "review", merge: "review", brain: "brain", manual: "workspace", schedule: "soon", command: "search" };

const link = (r: Route) => hashFor(r);

function ProjectChip({ project }: { project: { key: string; name: string } }) {
  if (!project.key) return <span className="ov-chip">{project.name}</span>;
  return (
    <a className="ov-chip" href={link(projectRoute(project.key))} title="مهام المشروع">
      {project.name}
    </a>
  );
}

function Panel(props: { id: string; title: string; count?: number; action?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section className={`ov-panel ${props.className ?? ""}`} aria-labelledby={`ov-${props.id}`} data-panel={props.id}>
      <header className="ov-panel-head">
        <h2 id={`ov-${props.id}`}>
          {props.title}
          {props.count !== undefined && props.count > 0 && <span className="ov-count">{props.count}</span>}
        </h2>
        {props.action}
      </header>
      {props.children}
    </section>
  );
}

function Spark({ values }: { values: number[] }) {
  const { line, area } = sparkline(values);
  return (
    <svg className="ov-spark" viewBox="0 0 96 28" preserveAspectRatio="none" role="img" aria-label="تكلفة Claude آخر 7 أيام">
      <path d={area} className="ov-spark-area" />
      <path d={line} className="ov-spark-line" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Kpis({ o }: { o: Overview }) {
  return (
    <div className="ov-kpis" role="list" aria-label="ملخص سريع">
      {kpiTiles(o).map((t) => (
        <a key={t.id} role="listitem" className={`ov-tile tone-${t.tone}`} data-kpi={t.id} href={link(t.to)}>
          <span className="ov-tile-label">{t.label}</span>
          <span className="ov-tile-value" dir="ltr">
            {t.value}
          </span>
          {t.id === "cost" && <Spark values={o.cost.claudeDays} />}
          {t.sub && <span className="ov-tile-sub">{t.sub}</span>}
        </a>
      ))}
    </div>
  );
}

function AttentionRow(props: { a: OverviewAttention; projects: ProjectEntry[]; connected: boolean; now: number; send: (c: ClientCommand) => void; onOpenSession: (id: string) => void; onNavigate: (r: Route) => void }) {
  const { a } = props;
  const v = ATTENTION_VIEW[a.kind];
  const target = attentionTarget(a);
  const run = () => {
    if (target.command === "task-retry" && a.taskId) {
      const dir = props.projects.find((p) => p.key === a.project.key)?.dir;
      if (dir) return props.send({ type: "task-retry", path: dir, taskId: a.taskId });
    }
    if (target.openSession) return props.onOpenSession(target.openSession);
    if (target.route) props.onNavigate(target.route);
  };
  const primary = v.action === "retry" || v.action === "resume" || v.action === "review";
  return (
    <li className={`ov-row tone-${v.tone}`} data-kind={a.kind}>
      <span className="ov-row-icon">
        <NavIcon name={v.icon} size={15} />
      </span>
      <div className="ov-row-main">
        <span className="ov-row-title" dir="auto">
          {a.title}
        </span>
        <span className="ov-row-meta">
          <span>{v.verb}</span>
          <ProjectChip project={a.project} />
          <time dateTime={new Date(a.at).toISOString()}>{agoLabel(a.at, props.now)}</time>
        </span>
      </div>
      <button type="button" className={`btn small ${primary ? "primary" : ""}`} disabled={!props.connected && !!target.command} onClick={run}>
        {v.actionLabel}
      </button>
    </li>
  );
}

function Attention(props: { o: Overview; projects: ProjectEntry[]; connected: boolean; send: (c: ClientCommand) => void; onOpenSession: (id: string) => void; onNavigate: (r: Route) => void }) {
  const [all, setAll] = useState(false);
  const { shown, hidden } = attentionSlice(props.o.attention, all);
  return (
    <Panel id="attention" title="يحتاج انتباهك" count={props.o.attention.length} className="ov-attention">
      {shown.length === 0 ? (
        <p className="ov-empty" role="status">
          ما فيه شي ينتظرك ✓
        </p>
      ) : (
        <ul className="ov-rows">
          {shown.map((a) => (
            <AttentionRow key={a.id} a={a} now={props.o.at} projects={props.projects} connected={props.connected} send={props.send} onOpenSession={props.onOpenSession} onNavigate={props.onNavigate} />
          ))}
        </ul>
      )}
      {(hidden > 0 || (all && props.o.attention.length > 8)) && (
        <button type="button" className="ov-more" onClick={() => setAll(!all)}>
          {all ? "عرض أقل" : `عرض الكل (${props.o.attention.length})`}
        </button>
      )}
    </Panel>
  );
}

function Agents(props: { agents: OverviewAgent[]; onOpenChat: (id: string) => void }) {
  return (
    <Panel id="agents" title="الوكلاء الآن" count={props.agents.length}>
      {props.agents.length === 0 ? (
        <p className="ov-empty">ما فيه وكيل شغّال الحين.</p>
      ) : (
        <ul className="ov-rows">
          {props.agents.map((a) => {
            const st = STATUS_LABEL[a.status];
            return (
              <li key={a.sessionId} className="ov-row" data-agent={a.sessionId}>
                <span className="ov-row-icon ov-engine" title={engineName(a.engine)}>
                  <EngineLogo engine={a.engine} size={18} />
                </span>
                <div className="ov-row-main">
                  <span className="ov-row-title" dir="auto">
                    {a.title}
                  </span>
                  <span className="ov-row-meta">
                    <span className={`badge tone-${a.mode === "protected" ? "success" : "neutral"}`}>{APPROVAL_MODE_LABEL[a.mode]}</span>
                    {st && <span className={`badge tone-${st.tone}`}>{st.text}</span>}
                    <ProjectChip project={a.project} />
                  </span>
                  {a.lastLine && (
                    <bdi className="ov-lastline" dir="ltr" title={a.lastLine}>
                      {a.lastLine}
                    </bdi>
                  )}
                </div>
                <button type="button" className="btn small" onClick={() => props.onOpenChat(a.sessionId)}>
                  المحادثة
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function Projects(props: { projects: OverviewProject[]; total: number }) {
  return (
    <Panel id="projects" title="المشاريع" action={<a className="ov-link" href={link({ page: "projects" })}>{props.total > props.projects.length ? `كل المشاريع (${props.total})` : "عرض المشاريع"}</a>}>
      <ul className="ov-rows">
        {props.projects.map((p) => (
          <li key={p.key} className="ov-row" data-project={p.key}>
            <div className="ov-row-main">
              <span className="ov-row-title">
                <a href={link(projectRoute(p.key))} dir="auto">
                  {p.name}
                </a>{" "}
                <span className={`badge ${p.source === "github" ? "tone-accent" : "tone-neutral"}`}>{SOURCE_LABEL[p.source]}</span>
              </span>
              <span className="ov-row-meta">
                {p.branch && (
                  <bdi dir="ltr" className="mono">
                    {p.branch}
                  </bdi>
                )}
                {p.changed !== undefined && <span>{p.changed === 0 ? "نظيف" : `${p.changed} ملف متغيّر`}</span>}
                <span>{p.openTasks} مهمة مفتوحة</span>
                {p.pending > 0 && <span className="badge tone-warning">تنتظرك: {p.pending}</span>}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Recent(props: { o: Overview }) {
  return (
    <Panel id="recent" title="آخر النشاط" action={<a className="ov-link" href={link({ page: "activity" })}>عرض السجل</a>}>
      {props.o.recent.length === 0 ? (
        <p className="ov-empty">ما فيه نشاط بعد.</p>
      ) : (
        <ul className="ov-rows ov-compact">
          {props.o.recent.map((r: ActivityRecord, i) => {
            const group = activityGroupOf(r.type);
            const proj = typeof r.project === "string" ? props.o.names[r.project] : undefined;
            return (
              <li key={`${r.at}-${i}`} className={`ov-row tone-${activityTone(r)}`}>
                <span className="ov-row-icon">
                  <NavIcon name={(group && GROUP_ICON[group]) || "activity"} size={14} />
                </span>
                <div className="ov-row-main">
                  <span className="ov-row-title" dir="auto">
                    {activitySummary(r)}
                  </span>
                  <span className="ov-row-meta">
                    <time dateTime={new Date(r.at).toISOString()}>{agoLabel(r.at, props.o.at)}</time>
                    {proj && <span>{proj}</span>}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function when(ms: number, tz: string): string {
  try {
    return new Date(ms).toLocaleString("ar", { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone: tz });
  } catch {
    return new Date(ms).toLocaleString("ar");
  }
}

function Schedules(props: { o: Overview }) {
  return (
    <Panel id="schedules" title="الجدولة القادمة">
      {props.o.schedules.length === 0 ? (
        <p className="ov-empty">ما فيه جدولة مفعّلة. تقدر تضيفها من صفحة المهام.</p>
      ) : (
        <ul className="ov-rows">
          {props.o.schedules.map((s) => (
            <li key={s.project.key} className="ov-row" data-schedule={s.project.key}>
              <span className="ov-row-icon">
                <NavIcon name="soon" size={15} />
              </span>
              <div className="ov-row-main">
                <span className="ov-row-title">
                  <ProjectChip project={s.project} />
                  {s.list && <span className="ov-muted"> · {s.list}</span>}
                </span>
                <span className="ov-row-meta">
                  <span>{when(s.nextRun, s.timeZone)}</span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** خطوات البداية: تتعلّم تلقائياً من بيانات الخادم */
export function Onboarding({ o }: { o: Overview }) {
  const steps = onboardingSteps(o);
  const done = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done);
  return (
    <section className="ov-panel ov-onboarding" aria-labelledby="ov-onboarding" data-panel="onboarding">
      <header className="ov-panel-head">
        <h2 id="ov-onboarding">ابدأ مع Kecode</h2>
        <span className="ov-muted" dir="auto">
          {done} من {steps.length}
        </span>
      </header>
      <div className="ov-progress" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done} aria-label="تقدّم الإعداد">
        <span style={{ inlineSize: `${(done / steps.length) * 100}%` }} />
      </div>
      <ol className="ov-steps">
        {steps.map((s) => (
          <li key={s.id} className={`ov-step ${s.done ? "is-done" : ""}`} data-step={s.id} data-done={s.done}>
            <span className="ov-step-mark" aria-hidden="true">
              {s.done ? <NavIcon name="check" size={14} stroke={2.2} /> : null}
            </span>
            <div className="ov-row-main">
              <a className="ov-row-title" href={link(s.to)}>
                {s.label}
              </a>
              <span className="ov-row-meta">{s.hint}</span>
            </div>
            {s === next && (
              <a className="btn small primary" href={link(s.to)}>
                ابدأ
              </a>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function OverviewPage(props: {
  overview: Overview | null;
  connected: boolean;
  projects: ProjectEntry[];
  send: (c: ClientCommand) => void;
  onNewSession: () => void;
  onOpenSession: (id: string) => void;
  onOpenChat: (id: string) => void;
  onNavigate: (r: Route) => void;
  /** الاسم من الملف الشخصي (للتحية) */
  name?: string;
}) {
  const { overview: o, connected } = props;
  // DEMO: remove before release
  // بيانات تجريبية: الأزرار تتنقّل فقط أو تعرض «عنصر تجريبي»، وما ينفَّذ شي
  const demo = !!o?.demo;
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>();
  const demoToast = () => {
    setToast("عنصر تجريبي");
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2500);
  };
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const send = demo ? (c: ClientCommand) => (c.type === "overview-get" ? props.send(c) : demoToast()) : props.send;
  const onOpenSession = demo ? () => demoToast() : props.onOpenSession;
  const onOpenChat = demo ? () => demoToast() : props.onOpenChat;
  // اشتراك الصفحة بالتحديثات الحية؛ يتجدد مع كل اتصال
  useEffect(() => {
    if (connected) send({ type: "overview-get" });
  }, [connected, send]);

  const actions = (
    <>
      <a className="btn small" href={link({ page: "tasks", tasks: { new: true } })} aria-disabled={!connected}>
        <IconPlus size={14} /> مهمة جديدة
      </a>
      <button type="button" className="btn small primary" disabled={!connected} onClick={props.onNewSession}>
        <IconPlus size={14} /> جلسة جديدة
      </button>
    </>
  );
  return (
    <div className="page overview" data-page="overview">
      <PageHead title={greetingFor(props.name)} sub="هذا ملخص شغلك الحين: ما ينتظرك، ومن يشتغل، وآخر ما صار." actions={actions} />
      {/* DEMO: remove before release */}
      {demo && (
        <div className="ov-demo-banner" role="status">
          بيانات تجريبية — KECODE_DEMO
        </div>
      )}
      {toast && (
        <div className="ov-toast" role="status">
          {toast}
        </div>
      )}
      {!connected && (
        <div className="banner tone-danger" role="alert">
          <div>
            <strong>الخادم غير متصل.</strong> الأرقام قد تكون قديمة؛ تتحدّث تلقائياً عند رجوع الاتصال.
          </div>
        </div>
      )}
      {!o ? (
        <div className="ov-loading" role="status">
          {connected ? "جارٍ تحميل النظرة العامة…" : "بانتظار الاتصال بالخادم…"}
        </div>
      ) : (
        <>
          {showOnboarding(o) && <Onboarding o={o} />}
          {o.projectCount > 0 && (
            <>
              <Kpis o={o} />
              <div className="ov-grid">
                <div className="ov-col">
                  <Attention o={o} projects={props.projects} connected={connected} send={send} onOpenSession={onOpenSession} onNavigate={props.onNavigate} />
                  <Agents agents={o.agents} onOpenChat={onOpenChat} />
                </div>
                <div className="ov-col">
                  <Projects projects={o.projects} total={o.projectCount} />
                  <Recent o={o} />
                  <Schedules o={o} />
                </div>
              </div>
            </>
          )}
          {o.projectCount === 0 && <p className="ov-empty-note">أضف أول مشروع وتظهر هنا مهامه وجلساته وتكلفته.</p>}
        </>
      )}
    </div>
  );
}

