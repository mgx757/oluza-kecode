import type { ClientCommand, PrStatus } from "@kecode/shared";
import { composerText as tx } from "./composerLocale";
import { IconCheck, IconWarn } from "./icons";
import { EXTERNAL_REL, externalHref } from "./safeUrl";

export type PrTone = "ok" | "bad" | "wait" | "none";

/** سطر واحد يقول وضع الطلب: الفشل أول، ثم التعارض، ثم اللي يشتغل */
export function prSummary(p: PrStatus): { tone: PrTone; text: string } {
  const total = p.passed + p.failed + p.pending;
  if (p.state === "merged") return { tone: "ok", text: tx("طلب الدمج اندمج على GitHub.", "The pull request was merged on GitHub.") };
  if (p.state === "closed") return { tone: "none", text: tx("طلب الدمج انقفل بدون دمج.", "The pull request was closed without merging.") };
  if (p.failed) return { tone: "bad", text: tx(`فحوص GitHub: فشل ${p.failed} من ${total}`, `GitHub checks: ${p.failed} of ${total} failed`) };
  if (p.conflicts) return { tone: "bad", text: tx("طلب الدمج يتعارض مع الفرع الأساسي.", "The pull request conflicts with the base branch.") };
  if (p.pending) return { tone: "wait", text: tx(`فحوص GitHub شغّالة: خلص ${p.passed} من ${total}`, `GitHub checks running: ${p.passed} of ${total} done`) };
  if (p.passed) return { tone: "ok", text: tx(`فحوص GitHub: نجحت كلها (${total})`, `GitHub checks: all passed (${total})`) };
  return { tone: "none", text: tx("ما فيه فحوص على طلب الدمج.", "The pull request has no checks.") };
}

/** حالة فحوص طلب الدمج تحت خطوات التسليم */
export function PrChecks(props: { sessionId: string; status?: PrStatus; disabled: string | null; send: (cmd: ClientCommand) => void }) {
  const p = props.status;
  // فشل أول جلب: ما نعرف شي، فما نقول «ما فيه فحوص»
  const unknown = !p || (p.stale && p.passed + p.failed + p.pending === 0);
  const sum = unknown ? { tone: "none" as const, text: p ? tx("ما قدرت أجيب حالة الفحوص من GitHub.", "Couldn't get the check status from GitHub.") : tx("نجيب حالة الفحوص من GitHub…", "Getting the check status from GitHub…") } : prSummary(p);
  return (
    <div className={`pr-checks pr-${sum.tone}`}>
      <span className="pr-checks-text" role="status">
        {sum.tone === "ok" && <IconCheck size={14} />}
        {sum.tone === "bad" && <IconWarn size={14} />}
        {sum.text}
        {p?.stale && !unknown && <span className="muted"> {tx("(آخر تحديث فشل)", "(last update failed)")}</span>}
      </span>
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
    </div>
  );
}
