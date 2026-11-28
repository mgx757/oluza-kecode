import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { APPROVAL_MODE_LABEL, activitySummary, activityTone, type ActivityRecord, type ClientCommand, type Engine, type ModelChoice, type Overview, type OverviewAgent, type OverviewAttention, type OverviewDecision, type OverviewPeriod, type OverviewProject, type ProjectEntry } from "@seework/shared";
import { useSetting } from "./appSettings";
import { EngineLogo } from "./engineLogos";
import { NavIcon } from "./icons";
import { hashFor, type Route } from "./nav";
import { agoLabel } from "./projectsModel";
import {
  ATTENTION_VIEW,
  freshModelKeys,
  trackSeenModels,
  DECISION_KIND,
  attentionSlice,
  attentionTarget,
  PERIOD_LABEL,
  addDismissed,
  avatarColor,
  bulkSafe,
  clock,
  dayLabel,
  elapsed,
  isPeriod,
  nowHeadline,
  onboardingSteps,
  parseDismissed,
  projectRoute,
  showOnboarding,
  sparkline,
  statDelta,
  statLabel,
  statValue,
  tipsFor,
  type OnboardingStep,
  type TipView,
} from "./overviewModel";
import { engineName } from "./sessionUi";
import type { Team } from "./useTeam";

const link = (r: Route) => hashFor(r);

/** أيقونات صغيرة خاصة بالصفحة (خطوط فقط، تتبع currentColor) */
const GLYPH = {
  sessions: "m8 7-5 5 5 5M16 7l5 5-5 5",
  time: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2",
  cost: "M12 3v18M17 7H9.5a3 3 0 0 0 0 6h5a3 3 0 0 1 0 6H6",
  tasks: "M5 4.5h14v15H5zM8.5 12l2.5 2.5 4.5-5",
  tip: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z",
  x: "M6 6l12 12M18 6 6 18",
  ok: "m5 12.5 4.5 4.5L19 7",
  send: "M12 19V5M5 12l7-7 7 7",
  folder: "M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
} as const;

