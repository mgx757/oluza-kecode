import { useEffect, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import { lsGet, lsSet } from "./sessionUi";
import type { FeedItem } from "./useServer";
import { composerText as tx } from "./composerLocale";

const KEY = "seework.titles";
const MAX_TITLES = 500;
const MAX_LEN = 48;

export type ListEntryPreference = { name?: string; pinned?: boolean };
export type ListPreferences = Record<string, ListEntryPreference>;

export function useListPreferences(key: string) {
  const [entries, setEntries] = useState<ListPreferences>(() => {
    try {
      const value: unknown = JSON.parse(lsGet(key) ?? "{}");
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return Object.fromEntries(Object.entries(value).flatMap(([id, entry]) => {
          if (!entry || typeof entry !== "object") return [];
          return [[id, { ...(typeof entry.name === "string" && entry.name.trim() ? { name: entry.name } : {}), ...(entry.pinned === true ? { pinned: true } : {}) }]];
        }));
      }
    } catch { /* An unreadable preference can be recreated. */ }
    return {};
  });
  useEffect(() => lsSet(key, JSON.stringify(entries)), [key, entries]);
  const update = (id: string, change: Partial<ListEntryPreference>) => {
    setEntries((current) => ({ ...current, [id]: { ...current[id], ...change } }));
  };
  return [entries, update] as const;
}

/** المحادثات المجدولة اللي ثبّتها المستخدم أو سمّاها هنا والخادم ما يدري عنها: لازم نبلّغه قبل ما ينظّف القديم */
export function unkeptScheduled(sessions: SessionInfo[], prefs: ListPreferences): string[] {
  return sessions.filter((s) => s.schedule && !s.schedule.kept && (prefs[s.id]?.pinned || prefs[s.id]?.name)).map((s) => s.id);
}

/** عنوان الجلسة من أول رسالة للمستخدم: أول سطر، مقصوص */
export function deriveTitle(text: string): string {
  const line = text.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (!line) return "";
  return line.length > MAX_LEN ? `${line.slice(0, MAX_LEN - 1)}…` : line;
}

function load(): Record<string, string> {
  try {
    const v = JSON.parse(lsGet(KEY) ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** بديل لما ما نعرف أول رسالة (الجلسة ما انفتحت بعد، أو ما كتب شي): تاريخ بدايتها */
export function fallbackTitle(s: SessionInfo): string {
  const at = new Date(s.createdAt);
  const day = at.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit" });
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  // كل جزء معزول (LTR) لحاله وبينهم «·»: ما تنقلب أرقامه وسط الجملة العربية، ولو انقص العنوان في تبويب ضيق
  // ينقص من الوقت (آخر الجملة) ويبقى اليوم كامل، بدل ما يطيّر أول التاريخ ويطلع «…12, 11:00»
  return tx(`جلسة ⁦${day}⁩ · ⁦${time}⁩`, `Session ${at.toLocaleString("en-US", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}`);
}

/**
 * الخادم ما يعطي الجلسة عنواناً، فنشتقه من أول رسالة ونحفظه محلياً
 * (سجل الجلسة ما يتحمّل إلا لما تنفتح، فبدون الحفظ ترجع القائمة بلا عناوين بعد إعادة التحميل)
 */
export function useSessionTitles(sessions: Record<string, SessionInfo>, feeds: Record<string, FeedItem[]>) {
  const [cache, setCache] = useState<Record<string, string>>(load);

  useEffect(() => {
    let next: Record<string, string> | null = null;
    for (const id of Object.keys(sessions)) {
      const first = feeds[id]?.find((f) => f.kind === "user" && !f.from);
      if (first?.kind !== "user") continue;
      const t = deriveTitle(first.text);
      if (t && cache[id] !== t) (next ??= { ...cache })[id] = t;
    }
    if (!next) return;
    const keys = Object.keys(next);
    if (keys.length > MAX_TITLES) for (const k of keys.slice(0, keys.length - MAX_TITLES)) delete next[k];
    lsSet(KEY, JSON.stringify(next));
    setCache(next);
  }, [sessions, feeds, cache]);

  return (s: SessionInfo) => sessionTitle(s, cache[s.id], feeds[s.id]);
}

/** عنوان محادثة سريعة ما فيها رسائل بعد */
export const NEW_CHAT_TITLE = "محادثة جديدة";

/**
 * عنوان الجلسة: المحفوظ من أول رسالة، وإلا أول رسالة في المحادثة المحمّلة.
 * محادثة سريعة بلا رسائل («محادثة جديدة») لين أول رسالة؛ غير كذا تاريخ البداية.
 * بلا محادثة محمّلة نعرف إنها فاضية من الاستخدام: ولا توكن = ما انرسل شي.
 */
export function sessionTitle(s: SessionInfo, cached: string | undefined, feed: FeedItem[] | undefined): string {
  if (cached) return cached;
  const first = feed?.find((f) => f.kind === "user" && !f.from);
  const derived = first?.kind === "user" ? deriveTitle(first.text) : "";
  if (derived) return derived;
  if (s.workspace.scratch) {
    const u = s.usage;
    const empty = feed ? !first : u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens === 0;
    if (empty) return tx(NEW_CHAT_TITLE, "New chat");
  }
  return fallbackTitle(s);
}
