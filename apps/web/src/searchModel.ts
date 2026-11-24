import type { SessionInfo } from "@seework/shared";
import { NAV, type Route } from "./nav";
import { groupProjects } from "./sidebarModel";

/** نتيجة بحث Ctrl+K: صفحة، أو مشروع، أو جلسة */
export type SearchItem =
  | { kind: "page"; key: string; label: string; hint?: string; route: Route }
  | { kind: "project"; key: string; label: string; hint: string; sessionId: string }
  | { kind: "session"; key: string; label: string; hint: string; sessionId: string };

/** يطبّع للمقارنة: حروف صغيرة، وبدون تشكيل ولا تطويل (حتى «المحادثات» تطابق «المحادثات» بأي كتابة) */
export const norm = (s: string) => s.toLowerCase().replace(/[ً-ٟـ]/g, "").trim();

/** كل ما يُبحث فيه: الأقسام، ثم المشاريع (بآخر جلسة لكل مشروع)، ثم الجلسات */
export function searchItems(sessions: SessionInfo[], titleOf: (s: SessionInfo) => string, chatsKey?: string | null): SearchItem[] {
  const items: SearchItem[] = [];
  for (const g of NAV) for (const i of g.items) items.push({ kind: "page", key: `page:${i.id}`, label: i.label, hint: g.group, route: { page: i.id, ...(i.id === "workspace" ? { tab: "sessions" as const } : {}) } });
  for (const p of groupProjects(sessions)) {
    if (p.key !== chatsKey) items.push({ kind: "project", key: `project:${p.key}`, label: p.name, hint: p.dir, sessionId: p.sessions[0].id });
  }
  for (const s of sessions) items.push({ kind: "session", key: `session:${s.id}`, label: titleOf(s), hint: s.workspace?.originalDir ?? s.cwd, sessionId: s.id });
  return items;
}

/** تصفية بالنص؛ فاضي = الأقسام فقط (الأقرب لمن يفتح البحث للتنقل). الترتيب: يبدأ بالنص قبل ما يحتويه */
export function filterSearch(items: SearchItem[], query: string, limit = 12): SearchItem[] {
  const q = norm(query);
  if (!q) return items.filter((i) => i.kind === "page").slice(0, limit);
  const scored = items
    .map((i) => {
      const l = norm(i.label);
      const h = norm(i.hint ?? "");
      return { i, s: l.startsWith(q) ? 0 : l.includes(q) ? 1 : h.includes(q) ? 2 : 3 };
    })
    .filter((x) => x.s < 3)
    .sort((a, b) => a.s - b.s);
  return scored.slice(0, limit).map((x) => x.i);
}
