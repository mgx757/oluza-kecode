/**
 * الإعدادات: مخطط واحد (المفتاح والقسم والوصف والنوع والافتراضي والتحقق)، محفوظ في مجلد البيانات عند الخادم.
 * القاعدة: كل إعداد هنا موصول بسلوك يشتغل فعلاً. «bridge» = قيمته محفوظة في مكانها الأصلي عند الخادم
 * (مثل مدة الاحتفاظ وسقف التزامن)، والخادم يقرأ ويكتب عبره، فيبقى مصدر واحد للحقيقة.
 */

import { COMMAND_BAR_DEFAULT_MODEL } from "./commandBar.js";

export type SettingSection = "general" | "appearance" | "agents" | "security" | "projects" | "github" | "brain" | "tasks" | "notifications" | "editor" | "data" | "shortcuts" | "about";

export const SETTING_SECTIONS: { id: SettingSection; label: string; icon: string }[] = [
  { id: "general", label: "عام", icon: "⚙" },
  { id: "appearance", label: "المظهر", icon: "◐" },
  { id: "agents", label: "الوكلاء", icon: "✦" },
  { id: "security", label: "الأمان", icon: "🛡" },
  { id: "projects", label: "المشاريع وGit", icon: "⑂" },
  { id: "github", label: "GitHub", icon: "◎" },
  { id: "brain", label: "عقل المشروع", icon: "✎" },
  { id: "tasks", label: "المهام والجدولة", icon: "☑" },
  { id: "notifications", label: "التنبيهات", icon: "🔔" },
  { id: "editor", label: "المحرر والطرفية", icon: "›_" },
  { id: "data", label: "البيانات", icon: "🗄" },
  { id: "shortcuts", label: "الاختصارات", icon: "⌨" },
  { id: "about", label: "المساعدة وحول", icon: "ⓘ" },
];

export type SettingValue = string | number | boolean;

interface Base {
  key: string;
  section: SettingSection;
  label: string;
  description?: string;
  /** كلمات إضافية للبحث */
  keywords?: string[];
  /** يحتاج تأكيداً قبل التطبيق */
  requiresConfirm?: string;
  /** قيمته في مكانها الأصلي عند الخادم */
  bridge?: true;
}
export type SettingDef =
  | (Base & { type: "bool"; default: boolean })
  | (Base & { type: "enum"; default: string; options: { value: string; label: string }[] })
  | (Base & { type: "int"; default: number; min: number; max: number; step?: number; unit?: string })
  | (Base & { type: "string"; default: string; max: number; pattern?: string; patternHint?: string; ltr?: boolean; placeholder?: string })
  | (Base & { type: "time"; default: string });

export const NOTIFY_TYPE_KEYS = ["approvals", "questions", "tasks", "merge", "schedule", "engine", "team"] as const;

