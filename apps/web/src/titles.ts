import { useEffect, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import { lsGet, lsSet } from "./sessionUi";
import type { FeedItem } from "./useServer";

const KEY = "seework.titles";
const MAX_TITLES = 500;
const MAX_LEN = 48;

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
  const when = new Date(s.createdAt).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  // عزل اتجاه التاريخ (LTR) حتى ما تنقلب أجزاؤه وسط الجملة العربية
  return `جلسة ⁦${when}⁩`;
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
      const first = feeds[id]?.find((f) => f.kind === "user");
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

  // العنوان المحفوظ في الخادم (إعادة التسمية) يتقدّم على المشتق من أول رسالة
  return (s: SessionInfo) => s.title ?? cache[s.id] ?? fallbackTitle(s);
}
