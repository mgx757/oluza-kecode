import { type Engine, type EnginePlan, type PlanLimit, type SessionInfo } from "@kecode/shared";
import { costLabel, totalCost, usd, usdFull } from "./cost";
import { EngineIcon, IconRetry } from "./icons";
import { useNow } from "./ticker";
import { planEngines } from "./enginePicker";
import { limitLevel, limitPercents, remainingLabel, resetCountdown, resetTitle, updatedLabel } from "./usageModel";
import { groupTitle, SkillOrigin } from "./CommandMenu";
import { COMMAND_GROUPS, type MenuCommand } from "./commands";
import { Modal } from "./Modal";
import { engineName, num } from "./sessionUi";
import { folderName, projectDir, projectKey } from "./sidebarModel";
import type { EnginesInfo, FeedItem, UsagePageData } from "./useServer";
import { EngineErrorMessage } from "./EngineErrorMessage";
import { composerText as tx } from "./composerLocale";

/** /help: كل الأوامر مع وصفها، مقسومة حسب المصدر */
export function HelpDialog(props: { items: MenuCommand[]; engineLabel: string; loading: boolean; onClose: () => void }) {
  const groups = COMMAND_GROUPS.map((g) => ({ g, items: props.items.filter((c) => c.group === g) }));
  return (
    <Modal title={tx("الأوامر", "Commands")} onClose={props.onClose} className="cmd-help">
      <div className="modal-body">
        <p className="muted">{tx("اكتب / في مربع الكتابة. تنقّل بالأسهم، واختر بـ Enter أو Tab.", "Type / in the composer. Move with the arrow keys, pick with Enter or Tab.")}</p>
        {groups.filter(({ g, items }) => items.length || (g === "engine" && props.loading)).map(({ g, items }) => (
          <section key={g} aria-label={groupTitle(g, props.engineLabel)}>
            <h3>{groupTitle(g, props.engineLabel)}</h3>
            {g === "engine" && props.loading && items.length === 0 && <p className="muted">{tx("جاري جلب القائمة…", "Loading the list…")}</p>}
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
                          · {tx("أو", "or")}{" "}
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
          {tx("إغلاق", "Close")}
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
      <span className="plan-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p?.used} aria-valuetext={p ? tx(`مستخدم ${p.used}٪، ${remainingLabel(limit.utilization)}`, `${p.used}% used, ${remainingLabel(limit.utilization)}`) : tx("غير معروف", "Unknown")} aria-label={limit.label}>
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
    <section className="plan-engine" aria-label={tx(`حدود ${engineName(engine)}`, `${engineName(engine)} limits`)}>
      <header className="plan-card-head">
        <EngineIcon engine={engine} size={18} />
        <strong>{engineName(engine)}</strong>
        {plan?.subscription && <span className="plan-sub muted">{plan.subscription}</span>}
        {plan?.at && <span className="muted small-text push">{updatedLabel(plan.at)}</span>}
      </header>
      {!plan ? (
        <p className="plan-line muted">{pending ? tx("جاري جلب الحدود…", "Loading limits…") : tx("ما وصلت حدود هذا المحرّك.", "No limits received for this engine.")}</p>
      ) : plan.state === "error" ? (
        <div className="plan-line plan-error" role="status">
          <EngineErrorMessage message={plan.message} engine={engine} context={tx("تعذّر جلب حدود الخطة.", "Couldn’t load plan limits.")} />
        </div>
      ) : plan.state === "unavailable" ? (
        <p className="plan-line muted">{plan.message}</p>
      ) : plan.limits.length === 0 ? (
        <p className="plan-line muted">{tx("المحرّك ما رجّع أي حد لخطتك.", "The engine returned no limits for your plan.")}</p>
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
const turnsLabel = (n: number) => tx(`${num(n)} ${n === 1 ? "دور" : "أدوار"}`, `${n} ${n === 1 ? "turn" : "turns"}`);

/**
 * صفحة الاستهلاك (من زر القائمة الجانبية ومن /usage): حدود الخطة لكل محرّك كما يبلّغ عنها،
 * والنشاط (اليوم وآخر 7 أيام ولكل مشروع) من سجلات الجلسات الموجودة. «اليوم» هنا مجاميعنا نحن، مو حد من المحرّك.
 */
export function UsagePage(props: {
  page: UsagePageData | null;
  /** حدود الخطة للشغّالة منها بس */
  engines: EnginesInfo | null;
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
  const engines = planEngines(props.engines);
  // توكنات جديدة بدون قراءات الكاش: القراءات تعيد نفس السياق مع كل دور فتضخّم الرقم، فتنعرض لحالها
  const tokens = (u: SessionInfo["usage"]) => u.inputTokens + u.outputTokens + u.cacheCreationTokens;
  const cacheReadTitle = (n: number) => tx(`قراءة من الكاش: ${num(n)}`, `Cache reads: ${num(n)}`);
  const s = props.session;
  const sameProject = s ? props.sessions.filter((x) => projectKey(projectDir(x)) === projectKey(projectDir(s))) : [];
  const project = totalCost(sameProject);
  const rows: { label: string; extra?: string; tokens: string; tokensTitle?: string; turns: string; cost: string; title?: string }[] = [
    ...(s
      ? [
          { label: tx("هذي الجلسة", "This session"), tokens: num(tokens(s.usage)), tokensTitle: cacheReadTitle(s.usage.cacheReadTokens), turns: "", cost: costLabel(s.usage.costUsd, s.engine), title: usdFull(s.usage.costUsd) },
          {
            label: tx(`المشروع «${folderName(projectDir(s))}»`, `Project “${folderName(projectDir(s))}”`),
            extra: tx(`${num(sameProject.length)} ${sameProject.length === 1 ? "جلسة" : "جلسات"}`, `${sameProject.length} ${sameProject.length === 1 ? "session" : "sessions"}`),
            tokens: num(sameProject.reduce((n, x) => n + tokens(x.usage), 0)),
            tokensTitle: cacheReadTitle(sameProject.reduce((n, x) => n + x.usage.cacheReadTokens, 0)),
            turns: "",
            cost: project.total === undefined ? costLabel(undefined, s.engine) : usd(project.total),
          },
        ]
      : []),
    { label: tx("اليوم", "Today"), extra: tx("كل المشاريع", "All projects"), tokens: r ? num(r.today.tokens) : "…", tokensTitle: r ? cacheReadTitle(r.today.cacheReadTokens) : undefined, turns: r ? num(r.today.turns) : "…", cost: r ? cost(r.today.costUsd) : "…" },
    { label: tx("آخر 7 أيام", "Last 7 days"), extra: tx("كل المشاريع", "All projects"), tokens: r ? num(r.week.tokens) : "…", tokensTitle: r ? cacheReadTitle(r.week.cacheReadTokens) : undefined, turns: r ? num(r.week.turns) : "…", cost: r ? cost(r.week.costUsd) : "…" },
  ];

  return (
    <Modal title={tx("الاستهلاك", "Usage")} onClose={props.onClose} className="usage-page">
      <div className="modal-body">
        <div className="usage-bar">
          <span className="muted small-text" role="status">
            {props.loading && !r ? tx("جاري التحميل…", "Loading…") : updatedLabel(r?.at)}
          </span>
          <button
            type="button"
            className="icon-btn small push"
            aria-label={props.loading ? tx("جاري التحديث…", "Refreshing…") : tx("تحديث", "Refresh")}
            title={props.loading ? tx("جاري التحديث…", "Refreshing…") : tx("تحديث", "Refresh")}
            disabled={props.loading}
            onClick={props.onRefresh}
          >
            <IconRetry size={16} />
          </button>
        </div>

        <section aria-labelledby="usage-plans" className="usage-sec">
          <h3 id="usage-plans">{tx("حدود الخطة", "Plan limits")}</h3>
          <div className="plan-card plan-card-merged">
            {engines.map((e) => (
              <EnginePlanSection key={e} engine={e} plan={r?.plans.find((p) => p.engine === e)} pending={!r || !!r.pending} now={now} />
            ))}
            {!engines.length && <p className="plan-line muted">{props.engines
              ? tx("ما فيه محرّك شغّال. جهّز واحد من صفحة الوكلاء.", "No engine is ready. Set one up on the Agents page.")
              : tx("جاري فحص المحرّكات…", "Checking engines…")}</p>}
          </div>
          <p className="muted small-text">{tx("النوافذ كما يسميها كل محرّك. ما فيه حد «يومي» إلا لو المحرّك يبلّغ عنه.", "Windows are named as each engine names them. There's no “daily” limit unless the engine reports one.")}</p>
        </section>

        <section aria-labelledby="usage-activity" className="usage-sec">
          <h3 id="usage-activity">{tx("النشاط", "Activity")}</h3>
          <table className="usage-table">
            <UsageCols />
            <thead>
              <tr>
                <th scope="col">{tx("النطاق", "Scope")}</th>
                <th scope="col">{tx("التوكنات", "Tokens")}</th>
                <th scope="col">{tx("الأدوار", "Turns")}</th>
                <th scope="col">{tx("التكلفة", "Cost")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row">
                    {row.label}
                    {row.extra && <small className="muted"> · {row.extra}</small>}
                  </th>
                  <td className="num" title={row.tokensTitle}>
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
              {tx("تكلفة آخر رد:", "Last reply cost:")} <bdi className="mono" dir="ltr" title={usdFull(props.lastTurn.costUsd)}>{costLabel(props.lastTurn.costUsd, s.engine)}</bdi>
            </p>
          )}
        </section>

        {r && r.projects.length > 0 && (
          <section aria-labelledby="usage-projects" className="usage-sec">
            <h3 id="usage-projects">{tx("حسب المشروع", "By project")}</h3>
            <table className="usage-table">
              <UsageCols />
              <thead>
                <tr>
                  <th scope="col">{tx("المشروع", "Project")}</th>
                  <th scope="col">{tx("اليوم", "Today")}</th>
                  <th scope="col">{tx("آخر 7 أيام", "Last 7 days")}</th>
                  <th scope="col">{tx("التكلفة (7 أيام)", "Cost (7 days)")}</th>
                </tr>
              </thead>
              <tbody>
                {r.projects.map((p) => (
                  <tr key={p.dir || "scratch"}>
                    <th scope="row" title={p.dir || undefined}>
                      {p.dir ? <bdi dir="ltr">{folderName(p.dir)}</bdi> : tx("محادثات سريعة", "Quick chats")}
                      <small className="muted"> · {tx(`${num(p.sessions)} ${p.sessions === 1 ? "جلسة" : "جلسات"}`, `${p.sessions} ${p.sessions === 1 ? "session" : "sessions"}`)}</small>
                    </th>
                    <td className="num" title={`${turnsLabel(p.today.turns)} · ${cacheReadTitle(p.today.cacheReadTokens)}`}>
                      <bdi dir="ltr">{num(p.today.tokens)}</bdi>
                    </td>
                    <td className="num" title={`${turnsLabel(p.week.turns)} · ${cacheReadTitle(p.week.cacheReadTokens)}`}>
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
        <p className="muted small-text">{tx("النشاط من الجلسات الموجودة حالياً؛ الجلسات المحذوفة ما تُحسب. التوكنات = الإدخال والإخراج وكتابة الكاش؛ قراءات الكاش تنعرض لحالها عند تمرير المؤشر على الرقم. Codex ما يبلّغ عن التكلفة بالدولار (اشتراك).", "Activity comes from current sessions; deleted sessions aren't counted. Tokens = input, output and cache writes; cache reads show separately when you hover the number. Codex doesn't report cost in USD (subscription).")}</p>
      </div>
    </Modal>
  );
}
