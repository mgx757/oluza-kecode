import { useEffect, useState } from "react";
import { MAX_PR_FIX_ROUNDS, type ClientCommand, type PrAutoFix, type PrFailure, type PrStatus } from "@seework/shared";
import { isRemoteMode } from "./deviceAuth";
import { CopyButton } from "./EngineUi";
import { composerText as tx, isEnglish } from "./composerLocale";
import { IconCheck, IconWarn } from "./icons";
import { EXTERNAL_REL, externalHref } from "./safeUrl";

export type PrTone = "ok" | "bad" | "wait" | "none";

/** سطر واحد يقول وضع الطلب: الفشل أول، ثم التعارض، ثم اللي يشتغل */
export function prSummary(p: PrStatus): { tone: PrTone; text: string } {
  const total = p.passed + p.failed + p.pending;
  if (p.state === "merged") return { tone: "ok", text: tx("دُمج طلب الدمج على GitHub.", "The pull request was merged on GitHub.") };
  if (p.state === "closed") return { tone: "none", text: tx("أُغلق طلب الدمج بدون دمج.", "The pull request was closed without merging.") };
  if (p.failed) return { tone: "bad", text: tx(`فحوص GitHub: فشل ${p.failed} من ${total}`, `GitHub checks: ${p.failed} of ${total} failed`) };
  if (p.conflicts) return { tone: "bad", text: tx("طلب الدمج يتعارض مع الفرع الأساسي.", "The pull request conflicts with the base branch.") };
  if (p.pending) return { tone: "wait", text: tx(`فحوص GitHub قيد التشغيل: انتهى ${p.passed} من ${total}`, `GitHub checks running: ${p.passed} of ${total} done`) };
  if (p.passed) return { tone: "ok", text: tx(`فحوص GitHub: نجحت كلها (${total})`, `GitHub checks: all passed (${total})`) };
  return { tone: "none", text: tx("لا توجد فحوص على طلب الدمج.", "The pull request has no checks.") };
}

/** السبب غالباً في آخر السجل */
const showEnd = (el: HTMLElement | null) => {
  if (el) el.scrollTop = el.scrollHeight;
};

export function FailureLog({ failure: f }: { failure: PrFailure }) {
  return (
    <section className="pr-log" aria-label={f.name}>
      <div className="pr-log-head">
        <strong><bdi>{f.name}</bdi></strong>
        {f.step && <code dir="ltr" className="mono">{f.step}</code>}
        {f.log && <CopyButton text={f.log} />}
      </div>
      {f.log ? <pre dir="ltr" className="mono" tabIndex={0} ref={showEnd}>{f.log}</pre> : <p className="muted">{noLog(f)}</p>}
    </section>
  );
}

function noLog(f: PrFailure): string {
  if (f.error === "external") return tx("هذا الفحص ليس من GitHub Actions، فسجله في صفحته.", "This check isn't from GitHub Actions, so its log is on its own page.");
  if (f.error === "fetch") return tx(`تعذّر جلب السجل من GitHub: ${f.detail ?? ""}`, `Couldn't get the log from GitHub: ${f.detail ?? ""}`);
  return tx("السجل فارغ.", "The log is empty.");
}

