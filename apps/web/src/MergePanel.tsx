import { useEffect, useMemo, useState } from "react";
import { MERGE_WHERE_LABEL, completeGate, mergeGate, summarizeChecks, type ClientCommand, type SessionInfo } from "@kecode/shared";
import { IconMerge, IconPullRequest, IconTrash } from "./icons";
import type { Route } from "./nav";
import { OVERALL_LABEL, OVERALL_TONE } from "./reviewModel";
import { num } from "./sessionUi";
import { projectKey } from "./sidebarModel";
import type { MergeUiState, ReviewState } from "./useServer";
import { mergeWs } from "./workspaceModel";

type Send = (cmd: ClientCommand) => boolean | void;

const short = (sha: string) => sha.slice(0, 8);

function Reasons({ reasons }: { reasons: string[] }) {
  if (!reasons.length) return null;
  return (
    <ul className="rv-reasons small-text" aria-label="ليش الزر مقفول">
      {reasons.map((r) => (
        <li key={r}>{r}</li>
      ))}
    </ul>
  );
}

/**
 * لوحة الدمج في المراجعة: اختيار الفرع الهدف والـ commits اللي بتندمج ووين، و«دمج» بشروطه؛
 * ولو صار تعارض: الملفات ومساعدات الحل والفحوص على النتيجة واعتمادها و«إكمال الدمج»/«إلغاء الدمج»؛ و«رفع الفرع وفتح PR» لمستودعات GitHub.
 * الخادم يعيد التحقق من كل شرط؛ هنا للعرض وقفل الأزرار فقط.
 */
