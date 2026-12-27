/** إعداد نسخ الملفات المتجاهلة (مثل .env) لنسخة الجلسة، مربوط بمسار المستودع ومحفوظ في مجلد البيانات */
/**
 * فحص ما قبل «حفظ ودمج» (إعداد المشروع): يوقف الدمج للمراجعة لو الـ commit بيضم شي مشبوه.
 * generatedDirs: أنماط اسم مجلد (جزء واحد من المسار، * و ?) تنطبق على الملفات الجديدة غير المتتبَّعة فقط.
 * sensitive: أنماط اسم ملف (* و ?)؛ النمط اللي يبدأ بـ ! استثناء (مثل !.env.example).
 */
export interface MergeGuardSettings {
  maxUntracked: number;
  maxFileMB: number;
  maxTotalMB: number;
  generatedDirs: string[];
  sensitive: string[];
}

export const DEFAULT_MERGE_GUARD: MergeGuardSettings = {
  maxUntracked: 200,
  maxFileMB: 5,
  maxTotalMB: 50,
  generatedDirs: ["node_modules*", "dist", "build", "out", ".venv", "venv", "__pycache__", ".next", "target", "coverage"],
  sensitive: [".env", ".env.*", "!.env.example", "*.pem", "*.key", "id_rsa*"],
};

/** حدود الإعداد (القيم برا الحدود ترفض) */
export const MERGE_GUARD_LIMITS = { maxUntracked: [1, 1_000_000], maxFileMB: [1, 10_000], maxTotalMB: [1, 100_000], patterns: 50, patternLength: 100 } as const;

/** إعداد الفحص كما يظهر في إعدادات المشروع */
export interface MergeGuardInfo {
  settings: MergeGuardSettings;
  /** للمشروع إعداد محفوظ (غير كذا الافتراضي) */
  custom: boolean;
  /** سبب رفض آخر حفظ */
  error?: string;
}

export type MergeReviewReason = "count" | "generated" | "sensitive" | "file-size" | "total-size" | "secret" | "package" | "code";

/** سر محتمل بيدخل الدمج أو الـ PR. السر نفسه ما ينرسل: المكان والنوع وأول حروف بس */
export interface SecretFinding {
  /** فاضي = في النص المكتوب (رسالة الـ commit أو عنوان الطلب ووصفه)، أو الفحص نفسه تعذّر (unscanned) */
  path: string;
  line?: number;
  /** انشال من الملف لكنه باقي في commit سابق من الجلسة */
  past?: true;
  kind: "key" | "private-key" | "password" | "unscanned";
  /** الخدمة صاحبة المفتاح (مثل GitHub) */
  label?: string;
  hint?: string;
}

/** بطاقة مراجعة الدمج: اللي بيدخل الـ commit لو كمّلنا */
export interface MergeReview {
  /** بصمة قائمة الملفات المعروضة؛ ترجع مع الأمر، و«ادمج كما هي» ما تنفّذ إلا لو طابقت الحالة الحالية */
  fingerprint: string;
  reasons: MergeReviewReason[];
  settings: MergeGuardSettings;
  counts: { files: number; untracked: number; bytes: number; generated: number; sensitive: number; large: number };
  /** أكبر 20 مسار، مجمّعة حسب المجلد ("" = جذر النسخة) */
  largest: { dir: string; files: { path: string; bytes: number }[] }[];
  /** ملفات جديدة غير متتبَّعة يستبعدها «استبعد المشبوهة» (عينة) */
  suspicious: { path: string; why: "generated" | "sensitive" | "large" }[];
  /** ملفات حساسة متتبَّعة أصلاً وفيها تعديل: الاستبعاد ما يشملها، وتنشال من التتبع يدوياً */
  trackedSensitive: string[];
  secrets?: SecretFinding[];
  packages?: PackageFinding[];
  code?: CodeFinding[];
}

/** سطر جديد فيه نمط كود خطر (codeScan.ts) */
export interface CodeFinding {
  path: string;
  line?: number;
  kind: "command" | "sql" | "eval" | "html" | "tls" | "deserialize";
  /** السطر نفسه مختصر، والأسرار ممسوحة منه */
  code: string;
}

/** حزمة أضافتها الجلسة (أو غيّرت نسختها) وفيها ثغرة معروفة عالية أو حرجة */
export interface PackageFinding {
  name: string;
  versions: string[];
  severity: "high" | "critical";
  /** عنوان أخطر ثغرة ورابطها، وعدد الثغرات العالية والحرجة */
  title: string;
  url?: string;
  count: number;
}

export interface CopyInfo {
  /** للمشروع إعداد محفوظ (حتى لو قائمته فاضية) */
  configured: boolean;
  /** الأنماط المحفوظة (نسبة لجذر المستودع) */
  patterns: string[];
  /** الملفات الموجودة الحين اللي تطابق الأنماط وبتنتقل للنسخة */
  files: string[];
  /** ملفات .env* موجودة وما لها إعداد: اقتراح للمستخدم (يظهر فقط لو configured = false) */
  suggested: string[];
  /** سبب رفض آخر حفظ للأنماط */
  error?: string;
}
