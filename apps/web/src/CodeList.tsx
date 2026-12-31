import type { CodeFinding } from "@seework/shared";
import { composerText as tx } from "./composerLocale";

const KIND: Record<CodeFinding["kind"], [string, string]> = {
  command: ["أمر نظام يُبنى من متغير", "System command built from a variable"],
  sql: ["استعلام قاعدة بيانات يُبنى من متغير", "Database query built from a variable"],
  eval: ["تشغيل نص على أنه كود", "Text run as code"],
  html: ["HTML يُعرض بدون تنظيف", "HTML shown without cleaning"],
  tls: ["التحقق من شهادة الاتصال معطّل", "Connection certificate check is off"],
  deserialize: ["قراءة بيانات قد تشغّل كوداً", "Reading data that can run code"],
};

/** أسطر جديدة فيها نمط خطر، في مراجعة الدمج ونافذة طلب الدمج */
export function CodeList({ code }: { code: readonly CodeFinding[] }) {
  return (
    <div className="merge-review-block tracked" role="note">
      <strong>{tx("كود جديد قد يكون ثغرة", "New code that may be a vulnerability")}</strong>
      <ul className="copy-list secret-list">
        {code.map((c, i) => (
          <li key={i}>
            {tx(...KIND[c.kind])} <span className="muted">· <bdi dir="ltr">{c.line ? `${c.path}:${c.line}` : c.path}</bdi></span>
            <br />
            <code dir="ltr">{c.code}</code>
          </li>
        ))}
      </ul>
      <small>
        {tx("هذا فحص بالأنماط، وقد يخطئ. يكمن الخطر عندما تأتي القيمة من مستخدم أو من الخارج: ألغِ واطلب من الوكيل إصلاحه. وإذا كانت القيمة ثابتة أو موثوقة، فتابع.", "This is a pattern check and can be wrong. The risk is when the value comes from a user or from outside: cancel and ask the agent to fix it. If the value is fixed or trusted, continue.")}
      </small>
    </div>
  );
}
