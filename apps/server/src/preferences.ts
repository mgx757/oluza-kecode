import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_PREFERENCES, type Preferences } from "@kecode/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

const log = scope("server");

export const preferencesFile = () => path.join(userDataDir(), "preferences.json");

/** إعدادات Kecode العامة (preferences.json في مجلد البيانات). ملف تالف أو ناقص = الافتراضي */
export class PreferencesStore {
  private prefs: Preferences;
  private listeners = new Set<(prefs: Preferences) => void>();

  constructor(private readonly file = preferencesFile()) {
    this.prefs = this.load();
  }

  get(): Preferences {
    return { ...this.prefs };
  }

  onChange(fn: (prefs: Preferences) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  set(key: unknown, value: unknown): Preferences {
    if (!(typeof key === "string" && key in DEFAULT_PREFERENCES)) throw new Error("إعداد غير معروف.");
    if (typeof value !== "boolean") throw new Error("قيمة الإعداد غير صالحة.");
    const k = key as keyof Preferences;
    if (this.prefs[k] === value) return this.get();
    this.prefs = { ...this.prefs, [k]: value };
    log.info("تغيّر إعداد عام", { data: { key: k, value } });
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      atomicWriteFileSync(this.file, JSON.stringify({ v: 1, ...this.prefs }, null, 2));
    } catch (err) {
      log.warn("تعذّر حفظ الإعدادات العامة؛ التغيير ينطبق لين يتوقف الخادم", { err });
    }
    const prefs = this.get();
    for (const fn of this.listeners) fn(prefs);
    return prefs;
  }

  private load(): Preferences {
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Preferences>;
      return { handoff: raw.handoff !== false };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("تعذّر قراءة الإعدادات العامة؛ نستخدم الافتراضي", { err });
      return { ...DEFAULT_PREFERENCES };
    }
  }
}
