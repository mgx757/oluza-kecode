/**
 * تبويبات المحادثات في ARTK2 (Artk2Shell.tsx): أي محادثة تنفتح يصير لها تبويب، والترتيب ثابت (ما يتغيّر مع النشاط)،
 * والإقفال يشيل التبويب بس، والمحادثة نفسها باقية. تنحفظ في المتصفح.
 */
import type { SessionInfo } from "@seework/shared";
import { lsGet, lsSet } from "../sessionUi";

export const TABS_KEY = "artk2.tabs";
/** بعيد عمداً: التبويبات تضيق ثم تتمرر، والحد بس عشان ما تتراكم بلا نهاية */
export const MAX_TABS = 200;
/** أول مرة: المثبّتة، وبعدها الأحدث نشاطاً لين هالعدد */
const FIRST_TABS = 4;

/** المحفوظ، أو null لو ما انحفظ شي أو كان خربان */
export function readTabs(): string[] | null {
  try {
    const v: unknown = JSON.parse(lsGet(TABS_KEY) ?? "null");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, MAX_TABS) : null;
  } catch {
    return null;
  }
}
export const saveTabs = (tabs: string[]) => lsSet(TABS_KEY, JSON.stringify(tabs));

export function firstTabs(sessions: SessionInfo[], pinned: (id: string) => boolean): string[] {
  const recent = [...sessions].sort((a, b) => b.lastActivity - a.lastActivity);
  const pins = recent.filter((s) => pinned(s.id)).slice(0, MAX_TABS);
  return [...pins, ...recent.filter((s) => !pinned(s.id)).slice(0, Math.max(0, FIRST_TABS - pins.length))].map((s) => s.id);
}

/** قبل ما ينحفظ شي: الأولى ومعها المفتوحة */
export function startTabs(sessions: SessionInfo[], pinned: (id: string) => boolean, activeId?: string | null): string[] {
  const first = firstTabs(sessions, pinned);
  return activeId ? openTab(first, activeId, pinned) : first;
}

/** فتح محادثة: تبويبها موجود يبقى مكانه؛ غير كذا ينضاف آخر شي، ولو زادوا عن الحد ينشال تبويب محادثة انحذفت (exists)، وإلا أقدم واحد غير مثبّت */
export function openTab(tabs: string[], id: string, pinned: (id: string) => boolean, exists: (id: string) => boolean = () => true): string[] {
  if (tabs.includes(id)) return tabs;
  const next = [...tabs, id];
  while (next.length > MAX_TABS) {
    const gone = next.findIndex((t) => t !== id && !exists(t));
    const i = gone >= 0 ? gone : next.findIndex((t) => t !== id && !pinned(t));
    next.splice(Math.max(0, i), 1);
  }
  return next;
}

/** إقفال تبويب: neighbor = التبويب اللي ينفتح بدله لو كان هو المفتوح (اللي بعده، وإلا اللي قبله) */
export function closeTab(tabs: string[], id: string): { tabs: string[]; neighbor: string | null } {
  const i = tabs.indexOf(id);
  if (i < 0) return { tabs, neighbor: null };
  const next = tabs.filter((t) => t !== id);
  return { tabs: next, neighbor: next[i] ?? next[i - 1] ?? null };
}
