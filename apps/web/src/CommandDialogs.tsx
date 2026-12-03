import { ENGINES, type SessionInfo } from "@kecode/shared";
import { costLabel, totalCost, usd, usdFull } from "./cost";
import { groupTitle } from "./CommandMenu";
import type { MenuCommand } from "./commands";
import { Modal } from "./Modal";
import { engineName, num } from "./sessionUi";
import { folderName, projectDir, projectKey } from "./sidebarModel";
import type { FeedItem, UsageReport } from "./useServer";

/** /help: كل الأوامر مع وصفها، مقسومة حسب المصدر */
export function HelpDialog(props: { items: MenuCommand[]; engineLabel: string; loading: boolean; onClose: () => void }) {
  const groups = (["kecode", "engine"] as const).map((g) => ({ g, items: props.items.filter((c) => c.group === g) }));
  return (
    <Modal title="الأوامر" onClose={props.onClose} className="cmd-help">
      <div className="modal-body">
        <p className="muted">اكتب / في مربع الكتابة أو اضغط زر الأوامر. أوامر Kecode ينفّذها Kecode، وأوامر {props.engineLabel} وسكلزه تنرسل للوكيل كنص.</p>
        {groups.map(({ g, items }) => (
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
                      {c.description}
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

/** وقت تصفير حد الخطة بتوقيت الجهاز */
function resetLabel(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `يتصفّر ${d.toLocaleString("ar", { weekday: "short", hour: "numeric", minute: "2-digit" })}`;
}

/**
 * /usage: التكلفة للجلسة والمشروع (من الجلسات الموجودة عندنا) واليوم والأسبوع (من سجلات الخادم، كل المشاريع)،
 * وحدود خطة الاشتراك لو المحرّك يعطيها. الجلسات المحذوفة ما تدخل في الأرقام.
 */
export function UsageDialog(props: { session: SessionInfo; sessions: SessionInfo[]; report?: UsageReport; lastTurn?: Extract<FeedItem, { kind: "turn" }>; onClose: () => void }) {
  const { session } = props;
  const engine = session.engine;
  const reportsCost = ENGINES.find((e) => e.id === engine)?.reportsCost !== false;
  const dir = projectKey(projectDir(session));
  const sameProject = props.sessions.filter((s) => projectKey(projectDir(s)) === dir);
  const project = totalCost(sameProject);
  const tokens = (u: SessionInfo["usage"]) => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens;
  const projectTokens = sameProject.reduce((n, s) => n + tokens(s.usage), 0);
  const r = props.report;

  const rows: { label: string; cost: string; title?: string; tokens: string; extra?: string }[] = [
    { label: "هذي الجلسة", cost: costLabel(session.usage.costUsd, engine), title: usdFull(session.usage.costUsd), tokens: num(tokens(session.usage)) },
    {
      label: `المشروع «${folderName(projectDir(session))}»`,
      cost: project.total === undefined ? costLabel(undefined, engine) : usd(project.total),
      tokens: num(projectTokens),
      extra: `${num(sameProject.length)} ${sameProject.length === 1 ? "جلسة" : "جلسات"}${project.missing && project.total !== undefined ? ` (${num(project.missing)} بدون تكلفة)` : ""}`,
    },
    { label: "اليوم (كل المشاريع)", cost: r ? usd(r.today.costUsd) : "…", tokens: r ? num(r.today.tokens) : "…", extra: r ? `${num(r.today.turns)} ${r.today.turns === 1 ? "دور" : "أدوار"}` : undefined },
    { label: "آخر 7 أيام (كل المشاريع)", cost: r ? usd(r.week.costUsd) : "…", tokens: r ? num(r.week.tokens) : "…", extra: r ? `${num(r.week.turns)} ${r.week.turns === 1 ? "دور" : "أدوار"}` : undefined },
  ];

  return (
    <Modal title="الاستهلاك والتكلفة" onClose={props.onClose} className="usage-dialog">
      <div className="modal-body">
        <table className="usage-table">
          <thead>
            <tr>
              <th scope="col">النطاق</th>
              <th scope="col">{reportsCost ? "التكلفة" : "الاشتراك"}</th>
              <th scope="col">التوكنات</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <th scope="row">
                  {row.label}
                  {row.extra && <small className="muted"> · {row.extra}</small>}
                </th>
                <td className="mono" dir="ltr" title={row.title}>
                  {reportsCost || row.cost === "…" ? row.cost : row.cost === usd(undefined) ? "ضمن اشتراكك" : row.cost}
                </td>
                <td className="mono" dir="ltr">
                  {row.tokens}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {props.lastTurn && (
          <p>تكلفة آخر رد: <bdi className="mono" dir="ltr" title={usdFull(props.lastTurn.costUsd)}>{costLabel(props.lastTurn.costUsd, engine)}</bdi></p>
        )}
        <p className="muted small-text">الأرقام من الجلسات الموجودة حالياً؛ الجلسات المحذوفة ما تُحسب. {reportsCost ? "" : `${engineName(engine)} ما يبلّغ عن التكلفة بالدولار (اشتراك).`}</p>

        {r?.plan && (
          <section aria-label="حدود الخطة">
            <h3>حدود خطتك{r.plan.subscription ? <span className="muted"> · {r.plan.subscription}</span> : null}</h3>
            {r.plan.limits.length === 0 && <p className="muted">ما رجّع المحرّك أي حد.</p>}
            <ul className="plan-limits">
              {r.plan.limits.map((l) => (
                <li key={l.label}>
                  <span>{l.label}</span>
                  <span className="plan-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={l.utilization ?? undefined} aria-label={l.label}>
                    <i style={{ width: `${Math.min(100, Math.max(0, l.utilization ?? 0))}%` }} />
                  </span>
                  <span className="mono" dir="ltr">
                    {l.utilization === null ? "—" : `${Math.round(l.utilization)}%`}
                  </span>
                  <small className="muted">{resetLabel(l.resetsAt)}</small>
                </li>
              ))}
            </ul>
          </section>
        )}
        {r?.planError && <p className="muted small-text">تعذّر جلب حدود الخطة: {r.planError}</p>}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          إغلاق
        </button>
      </footer>
    </Modal>
  );
}
