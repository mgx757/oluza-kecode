/** استهلاك في نافذة زمنية (من سجلات الجلسات الموجودة) */
/** سياسة المشروع: سطر لكل أمر (النجمة في آخره = أي مدخلات) أو ملف */
export interface PrCheck {
  name: string;
  url?: string;
}
/** حالة طلب الدمج وفحوصه على GitHub (prWatch.ts) */
export interface PrStatus {
  state: "open" | "merged" | "closed";
  /** المتخطّى ينحسب ناجح، مثل GitHub */
  passed: number;
  failed: number;
  pending: number;
  /** أول الفحوص الفاشلة */
  failures: PrCheck[];
  /** يتعارض مع الفرع الأساسي */
  conflicts?: true;
  /** آخر جلب فشل، والأرقام من قبله */
  stale?: true;
  /** الـ commit اللي الفحوص عليه */
  head?: string;
}

/** أقصى محاولات للإصلاح التلقائي لطلب الدمج قبل ما ينطفي */
export const MAX_PR_FIX_ROUNDS = 3;

/** إصلاح فحوص الطلب ورفع الإصلاح بدون مراجعة: موجود = المستخدم فعّله لهذا الطلب */
export interface PrAutoFix {
  round: number;
  /** الـ commit اللي بدأنا إصلاحه: نفس الفشل ما ينصلح مرتين */
  handled?: string;
  /** بصمة آخر فشل */
  signature?: string;
  /** لغة الرسالة للوكيل */
  lang?: "en";
}

/** سبب فشل فحص: آخر الخطوة الفاشلة وأسطر الخطأ فيها، من سجل GitHub Actions */
export interface PrFailure extends PrCheck {
  /** الخطوة الفاشلة مثل ما هي في السجل (أمرها غالباً) */
  step?: string;
  log?: string;
  /** ليش ما فيه سجل: فحص من خدمة ثانية، أو السجل فاضي، أو تعذّر الجلب */
  error?: "external" | "empty" | "fetch";
  /** رسالة gh لما يتعذّر الجلب */
  detail?: string;
}

/** نتيجة تستاهل تنبيه: أول فشل بدون انتظار الباقي، أو نجاح الكل. null = لسه، أو الطلب مو مفتوح */
export function prOutcome(p: PrStatus | undefined): "passed" | "failed" | null {
  if (p?.state !== "open") return null;
  if (p.failed) return "failed";
  return p.passed && !p.pending ? "passed" : null;
}
