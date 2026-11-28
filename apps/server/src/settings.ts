import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ALL_SETTINGS, SETTING_BY_KEY, checkSetting, settingDefaults, type SettingValue } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { logsDir, userDataDir } from "./datadir.js";
import { resolveCommand } from "./engines/check.js";

/**
 * إعدادات SeeWork (المخطط في shared/settings.ts) في <مجلد البيانات>/settings.json.
 * الإعدادات «bridge» قيمتها في مكانها الأصلي (مثل مدة الاحتفاظ وسقف التزامن): نقرأها ونكتبها عبر جسور يمرّرها الخادم،
 * عشان يبقى مصدر واحد للحقيقة والسلوك القديم يشتغل كما هو.
 */

export class SettingsError extends Error {}

export interface SettingBridge {
  get: () => SettingValue;
  set: (v: SettingValue) => void;
}

export const settingsFile = () => path.join(userDataDir(), "settings.json");

let cache: Record<string, SettingValue> | null = null;
let existed = false;

function readStored(): Record<string, SettingValue> {
  if (cache) return cache;
  const out: Record<string, SettingValue> = {};
  existed = existsSync(settingsFile());
  try {
    const raw = JSON.parse(readFileSync(settingsFile(), "utf8")) as { values?: Record<string, unknown> };
    for (const [k, v] of Object.entries(raw.values ?? {})) {
      const d = SETTING_BY_KEY[k];
      if (!d || d.bridge) continue;
      const c = checkSetting(k, v, k === "terminal.shell" ? availableShells() : undefined);
      if (c.ok) out[k] = c.value;
    }
  } catch {
    // بدون ملف أو تالف = الافتراضي
  }
  cache = out;
  return out;
}

function writeStored(values: Record<string, SettingValue>) {
  atomicWriteFileSync(settingsFile(), JSON.stringify({ v: 1, values }, null, 2));
  cache = values;
  existed = true;
}

/** قيمة إعداد مخزّن هنا (مو bridge)، أو الافتراضي — للاستخدام داخل الخادم (سقف الحقن، PR مسودة، الصدفة) */
export function setting<T extends SettingValue>(key: string): T {
  const v = readStored()[key];
  return (v ?? SETTING_BY_KEY[key]?.default) as T;
}

let shellsCache: string[] | null = null;
/** الصدفات المتوفرة على الجهاز للطرفية (أسماء تنفيذية) */
export function availableShells(platform: NodeJS.Platform = process.platform): string[] {
  // نخزّن النتيجة: البحث في PATH كل مرة مكلف
  if (shellsCache) return shellsCache;
  const always = platform === "win32" ? ["powershell", "cmd"] : [];
  const maybe = platform === "win32" ? ["pwsh", "bash"] : ["bash", "zsh", "fish", "sh"];
  shellsCache = [...maybe.filter((n) => !!resolveCommand(n, platform)), ...always];
  return shellsCache;
}

/** الصدفة المختارة للطرفيات الجديدة (null = التلقائي) */
export function chosenShell(platform: NodeJS.Platform = process.platform): { file: string; args: string[] } | null {
  const s = setting<string>("terminal.shell");
  if (!s || s === "auto" || !availableShells(platform).includes(s)) return null;
  if (platform === "win32") {
    if (s === "cmd") return { file: "cmd.exe", args: [] };
    if (s === "powershell") return { file: "powershell.exe", args: ["-NoLogo"] };
    const file = resolveCommand(s, platform);
    return file ? { file, args: s === "pwsh" ? ["-NoLogo"] : [] } : null;
  }
  const file = resolveCommand(s, platform);
  return file ? { file, args: [] } : null;
}

export class SettingsStore {
  constructor(private readonly bridges: Record<string, SettingBridge>) {}