/** حالة الدمج المشتركة بين رأس المراجعة و«طريق الدمج»: الخطة والشروط وأوامر الدمج/PR وردودها */
export function useMerge(props: { session: SessionInfo; review?: ReviewState; merge?: MergeUiState; connected: boolean; busy: boolean; send: Send }) {
  const { session: s, review: rv, merge, send } = props;
  const [target, setTarget] = useState<string | undefined>(undefined);
  const [sentAt, setSentAt] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  // «حذف النسخة والفرع» بعد دمج أو PR: مفعّل افتراضياً بعد الدمج، ومطفي بعد PR (الفرع المحلي ممكن تحتاجه لتعديلات المراجعة)
  const after = rv?.merged ? "merge" : rv?.pr ? "pr" : null;
  const [wipe, setWipe] = useState<boolean | undefined>(undefined);
  useEffect(() => setWipe(undefined), [s.id, after]);
  const wipeOn = wipe ?? after === "merge";
  const plan = merge?.plan && !merge.plan.error ? merge.plan.plan : undefined;
  const ms = rv?.mergeState;

  const askPlan = (t = target) => {
    if (props.connected) send({ type: "merge-plan", sessionId: s.id, ...(t ? { target: t } : {}) });
  };
  // الخطة تنجاب مع كل تغيّر في الـ diff أو القرار أو بعد أي نتيجة دمج
  useEffect(() => {
    if (!ms) askPlan();
  }, [s.id, props.connected, rv?.diffHash, rv?.decision?.at, rv?.merged?.commit, !!ms, merge?.result?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setTarget(undefined), [s.id]);
  // وصل رد آخر أمر
  const last = [merge?.result, merge?.pr].filter((x) => x && x.at >= sentAt && sentAt > 0).sort((a, b) => b!.at - a!.at)[0];
  useEffect(() => {
    if (last) setPending(null);
  }, [last?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = (name: string, cmd: ClientCommand) => {
    setSentAt(Date.now());
    setPending(name);
    send(cmd);
  };
  const offline = !props.connected ? "الخادم غير متصل" : null;
  const lock = offline ?? (pending ? "جاري التنفيذ…" : props.busy ? "الجلسة تعمل الحين" : rv?.running?.length ? "الفحوص شغّالة" : null);

  const gate = useMemo(() => mergeGate({ decision: rv?.decision, diffHash: rv?.diffHash ?? null, checks: rv?.checks ?? [], runs: rv?.runs ?? [], running: rv?.running ?? [], plan: plan ?? null }), [rv, plan]);
  const blockReasons = (rv?.blockers ?? []).map((b) => `جلسة ثانية على نفس النسخة ${b.status === "running" ? "تعمل" : "ينتظر فيها إذن أو جواب"}: ${b.title ?? b.sessionId.slice(0, 8)}`);
  const prGate = useMemo(() => mergeGate({ decision: rv?.decision, diffHash: rv?.diffHash ?? null, checks: rv?.checks ?? [], runs: rv?.runs ?? [], running: rv?.running ?? [] }), [rv]);

  const chosen = target ?? plan?.target ?? undefined;
  const gh = plan?.github;
  /** نسخة مُدارة: «رفع الفرع وفتح PR» هو الإجراء الافتراضي والدمج المحلي مخفي */
  const managedPlan = plan?.managed === true;
  /** ما عندك صلاحية دفع: «fork وفتح PR» (الفرع يرتفع على fork في حسابك) */
  const forkPr = gh?.canPush === false;
  const prBlock = offline ?? lock ?? blockReasons[0] ?? (!gh ? null : gh.gh === "missing" ? "ثبّت GitHub CLI (gh) أولاً" : gh.gh === "logged-out" ? "gh ما هو مسجّل دخول: gh auth login" : !prGate.ok ? prGate.reasons[0] : !chosen ? "اختر الفرع الهدف" : null);
  const mergeBlock = lock ?? blockReasons[0] ?? (!gate.ok ? gate.reasons[0] : !plan?.targetHead || !rv?.diffHash ? "ما تحقّقنا من حالة الفرع الهدف." : null);
  const startMerge = () => plan?.target && plan.targetHead && rv?.diffHash && act("start", { type: "merge-start", sessionId: s.id, target: plan.target, targetHead: plan.targetHead, diffHash: rv.diffHash });
  const openPr = () => chosen && rv?.diffHash && act("pr", { type: "review-pr", sessionId: s.id, base: chosen, diffHash: rv.diffHash });
  const pickTarget = (t: string) => {
    setTarget(t);
    askPlan(t);
  };
  return { plan, planError: merge?.plan?.error, ms, gate, prGate, blockReasons, lock, offline, pending, last, act, askPlan, chosen, pickTarget, gh, managedPlan, forkPr, prBlock, mergeBlock, startMerge, openPr, wipe, setWipe, wipeOn, after };
}
export type MergeCtl = ReturnType<typeof useMerge>;

type PanelProps = { session: SessionInfo; review?: ReviewState; dir: string; send: Send; onNavigate: (r: Route) => void };

/** لوحة الدمج: بحالة مشتركة من الصفحة (ctl)، أو بحالتها الخاصة لو انعرضت لوحدها */
export function MergePanel(props: PanelProps & ({ ctl: MergeCtl } | { ctl?: undefined; merge?: MergeUiState; connected: boolean; busy: boolean })) {
  return props.ctl ? <MergeBody {...props} ctl={props.ctl} /> : <OwnMerge {...props} />;
}

function OwnMerge(props: PanelProps & { merge?: MergeUiState; connected: boolean; busy: boolean }) {
  const ctl = useMerge(props);
  return <MergeBody {...props} ctl={ctl} />;
}

function MergeBody(props: PanelProps & { ctl: MergeCtl }) {
  const { session: s, review: rv, send, ctl } = props;
  const { plan, ms, gate, blockReasons, lock, offline, pending, last, act, askPlan, chosen, gh, managedPlan, forkPr, prBlock, wipeOn, setWipe, after } = ctl;

  const message = last ? (
    <p className={last.ok ? "small-text rv-merge-ok" : "form-error small-text"} role={last.ok ? "status" : "alert"}>
      {last.message}
      {"url" in last && last.url && (
        <>
          {" "}
          <a href={last.url} target="_blank" rel="noreferrer">
            <bdi dir="ltr">{last.url}</bdi>
          </a>
        </>
      )}
    </p>
  ) : null;

  // ------------------------------------------------ دمج معلّق بتعارضات
  if (ms) {
    const conflicted = new Set(ms.conflicted);
    const summary = summarizeChecks(rv?.checks ?? [], ms.runs, ms.resultHash, ms.running ?? []);
    const done = completeGate(ms, rv?.checks ?? []);
    const approvedNow = !!ms.approval && ms.approval.hash === ms.resultHash;
    const busyMerge = offline ?? (pending ? "جاري التنفيذ…" : ms.running?.length ? "الفحوص شغّالة" : null);
    const open = (file: string) => props.onNavigate({ page: "workspace", tab: "editor", project: projectKey(props.dir), ws: mergeWs(s.id), file });
    return (
      <section className="rv-card rv-merge" aria-label="الدمج المعلّق">
        <div className="rv-card-head">
          <h2>دمج معلّق</h2>
          <span className="badge tone-warning">{conflicted.size ? `تعارض في ${num(conflicted.size)}` : "انحلّت التعارضات"}</span>
        </div>
        <p className="small-text">
          في <bdi dir="ltr">{ms.target}</bdi> · {MERGE_WHERE_LABEL[ms.where]}{" "}
          <span className="muted path-end" dir="rtl" title={ms.dir}>
            <bdi dir="ltr" className="mono">
              {ms.dir}
            </bdi>
          </span>
        </p>
        <ul className="rv-check-list rv-conflicts">
          {ms.files.map((f) => {
            const open_ = conflicted.has(f);
            return (
              <li key={f}>
                <div className="rv-check-row">
                  <span className={`badge ${open_ ? "tone-danger" : "tone-success"}`}>{open_ ? "تعارض" : "انحل"}</span>
                  <code className="mono path-end" dir="ltr" title={f}>
                    {f}
                  </code>
                </div>
                <div className="rv-conflict-actions">
                  <button type="button" className="btn small" disabled={!!offline} onClick={() => open(f)}>
                    فتح في المحرر
                  </button>
                  {open_ && (
                    <>
                      <button type="button" className="btn small" disabled={!!busyMerge} title={`نسخة ${ms.target}`} onClick={() => act("ours", { type: "merge-resolve", sessionId: s.id, file: f, side: "ours" })}>
                        اعتماد نسختي
                      </button>
                      <button type="button" className="btn small" disabled={!!busyMerge} title="نسخة فرع الجلسة" onClick={() => act("theirs", { type: "merge-resolve", sessionId: s.id, file: f, side: "theirs" })}>
                        نسخة الوكيل
                      </button>
                      <button type="button" className="btn small" disabled={!!busyMerge} title="حللته في المحرر (بدون علامات تعارض)" onClick={() => act("manual", { type: "merge-resolve", sessionId: s.id, file: f, side: "manual" })}>
                        تم الحل
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>

        <div className="rv-card-head">
          <h3 className="rv-sub">فحوص نتيجة الدمج</h3>
          <span className={`badge ${OVERALL_TONE[summary.overall]}`}>{OVERALL_LABEL[summary.overall]}</span>
        </div>
        <button type="button" className={`btn small ${ms.running?.length ? "is-loading" : ""}`} disabled={!!busyMerge || conflicted.size > 0 || !summary.rows.length} title={conflicted.size ? "حل كل الملفات أولاً" : !summary.rows.length ? "المشروع ما له فحوص" : "يشغّل فحوص المشروع في مجلد الدمج"} onClick={() => send({ type: "merge-run-checks", sessionId: s.id })}>
          {ms.running?.length ? "الفحوص شغّالة…" : "تشغيل الفحوص على النتيجة"}
        </button>

        <div className="rv-decide">
          <button type="button" className="btn small" disabled={!!busyMerge || conflicted.size > 0 || !ms.resultHash || approvedNow} title={approvedNow ? "النتيجة الحالية معتمدة" : "اعتماد نتيجة الدمج كما هي الحين"} onClick={() => ms.resultHash && act("approve", { type: "merge-approve", sessionId: s.id, resultHash: ms.resultHash })}>
            {approvedNow ? "النتيجة معتمدة" : "اعتماد النتيجة"}
          </button>
          <button type="button" className="btn small primary merge" disabled={!!busyMerge || !done.ok} onClick={() => ms.resultHash && act("complete", { type: "merge-complete", sessionId: s.id, resultHash: ms.resultHash })}>
            <IconMerge size={14} />
            إكمال الدمج
          </button>
          <button
            type="button"
            className="btn small danger"
            disabled={!!offline || !!pending}
            onClick={() => window.confirm(ms.where === "project" ? "إلغاء الدمج يرجّع مجلد المشروع زي ما كان قبل الدمج (وتضيع الحلول). متأكد؟" : "إلغاء الدمج يحذف النسخة المؤقتة وحلولها. متأكد؟") && act("abort", { type: "merge-abort", sessionId: s.id })}
          >
            إلغاء الدمج
          </button>
        </div>
        <Reasons reasons={done.reasons} />
        {message}
      </section>
    );
  }

  // ------------------------------------------------ اختيار الهدف و«دمج»
  return (
    <section className="rv-card rv-merge" aria-label="الدمج">
      <div className="rv-card-head">
        <h2>الدمج</h2>
        {rv?.merged && (
          <span className="badge tone-success" title={new Date(rv.merged.at).toLocaleString()}>
            دُمج في <bdi dir="ltr">{rv.merged.target}</bdi> · <bdi dir="ltr">{short(rv.merged.commit)}</bdi>
          </span>
        )}
      </div>
      {ctl.planError && <p className="form-error small-text">{ctl.planError}</p>}
      <label className="field">
        <span>الفرع الهدف</span>
        <select
          value={chosen ?? ""}
          disabled={!plan?.targets.length}
          onChange={(e) => ctl.pickTarget(e.target.value)}
        >
          {!plan && <option value="">جاري التحميل…</option>}
          {plan?.targets.map((t) => (
            <option key={t.name} value={t.name}>
              {t.name}
              {t.inProject ? " (مفتوح في المشروع)" : t.elsewhere ? " (مفتوح في مجلد ثاني)" : ""}
            </option>
          ))}
        </select>
      </label>
      {plan && (
        <>
          <p className="small-text muted">
            {plan.where ? MERGE_WHERE_LABEL[plan.where] : "—"}
            {plan.targetHead && (
              <>
                {" "}
                · الهدف عند <bdi dir="ltr" className="mono">{short(plan.targetHead)}</bdi>
              </>
            )}
            {" "}
            <button type="button" className="btn small link-btn" disabled={!!offline} onClick={() => askPlan()}>
              تحديث
            </button>
          </p>
          {plan.dirty.length > 0 && (
            <details className="small-text">
              <summary>ملفات غير نظيفة في مجلد المشروع ({num(plan.dirty.length)})</summary>
              <ul className="mono" dir="ltr">
                {plan.dirty.slice(0, 50).map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </details>
          )}
          <h3 className="rv-sub">اللي بيندمج</h3>
          {plan.uncommitted > 0 && <p className="small-text">{num(plan.uncommitted)} ملف ما انحفظ بعد: ينحفظ commit في فرع الجلسة قبل الدمج.</p>}
          {plan.commits.length ? (
            <ul className="rv-check-list rv-commits">
              {plan.commits.map((c) => (
                <li key={c.sha} className="rv-check-row">
                  <code className="mono" dir="ltr">
                    {short(c.sha)}
                  </code>
                  <span className="path-end" title={c.subject}>
                    {c.subject}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            !plan.uncommitted && <p className="muted small-text">ما فيه commits جديدة.</p>
          )}
        </>
      )}
      {managedPlan && <p className="small-text muted">مشروع GitHub بنسخة مُدارة: التغييرات ترجع بـ PR من فرع الجلسة. ما فيه دمج محلي، وما ندفع للفرع الافتراضي مباشرة.</p>}
      <div className="rv-decide">
        {!managedPlan && (
          <button
            type="button"
            className={`btn small primary merge ${pending === "start" ? "is-loading" : ""}`}
            disabled={!!lock || blockReasons.length > 0 || !gate.ok || !plan?.targetHead || !rv?.diffHash}
            onClick={ctl.startMerge}
          >
            <IconMerge size={14} />
            دمج
          </button>
        )}
        {gh && (
          <button type="button" className={`btn small ${managedPlan ? "primary" : ""} ${pending === "pr" ? "is-loading" : ""}`} disabled={!!prBlock} title={prBlock ?? (forkPr ? `ما عندك صلاحية دفع على ${gh.slug}: ينشئ fork في حسابك، يرفع الفرع عليه، ويفتح PR على ${chosen} في الأصل` : `يدفع فرع الجلسة ويفتح PR على ${chosen} في ${gh.slug}`)} onClick={ctl.openPr}>
            <IconPullRequest size={14} />
            {forkPr ? "fork وفتح PR" : "رفع الفرع وفتح PR"}
          </button>
        )}
      </div>
      <Reasons reasons={[...blockReasons, ...gate.reasons]} />
      {after && (
        <div className="rv-cleanup">
          <label className="checkline">
            <input type="checkbox" checked={wipeOn} disabled={!!lock} onChange={(e) => setWipe(e.target.checked)} />
            <span>حذف النسخة والفرع</span>
          </label>
          <p className="muted small-text">
            {after === "merge" ? "تنحذف نسخة الجلسة وفرعها المحلي، وتنتهي الجلسة للقراءة فقط." : "تنحذف نسخة الجلسة وفرعها المحلي؛ الفرع المدفوع يبقى على origin للـ PR، وتنتهي الجلسة للقراءة فقط."} ما يمدي لو فيه شغل ما انحفظ بعد العملية.
          </p>
          <button
            type="button"
            className={`btn small danger ${pending === "cleanup" ? "is-loading" : ""}`}
            disabled={!!lock || !wipeOn}
            title={lock ?? (wipeOn ? "يحذف النسخة والفرع بعد تأكيدك" : "فعّل الخيار أول")}
            onClick={() => window.confirm("تحذف نسخة الجلسة وفرعها المحلي؟ ما يمدي التراجع، والجلسة تنتهي للقراءة فقط.") && act("cleanup", { type: "review-cleanup", sessionId: s.id })}
          >
            <IconTrash size={14} />
            حذف النسخة والفرع
          </button>
        </div>
      )}
      {rv?.pr && (
        <p className="small-text">
          PR على <bdi dir="ltr">{rv.pr.base}</bdi>:{" "}
          <a href={rv.pr.url} target="_blank" rel="noreferrer">
            <bdi dir="ltr">{rv.pr.url}</bdi>
          </a>
        </p>
      )}
      {message}
    </section>
  );
}
