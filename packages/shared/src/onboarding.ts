/** الإعداد الأول (#/welcome): ثلاث خطوات، والتقدّم والملف الشخصي يُحفظون في مجلد البيانات على الجهاز فقط */

export type OnboardingStep = 1 | 2 | 3;
export const ONBOARDING_STEPS: { id: OnboardingStep; label: string }[] = [
  { id: 1, label: "مرحباً" },
  { id: 2, label: "الربط" },
  { id: 3, label: "الجاهزية" },
];

export interface OnboardingState {
  /** آخر خطوة وصلها المستخدم (يكمل منها) */
  step: OnboardingStep;
  /** وقت الضغط على «ابدأ»؛ بدونه التطبيق يفتح الإعداد عند التشغيل */
  completedAt?: number;
  /** مجلد المشاريع الافتراضي (اختياري): يبدأ منه متصفح المجلدات والنسخ من GitHub */
  projectsDir?: string;
}

/** الملف الشخصي: للتحية فقط، ولا يُرسل لأي جهة */
export interface UserProfile {
  name: string;
  email: string;
}

export const PROFILE_NAME_MIN = 2;
export const PROFILE_NAME_MAX = 60;
export const PROFILE_EMAIL_MAX = 254;
/** صيغة بسيطة ومتسامحة: جزء@نطاق.امتداد، بدون مسافات */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export type ProfileErrors = Partial<Record<keyof UserProfile, string>>;

export function normalizeProfile(p: { name?: unknown; email?: unknown }): UserProfile {
  return {
    name: typeof p.name === "string" ? p.name.trim().replace(/\s+/g, " ") : "",
    email: typeof p.email === "string" ? p.email.trim() : "",
  };
}

/** أخطاء الحقول بالعربي (فاضي = سليم)؛ الواجهة والخادم يستخدمونه نفسه */
export function validateProfile(raw: { name?: unknown; email?: unknown }): ProfileErrors {
  const p = normalizeProfile(raw);
  const errors: ProfileErrors = {};
  const len = [...p.name].length;
  if (!len) errors.name = "الاسم مطلوب.";
  else if (len < PROFILE_NAME_MIN) errors.name = `الاسم ${PROFILE_NAME_MIN} أحرف على الأقل.`;
  else if (len > PROFILE_NAME_MAX) errors.name = `الاسم ${PROFILE_NAME_MAX} حرفاً على الأكثر.`;
  if (!p.email) errors.email = "البريد الإلكتروني مطلوب.";
  else if (p.email.length > PROFILE_EMAIL_MAX || !EMAIL_PATTERN.test(p.email)) errors.email = "صيغة البريد غير صحيحة (مثال: name@example.com).";
  return errors;
}

export const isOnboardingStep = (v: unknown): v is OnboardingStep => v === 1 || v === 2 || v === 3;

export type OnboardingEvent = {
  type: "onboarding";
  state: OnboardingState;
  profile: UserProfile | null;
  /** مسار مجلد البيانات وهل يقبل الكتابة (يُفحص بملف تجريبي) */
  dataDir: string;
  dataDirWritable: boolean;
  /** SEEWORK_ONBOARDING=1: الإعداد يفتح عند كل تشغيل (للتطوير) */
  forced: boolean;
  /** سبب رفض آخر أمر (للطالب فقط) */
  error?: string;
};

export type OnboardingCommand =
  /** يرجّع الحالة ويعيد فحص قابلية الكتابة */
  | { type: "onboarding-get" }
  /** يحفظ الخطوة و/أو الملف الشخصي و/أو مجلد المشاريع (null = إزالته) */
  | { type: "onboarding-save"; step?: OnboardingStep; profile?: UserProfile; projectsDir?: string | null }
  /** «ابدأ»: يرفض لو git غير موجود */
  | { type: "onboarding-complete" };
