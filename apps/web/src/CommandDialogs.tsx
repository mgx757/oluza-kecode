import { ENGINES, type Engine, type EnginePlan, type PlanLimit, type SessionInfo } from "@kecode/shared";
import { costLabel, totalCost, usd, usdFull } from "./cost";
import { EngineIcon, IconRetry } from "./icons";
import { useNow } from "./ticker";
import { limitLevel, limitPercents, remainingLabel, resetCountdown, resetTitle, updatedLabel } from "./usageModel";
import { groupTitle, SkillOrigin } from "./CommandMenu";
import { COMMAND_GROUPS, type MenuCommand } from "./commands";
import { Modal } from "./Modal";
import { engineName, num } from "./sessionUi";
import { folderName, projectDir, projectKey } from "./sidebarModel";
import type { FeedItem, UsagePageData } from "./useServer";
import { EngineErrorMessage } from "./EngineErrorMessage";
import { composerText as tx } from "./composerLocale";

/** /help: كل الأوامر مع وصفها، مقسومة حسب المصدر */
export function HelpDialog(props: { items: MenuCommand[]; engineLabel: string; loading: boolean; onClose: () => void }) {
  const groups = COMMAND_GROUPS.map((g) => ({ g, items: props.items.filter((c) => c.group === g) }));
  return (
    <Modal title="الأوامر" onClose={props.onClose} className="cmd-help">
      <div className="modal-body">
        <p className="muted">اكتب / في مربع الكتابة. تنقّل بالأسهم، واختر بـ Enter أو Tab.</p>
        {groups.filter(({ g, items }) => items.length || (g === "engine" && props.loading)).map(({ g, items }) => (
          <section key={g} aria-label={groupTitle(g, props.engineLabel)}>
            <h3>{groupTitle(g, props.engineLabel)}</h3>
            {g === "engine" && props.loading && items.length === 0 && <p className="muted">جاري جلب القائمة…</p>}
            {items.length > 0 && (
              <dl className="cmd-help-list">
                {items.map((c) => (
                  <div key={c.name} className="cmd-help-row">
                    <dt>
                      <bdi dir="ltr" className="mono">
                        /{c.name}
                      </bdi>
                      {c.argumentHint && (
                        <bdi dir="ltr" className="mono muted">
                          {" "}
                          {c.argumentHint}
                        </bdi>
                      )}
                    </dt>
                    <dd dir="auto">
                      <span className={c.group === "skill" ? "skill-description" : undefined}>{c.description}</span>
                      {c.skill && <> <SkillOrigin skill={c.skill} /></>}
                      {c.aliases?.length ? (
                        <span className="muted">
                          {" "}
                          · أو{" "}
                          <bdi dir="ltr" className="mono">
                            {c.aliases.map((a) => `/${a}`).join(" ")}
                          </bdi>
                        </span>
                      ) : null}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        ))}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          إغلاق
        </button>
      </footer>
    </Modal>
  );
}

/** شريط حد واحد: اسمه كما يسميه المحرّك، نسبة المستخدم، المتبقي، وعدّاد التجدد */
function LimitRow({ limit, now }: { limit: PlanLimit; now: number }) {
  const p = limitPercents(limit.utilization);
  const level = limitLevel(limit.utilization);
  const countdown = resetCountdown(limit.resetsAt, now);
  return (
    <li className={`limit-row lvl-${level}`}>
      <div className="limit-top">
        <span className="limit-label">{limit.label}</span>
        <span className="limit-pct mono" dir="ltr">
          {p ? `${p.used}%` : "—"}
        </span>
      </div>
      <span className="plan-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p?.used} aria-valuetext={p ? `مستخدم ${p.used}٪، ${remainingLabel(limit.utilization)}` : "غير معروف"} aria-label={limit.label}>
        <i style={{ inlineSize: `${p?.used ?? 0}%` }} />
      </span>
      <div className="limit-foot muted small-text">
        <span>{remainingLabel(limit.utilization)}</span>
        {countdown && <span title={resetTitle(limit.resetsAt)}>{countdown}</span>}
      </div>
    </li>
  );
}

/** حدود محرّك واحد داخل بطاقة الحدود: الأشرطة، أو سطر واحد واضح لو ما فيه حدود أو فشل الطلب */
function EnginePlanSection({ engine, plan, pending, now }: { engine: Engine; plan?: EnginePlan; pending: boolean; now: number }) {
  return (
    <section className="plan-engine" aria-label={`حدود ${engineName(engine)}`}>
      <header className="plan-card-head">
        <EngineIcon engine={engine} size={18} />
        <strong>{engineName(engine)}</strong>
        {plan?.subscription && <span className="plan-sub muted">{plan.subscription}</span>}
        {plan?.at && <span className="muted small-text push">{updatedLabel(plan.at)}</span>}
      </header>
      {!plan ? (
        <p className="plan-line muted">{pending ? "جاري جلب الحدود…" : "ما وصلت حدود هذا المحرّك."}</p>
      ) : plan.state === "error" ? (
        <div className="plan-line plan-error" role="status">
          <EngineErrorMessage message={plan.message} engine={engine} context={tx("تعذّر جلب حدود الخطة.", "Couldn’t load plan limits.")} />
        </div>
      ) : plan.state === "unavailable" ? (
        <p className="plan-line muted">{plan.message}</p>
      ) : plan.limits.length === 0 ? (
        <p className="plan-line muted">المحرّك ما رجّع أي حد لخطتك.</p>
      ) : (
        <>
          <ul className="plan-limits">
            {plan.limits.map((l) => (
              <LimitRow key={l.label} limit={l} now={now} />
            ))}
          </ul>
          {plan.stale && plan.message && (plan.message.startsWith("تعذّر التحديث (")
            ? <div className="plan-line muted small-text" role="status">
                <EngineErrorMessage message={plan.message} engine={engine} context={tx("تظهر آخر حدود معروفة بسبب تعذّر التحديث.", "The last known limits are shown because the refresh failed.")} />
              </div>
            : <p className="plan-line muted small-text">{plan.message}</p>)}
        </>
      )}
    </section>
  );
}

/** نفس عرض الأعمدة في جدولي النشاط والمشاريع: عمود الاسم عريض والأرقام بعرض ثابت */
const UsageCols = () => (
  <colgroup>
    <col className="col-name" />
    <col className="col-num" />
    <col className="col-num" />
    <col className="col-num" />
  </colgroup>
);

const cost = (c: number | undefined) => (c === undefined ? "—" : usd(c));
const turnsLabel = (n: number) => `${num(n)} ${n === 1 ? "دور" : "أدوار"}`;

/**
 * صفحة الاستهلاك (من زر القائمة الجانبية ومن /usage): حدود الخطة لكل محرّك كما يبلّغ عنها،
 * والنشاط (اليوم وآخر 7 أيام ولكل مشروع) من سجلات الجلسات الموجودة. «اليوم» هنا مجاميعنا نحن، مو حد من المحرّك.
 */
export function UsagePage(props: {
  page: UsagePageData | null;
  /** مفتوحة من جلسة (/usage): صف الجلسة ومشروعها */
  session?: SessionInfo;
  sessions: SessionInfo[];
  lastTurn?: Extract<FeedItem, { kind: "turn" }>;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const now = useNow(1000);
  const r = props.page;
  // ترتيب ثابت في بطاقة الحدود: Claude ثم Codex ثم OpenCode
  const engineOrder: Engine[] = ["claude-code", "codex", "opencode"];
  const engines = ENGINES.filter((e) => e.available)
    .map((e) => e.id)
    .sort((a, b) => (engineOrder.indexOf(a) + 1 || 99) - (engineOrder.indexOf(b) + 1 || 99));
  const tokens = (u: SessionInfo["usage"]) => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens;
  const s = props.session;
  const sameProject = s ? props.sessions.filter((x) => projectKey(projectDir(x)) === projectKey(projectDir(s))) : [];
  const project = totalCost(sameProject);
  const rows: { label: string; extra?: string; tokens: string; turns: string; cost: string; title?: string }[] = [
    ...(s
      ? [
          { label: "هذي الجلسة", tokens: num(tokens(s.usage)), turns: "", cost: costLabel(s.usage.costUsd, s.engine), title: usdFull(s.usage.costUsd) },
          {
            label: `المشروع «${folderName(projectDir(s))}»`,
            extra: `${num(sameProject.length)} ${sameProject.length === 1 ? "جلسة" : "جلسات"}`,
            tokens: num(sameProject.reduce((n, x) => n + tokens(x.usage), 0)),
            turns: "",
            cost: project.total === undefined ? costLabel(undefined, s.engine) : usd(project.total),
          },
        ]
      : []),
    { label: "اليوم", extra: "كل المشاريع", tokens: r ? num(r.today.tokens) : "…", turns: r ? num(r.today.turns) : "…", cost: r ? cost(r.today.costUsd) : "…" },
    { label: "آخر 7 أيام", extra: "كل المشاريع", tokens: r ? num(r.week.tokens) : "…", turns: r ? num(r.week.turns) : "…", cost: r ? cost(r.week.costUsd) : "…" },
  ];

  return (
    <Modal title="الاستهلاك" onClose={props.onClose} className="usage-page">
      <div className="modal-body">
        <div className="usage-bar">
          <span className="muted small-text" role="status">
            {props.loading && !r ? "جاري التحميل…" : updatedLabel(r?.at)}
          </span>
          <button
            type="button"
            className="icon-btn small push"
            aria-label={props.loading ? "جاري التحديث…" : "تحديث"}
            title={props.loading ? "جاري التحديث…" : "تحديث"}
            disabled={props.loading}
            onClick={props.onRefresh}
          >
            <IconRetry size={16} />
          </button>
        </div>

        <section aria-labelledby="usage-plans" className="usage-sec">
          <h3 id="usage-plans">حدود الخطة</h3>
          <div className="plan-card plan-card-merged">
            {engines.map((e) => (
              <EnginePlanSection key={e} engine={e} plan={r?.plans.find((p) => p.engine === e)} pending={!r || !!r.pending} now={now} />
            ))}
          </div>
          <p className="muted small-text">النوافذ كما يسميها كل محرّك. ما فيه حد «يومي» إلا لو المحرّك يبلّغ عنه.</p>
        </section>

        <section aria-labelledby="usage-activity" className="usage-sec">
          <h3 id="usage-activity">النشاط</h3>
          <table className="usage-table">
            <UsageCols />
            <thead>
              <tr>
                <th scope="col">النطاق</th>
                <th scope="col">التوكنات</th>
                <th scope="col">الأدوار</th>
                <th scope="col">التكلفة</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row">
                    {row.label}
                    {row.extra && <small className="muted"> · {row.extra}</small>}
                  </th>
                  <td className="num">
                    <bdi dir="ltr">{row.tokens}</bdi>
                  </td>
                  <td className="num">
                    <bdi dir="ltr">{row.turns}</bdi>
                  </td>
                  <td className="num" title={row.title}>
                    <bdi dir="ltr">{row.cost}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {props.lastTurn && s && (
            <p className="small-text">
              تكلفة آخر رد: <bdi className="mono" dir="ltr" title={usdFull(props.lastTurn.costUsd)}>{costLabel(props.lastTurn.costUsd, s.engine)}</bdi>
            </p>
          )}
        </section>

        {r && r.projects.length > 0 && (
          <section aria-labelledby="usage-projects" className="usage-sec">
            <h3 id="usage-projects">حسب المشروع</h3>
            <table className="usage-table">
              <UsageCols />
              <thead>
                <tr>
                  <th scope="col">المشروع</th>
                  <th scope="col">اليوم</th>
                  <th scope="col">آخر 7 أيام</th>
                  <th scope="col">التكلفة (7 أيام)</th>
                </tr>
              </thead>
              <tbody>
                {r.projects.map((p) => (
                  <tr key={p.dir || "scratch"}>
                    <th scope="row" title={p.dir || undefined}>
                      {p.dir ? <bdi dir="ltr">{folderName(p.dir)}</bdi> : "محادثات سريعة"}
                      <small className="muted"> · {num(p.sessions)} {p.sessions === 1 ? "جلسة" : "جلسات"}</small>
                    </th>
                    <td className="num" title={turnsLabel(p.today.turns)}>
                      <bdi dir="ltr">{num(p.today.tokens)}</bdi>
                    </td>
                    <td className="num" title={turnsLabel(p.week.turns)}>
                      <bdi dir="ltr">{num(p.week.tokens)}</bdi>
                    </td>
                    <td className="num">
                      <bdi dir="ltr">{cost(p.week.costUsd)}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        <p className="muted small-text">النشاط من الجلسات الموجودة حالياً؛ الجلسات المحذوفة ما تُحسب. Codex ما يبلّغ عن التكلفة بالدولار (اشتراك).</p>
      </div>
    </Modal>
  );
}
