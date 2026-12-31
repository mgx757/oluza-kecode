import { EXTERNAL_REL, externalHref } from "./safeUrl";
import type { PackageFinding } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { num } from "./sessionUi";

/** حزم جديدة فيها ثغرات معروفة، في مراجعة الدمج ونافذة طلب الدمج */
export function PackageList({ packages }: { packages: readonly PackageFinding[] }) {
  return (
    <div className="merge-review-block tracked" role="note">
      <strong>{tx("حزم جديدة فيها ثغرات معروفة", "New packages with known vulnerabilities")}</strong>
      <ul className="copy-list secret-list">
        {packages.map((p) => (
          <li key={p.name}>
            <bdi dir="ltr">{`${p.name}@${p.versions.join(", ")}`}</bdi> · {p.severity === "critical" ? tx("حرجة", "critical") : tx("عالية", "high")}
            {p.count > 1 && tx(` · ${num(p.count)} ثغرات`, ` · ${num(p.count)} vulnerabilities`)}
            <br />
            {p.url ? <a href={externalHref(p.url)} target="_blank" rel={EXTERNAL_REL} dir="ltr">{p.title}</a> : <bdi dir="ltr">{p.title}</bdi>}
          </li>
        ))}
      </ul>
      <small>
        {tx("ألغِ، واطلب من الوكيل تحديث الحزمة إلى نسخة سليمة، ثم حاول مرة أخرى.", "Cancel, ask the agent to update the package to a safe version, then try again.")}
      </small>
    </div>
  );
}
