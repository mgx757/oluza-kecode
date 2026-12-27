// منطق إشعار التحديث في الواجهة (بدون React، فيسهل اختباره).
import { ENGINES, isAllowedReleaseUrl, type EngineStatus, type UpdateInfo } from "@seework/shared";
import { composerText as tx, isEnglish } from "./composerLocale";

/** جسر Electron (preload.cjs)؛ غير موجود في المتصفح أثناء التطوير */
type SeeWorkBridge = { openReleasePage?: (url: string) => Promise<boolean>; updater?: UpdaterBridge };

/** حالة التنزيل والتثبيت من العملية الرئيسية (apps/desktop/updater.cjs) */
export interface UpdaterState {
  phase: "idle" | "downloading" | "verifying" | "ready" | "installing" | "error";
  version?: string;
  received?: number;
  total?: number;
  error?: string;
}
export interface UpdaterBridge {
  state(): Promise<UpdaterState | null>;
  download(version: string, sha256: string): Promise<UpdaterState | null>;
  install(): Promise<UpdaterState | null>;
  cancel(): Promise<unknown>;
  onChange(listener: (state: UpdaterState) => void): () => void;
}
/** موجود في تطبيق ويندوز المثبّت بس */
export const updaterBridge = (): UpdaterBridge | undefined =>
  typeof window === "undefined" ? undefined : (window as Window & { seework?: SeeWorkBridge }).seework?.updater;

/** الإصدار اللي ينزل لحاله: أحدث من الحالي، ومنشورة بصمته، والمستخدم ما طفّى التنزيل التلقائي */
export const autoDownloadTarget = (info: UpdateInfo | null | undefined): { version: string; sha256: string } | null =>
  info?.available && info.autoDownload && info.latest?.sha256 ? { version: info.latest.version, sha256: info.latest.sha256 } : null;

/** سبب فشل التحديث بكلام مفهوم */
export function updateErrorText(code: string | undefined): string {
  switch (code) {
    case "checksum":
      return tx("الملف اللي نزل ما يطابق الإصدار المنشور، فحذفناه.", "The downloaded file doesn’t match the release, so it was deleted.");
    case "signature":
      return tx("توقيع المثبّت غير صالح، فحذفناه وما شغّلناه.", "The installer’s signature isn’t valid, so it was deleted and not run.");
    case "publisher":
      return tx("المثبّت موقّع من جهة ثانية، فحذفناه وما شغّلناه.", "The installer is signed by a different publisher, so it was deleted and not run.");
    case "disk":
      return tx("تعذّر حفظ التحديث. تأكد من المساحة الفاضية.", "Couldn’t save the update. Check the free disk space.");
    case "size":
    case "unsupported":
      return tx("هذا التحديث ما ينثبّت من هنا. افتح صفحة الإصدار.", "This update can’t be installed from here. Open the release page.");
    default:
      return tx("انقطع التنزيل. تأكد من الشبكة وجرّب مرة ثانية.", "The download stopped. Check the connection and try again.");
  }
}

/**
 * «تنزيل»: يفتح صفحة الإصدار في المتصفح الخارجي. الرابط لازم يكون https على مستودع الإصدارات
 * (isAllowedReleaseUrl)، وإلا ما نفتح شي. في Electron عبر preload (العملية الرئيسية تتحقق مرة ثانية)،
 * وفي المتصفح أثناء التطوير window.open بنفس التحقق.
 */
export async function openReleasePage(url: string, win: Window & { seework?: SeeWorkBridge } = window): Promise<boolean> {
  if (!isAllowedReleaseUrl(url)) return false;
  const bridge = win.seework?.openReleasePage;
  if (bridge) return bridge(url).then((ok) => ok === true, () => false);
  win.open(url, "_blank", "noopener,noreferrer");
  return true;
}

/** «ذكّرني لاحقاً»: يخفي الإشعار لهذا الإصدار لين يُعاد تشغيل التطبيق (sessionStorage) */
const REMIND_KEY = "seework.update.remindLater";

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