function Glyph({ d, size = 16, stroke = 1.8 }: { d: string; size?: number; stroke?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function Area({ values, h = 30, className = "ov-area" }: { values: number[]; h?: number; className?: string }) {
  const { line, area } = sparkline(values.length > 1 ? values : [0, ...values], 100, h, 2);
  return (
    <svg className={className} viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={area} className="ov-area-fill" />
      <path d={line} className="ov-area-line" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Eng({ engine, size = 17 }: { engine: Engine; size?: number }) {
  return (
    <span className="ov-eng" title={engineName(engine)}>
      <EngineLogo engine={engine} size={size} />
      <span className="sr-only">{engineName(engine)}</span>
    </span>
  );
}

function Card(props: { id: string; title: string; badge?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`ov-card ${props.className ?? ""}`} aria-labelledby={`ov-${props.id}`} data-panel={props.id}>
      <header className="ov-head">
        <h2 id={`ov-${props.id}`}>{props.title}</h2>
        {props.badge}
        {props.actions && <div className="ov-head-actions">{props.actions}</div>}
      </header>
      {props.children}
    </section>
  );
}

// ───────────────────────────── 1) جولة «ابدأ مع SeeWork» ─────────────────────────────

const TOUR_UI: Record<OnboardingStep["id"], { go: string; cap: string }> = {
  project: { go: "إضافة مشروع", cap: "المشاريع" },
  brain: { go: "فتح عقل المشروع", cap: "عقل المشروع" },
  task: { go: "مهمة جديدة", cap: "المهام" },
  reviewed: { go: "تشغيل المهمة", cap: "Kecode" },
};

function TourPreview({ id }: { id: OnboardingStep["id"] }) {
  switch (id) {
    case "project":
      return (
        <div className="ov-demo">
          <div className="ov-drop">
            <Glyph d={`${GLYPH.folder}M12 11v5M9.5 13.5h5`} size={34} stroke={1.6} />
            <b>اسحب مجلد المشروع هنا</b>
            <small>أو اختر من GitHub</small>
          </div>
          <div className="ov-dcard">
            <span className="ov-dcard-ico">
              <Glyph d={GLYPH.folder} size={18} stroke={1.7} />
            </span>
            <span className="ov-grow">
              <b>my-app</b> <small className="ov-mono">main</small>
            </span>
            <span className="ov-pill g">انضاف ✓</span>
          </div>
        </div>
      );
    case "brain":
      return (
        <div className="ov-demo">
          <div className="ov-dcard ov-col-card">
            <b>قواعد my-app</b>
            <span className="ov-rule">استخدم TypeScript الصارم</span>
            <span className="ov-rule">الواجهة RTL والنصوص بالعربي</span>
            <span className="ov-rule ov-typing">شغّل الاختبارات قبل أي دمج</span>
          </div>
        </div>
      );
    case "task":
      return (
        <div className="ov-demo">
          <div className="ov-dcard ov-col-card">
            <span className="ov-inline">
              <span className="ov-pill a">مهمة</span>
              <b>صفحة تسجيل الدخول</b>
            </span>
            <small className="ov-text-2">نموذج بريد وكلمة مرور، ورسالة خطأ واضحة.</small>
            <span className="ov-rule">يقبل Enter للإرسال</span>
            <span className="ov-rule">اختبار للحالة الفاشلة</span>
          </div>
        </div>
      );
    case "reviewed":
      return (
        <div className="ov-demo">
          <div className="ov-dcard">
            <Eng engine="claude-code" />
            <span className="ov-grow">
              <b>صفحة تسجيل الدخول</b>
              <small className="ov-mono ov-block">يعدّل src/Login.tsx</small>
            </span>
            <span className="ov-diff" dir="ltr">
              <span className="p">+24</span> <span className="m">−2</span>
            </span>
          </div>
          <div className="ov-prev" dir="ltr">
            <div className="r">- return null;</div>
            <div className="a">{"+ return <LoginForm onSubmit={signIn} />;"}</div>
          </div>
          <div className="ov-demo-actions" aria-hidden="true">
            <span className="ov-no">
              <Glyph d={GLYPH.x} size={15} stroke={2.4} />
            </span>
            <span className="ov-yes">
              <Glyph d={GLYPH.ok} size={15} stroke={2.6} />
            </span>
          </div>
        </div>
      );
  }
}

function Tour(props: { o: Overview; onNavigate: (r: Route) => void; onDismiss: () => void }) {
  const steps = onboardingSteps(props.o);
  const done = steps.filter((s) => s.done).length;
  const [idx, setIdx] = useState(() => Math.max(0, steps.findIndex((s) => !s.done)));
  const cur = steps[idx] ?? steps[0];
  const ui = TOUR_UI[cur.id];
  const last = idx === steps.length - 1;
  return (
    <section className="ov-card ov-tour" aria-labelledby="ov-tour-t" data-panel="tour">
      <div>
        <h2 id="ov-tour-t" className="ov-hero-title">
          ابدأ مع SeeWork
        </h2>
        <p className="ov-lead">أربع خطوات وتشغّل أول وكيل على مشروعك. الجولة تتعلّم من شغلك وتختفي لما تخلص.</p>
        <div className="ov-tbar" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done} aria-label={`التقدّم: ${done} من ${steps.length}`}>
          <i style={{ inlineSize: `${(done / steps.length) * 100}%` }} />
        </div>
        <ol className="ov-tsteps">
          {steps.map((s, i) => (
            <li key={s.id} className={s.done ? "done" : ""} data-step={s.id}>
              <button type="button" aria-current={i === idx ? "step" : undefined} onClick={() => setIdx(i)}>
                <span className="ov-mk" aria-hidden="true">
                  {s.done ? "✓" : i + 1}
                </span>
                <span>
                  <b>{s.label}</b>
                  <small>{s.hint}</small>
                </span>
                {s.done && <span className="sr-only">(تمت)</span>}
              </button>
            </li>
          ))}
        </ol>
        <div className="ov-tctl">
          <button type="button" className="ov-btn pri" onClick={() => props.onNavigate(cur.to)}>
            {cur.done ? "تمت ✓" : ui.go}
          </button>
          <button type="button" className="ov-btn" onClick={() => (last ? props.onDismiss() : setIdx(idx + 1))}>
            {last ? "إنهاء" : "التالي"}
          </button>
          <button type="button" className="ov-skip" onClick={props.onDismiss}>
            تخطّي الجولة
          </button>
        </div>
      </div>
      <div className="ov-stage" aria-live="polite">
        <span className="ov-cap">معاينة: {ui.cap}</span>
        <TourPreview key={cur.id} id={cur.id} />
      </div>
    </section>
  );
}

// ───────────────────────────── 2) شريط «الحين» ─────────────────────────────

function Lane({ a, now, onOpen }: { a: OverviewAgent; now: number; onOpen: () => void }) {
  const waiting = a.status === "awaiting-approval" ? "ينتظر موافقتك" : a.status === "awaiting-answer" ? "ينتظر جوابك" : null;
  return (
    <li>
      <button type="button" className="ov-lane" onClick={onOpen} data-agent={a.sessionId} aria-label={`${a.title}، ${a.project.name}، ${engineName(a.engine)}: فتح المحادثة`}>
        <Eng engine={a.engine} />
        <span className="ov-lane-t" dir="auto">
          {a.title}
          <small>{a.project.name}</small>
        </span>
        <span className="ov-lane-tm ov-num" title="منذ بداية الدور">
          {elapsed(now - a.since)}
        </span>
        <span className="ov-lane-step">
          <bdi className="ov-mono-ish" dir="auto">
            {waiting ?? a.step ?? a.lastLine ?? "يفكّر…"}
          </bdi>
          <span className={`ov-prog ${waiting ? "wait" : "live"}`} aria-hidden="true">
            <i />
          </span>
        </span>
      </button>
    </li>
  );
}

function NowBand(props: { o: Overview; decisions: OverviewDecision[]; now: number; onReview: () => void; onNewSession: () => void; onOpenChat: (id: string) => void }) {
  const { o } = props;
  const waiting = props.decisions.length + o.pending.questions;
  const head = nowHeadline(o.agents.length, waiting);
  const asks = o.attention.filter((a) => a.kind === "question" || a.kind === "approval").map((a) => a.at);
  const oldest = Math.min(...props.decisions.map((d) => d.at), ...asks);
  return (
    <section className={`ov-card ov-now${head.calm ? " calm" : ""}`} aria-labelledby="ov-now-t" data-panel="now">
      <div>
        <h2 id="ov-now-t" className="ov-hero-title">
          {head.parts.map((p, i) =>
            typeof p === "string" ? (
              <span key={i}>{p}</span>
            ) : (
              <b key={i} className="ov-num">
                {p.n}
              </b>
            ),
          )}
        </h2>
        <p>{waiting && Number.isFinite(oldest) ? `أقدم طلب ينتظر ${agoLabel(oldest, props.now).replace(/^قبل /, "من ")}. وافق عليه عشان يكمّل الوكيل شغله.` : o.agents.length ? "الوكلاء يكملون شغلهم. تابع خطواتهم هنا." : "تقدر تبدأ جلسة جديدة أو تتابع مشاريعك."}</p>
        <div className="ov-cta">
          {waiting > 0 && (
            <button type="button" className="ov-btn pri" onClick={props.onReview}>
              راجع الطلبات
            </button>
          )}
          <button type="button" className={`ov-btn${waiting ? "" : " pri"}`} onClick={props.onNewSession}>
            جلسة جديدة
          </button>
        </div>
      </div>
      <div className="ov-now-live">
        {o.agents.length > 0 ? (
          <ul className="ov-lanes" aria-label="الوكلاء الشغالين الحين">
            {o.agents.map((a) => (
              <Lane key={a.sessionId} a={a} now={props.now} onOpen={() => props.onOpenChat(a.sessionId)} />
            ))}
          </ul>
        ) : (
          <p className="ov-now-idle">ما فيه وكيل شغّال الحين.</p>
        )}
        {o.steps.length > 0 && (
          <ul className="ov-feed" aria-label="آخر خطوات الوكلاء" aria-live="polite">
            {o.steps.map((s) => (
              <li key={`${s.sessionId}-${s.at}`}>
                <time className="ov-num" dateTime={new Date(s.at).toISOString()}>
                  {clock(s.at)}
                </time>
                <span dir="auto">
                  {engineName(s.engine)} <bdi>{s.text}</bdi>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// ───────────────────────────── 3) الملخص ─────────────────────────────

const STAT_ICON = { sessions: GLYPH.sessions, time: GLYPH.time, cost: GLYPH.cost, tasks: GLYPH.tasks } as const;

function Summary(props: { o: Overview; period: OverviewPeriod; setPeriod: (p: OverviewPeriod) => void }) {
  const stats = props.o.summary?.[props.period] ?? [];
  return (
    <>
      <div className="ov-sechead">
        <h2 id="ov-summary">الملخص</h2>
        <div className="ov-seg" role="group" aria-label="الفترة">
          {(Object.keys(PERIOD_LABEL) as OverviewPeriod[]).map((p) => (
            <button key={p} type="button" aria-pressed={p === props.period} onClick={() => props.setPeriod(p)}>
              {PERIOD_LABEL[p]}
            </button>
          ))}
        </div>
      </div>
      {stats.length > 0 && (
        <section className="ov-stats" aria-labelledby="ov-summary" data-panel="summary">
          {stats.map((s) => {
            const d = statDelta(s.value, s.prev);
            return (
              <div key={s.id} className="ov-card ov-stat" data-stat={s.id}>
                <span className="ov-stat-ic">
                  <Glyph d={STAT_ICON[s.id]} size={19} />
                </span>
                <span className="ov-stat-l">{statLabel(s.id, props.period)}</span>
                <span className="ov-stat-v">
                  <b className="ov-num" dir="ltr">
                    {statValue(s.id, s.value)}
                  </b>
                  <span className={`ov-delta ${d.dir}`} dir="ltr" title={`الفترة السابقة: ${statValue(s.id, s.prev)}`}>
                    {d.text}
                  </span>
                </span>
                <Area values={s.series} />
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}

// ───────────────────────────── 4) تنتظر قرارك ─────────────────────────────

function DecisionRow(props: { d: OverviewDecision; open: boolean; gone: boolean; disabled: boolean; toggle: () => void; decide: (ok: boolean) => void }) {
  const { d } = props;
  const k = DECISION_KIND[d.kind];
  const danger = d.kind === "danger";
  return (
    <li className={`ov-dec${props.gone ? " gone" : ""}${danger ? " danger" : ""}`} data-decision={d.id}>
      <div
        className="ov-dec-row"
        role="button"
        tabIndex={0}
        aria-expanded={props.open}
        aria-controls={`ov-prev-${d.id}`}
        onClick={props.toggle}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
            e.preventDefault();
            props.toggle();
          }
        }}
      >
        <Eng engine={d.engine} />
        <span className="ov-grow">
          <b className="ov-dec-t" dir="auto">
            <bdi>{d.target}</bdi>
          </b>
          <small>
            {d.title} · {d.project.name} · {k.label}
          </small>
        </span>
        {d.add !== undefined && !danger ? (
          <span className="ov-diff" dir="ltr" aria-label={`${d.add} سطر مضاف و${d.del ?? 0} محذوف`}>
            <span className="p">+{d.add}</span> <span className="m">−{d.del ?? 0}</span>
          </span>
        ) : (
          k.pill && <span className={`ov-pill ${k.pill.tone}`}>{k.pill.text}</span>
        )}
        <button
          type="button"
          className="ov-no"
          disabled={props.disabled}
          aria-label={`رفض: ${d.target}`}
          onClick={(e) => {
            e.stopPropagation();
            props.decide(false);
          }}
        >
          <Glyph d={GLYPH.x} size={15} stroke={2.4} />
        </button>
        <button
          type="button"
          className="ov-yes"
          disabled={props.disabled}
          aria-label={danger ? `موافقة رغم الخطر: ${d.target}` : `موافقة: ${d.target}`}
          onClick={(e) => {
            e.stopPropagation();
            props.decide(true);
          }}
        >
          <Glyph d={GLYPH.ok} size={15} stroke={2.6} />
        </button>
      </div>
      {props.open && (
        <div className="ov-prev" id={`ov-prev-${d.id}`} dir="ltr">
          {d.preview.length ? (
            d.preview.map((l, i) => (
              <div key={i} className={l.k === "+" ? "a" : l.k === "-" ? "r" : ""}>
                {l.k === " " ? "  " : `${l.k} `}
                {l.t}
              </div>
            ))
          ) : (
            <div>…</div>
          )}
        </div>
      )}
    </li>
  );
}

function Decisions(props: { o: Overview; decisions: OverviewDecision[]; connected: boolean; decide: (d: OverviewDecision, ok: boolean) => void; gone: Set<string>; onNavigate: (r: Route) => void; onOpenSession: (id: string) => void; sectionRef: React.RefObject<HTMLElement> }) {
  const [open, setOpen] = useState<string | null>(null);
  const safe = bulkSafe(props.decisions.filter((d) => !props.gone.has(d.id)));
  const questions = props.o.attention.filter((a) => a.kind === "question");
  const total = props.decisions.length + questions.length;
  return (
    <section ref={props.sectionRef} tabIndex={-1} className="ov-card" aria-labelledby="ov-decisions" data-panel="decisions">
      <header className="ov-head">
        <h2 id="ov-decisions">تنتظر قرارك</h2>
        {total > 0 && <span className="ov-pill w ov-num">{total}</span>}
        <div className="ov-head-actions">
          {safe.length > 0 && (
            <button type="button" className="ov-btn sm" disabled={!props.connected} onClick={() => safe.forEach((d) => props.decide(d, true))} title="كل الطلبات إلا الخطرة">
              موافقة على غير الخطرة
            </button>
          )}
          <a className="ov-more" href={link({ page: "workspace", tab: "sessions" })}>
            عرض الكل
          </a>
        </div>
      </header>
      {total === 0 ? (
        <p className="ov-done-msg" role="status">
          <i aria-hidden="true">✓</i>ما فيه شي ينتظرك. الوكلاء يكملون شغلهم.
        </p>
      ) : (
        <ul className="ov-rows">
          {props.decisions.map((d) => (
            <DecisionRow key={d.id} d={d} open={open === d.id} gone={props.gone.has(d.id)} disabled={!props.connected} toggle={() => setOpen(open === d.id ? null : d.id)} decide={(ok) => props.decide(d, ok)} />
          ))}
          {questions.map((q) => (
            <li key={q.id} className="ov-dec">
              <div className="ov-dec-row static">
                <span className="ov-eng ov-eng-q" aria-hidden="true">
                  <NavIcon name="question" size={16} />
                </span>
                <span className="ov-grow">
                  <b className="ov-dec-t" dir="auto">
                    {q.title}
                  </b>
                  <small>
                    سؤال ينتظر جوابك · {q.project.name}
                  </small>
                </span>
                <button type="button" className="ov-btn sm" onClick={() => (q.sessionId ? props.onOpenSession(q.sessionId) : props.onNavigate({ page: "workspace", tab: "sessions" }))}>
                  جاوب
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ───────────────────────────── 5) نشاط الأسبوع ─────────────────────────────

function WeekBars({ o }: { o: Overview }) {
  const days = o.week ?? [];
  const totals = days.map((d) => d.claude + d.codex);
  const sum = totals.reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...totals);
  const peak = totals.indexOf(Math.max(...totals));
  return (
    <Card id="week" title="نشاط الأسبوع" badge={<span className="ov-pill ov-num">{sum} جلسة</span>}>
      <div className="ov-bars" role="list" aria-label="الجلسات اليومية لكل محرّك في آخر 7 أيام">
        {days.map((d, i) => {
          const today = i === days.length - 1;
          const name = dayLabel(d.at, today);
          const tip = `${name}: ${d.claude} Claude · ${d.codex} Codex`;
          return (
            <div key={d.at} role="listitem" className={`ov-bar${today ? " today" : ""}`} tabIndex={0} aria-label={tip}>
              <span className="ov-tip" aria-hidden="true">
                {tip}
              </span>
              <span className="ov-bar-n ov-num" aria-hidden="true">
                {totals[i]}
              </span>
              <span className="ov-stack" style={{ blockSize: `${Math.max(4, (totals[i] / max) * 100)}%` }} aria-hidden="true">
                <span className="cl" style={{ flexGrow: d.claude }} />
                <span className="cx" style={{ flexGrow: d.codex }} />
              </span>
              <span className="ov-bar-d" aria-hidden="true">
                {name}
              </span>
            </div>
          );
        })}
      </div>
      <div className="ov-legend">
        <span className="ov-key">
          <i className="cl" />
          Claude
        </span>
        <span className="ov-key">
          <i className="cx" />
          Codex
        </span>
        {sum > 0 && (
          <>
            <span>
              الأعلى: {dayLabel(days[peak].at, peak === days.length - 1)} (<span className="ov-num">{totals[peak]}</span>)
            </span>
            <span>
              المعدل: <span className="ov-num">{(sum / Math.max(1, days.length)).toFixed(1)}</span> يومياً
            </span>
          </>
        )}
      </div>
    </Card>
  );
}

// ───────────────────────────── 6) المشاريع ─────────────────────────────

function projectState(p: OverviewProject, now: number): { tone: string; text: string } {
  if (p.live) return { tone: "live", text: "نشط الحين" };
  if (p.pending > 0) return { tone: "wait", text: `تنتظرك: ${p.pending}` };
  if (now - p.lastAt < 86_400_000) return { tone: "ok", text: `آخر نشاط ${agoLabel(p.lastAt, now)}` };
  return { tone: "idle", text: `آخر نشاط ${agoLabel(p.lastAt, now)}` };
}

function Projects(props: { o: Overview; now: number; onNavigate: (r: Route) => void }) {
  const list = props.o.projects.slice(0, 4);
  return (
    <Card
      id="projects"
      title="المشاريع"
      actions={
        <a className="ov-more" href={link({ page: "projects" })}>
          {props.o.projectCount > list.length ? `كل المشاريع (${props.o.projectCount})` : "كل المشاريع"}
        </a>
      }
    >
      {list.length === 0 ? (
        <p className="ov-empty">
          ما فيه مشاريع بعد. <a href={link({ page: "projects" })}>أضف أول مشروع</a>
        </p>
      ) : (
        <ul className="ov-projs">
          {list.map((p) => {
            const st = projectState(p, props.now);
            return (
              <li key={p.key} className="ov-proj" data-project={p.key}>
                <button type="button" className="ov-go" onClick={() => props.onNavigate({ page: "workspace", tab: "sessions", parallel: { project: p.key } })} aria-label={`فتح ${p.name} في Kecode`}>
                  فتح في Kecode
                </button>
                <a className="ov-proj-nm" href={link(projectRoute(p.key))} dir="auto">
                  <i className={`ov-dot ${st.tone}`} aria-hidden="true" />
                  {p.name}
                </a>
                {p.branch && (
                  <bdi className="ov-mono ov-branch" dir="ltr">
                    {p.branch}
                  </bdi>
                )}
                <Area values={p.activity ?? []} h={22} className="ov-area sm" />
                <span className="ov-proj-foot">
                  <small>{st.text}</small>
                  <span className="ov-engs">
                    {(p.engines ?? []).map((e) => (
                      <Eng key={e} engine={e} size={13} />
                    ))}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ───────────────────────────── 7) الفريق ─────────────────────────────

const ONLINE_MS = 10 * 60_000;

function TeamCard(props: { team?: Team; now: number; connected: boolean }) {
  const snap = props.team?.state.snapshot ?? null;
  const [draft, setDraft] = useState("");
  const rows = useMemo(() => {
    if (!snap) return [];
    return snap.conversations
      .filter((c) => c.last)
      .map((c) => {
        const m = c.last!;
        const mine = m.senderId === snap.me.publicId;
        const who = mine ? snap.me : c.members.find((x) => x.publicId === m.senderId);
        return { c, m, mine, name: mine ? "أنت" : (who?.name ?? c.title), id: m.senderId };
      })
      .sort((a, b) => b.m.createdAt - a.m.createdAt)
      .slice(0, 3);
  }, [snap]);
  const unread = snap?.conversations.reduce((n, c) => n + c.unread, 0) ?? 0;
  const target = rows.find((r) => !r.mine) ?? rows[0];
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const body = draft.trim();
    if (!body || !target || !props.team) return;
    props.team.sendMessage(target.c.id, body);
    setDraft("");
  };
  const replyTo = target ? (target.mine ? target.c.title : target.name) : "";
  return (
    <Card
      id="team"
      title="الفريق"
      badge={unread > 0 ? <span className="ov-pill a ov-num">{unread} جديدة</span> : undefined}
      actions={
        <a className="ov-more" href={link({ page: "team" })}>
          فتح الفريق
        </a>
      }
    >
      {rows.length === 0 ? (
        <p className="ov-empty">{snap ? "ما فيه رسائل بعد." : "جارٍ تحميل الفريق…"}</p>
      ) : (
        <ul className="ov-rows">
          {rows.map((r) => {
            const online = r.mine || props.now - r.m.createdAt < ONLINE_MS;
            return (
              <li key={r.m.id} className="ov-row">
                <span className="ov-av" style={{ background: r.mine ? "var(--accent)" : avatarColor(r.id) }} aria-hidden="true">
                  {r.name.trim().charAt(0)}
                  {online && <i className="ov-on" />}
                </span>
                <a className="ov-grow ov-row-link" href={link({ page: "team", team: r.c.id })}>
                  <b>
                    {r.name} <small className="ov-row-when">· {agoLabel(r.m.createdAt, props.now)}</small>
                    {online && <span className="sr-only"> (نشط مؤخراً)</span>}
                  </b>
                  <small dir="auto">{r.m.body}</small>
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {target && (
        <form className="ov-reply" onSubmit={send}>
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`رد سريع على ${replyTo}…`} aria-label={`رد سريع على ${replyTo}`} maxLength={4000} disabled={!props.connected} />
          <button type="submit" aria-label="إرسال" disabled={!props.connected || !draft.trim()}>
            <Glyph d={GLYPH.send} size={15} stroke={2.2} />
          </button>
        </form>
      )}
    </Card>
  );
}

// ───────────────────────────── 8) نصائح SeeWork ─────────────────────────────

function Tips(props: { tips: TipView[]; onRun: (t: TipView) => void; onDismiss: (t: TipView) => void }) {
  return (
    <Card id="tips" title="نصائح SeeWork">
      {props.tips.length === 0 ? (
        <p className="ov-empty">ما فيه نصائح الحين.</p>
      ) : (
        <ul className="ov-tips">
          {props.tips.map((t) => (
            <li key={t.id} data-tip={t.id}>
              <span className="ov-ti" aria-hidden="true">
                <Glyph d={GLYPH.tip} size={15} />
              </span>
              <span className="ov-grow">
                {t.title}
                {t.sub && <small dir="auto">{t.sub}</small>}
              </span>
              <button type="button" className="ov-act" onClick={() => props.onRun(t)}>
                {t.action}
              </button>
              <button type="button" className="ov-x" aria-label={`إخفاء النصيحة: ${t.title}`} onClick={() => props.onDismiss(t)}>
                <Glyph d={GLYPH.x} size={13} stroke={2} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───────────────────────────── الصفحة ─────────────────────────────


// ───────────────────────────── أقسام مسترجعة من الصفحة السابقة ─────────────────────────────

const PILL_TONE: Record<string, string> = { warning: "w", danger: "r", accent: "a", success: "g" };
const AGENT_STATUS: Partial<Record<OverviewAgent["status"], { text: string; tone: string }>> = {
  running: { text: "يعمل", tone: "a" },
  "awaiting-approval": { text: "ينتظر موافقتك", tone: "w" },
  "awaiting-answer": { text: "ينتظر جوابك", tone: "w" },
};

function Attention(props: { o: Overview; projects: ProjectEntry[]; connected: boolean; send: (c: ClientCommand) => void; onOpenSession: (id: string) => void; onNavigate: (r: Route) => void }) {
  const [all, setAll] = useState(false);
  const list = props.o.attention ?? [];
  const { shown, hidden } = attentionSlice(list, all);
  const run = (a: OverviewAttention) => {
    const target = attentionTarget(a);
    if (target.command === "task-retry" && a.taskId) {
      const dir = props.projects.find((p) => p.key === a.project.key)?.dir;
      if (dir) return props.send({ type: "task-retry", path: dir, taskId: a.taskId });
    }
    if (target.openSession) return props.onOpenSession(target.openSession);
    if (target.route) props.onNavigate(target.route);
  };
  return (
    <Card id="attention" title="طلبات الموافقة والتنبيهات" badge={list.length > 0 ? <span className="ov-pill w">{list.length}</span> : undefined}>
      {shown.length === 0 ? (
        <p className="ov-empty" role="status">ما فيه شي ينتظرك ✓</p>
      ) : (
        <ul className="ov-rows">
          {shown.map((a) => {
            const v = ATTENTION_VIEW[a.kind];
            const target = attentionTarget(a);
            return (
              <li key={a.id} className="ov-row" data-kind={a.kind}>
                <span className={`ov-row-ico tone-${v.tone}`} aria-hidden="true"><NavIcon name={v.icon} size={15} /></span>
                <span className="ov-grow">
                  <b dir="auto">{a.title}</b>
                  <small>{v.verb} · {a.project.name} · {agoLabel(a.at, props.o.at)}</small>
                </span>
                <button type="button" className={`ov-btn sm${v.action !== "open" ? " pri" : ""}`} disabled={!props.connected && !!target.command} onClick={() => run(a)}>{v.actionLabel}</button>
              </li>
            );
          })}
        </ul>
      )}
      {(hidden > 0 || (all && list.length > 8)) && (
        <button type="button" className="ov-more ov-more-btn" onClick={() => setAll(!all)}>{all ? "عرض أقل" : `عرض الكل (${list.length})`}</button>
      )}
    </Card>
  );
}

function ActiveAgents(props: { agents: OverviewAgent[]; onOpenChat: (id: string) => void }) {
  return (
    <Card id="agents" title="الوكلاء النشطون" badge={props.agents.length > 0 ? <span className="ov-pill a">{props.agents.length}</span> : undefined}>
      {props.agents.length === 0 ? (
        <p className="ov-empty">ما فيه وكيل شغّال الحين.</p>
      ) : (
        <ul className="ov-rows">
          {props.agents.map((a) => {
            const st = AGENT_STATUS[a.status];
            return (
              <li key={a.sessionId} className="ov-row" data-agent={a.sessionId}>
                <Eng engine={a.engine} size={15} />
                <span className="ov-grow">
                  <b dir="auto">{a.title}</b>
                  <small className="ov-row-tags">
                    {st && <span className={`ov-pill ${st.tone}`}>{st.text}</span>}
                    <span className={`ov-pill${a.mode === "protected" ? " g" : ""}`}>{APPROVAL_MODE_LABEL[a.mode]}</span>
                    <span>{a.project.name}</span>
                  </small>
                  {a.lastLine && <bdi className="ov-lastline" dir="ltr" title={a.lastLine}>{a.lastLine}</bdi>}
                </span>
                <button type="button" className="ov-btn sm" onClick={() => props.onOpenChat(a.sessionId)}>المحادثة</button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function Recent(props: { o: Overview }) {
  const list = props.o.recent ?? [];
  return (
    <Card id="recent" title="آخر النشاط" actions={<a className="ov-more" href={link({ page: "activity" })}>عرض السجل</a>}>
      {list.length === 0 ? (
        <p className="ov-empty">ما فيه نشاط بعد.</p>
      ) : (
        <ul className="ov-rows ov-rows-tight">
          {list.slice(0, 8).map((r: ActivityRecord, i) => {
            const proj = typeof r.project === "string" ? props.o.names?.[r.project] : undefined;
            return (
              <li key={`${r.at}-${i}`} className="ov-row">
                <i className={`ov-dot ${PILL_TONE[activityTone(r)] ?? ""}`} aria-hidden="true" />
                <span className="ov-grow">
                  <b dir="auto">{activitySummary(r)}</b>
                  <small>{agoLabel(r.at, props.o.at)}{proj ? ` · ${proj}` : ""}</small>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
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
  /** الاسم من الملف الشخصي */
  name?: string;
  team?: Team;
  models?: Partial<Record<Engine, ModelChoice[]>>;
}) {
  const { overview: o, connected } = props;
  // DEMO: remove before release
  // بيانات تجريبية: القرارات وفتح الجلسات تعرض «عنصر تجريبي» وما ينفَّذ شي (إعدادات الواجهة والفريق تمر عادي)
  const demo = !!o?.demo;
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>();
  const demoToast = () => {
    setToast("عنصر تجريبي");
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2500);
  };
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const realSend = props.send;
  const onOpenSession = demo ? () => demoToast() : props.onOpenSession;
  const onOpenChat = demo ? () => demoToast() : props.onOpenChat;

  // اشتراك الصفحة بالتحديثات الحية؛ يتجدد مع كل اتصال
  useEffect(() => {
    if (connected) realSend({ type: "overview-get" });
  }, [connected, realSend]);

  // حالة الواجهة المحفوظة مع الإعدادات (مع قيمة محلية فورية لحين رد الخادم)
  const savedTour = useSetting<boolean>("overview.tourDismissed");
  const savedPeriod = useSetting<string>("overview.period");
  const savedDismissed = useSetting<string>("overview.dismissed");
  const [local, setLocal] = useState<{ tour?: boolean; period?: OverviewPeriod; dismissed?: string }>({});
  const tourDismissed = local.tour ?? savedTour === true;
  const period: OverviewPeriod = local.period ?? (isPeriod(savedPeriod) ? savedPeriod : "week");
  const dismissed = parseDismissed(local.dismissed ?? savedDismissed);
  const save = (key: string, value: string | boolean) => realSend({ type: "settings-set", key, value });

  // الوقت المنقضي يمشي كل ثانية (كل 5 ثوانٍ مع تقليل الحركة)
  const [now, setNow] = useState(() => Date.now());
  const live = (o?.agents.length ?? 0) > 0;
  useEffect(() => {
    if (!live) return;
    const reduce = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches || document.documentElement.getAttribute("data-motion") === "reduce";
    const t = setInterval(() => setNow(Date.now()), reduce ? 5000 : 1000);
    return () => clearInterval(t);
  }, [live]);
  useEffect(() => setNow(Date.now()), [o?.at]);

  // القرارات: نخفي الصف فوراً بعد الضغط (الخادم يرسل نسخة جديدة بعدها)
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const decisions = (o?.decisions ?? []).filter((d) => !hidden.has(d.id));
  const decide = (d: OverviewDecision, ok: boolean) => {
    if (demo) demoToast();
    else realSend(ok ? { type: "approve", sessionId: d.sessionId, id: d.id } : { type: "reject", sessionId: d.sessionId, id: d.id });
    setGone((s) => new Set(s).add(d.id));
    setTimeout(() => setHidden((s) => new Set(s).add(d.id)), 280);
  };
  const decisionsRef = useRef<HTMLElement>(null);
  const review = () => {
    const el = decisionsRef.current;
    if (!el) return props.onNavigate({ page: "workspace", tab: "sessions" });
    el.scrollIntoView({ block: "start", behavior: globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    el.focus({ preventScroll: true });
  };

  // سجل النماذج اللي شفناها (محلي): نصيحة «نموذج جديد» تطلع بس لنموذج ظهر أول مرة خلال أسبوع
  const fresh = useMemo(() => {
    const models = props.models ?? {};
    if (!Object.keys(models).length) return new Set<string>();
    let seen: Record<string, number> | null = null;
    try {
      const raw = localStorage.getItem("seework.models.seen");
      seen = raw ? (JSON.parse(raw) as Record<string, number>) : null;
    } catch {
      seen = null;
    }
    const r = trackSeenModels(models, seen, Date.now());
    if (r.changed) {
      try {
        localStorage.setItem("seework.models.seen", JSON.stringify(r.seen));
      } catch {
        /* التخزين ممنوع */
      }
    }
    return freshModelKeys(r.seen, Date.now());
  }, [props.models]);
  const tips = o ? tipsFor(o.tips ?? [], props.models ?? {}, dismissed, fresh) : [];
  const dismissTip = (t: TipView) => {
    const v = addDismissed(dismissed, t.ids);
    setLocal((l) => ({ ...l, dismissed: v }));
    save("overview.dismissed", v);
  };
  const runTip = (t: TipView) => {
    if (t.run.newSession) props.onNewSession();
    else if (t.run.route) props.onNavigate(t.run.route);
  };

  const isNew = !!o && showOnboarding(o) && !tourDismissed;

  return (
    <div className="page overview" data-page="overview">
      <h1 className="sr-only">نظرة عامة</h1>
      {/* DEMO: remove before release */}
      {demo && (
        <div className="ov-demo-banner" role="status">
          بيانات تجريبية — SEEWORK_DEMO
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
          {isNew ? (
            <Tour
              o={o}
              onNavigate={props.onNavigate}
              onDismiss={() => {
                setLocal((l) => ({ ...l, tour: true }));
                save("overview.tourDismissed", true);
              }}
            />
          ) : (
            <>
              <NowBand o={o} decisions={decisions} now={now} onReview={review} onNewSession={props.onNewSession} onOpenChat={onOpenChat} />
              <Summary
                o={o}
                period={period}
                setPeriod={(p) => {
                  setLocal((l) => ({ ...l, period: p }));
                  save("overview.period", p);
                }}
              />
            </>
          )}
          <div className="ov-grid">
            <div className="ov-col">
              {!isNew && <Decisions o={o} decisions={decisions} connected={connected} decide={decide} gone={gone} onNavigate={props.onNavigate} onOpenSession={onOpenSession} sectionRef={decisionsRef} />}
              <Attention o={o} projects={props.projects} connected={connected} send={demo ? () => demoToast() : realSend} onOpenSession={onOpenSession} onNavigate={props.onNavigate} />
              <ActiveAgents agents={o.agents} onOpenChat={onOpenChat} />
              {!isNew && <WeekBars o={o} />}
            </div>
            <div className="ov-col">
              <Projects o={o} now={now} onNavigate={props.onNavigate} />
              <Recent o={o} />
              <TeamCard team={props.team} now={now} connected={connected} />
              <Tips tips={tips} onRun={runTip} onDismiss={dismissTip} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
