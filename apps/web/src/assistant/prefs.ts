import { useSyncExternalStore } from "react";
import { lsGet, lsSet } from "../sessionUi";

/** ظهور المساعد ومزاحه: اختيار هذا الجهاز، يتغيّر من نافذته ومن الإعدادات، والاثنين يبقون متفقين */
export interface BotPrefs { visible: boolean; jokes: boolean }

const KEYS: Record<keyof BotPrefs, string> = { visible: "seework.assistant.visible", jokes: "seework.assistant.jokes" };
const read = (): BotPrefs => ({ visible: lsGet(KEYS.visible) !== "0", jokes: lsGet(KEYS.jokes) !== "0" });

let prefs: BotPrefs | null = null;
const listeners = new Set<() => void>();

export const botPrefs = (): BotPrefs => (prefs ??= read());
export function setBotPref(key: keyof BotPrefs, on: boolean): void {
  lsSet(KEYS[key], on ? "1" : "0");
  prefs = { ...botPrefs(), [key]: on };
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const useBotPrefs = (): BotPrefs => useSyncExternalStore(subscribe, botPrefs, botPrefs);
