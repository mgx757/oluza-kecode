import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { AUTO_COMPACT_RANGE, CONTEXT_LIMITS, DEFAULT_PREFERENCES, DELEGATION_TIMEOUT_RANGE, isKnownEngine, MAX_OUTPUT_STYLE_TEXT, OUTPUT_STYLES, PARALLEL_LIMITS, type Preferences } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

const log = scope("server");

export const preferencesFile = () => path.join(userDataDir(), "preferences.json");

/** قيمة صالحة للإعداد: المهلة عدد صحيح بالدقائق ضمن المدى، والحَكَم محرّك نعرفه أو فاضي، والباقي true/false */
function validValue<K extends keyof Preferences>(key: K, value: unknown): value is Preferences[K] {
  if (key === "delegationTimeoutMin") return typeof value === "number" && Number.isInteger(value) && value >= DELEGATION_TIMEOUT_RANGE.min && value <= DELEGATION_TIMEOUT_RANGE.max;
  if (key === "autoCompactAt") return typeof value === "number" && Number.isInteger(value) && value >= AUTO_COMPACT_RANGE.min && value <= AUTO_COMPACT_RANGE.max;
  if (key === "contextLimit") return (CONTEXT_LIMITS as readonly unknown[]).includes(value);
  if (key === "maxParallelTasks") return (PARALLEL_LIMITS as readonly unknown[]).includes(value);
  if (key === "outputStyle") return (OUTPUT_STYLES as readonly unknown[]).includes(value);
  if (key === "outputStyleText") return typeof value === "string" && value.length <= MAX_OUTPUT_STYLE_TEXT;
  if (key === "judgeEngine") return value === "" || isKnownEngine(value);
  return typeof value === "boolean";
}

/** إعدادات SeeWork العامة (preferences.json في مجلد البيانات). ملف تالف أو ناقص = الافتراضي */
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
    const k = key as keyof Preferences;
    if (!validValue(k, value)) throw new Error("قيمة الإعداد غير صالحة.");
    if (this.prefs[k] === value) return this.get();
    this.prefs = { ...this.prefs, [k]: value };
    log.info("تغيّر إعداد عام", { data: { key: k, value: typeof value === "string" && k === "outputStyleText" ? `${value.length} حرف` : value } });
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      atomicWriteFileSync(this.file, JSON.stringify({ v: 1, ...this.prefs }, null, 2));
    } catch (err) {
      log.warn("تعذّر حفظ الإعدادات العامة؛ يسري التغيير حتى يتوقف الخادم", { err });
    }
    const prefs = this.get();
    for (const fn of this.listeners) fn(prefs);
    return prefs;
  }

  private load(): Preferences {
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Preferences>;
      return {
        handoff: raw.handoff !== false,
        allowAgentDelegation: raw.allowAgentDelegation !== false,
        agentListsProjects: raw.agentListsProjects !== false,
        agentChats: raw.agentChats !== false,
        agentApp: raw.agentApp !== false,
        shareClaudeExtras: raw.shareClaudeExtras !== false,
        delegationTimeoutMin: validValue("delegationTimeoutMin", raw.delegationTimeoutMin) ? raw.delegationTimeoutMin : DEFAULT_PREFERENCES.delegationTimeoutMin,
        autoCompact: raw.autoCompact !== false,
        autoCompactAt: validValue("autoCompactAt", raw.autoCompactAt) ? raw.autoCompactAt : DEFAULT_PREFERENCES.autoCompactAt,
        contextLimit: validValue("contextLimit", raw.contextLimit) ? raw.contextLimit : DEFAULT_PREFERENCES.contextLimit,
        autoEngine: raw.autoEngine === true,
        maxParallelTasks: validValue("maxParallelTasks", raw.maxParallelTasks) ? raw.maxParallelTasks : DEFAULT_PREFERENCES.maxParallelTasks,
        judgeEngine: validValue("judgeEngine", raw.judgeEngine) ? raw.judgeEngine : "",
        warnLargeReads: raw.warnLargeReads !== false,
        outputStyle: validValue("outputStyle", raw.outputStyle) ? raw.outputStyle : "default",
        outputStyleText: validValue("outputStyleText", raw.outputStyleText) ? raw.outputStyleText : "",
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("تعذّرت قراءة الإعدادات العامة؛ يُستخدم الافتراضي", { err });
      return { ...DEFAULT_PREFERENCES };
    }
  }
}