/** حالة فحوص طلب الدمج تحت خطوات التسليم */
export function PrChecks(props: { sessionId: string; status?: PrStatus; failures?: PrFailure[]; auto?: PrAutoFix; disabled: string | null; busy?: boolean; send: (cmd: ClientCommand) => void }) {
  const p = props.status;
  const failed = JSON.stringify(p?.failures ?? []);
  /** الفحوص اللي طلبنا سببها، والرد اللي كان موجود وقتها: رد أقدم أو لفحوص تغيّرت ما ينعرض */
  const [asked, setAsked] = useState<{ failed: string; before?: PrFailure[] } | null>(null);
  const open = !!asked && asked.failed === failed;
  const why = open && props.failures !== asked.before ? props.failures : undefined;
  // انقطع الاتصال قبل الرد: الزر يرجع
  const lost = !!props.disabled;
  useEffect(() => {
    if (lost && !why) setAsked(null);
  }, [lost, !!why]);
  /** «أصلحه» ينتظر السجل: الرد (أو انقطاع الاتصال) ينهي الانتظار، وبعده الدور نفسه يقفل الزر */
  const [fixing, setFixing] = useState(false);
  useEffect(() => setFixing(false), [props.failures, lost]);
  const fixOff = props.disabled ?? (props.busy ? tx("انتظر نهاية الدور.", "Wait for the turn to end.") : null);
  // فشل أول جلب: ما نعرف شي، فما نقول «ما فيه فحوص»
  const unknown = !p || (p.stale && p.passed + p.failed + p.pending === 0);
  const sum = unknown ? { tone: "none" as const, text: p ? tx("تعذّر جلب حالة الفحوص من GitHub.", "Couldn't get the check status from GitHub.") : tx("جارٍ جلب حالة الفحوص من GitHub…", "Getting the check status from GitHub…") } : prSummary(p);
  return (
    <div className={`pr-checks pr-${sum.tone}`}>
      <span className="pr-checks-text" role="status">
        {sum.tone === "ok" && <IconCheck size={14} />}
        {sum.tone === "bad" && <IconWarn size={14} />}
        {sum.text}
        {p?.stale && !unknown && <span className="muted"> {tx("(آخر تحديث فشل)", "(last update failed)")}</span>}
      </span>
      {!!p?.failures.length && (
        <button
          type="button"
          className="btn small"
          aria-expanded={open}
          disabled={lost || (open && !why)}
          title={props.disabled ?? undefined}
          onClick={() => {
            if (open) return setAsked(null);
            setAsked({ failed, ...(props.failures ? { before: props.failures } : {}) });
            props.send({ type: "get-pr-failures", sessionId: props.sessionId });
          }}
        >
          {open && !why ? tx("جارٍ جلب السجل…", "Getting the log…") : open ? tx("أخفِ السبب", "Hide the cause") : tx("ما السبب؟", "What failed?")}
        </button>
      )}
      {!!p?.failures.length && (
        <button
          type="button"
          className="btn small primary"
          disabled={!!fixOff || fixing}
          title={fixOff ?? tx("يرسل سبب الفشل إلى الوكيل. بعد أن يصلحه راجع التعديل وحدّث طلب الدمج.", "Sends the cause to the agent. After the fix, review the change and update the pull request.")}
          onClick={() => {
            setFixing(true);
            props.send({ type: "fix-pr", sessionId: props.sessionId, lang: isEnglish() ? "en" : "ar" });
          }}
        >
          {fixing ? tx("جارٍ إرساله إلى الوكيل…", "Sending to the agent…") : tx("أصلحه", "Fix it")}
        </button>
      )}
      <button type="button" className="btn small" disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={() => props.send({ type: "refresh-pr", sessionId: props.sessionId })}>
        {tx("حدّث الحالة", "Refresh")}
      </button>
      {!!p?.failures.length && (
        <ul className="pr-failures" aria-label={tx("الفحوص الفاشلة", "Failed checks")}>
          {p.failures.map((f, i) => (
            <li key={i}>{externalHref(f.url) ? <a href={externalHref(f.url)} target="_blank" rel={EXTERNAL_REL}><bdi>{f.name}</bdi></a> : <bdi>{f.name}</bdi>}</li>
          ))}
        </ul>
      )}
      {why?.map((f, i) => <FailureLog key={i} failure={f} />)}
      {(props.auto || (p?.state === "open" && !isRemoteMode())) && (
        <label className="pr-auto">
          <input type="checkbox" checked={!!props.auto} disabled={lost} onChange={(e) => props.send({ type: "set-pr-autofix", sessionId: props.sessionId, on: e.target.checked, lang: isEnglish() ? "en" : "ar" })} />
          <span>
            {tx("إصلاح تلقائي", "Automatic fix")}
            {!!props.auto?.round && <span className="muted"> {tx(`(المحاولة ${props.auto.round} من ${MAX_PR_FIX_ROUNDS})`, `(attempt ${props.auto.round} of ${MAX_PR_FIX_ROUNDS})`)}</span>}
            <small className="muted">{tx("إذا فشلت الفحوص يصلحها الوكيل، ويرفع SeeWork الإصلاح إلى هذا الطلب دون أن تراجعه.", "If checks fail, the agent fixes them and SeeWork pushes the fix to this pull request without your review.")}</small>
          </span>
        </label>
      )}
    </div>
  );
}
