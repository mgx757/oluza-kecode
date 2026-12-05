// منطق إشعار التحديث في الواجهة (بدون React، فيسهل اختباره).
import { ENGINES, isAllowedReleaseUrl, type EngineStatus, type UpdateInfo } from "@kecode/shared";
import { isEnglish } from "./composerLocale";

/** جسر Electron (preload.cjs)؛ غير موجود في المتصفح أثناء التطوير */
type KecodeBridge = { openReleasePage?: (url: string) => Promise<boolean> };

/**
 * «تنزيل»: يفتح صفحة الإصدار في المتصفح الخارجي. الرابط لازم يكون https على مستودع الإصدارات
 * (isAllowedReleaseUrl)، وإلا ما نفتح شي. في Electron عبر preload (العملية الرئيسية تتحقق مرة ثانية)،
 * وفي المتصفح أثناء التطوير window.open بنفس التحقق.
 */
export async function openReleasePage(url: string, win: Window & { kecode?: KecodeBridge } = window): Promise<boolean> {
  if (!isAllowedReleaseUrl(url)) return false;
  const bridge = win.kecode?.openReleasePage;
  if (bridge) return bridge(url).then((ok) => ok === true, () => false);
  win.open(url, "_blank", "noopener,noreferrer");
  return true;
}

/** «ذكّرني لاحقاً»: يخفي الإشعار لهذا الإصدار لين يُعاد تشغيل التطبيق (sessionStorage) */
const REMIND_KEY = "kecode.update.remindLater";

export function remindLaterVersion(): string | null {
  try {
    return sessionStorage.getItem(REMIND_KEY);
  } catch {
    return null;
  }
}

export function setRemindLater(version: string): void {
  try {
    sessionStorage.setItem(REMIND_KEY, version);
  } catch {
    // التخزين ممنوع: الإشعار يرجع بعد إعادة التحميل، ما فيه ضرر
  }
}

/** رقم الإصدار اللي نشعر به (نقطة الإعدادات وسطر الشريط الجانبي)، أو null */
export function notifyVersion(info: UpdateInfo | null | undefined, remindLater: string | null): string | null {
  if (!info?.available || !info.latest) return null;
  return info.latest.version === remindLater ? null : info.latest.version;
}

/** تاريخ نشر الإصدار بلغة الواجهة؛ نص فاضي لو التاريخ غير صالح */
export function releaseDate(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(isEnglish() ? "en" : "ar-SA-u-nu-latn-ca-gregory", { year: "numeric", month: "long", day: "numeric" });
}

/** آخر وقت تحقق بلغة الواجهة */
export function checkedAtText(at: number | undefined): string {
  if (!at) return isEnglish() ? "Never" : "ما صار تحقق بعد";
  return new Date(at).toLocaleString(isEnglish() ? "en" : "ar-SA-u-nu-latn-ca-gregory", { dateStyle: "medium", timeStyle: "short" });
}

/**
 * المحرّكات المثبّتة بإصدار أقدم من الحد الأدنى المدعوم: من نتيجة فحص المحرّكات نفسها (حالة unsupported)،
 * بدون أي طلب شبكة إضافي.
 */
export function outdatedEngines(statuses: EngineStatus[] | undefined): { label: string; version?: string }[] {
  return (statuses ?? [])
    .filter((s) => s.state === "unsupported")
    .map((s) => ({ label: ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine, ...(s.version ? { version: s.version } : {}) }));
}