  /** كل القيم (المخزّن + الجسور + الافتراضي) */
  values(): Record<string, SettingValue> {
    const stored = readStored();
    const out = settingDefaults();
    for (const d of ALL_SETTINGS) {
      if (d.bridge) {
        const b = this.bridges[d.key];
        if (b) {
          try {
            out[d.key] = b.get();
          } catch {
            // الجسر ما قدر يقرأ: الافتراضي
          }
        }
      } else if (stored[d.key] !== undefined) out[d.key] = stored[d.key]!;
    }
    return out;
  }

  /** ما انحفظ ملف إعدادات قبل (الواجهة تهاجر قيمها المحلية القديمة) */
  get fresh(): boolean {
    readStored();
    return !existed;
  }

  private check(key: string, value: unknown): SettingValue {
    const c = checkSetting(key, value, key === "terminal.shell" ? availableShells() : undefined);
    if (!c.ok) throw new SettingsError(c.error);
    return c.value;
  }

  set(key: string, value: unknown) {
    this.apply({ [key]: value });
  }

  reset(key: string) {
    const d = SETTING_BY_KEY[key];
    if (!d) throw new SettingsError(`إعداد غير معروف: ${key}`);
    this.apply({ [key]: d.default });
  }

  /** يتحقق من الكل أولاً، ثم يطبّق (المخزّن مرة وحدة، والجسور كل واحد بدالته) */
  apply(values: Record<string, unknown>) {
    const clean: [string, SettingValue][] = [];
    for (const [k, v] of Object.entries(values)) clean.push([k, this.check(k, v)]);
    const stored = { ...readStored() };
    let dirty = false;
    for (const [k, v] of clean) {
      const d = SETTING_BY_KEY[k]!;
      if (d.bridge) {
        const b = this.bridges[k];
        if (!b) throw new SettingsError(`«${d.label}» ما يتغيّر من هنا.`);
        b.set(v);
      } else {
        if (v === d.default) delete stored[k];
        else stored[k] = v;
        dirty = true;
      }
    }
    if (dirty || !existed) writeStored(stored);
  }
}

// ---------------------------------------------------------------- حزمة التشخيص

const SECRET = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(xox[abpr]-[A-Za-z0-9-]{10,})\b/g,
  /\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})\b/g,
  /([?&](?:token|key|secret|password|access_token)=)[^&\s"']+/gi,
  /((?:token|apikey|api_key|secret|password|authorization)["']?\s*[:=]\s*["']?)[^"'\s,}]{6,}/gi,
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** يحجب المفاتيح والتوكنز والبريد من نص */
export function redact(text: string): string {
  let out = text;
  for (const re of SECRET) out = out.replace(re, (m, p1?: string) => (p1 && /[:=]$/.test(p1) ? `${p1}[محجوب]` : "[محجوب]"));
  return out.replace(EMAIL, "[بريد محجوب]");
}

/** آخر سطور من أحدث ملفات السجل */
function recentLogs(maxBytes = 200 * 1024): { file: string; tail: string }[] {
  try {
    const files = readdirSync(logsDir())
      .map((f) => ({ f, t: statSync(path.join(logsDir(), f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(0, 3);
    return files.map(({ f }) => {
      const text = readFileSync(path.join(logsDir(), f), "utf8");
      return { file: f, tail: redact(text.slice(-Math.floor(maxBytes / files.length))) };
    });
  } catch {
    return [];
  }
}

export function diagnostics(input: { version: string; values: Record<string, SettingValue>; engines?: unknown }): string {
  const values = { ...input.values };
  // البريد والاسم من الملف الشخصي ما يدخلون الحزمة
  delete values["profile.email"];
  delete values["profile.name"];
  const bundle = {
    generatedAt: new Date().toISOString(),
    seework: input.version,
    node: process.version,
    platform: `${process.platform} ${os.release()} ${process.arch}`,
    engines: input.engines ?? null,
    settings: values,
    logs: recentLogs(),
  };
  return redact(JSON.stringify(bundle, null, 2));
}
