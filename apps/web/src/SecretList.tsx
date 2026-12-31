import type { SecretFinding } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { num } from "./sessionUi";

function what(s: SecretFinding): string {
  if (s.kind === "unscanned") return tx("تعذّر على SeeWork فحص كل التغييرات، فراجعها بنفسك.", "SeeWork couldn't scan all the changes, so check them yourself.");
  if (s.kind === "private-key") return tx("مفتاح خاص", "Private key");
  if (s.kind === "password") return tx("كلمة سر أو رمز", "Password or token");
  return s.label ? tx(`مفتاح ${s.label}`, `${s.label} key`) : tx("مفتاح", "Key");
}

/** الأسرار المحتملة قبل الدمج أو فتح الـ PR: المكان والنوع وأول حروف، بدون السر نفسه */
export function SecretList({ secrets }: { secrets: readonly SecretFinding[] }) {
  return (
    <div className="merge-review-block tracked" role="note">
      <strong>{tx("أسرار محتملة", "Possible secrets")}</strong>
      <ul className="copy-list secret-list">
        {secrets.map((s, i) => (
          <li key={i}>
            {what(s)}
            {s.hint && <> <code dir="ltr">{s.hint}</code></>}
            {s.kind !== "unscanned" && (
              <span className="muted">
                {" · "}
                {s.path ? <bdi dir="ltr">{s.line ? `${s.path}:${s.line}` : s.path}</bdi> : tx("في النص الذي كتبته", "in the text you wrote")}
                {s.past && tx(" · أُزيل من الملف وما زال في commit سابق", " · removed from the file, still in an earlier commit")}
              </span>
            )}
          </li>
        ))}
      </ul>
      <small>
        {tx(
          "إذا كان السر حقيقياً: ألغِ، وأزله من الملف، ثم حاول مرة أخرى. وإذا سبق رفعه، فغيّره من الخدمة نفسها.",
          "If a secret is real: cancel, remove it from the file, then try again. If it was already pushed, replace it at the service itself.",
        )}
        {secrets.some((s) => s.past) &&
          tx(" ما بقي في commit سابق لا تكفي إزالته من الملف: اطلب من الوكيل دمج commits الجلسة في واحد.", " For one left in an earlier commit, editing the file isn't enough: ask the agent to squash the session's commits into one.")}
      </small>
      {secrets.length >= 50 && <small className="muted">{tx(`نعرض أول ${num(50)} فقط.`, `Only the first ${num(50)} are shown.`)}</small>}
    </div>
  );
}
