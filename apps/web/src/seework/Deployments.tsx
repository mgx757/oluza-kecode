import { useState } from "react";
import { MAX_DEPLOY_NOTE, type DeployApproval, type Deployment, type DeployView } from "@seework/shared";
import { composerText as tx, serverText } from "../composerLocale";
import { isRemoteMode } from "../deviceAuth";
import { EXTERNAL_REL, externalHref } from "../safeUrl";
import { relTime } from "../sidebarModel";

const STATE: Record<Deployment["state"], { cls: string; label: () => string }> = {
  live: { cls: "ok", label: () => tx("منشور الآن", "Live") },
  old: { cls: "", label: () => tx("سابق", "Replaced") },
  running: { cls: "warn", label: () => tx("قيد النشر", "Deploying") },
  waiting: { cls: "warn", label: () => tx("ينتظر الموافقة", "Waiting for approval") },
  failed: { cls: "bad", label: () => tx("فشل", "Failed") },
};

/** آخر نشر لكل بيئة أول، وبعده السابق */
export function orderDeployments(list: readonly Deployment[]): Deployment[] {
  const first = new Map<string, Deployment>();
  for (const d of list) if (!first.has(d.environment)) first.set(d.environment, d);
  return [...first.values(), ...list.filter((d) => first.get(d.environment) !== d)];
}

/** النشر في تبويب Git: المنتظر موافقة أول، ثم حالة كل بيئة. القرار بخطوتين، ومن الكمبيوتر بس */
export function Deployments(props: { view: DeployView; busy: boolean; connected: boolean; fixes: Record<number, { busy?: boolean; error?: string }> | undefined; onFix: (run: number) => void; onDecide: (a: DeployApproval, environment: number, approve: boolean, note: string) => void }) {
  const { view, connected } = props;
  const list = orderDeployments(view.deployments).slice(0, 10);
  return (
    <>
      {view.approvals.flatMap((a) => a.environments.map((e) => <Approval key={`${a.run}:${e.id}:${a.sha}`} approval={a} environment={e} busy={props.busy || !connected} onDecide={props.onDecide} />))}
      {!view.approvals.length && !list.length && <p className="pg-note">{tx("لا توجد عمليات نشر على GitHub لهذا المشروع.", "This project has no deployments on GitHub.")}</p>}
      {list.map((d) => {
        const at = Date.parse(d.at);
        const fix = d.run !== undefined ? props.fixes?.[d.run] : undefined;
        return (
          <div key={d.id} className="pg-item pg-pull">
            <span className="pg-title"><bdi>{d.environment}</bdi></span>
            <span className="pg-sub">{d.by && <><bdi>{d.by}</bdi> · </>}{at ? relTime(at) : ""}<span dir="ltr" className="pg-flow">{d.ref ? `${d.ref} · ` : ""}{d.sha.slice(0, 7)}</span></span>
            <span className="pg-chips">
              <span className={`pg-chip ${STATE[d.state].cls}`}>{STATE[d.state].label()}</span>
              {d.state === "live" && d.url && <a className="pg-link" href={externalHref(d.url)} target="_blank" rel={EXTERNAL_REL}>{tx("افتح الموقع", "Open the site")}</a>}
              {d.logUrl && <a className="pg-link" href={externalHref(d.logUrl)} target="_blank" rel={EXTERNAL_REL}>{tx("السجل", "Log")}</a>}
              {d.state === "failed" && d.run !== undefined && (!fix || fix.busy || fix.error !== undefined
                ? <button type="button" className="pg-link" disabled={!connected || fix?.busy} onClick={() => props.onFix(d.run!)}>{fix?.busy ? tx("جارٍ البدء…", "Starting…") : tx("أصلحه", "Fix it")}</button>
                : <span className="pg-sub">{tx("بدأت مهمة إصلاحه", "A task is fixing it")}</span>)}
            </span>
            {d.state === "failed" && fix?.error !== undefined && <span className="pg-sub" role="alert">{serverText(fix.error)}</span>}
          </div>
        );
      })}
    </>
  );
}

function Approval({ approval: a, environment: e, busy, onDecide }: { approval: DeployApproval; environment: DeployApproval["environments"][number]; busy: boolean; onDecide: (a: DeployApproval, environment: number, approve: boolean, note: string) => void }) {
  const [asking, setAsking] = useState<"approve" | "reject" | null>(null);
  const [note, setNote] = useState("");
  const at = Date.parse(a.at);
  return (
    <div className="pg-item pg-pull pg-approval">
      <a className="pg-title" href={externalHref(a.url)} target="_blank" rel={EXTERNAL_REL}><bdi>{a.title}</bdi></a>
      <span className="pg-sub"><bdi>{a.workflow}</bdi>{at ? <> · {relTime(at)}</> : null}<span dir="ltr" className="pg-flow">{a.branch} · {a.sha.slice(0, 7)}</span></span>
      {asking ? (
        <div className="pg-confirm" role="group" aria-label={tx("تأكيد القرار", "Confirm the decision")}>
          <p>{asking === "approve" ? tx("سيُنشر هذا الكود في ", "This code will be deployed to ") : tx("لن يُنشر هذا الكود في ", "This code won’t be deployed to ")}<strong><bdi>{e.name}</bdi></strong>{asking === "approve" ? tx("، وقد يصل إلى المستخدمين مباشرة.", ", and may reach users right away.") : "."}</p>
          <input className="input" dir={note ? "auto" : undefined} maxLength={MAX_DEPLOY_NOTE} value={note} placeholder={tx("ملاحظة تظهر على GitHub (اختيارية)", "A note shown on GitHub (optional)")} aria-label={tx("ملاحظة على القرار", "Note on the decision")} onChange={(ev) => setNote(ev.target.value)} />
          <span className="pg-chips">
            <button type="button" className={`btn small ${asking === "approve" ? "primary" : "danger"}`} disabled={busy} onClick={() => onDecide(a, e.id, asking === "approve", note)}>{asking === "approve" ? tx("تأكيد النشر", "Confirm deployment") : tx("تأكيد الرفض", "Confirm rejection")}</button>
            <button type="button" className="btn small" onClick={() => setAsking(null)}>{tx("إلغاء", "Cancel")}</button>
          </span>
        </div>
      ) : (
        <span className="pg-chips">
          <span className="pg-chip warn">{tx("ينتظر الموافقة: ", "Waiting for approval: ")}<bdi>{e.name}</bdi></span>
          {isRemoteMode() ? <span className="pg-sub">{tx("القرار من الكمبيوتر فقط", "Decide on the computer")}</span>
            : !e.mine ? <span className="pg-sub">{tx("تحتاج إلى موافقة شخص آخر", "Someone else has to approve it")}</span>
            : <>
              <button type="button" className="btn small primary" disabled={busy} onClick={() => setAsking("approve")}>{tx("وافق على النشر", "Approve")}</button>
              <button type="button" className="btn small" disabled={busy} onClick={() => setAsking("reject")}>{tx("ارفض", "Reject")}</button>
            </>}
        </span>
      )}
    </div>
  );
}
