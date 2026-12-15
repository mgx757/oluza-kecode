import { composerText as tx } from "./composerLocale";

/** شارة «ملف حساس»: الطلب يذكر ملف أسرار أو مفتاح (SENSITIVE_FILE_NAMES في shared)، فما يدخل في موافقة جماعية */
export function SensitiveBadge({ targets }: { targets: string[] }) {
  if (!targets.length) return null;
  return (
    <span className="sensitive-badge" data-sensitive="" title={targets.join("\n")}>
      {tx("ملف حساس", "Sensitive file")}
    </span>
  );
}
