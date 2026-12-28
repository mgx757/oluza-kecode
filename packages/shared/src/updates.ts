/** حالة git على الجهاز؛ بدونه نسخة الجلسة (worktree) ولقطات الأوامر ما تشتغل */
export interface GitStatus {
  installed: boolean;
  version?: string;
  /** سبب المشكلة بالعربي */
  message?: string;
}

/** أقل إصدار git ندعمه (git worktree remove ومسارات --git-path) */
export const MIN_GIT_VERSION = "2.20.0";

/** أجزاء إصدار x.y.z ولاحقته التجريبية (مثل beta.1 في 1.2.0-beta.1)؛ null لو ما فيه رقم إصدار */
function parseVersion(v: string): { nums: number[]; pre: string } | null {
  const m = v.match(/(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? "" } : null;
}

/**
 * يقارن إصدارين x.y.z: سالب لو a أقدم. يقبل نصاً حوله كلام (مثل «codex-cli 0.162.1»)،
 * والإصدار التجريبي أقدم من نفس الرقم بدون لاحقة (1.0.0-beta.1 < 1.0.0)، ولاحقتين تتقارنان جزء بجزء والأرقام كأرقام (beta.9 < beta.10).
 */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    const d = (x?.nums[i] ?? 0) - (y?.nums[i] ?? 0);
    if (d) return d;
  }
  const [p, q] = [x?.pre ?? "", y?.pre ?? ""];
  if (p === q) return 0;
  if (!p) return 1;
  if (!q) return -1;
  const [m, n] = [p.split("."), q.split(".")];
  for (let i = 0; i < Math.max(m.length, n.length); i++) {
    const [c, d] = [m[i], n[i]];
    if (c === d) continue;
    if (c === undefined) return -1;
    if (d === undefined) return 1;
    const [e, f] = [/^\d+$/.test(c), /^\d+$/.test(d)];
    if (e && f) return Number(c) - Number(d);
    if (e !== f) return e ? -1 : 1;
    return c < d ? -1 : 1;
  }
  return 0;
}

/** إصدار تجريبي (فيه لاحقة بعد x.y.z مثل -beta أو -rc) */
export const isPrereleaseVersion = (v: string) => !!parseVersion(v)?.pre;

/**
 * المستودع العام اللي ينشر فيه CI إصدارات SeeWork (مستودع الكود خاص). منه يقرأ الخادم releases/latest،
 * وروابط صفحة الإصدار مسموحة عليه فقط.
 */
export const RELEASES_REPO = "mgx757/seework-releases";

/**
 * رابط يُفتح من لوحة التحديث: https على github.com وداخل RELEASES_REPO فقط (بدون منفذ ولا اسم مستخدم).
 * الخادم يتحقق قبل ما يحفظ الرابط، والواجهة تتحقق قبل الفتح، وElectron يتحقق مرة ثالثة (apps/desktop/release-url.cjs).
 */
export function isAllowedReleaseUrl(raw: unknown): boolean {
  if (typeof raw !== "string" || raw.length > 500) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.port || u.username || u.password) return false;
  const prefix = `/${RELEASES_REPO}`;
  return u.pathname === prefix || u.pathname.startsWith(`${prefix}/`);
}

/** إصدار منشور من SeeWork (آخر إصدار نهائي في RELEASES_REPO) */
export interface UpdateRelease {
  /** الرقم بدون v */
  version: string;
  /** تاريخ النشر ISO */
  publishedAt: string;
  /** ملاحظات الإصدار نصاً كما كُتبت في CHANGELOG.md؛ الواجهة تعرضها نصاً عادياً (بدون HTML) */
  notes: string;
  /** صفحة الإصدار على GitHub (isAllowedReleaseUrl) */
  url: string;
  /** SHA256 لملف SeeWork-Setup.exe لو عرفناه */
  sha256?: string;
}

/** حالة التحقق من التحديثات (رد get-updates، وتُبث لكل النوافذ بعد أي تغيير) */
export interface UpdateInfo {
  /** إصدار SeeWork الشغّال */
  current: string;
  /** التحقق التلقائي (بعد ثواني من التشغيل ثم كل ربع ساعة) */
  autoCheck: boolean;
  /** تطبيق سطح المكتب ينزّل الإصدار الجديد لحاله؛ التثبيت يبقى بضغطة من المستخدم */
  autoDownload: boolean;
  /** يستقبل الإصدارات التجريبية (-beta و-rc) */
  beta: boolean;
  /** نسخة متجر مايكروسوفت: المتجر يحدّثها، فما نتحقق من GitHub */
  store?: true;
  /** فيه تحقق شغّال الحين */
  checking: boolean;
  /** آخر تحقق نجح (ملي ثانية) */
  checkedAt?: number;
  /** أول تشغيل بعد التحديث: الواجهة تعرض ملاحظات الإصدار */
  updated?: true;
  /** آخر إصدار معروف (تجريبي لو beta شغّال)، ولو كان أقدم أو نفس الحالي */
  latest?: UpdateRelease;
  /** latest أحدث من الحالي وما تخطّاه المستخدم */
  available: boolean;
  /** إصدارات اختار المستخدم «تخطَّ هذا الإصدار» لها */
  skipped: string[];
  /** سبب فشل آخر تحقق، بالعربي (يُعرض في الإعدادات فقط) */
  error?: string;
}