export const SETTINGS: SettingDef[] = [
  // ---------------------------------------------------------------- عام
  { key: "profile.name", section: "general", type: "string", default: "", max: 60, label: "الاسم", description: "يظهر في التحية وفي المحادثات الجديدة.", bridge: true },
  { key: "profile.email", section: "general", type: "string", default: "", max: 254, ltr: true, label: "البريد الإلكتروني", description: "يبقى على جهازك؛ ما يُرسل لأي خدمة.", bridge: true },
  {
    key: "general.startPage",
    section: "general",
    type: "enum",
    default: "overview",
    label: "صفحة البداية",
    description: "الصفحة اللي تنفتح لما تفتح SeeWork بدون رابط محدد.",
    options: [
      { value: "overview", label: "نظرة عامة" },
      { value: "team", label: "الفريق" },
      { value: "workspace", label: "مساحة العمل" },
      { value: "tasks", label: "المهام" },
      { value: "review", label: "المراجعة وGit" },
    ],
  },

  // ---------------------------------------------------------------- المظهر
  {
    key: "appearance.theme",
    section: "appearance",
    type: "enum",
    default: "dark",
    label: "الوضع",
    keywords: ["theme", "dark", "light", "داكن", "فاتح"],
    options: [
      { value: "light", label: "فاتح" },
      { value: "dark", label: "داكن" },
      { value: "system", label: "النظام" },
    ],
  },
  { key: "appearance.glass", section: "appearance", type: "bool", default: true, label: "المظهر الزجاجي", description: "أسطح شفافة بضبابية فوق الخلفية. لو نظامك يطلب تقليل الشفافية تبقى صلبة.", keywords: ["glass", "blur", "شفافية"] },
  {
    key: "appearance.blur",
    section: "appearance",
    type: "enum",
    default: "medium",
    label: "قوة الضبابية",
    description: "للمظهر الزجاجي فقط.",
    options: [
      { value: "low", label: "خفيفة" },
      { value: "medium", label: "متوسطة" },
      { value: "high", label: "قوية" },
    ],
  },
  {
    key: "appearance.density",
    section: "appearance",
    type: "enum",
    default: "comfortable",
    label: "الكثافة",
    description: "المسافات بين العناصر.",
    keywords: ["spacing", "compact", "مسافات"],
    options: [
      { value: "comfortable", label: "مريحة" },
      { value: "compact", label: "مضغوطة" },
    ],
  },
  { key: "appearance.fontSize", section: "appearance", type: "int", default: 13, min: 13, max: 16, unit: "px", label: "حجم الخط الأساسي", keywords: ["font", "خط"] },
  { key: "appearance.chatFontSize", section: "appearance", type: "int", default: 15, min: 12, max: 20, unit: "px", label: "حجم خط المحادثات", keywords: ["font", "chat", "خط", "محادثة", "رسائل"] },
  {
    key: "appearance.motion",
    section: "appearance",
    type: "enum",
    default: "system",
    label: "الحركة",
    description: "«تقليل» يوقف الحركات والانتقالات حتى لو نظامك ما يطلبها.",
    keywords: ["animation", "reduce motion", "تقليل الحركة"],
    options: [
      { value: "system", label: "حسب النظام" },
      { value: "reduce", label: "تقليل" },
    ],
  },

  // ---------------------------------------------------------------- الوكلاء
  {
    key: "agents.defaultEngine",
    section: "agents",
    type: "enum",
    default: "claude-code",
    label: "المحرّك الافتراضي",
    description: "للمحادثات والجلسات والمهام الجديدة.",
    options: [
      { value: "claude-code", label: "Claude" },
      { value: "codex", label: "Codex" },
    ],
  },
  { key: "tasks.concurrency", section: "agents", type: "int", default: 3, min: 1, max: 8, label: "أقصى مهام متزامنة", description: "على مستوى SeeWork كله؛ الزائد ينتظر في الطابور.", keywords: ["concurrency", "queue", "طابور"], bridge: true },
  { key: "commandBar.model", section: "agents", type: "string", default: COMMAND_BAR_DEFAULT_MODEL, max: 100, ltr: true, label: "نموذج شريط الأوامر", description: "النموذج اللي يفهم طلباتك في شريط الأوامر (Claude).", bridge: true },

  // ---------------------------------------------------------------- الأمان
  {
    key: "security.sessionMode",
    section: "security",
    type: "enum",
    default: "manual",
    label: "الوضع الافتراضي للمحادثات والجلسات",
    description: "إعداد كل محرّك في «الوكلاء» يتقدّم على هذا.",
    options: [
      { value: "manual", label: "يدوي" },
      { value: "protected", label: "محمي" },
    ],
  },
  {
    key: "security.taskMode",
    section: "security",
    type: "enum",
    default: "protected",
    label: "الوضع الافتراضي للمهام",
    description: "إعداد كل محرّك في «الوكلاء» يتقدّم على هذا.",
    options: [
      { value: "manual", label: "يدوي" },
      { value: "protected", label: "محمي" },
    ],
  },

  // ---------------------------------------------------------------- المشاريع وGit
  { key: "projects.dir", section: "projects", type: "string", default: "", max: 1024, ltr: true, label: "مجلد المشاريع الافتراضي", description: "مكان المشاريع الجديدة والنسخ من GitHub.", placeholder: "C:\\Users\\…\\Projects", bridge: true },
  { key: "git.cleanupAfterMerge", section: "projects", type: "bool", default: true, label: "حذف النسخة والفرع بعد الدمج", description: "الخيار المبدئي في «طريق الدمج» بعد دمج ناجح (تقدر تغيّره هناك قبل الحذف)." },

  // ---------------------------------------------------------------- GitHub
  { key: "github.cleanupDays", section: "github", type: "int", default: 30, min: 0, max: 3650, unit: "يوم", label: "حذف النسخ المُدارة غير المستخدمة بعد", description: "0 = ما نحذف تلقائياً. ما نحذف نسخة فيها commits ما اندفعت أو تغييرات أو جلسات شغّالة.", bridge: true },
  { key: "github.prDraft", section: "github", type: "bool", default: false, label: "فتح الـ PR كمسودة", description: "«رفع الفرع وفتح PR» يفتحه Draft.", keywords: ["draft", "pull request"] },

  // ---------------------------------------------------------------- عقل المشروع
  { key: "brain.injectCapKb", section: "brain", type: "int", default: 32, min: 8, max: 64, unit: "KB", label: "سقف الحقن", description: "أقصى حجم من القواعد العامة ووثائق المشروع ينضاف لتعليمات كل جلسة جديدة.", keywords: ["inject", "cap", "حقن"] },

  // ---------------------------------------------------------------- المهام والجدولة
  { key: "tasks.timeZone", section: "tasks", type: "string", default: "Asia/Riyadh", max: 64, ltr: true, label: "المنطقة الزمنية الافتراضية للجدولة", description: "للجداول الجديدة (كل جدول يحفظ منطقته).", keywords: ["timezone", "schedule"] },

  // ---------------------------------------------------------------- التنبيهات
  { key: "notify.sound", section: "notifications", type: "bool", default: true, label: "الصوت", description: "صوت لما يوصل طلب موافقة أو سؤال، وأخف لما تخلص الجلسة." },
  { key: "notify.volume", section: "notifications", type: "int", default: 50, min: 0, max: 100, step: 5, unit: "٪", label: "مستوى الصوت" },
  { key: "notify.desktop", section: "notifications", type: "bool", default: false, label: "إشعارات سطح المكتب", description: "إشعار من المتصفح لما تكون النافذة مو ظاهرة (يحتاج إذن المتصفح)." },
  { key: "notify.type.approvals", section: "notifications", type: "bool", default: true, label: "طلبات الموافقة والأذونات" },
  { key: "notify.type.questions", section: "notifications", type: "bool", default: true, label: "أسئلة الوكيل" },
  { key: "notify.type.tasks", section: "notifications", type: "bool", default: true, label: "المهام: اكتملت أو فشلت أو تنتظر مراجعة" },
  { key: "notify.type.merge", section: "notifications", type: "bool", default: true, label: "نتائج الدمج وطلبات الدمج (PR)" },
  { key: "notify.type.schedule", section: "notifications", type: "bool", default: true, label: "نتائج التشغيل المجدول" },
  { key: "notify.type.engine", section: "notifications", type: "bool", default: true, label: "مشاكل تسجيل دخول المحرّكات" },
  { key: "notify.type.team", section: "notifications", type: "bool", default: true, label: "الفريق: الرسائل والطلبات" },
  { key: "notify.quiet", section: "notifications", type: "bool", default: false, label: "ساعات الهدوء", description: "بدون صوت ولا إشعارات سطح المكتب في هذي الساعات؛ الجرس وعدد «تحتاج إجراء» يبقون." },
  { key: "notify.quietFrom", section: "notifications", type: "time", default: "22:00", label: "من" },
  { key: "notify.quietTo", section: "notifications", type: "time", default: "07:00", label: "إلى" },

  // ---------------------------------------------------------------- المحرر والطرفية
  { key: "editor.fontSize", section: "editor", type: "int", default: 13, min: 11, max: 20, unit: "px", label: "حجم خط المحرر" },
  {
    key: "editor.tabSize",
    section: "editor",
    type: "enum",
    default: "2",
    label: "عرض المسافة البادئة",
    options: [
      { value: "2", label: "2" },
      { value: "4", label: "4" },
      { value: "8", label: "8" },
    ],
  },
  { key: "editor.wordWrap", section: "editor", type: "bool", default: false, label: "التفاف الأسطر", keywords: ["wrap"] },
  { key: "terminal.fontSize", section: "editor", type: "int", default: 13, min: 10, max: 20, unit: "px", label: "حجم خط الطرفية" },
  {
    key: "terminal.shell",
    section: "editor",
    type: "enum",
    default: "auto",
    label: "صدفة الطرفية",
    description: "للطرفيات الجديدة.",
    keywords: ["shell", "pwsh", "bash"],
    options: [{ value: "auto", label: "تلقائي" }],
  },

  // ---------------------------------------------------------------- البيانات
  { key: "activity.keepDays", section: "data", type: "int", default: 90, min: 1, max: 3650, unit: "يوم", label: "الاحتفاظ بسجل النشاط", description: "الأقدم يُنقل لأرشيف شهري (ما ينحذف).", bridge: true },
];

