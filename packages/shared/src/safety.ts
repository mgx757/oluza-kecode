import type { CodeFinding, SecretFinding } from "./merge.ts";

/** فحص أمان المشروع كله: أسرار، وكود خطر، وحزم فيها ثغرات معروفة */

export type SafetyLevel = "critical" | "high" | "medium";

interface Base {
  /** ثابت ما دام الشي نفسه في نفس الملف، حتى لو تحرّك سطره */
  id: string;
  level: SafetyLevel;
  ignored?: { reason: string; at: number };
}
export interface SafetySecret extends Base {
  type: "secret";
  /** file = الملف كله للأسرار (مثل ‎.env) وهو محفوظ في git */
  kind: Exclude<SecretFinding["kind"], "unscanned"> | "file";
  path: string;
  line?: number;
  label?: string;
  hint?: string;
  /** مو في الملفات الحين، لكنه في commit قديم */
  commit?: string;
}
export interface SafetyCode extends Base {
  type: "code";
  kind: CodeFinding["kind"];
  path: string;
  line?: number;
  code: string;
}
export interface SafetyPackage extends Base {
  type: "package";
  /** npm، أو اسم النظام في OSV (PyPI وGo…) */
  ecosystem: string;
  name: string;
  version: string;
  /** ملف القفل اللي فيه الحزمة */
  path: string;
  title: string;
  url?: string;
  /** عدد ثغراتها المعروفة */
  count: number;
  /** معرّفات الثغرات: التجاهل ينطبق عليها هي، وثغرة جديدة في نفس الحزمة ترجّعها */
  vulns: string[];
  /** أقرب إصدار يصلحها كلها */
  fixed?: string;
}
export type SafetyFinding = SafetySecret | SafetyCode | SafetyPackage;

/** جزء ما قدرنا نفحصه كله: النتيجة مو كاملة */
export type SafetyGap = "files" | "history" | "npm" | "osv" | "osv-off" | "private" | "unpinned" | "large";

export interface SafetyReport {
  at: number;
  findings: SafetyFinding[];
  files: number;
  packages: number;
  gaps: SafetyGap[];
  /** نتائج ما انحفظت لأنها كثيرة */
  more?: number;
}

export interface SafetyState {
  report?: SafetyReport;
  running: boolean;
  /** فحص حزم غير npm عند OSV: يطلع لها أسماء الحزم وإصداراتها */
  osv: boolean;
}

export const MAX_SAFETY_REASON = 300;
/** أكثر نتائج يصلحها الوكيل في مهمة وحدة */
export const MAX_SAFETY_FIX = 20;

const RANK: Record<SafetyLevel, number> = { critical: 0, high: 1, medium: 2 };
export const bySafetyLevel = (a: SafetyFinding, b: SafetyFinding): number =>
  RANK[a.level] - RANK[b.level] || a.type.localeCompare(b.type) || a.path.localeCompare(b.path) || ("line" in a && "line" in b ? (a.line ?? 0) - (b.line ?? 0) : 0);

/** سر في commit قديم ما يصلحه تعديل ملف: لازم يتغيّر المفتاح نفسه */
export const canFix = (f: SafetyFinding): boolean => !f.ignored && !(f.type === "secret" && (f.commit !== undefined || f.kind === "file"));
