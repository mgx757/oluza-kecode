import { createRateLimiter } from "@seework/shared";
import { lsGet, lsSet } from "./sessionUi";

export interface AlertSettings {
  sound: boolean;
  /** من 0 إلى 1 */
  volume: number;
  /** إشعار المتصفح لما النافذة مو ظاهرة (الإذن يُطلب أول ما يتفعّل) */
  notify: boolean;
}

export const DEFAULT_ALERTS: AlertSettings = { sound: true, volume: 0.5, notify: false };
const KEY = "seework.alerts";

export function loadAlertSettings(): AlertSettings {
  try {
    const raw = JSON.parse(lsGet(KEY) ?? "null") as Partial<AlertSettings> | null;
    if (!raw || typeof raw !== "object") return { ...DEFAULT_ALERTS };
    return {
      sound: typeof raw.sound === "boolean" ? raw.sound : DEFAULT_ALERTS.sound,
      volume: typeof raw.volume === "number" && Number.isFinite(raw.volume) ? Math.min(1, Math.max(0, raw.volume)) : DEFAULT_ALERTS.volume,
      notify: raw.notify === true,
    };
  } catch {
    return { ...DEFAULT_ALERTS };
  }
}

export const saveAlertSettings = (s: AlertSettings) => lsSet(KEY, JSON.stringify(s));

/** أقل فرق بين صوتين: لو وصلت كذا بطاقة ورا بعض يرن مرة وحدة بس */
export const SOUND_GAP_MS = 2000;

/** بوابة الصوت: صوت واحد كحد أقصى كل ثانيتين، مهما كان نوعه */
export function createSoundGate(now: () => number = Date.now) {
  const limiter = createRateLimiter(1, SOUND_GAP_MS, now);
  return { allow: () => limiter.allow() };
}

export interface ToneNote {
  freq: number;
  /** بداية النغمة بالثواني من الآن */
  at: number;
  dur: number;
  gain: number;
}

/** نغمة رد الوكيل: نغمتين صاعدتين هادئتين. الموافقات والأسئلة والأوامر بدون صوت */
export function tonePlan(volume: number): ToneNote[] {
  const v = Math.min(1, Math.max(0, volume)) * 0.2;
  return [
    { freq: 523.25, at: 0, dur: 0.12, gain: v * 0.8 },
    { freq: 659.25, at: 0.12, dur: 0.16, gain: v },
  ];
}

let ctx: AudioContext | null = null;

/** يولّد النغمة بـ Web Audio (بدون ملفات صوت). المتصفح ممكن يمنع الصوت قبل أول تفاعل مع الصفحة: نتجاهل بهدوء */
export function playTone(volume: number) {
  try {
    const AC = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC || volume <= 0) return;
    ctx ??= new AC();
    void ctx.resume().catch(() => {});
    const t0 = ctx.currentTime + 0.01;
    for (const n of tonePlan(volume)) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = n.freq;
      // صعود ونزول ناعم بدل طقة
      g.gain.setValueAtTime(0, t0 + n.at);
      g.gain.linearRampToValueAtTime(n.gain, t0 + n.at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.dur);
      osc.connect(g).connect(ctx.destination);
      osc.start(t0 + n.at);
      osc.stop(t0 + n.at + n.dur + 0.02);
    }
  } catch {
    /* الصوت غير متوفر */
  }
}

export const notificationsSupported = () => typeof window !== "undefined" && "Notification" in window;

/** إشعار المتصفح؛ الضغط عليه يرجّع النافذة ويفتح الجلسة. silent: بدون صوت إشعارات النظام */
export function showNotification(title: string, body: string, tag: string, onClick: () => void, silent = true) {
  if (!notificationsSupported() || Notification.permission !== "granted") return;
  try {
    const n = new Notification(title, { body, tag, silent });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } catch {
    /* بعض المتصفحات تمنع new Notification خارج Service Worker */
  }
}
