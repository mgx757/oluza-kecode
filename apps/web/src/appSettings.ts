import { useSyncExternalStore } from "react";
import { DEFAULT_ALERTS, type AlertSettings } from "./alerts";
import { DEFAULT_NOTIF_TYPES, NOTIF_GROUPS, type NotifTypes } from "./notificationsModel";
import { applyGlass, applyTheme, loadGlass } from "./theme";
import { NOTIFY_TYPE_KEYS, SETTING_BY_KEY, settingDefaults, type SettingValue } from "@seework/shared";

/**
 * تطبيق الإعدادات في الواجهة: المظهر (الوضع/النظام، الزجاج والضبابية، الكثافة، حجم الخط، الحركة) على جذر الصفحة،
 * والمحرر والطرفية والتنبيهات من مخزن صغير يشترك فيه من يحتاجه. القيم تنحفظ نسخة محلية عشان تنطبق قبل أول رسم.
 */

const CACHE = "seework.settings.cache";
type Values = Record<string, SettingValue>;

let values: Values = { ...settingDefaults(), ...readCache() };
const subs = new Set<() => void>();

function readCache(): Values {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE) ?? "{}") as Values;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export const getSetting = <T extends SettingValue>(key: string): T => (values[key] ?? SETTING_BY_KEY[key]?.default) as T;
export const allSettings = () => values;

function subscribe(fn: () => void) {
  subs.add(fn);
  return () => void subs.delete(fn);
}
/** قيمة إعداد تتحدّث مع الخادم */
export function useSetting<T extends SettingValue>(key: string): T {
  return useSyncExternalStore(subscribe, () => getSetting<T>(key));
}

const dark = () => globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;

function applyAppearance(v: Values) {
  const root = document.documentElement;
  const theme = String(v["appearance.theme"] ?? "dark");
  applyTheme(theme === "system" ? (dark() ? "dark" : "light") : theme === "light" ? "light" : "dark");
  applyGlass(v["appearance.glass"] !== false);
  root.setAttribute("data-blur", String(v["appearance.blur"] ?? "medium"));
  root.setAttribute("data-density", String(v["appearance.density"] ?? "comfortable"));
  root.setAttribute("data-motion", String(v["appearance.motion"] ?? "system"));
  // التوكنز بـ rem: خط أساسي 13 = 16px للجذر
  const fs = Number(v["appearance.fontSize"] ?? 13);
  root.style.fontSize = fs === 13 ? "" : `${(16 * fs) / 13}px`;
  // نص الرسائل داخل المحادثات (مستقل عن الخط الأساسي)
  root.style.setProperty("--chat-fs", `${Number(v["appearance.chatFontSize"] ?? 15)}px`);
}

/** من الخادم: نطبّق ونحفظ نسخة محلية */
export function setAllSettings(next: Values) {
  values = { ...settingDefaults(), ...next };
  try {
    localStorage.setItem(CACHE, JSON.stringify(values));
  } catch {
    /* المتصفح يمنع التخزين */
  }
  applyAppearance(values);
  for (const fn of subs) fn();
}

/** قبل أول رسم: النسخة المحلية (أو القيم القديمة لو أول مرة) */
export function initAppSettings() {
  if (!localStorage.getItem(CACHE)) values = { ...values, ...legacyValues() };
  applyAppearance(values);
  // «النظام»: يتبع تغيّر وضع النظام والتطبيق مفتوح
  globalThis.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
    if (values["appearance.theme"] === "system") applyAppearance(values);
  });
}

/** القيم المحفوظة محلياً من قبل الإعدادات الموحّدة (للهجرة للخادم أول مرة) */
export function legacyValues(): Values {
  const out: Values = {};
  try {
    const t = localStorage.getItem("seework.theme");
    if (t === "light" || t === "dark") out["appearance.theme"] = t;
    if (localStorage.getItem("seework.glass") !== null) out["appearance.glass"] = loadGlass();
    const a = JSON.parse(localStorage.getItem("seework.alerts") ?? "null") as Partial<AlertSettings> | null;
    if (a && typeof a === "object") {
      if (typeof a.sound === "boolean") out["notify.sound"] = a.sound;
      if (typeof a.volume === "number") out["notify.volume"] = Math.max(0, Math.min(100, Math.round((a.volume * 100) / 5) * 5));
      if (typeof a.notify === "boolean") out["notify.desktop"] = a.notify;
    }
    const types = JSON.parse(localStorage.getItem("seework.notif.types") ?? "null") as Partial<NotifTypes> | null;
    if (types && typeof types === "object") for (const g of NOTIF_GROUPS) if (types[g.id] === false) out[`notify.type.${g.id}`] = false;
  } catch {
    /* تالف = نتجاهله */
  }
  return out;
}

/** التنبيهات من الإعدادات (نفس شكل AlertSettings القديم + ساعات الهدوء) */
export function alertSettingsOf(v: Values): AlertSettings & { quiet: boolean; quietFrom: string; quietTo: string } {
  return {
    sound: v["notify.sound"] !== undefined ? v["notify.sound"] === true : DEFAULT_ALERTS.sound,
    volume: typeof v["notify.volume"] === "number" ? (v["notify.volume"] as number) / 100 : DEFAULT_ALERTS.volume,
    notify: v["notify.desktop"] === true,
    quiet: v["notify.quiet"] === true,
    quietFrom: String(v["notify.quietFrom"] ?? "22:00"),
    quietTo: String(v["notify.quietTo"] ?? "07:00"),
  };
}
export function notifTypesOf(v: Values): NotifTypes {
  const out = { ...DEFAULT_NOTIF_TYPES };
  for (const k of NOTIFY_TYPE_KEYS) if (v[`notify.type.${k}`] === false) out[k] = false;
  return out;
}