/**
 * حالة واجهة محفوظة مع الإعدادات (نفس المخزن والتحقق) لكنها ما تظهر في صفحة الإعدادات:
 * جولة البداية، فترة الملخص، والنصائح المخفية في «نظرة عامة».
 */
export const UI_STATE_SETTINGS: SettingDef[] = [
  { key: "overview.tourDismissed", section: "general", type: "bool", default: false, label: "إخفاء جولة البداية" },
  {
    key: "overview.period",
    section: "general",
    type: "enum",
    default: "week",
    label: "فترة الملخص",
    options: [
      { value: "day", label: "اليوم" },
      { value: "week", label: "الأسبوع" },
      { value: "month", label: "الشهر" },
    ],
  },
  /** معرّفات مفصولة بسطر جديد (نصائح مخفية ونماذج شافها المستخدم) */
  { key: "overview.dismissed", section: "general", type: "string", default: "", max: 4000, label: "النصائح المخفية" },
];

/** كل المفاتيح المحفوظة: الإعدادات الظاهرة + حالة الواجهة */
export const ALL_SETTINGS: SettingDef[] = [...SETTINGS, ...UI_STATE_SETTINGS];
export const SETTING_BY_KEY: Record<string, SettingDef> = Object.fromEntries(ALL_SETTINGS.map((s) => [s.key, s]));
export const settingDefaults = (): Record<string, SettingValue> => Object.fromEntries(ALL_SETTINGS.map((s) => [s.key, s.default]));

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** يتحقق من قيمة إعداد؛ options = خيارات إضافية معروفة وقت التشغيل (مثل الصدفات المتوفرة) */
export function checkSetting(key: string, value: unknown, extraOptions?: string[]): { ok: true; value: SettingValue } | { ok: false; error: string } {
  const d = SETTING_BY_KEY[key];
  if (!d) return { ok: false, error: `إعداد غير معروف: ${key}` };
  switch (d.type) {
    case "bool":
      return typeof value === "boolean" ? { ok: true, value } : { ok: false, error: `«${d.label}»: القيمة لازم تكون تشغيل أو إيقاف.` };
    case "enum": {
      const ok = typeof value === "string" && (d.options.some((o) => o.value === value) || !!extraOptions?.includes(value));
      return ok ? { ok: true, value: value as string } : { ok: false, error: `«${d.label}»: اختيار غير معروف.` };
    }
    case "int":
      return typeof value === "number" && Number.isInteger(value) && value >= d.min && value <= d.max ? { ok: true, value } : { ok: false, error: `«${d.label}»: رقم صحيح من ${d.min} إلى ${d.max}.` };
    case "time":
      return typeof value === "string" && TIME.test(value) ? { ok: true, value } : { ok: false, error: `«${d.label}»: وقت بصيغة HH:mm.` };
    case "string": {
      if (typeof value !== "string") return { ok: false, error: `«${d.label}»: نص.` };
      const v = value.trim();
      if (v.length > d.max) return { ok: false, error: `«${d.label}»: ${d.max} حرفاً على الأكثر.` };
      if (d.pattern && v && !new RegExp(d.pattern).test(v)) return { ok: false, error: `«${d.label}»: ${d.patternHint ?? "صيغة غير صحيحة"}.` };
      return { ok: true, value: v };
    }
  }
}

/** ملف تصدير الإعدادات */
export interface SettingsExport {
  kind: "seework-settings";
  v: 1;
  exportedAt: string;
  values: Record<string, SettingValue>;
}

/** ساعات الهدوء: هل الوقت الحالي داخل [from, to) (تعبر منتصف الليل لو from > to) */
export function inQuietHours(from: string, to: string, now: Date = new Date()): boolean {
  if (!TIME.test(from) || !TIME.test(to) || from === to) return false;
  const m = now.getHours() * 60 + now.getMinutes();
  const f = Number(from.slice(0, 2)) * 60 + Number(from.slice(3));
  const t = Number(to.slice(0, 2)) * 60 + Number(to.slice(3));
  return f < t ? m >= f && m < t : m >= f || m < t;
}
