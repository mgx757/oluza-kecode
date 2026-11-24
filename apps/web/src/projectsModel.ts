import type { Engine, GithubRemoteRepo, ProjectEntry, SessionInfo } from "@seework/shared";
import type { FeedItem } from "./useServer";
import { projectDir, projectKey } from "./sidebarModel";

export type SourceFilter = "all" | "github" | "local";
export const SOURCE_FILTERS: { id: SourceFilter; label: string }[] = [
  { id: "all", label: "الكل" },
  { id: "github", label: "GitHub" },
  { id: "local", label: "محلي" },
];
export const SOURCE_LABEL = { github: "GitHub", git: "Git", local: "محلي" } as const;

const norm = (s: string) => s.trim().toLowerCase();

/** فلتر المصدر + بحث بالاسم */
export function filterEntries(entries: ProjectEntry[], source: SourceFilter, query: string): ProjectEntry[] {
  const q = norm(query);
  return entries.filter((p) => (source === "all" || p.source === source) && (!q || norm(p.name).includes(q)));
}

// ---------------------------------------------------------------- المحلي + GitHub عن بعد

export type WhereFilter = "all" | "local" | "remote";
export type VisibilityFilter = "all" | "private" | "public";
export const VISIBILITY_FILTERS: { id: VisibilityFilter; label: string }[] = [
  { id: "all", label: "خاص وعام" },
  { id: "private", label: "خاص" },
  { id: "public", label: "عام" },
];

export interface ProjectFilters {
  where: WhereFilter;
  visibility: VisibilityFilter;
  /** فاضي = كل الملّاك (اختيار متعدد) */
  owners: string[];
  query: string;
}
export const DEFAULT_FILTERS: ProjectFilters = { where: "all", visibility: "all", owners: [], query: "" };

export type ProjectItem = { kind: "local"; key: string; p: ProjectEntry; pushedAt: number } | { kind: "remote"; key: string; r: GithubRemoteRepo; pushedAt: number };

/** وقت الترتيب: آخر push على GitHub، وإلا آخر commit محلي، وإلا وقت الإضافة */
const localPushed = (p: ProjectEntry) => p.github?.pushedAt || p.git?.lastCommitAt || p.addedAt;

/** المحلي (ومعه بيانات GitHub لو انطابق) + البعيد اللي ما له نسخة، مصفّى ومرتّب بآخر push */
export function projectItems(locals: ProjectEntry[], remotes: GithubRemoteRepo[], f: ProjectFilters): ProjectItem[] {
  const q = norm(f.query);
  const owners = new Set(f.owners.map((o) => o.toLowerCase()));
  const items: ProjectItem[] = [];
  if (f.where !== "remote")
    for (const p of locals) {
      const g = p.github;
      if (owners.size && !owners.has(g?.owner.toLowerCase() ?? "")) continue;
      if (f.visibility !== "all" && (!g || g.isPrivate !== (f.visibility === "private"))) continue;
      const hay = [p.name, g?.description ?? "", g ? `${g.owner}/${p.name}` : ""].map(norm);
      if (q && !hay.some((h) => h.includes(q))) continue;
      items.push({ kind: "local", key: p.key, p, pushedAt: localPushed(p) });
    }
  if (f.where !== "local")
    for (const r of remotes) {
      if (owners.size && !owners.has(r.owner.toLowerCase())) continue;
      if (f.visibility !== "all" && r.isPrivate !== (f.visibility === "private")) continue;
      if (q && !norm(r.nameWithOwner).includes(q) && !norm(r.description ?? "").includes(q)) continue;
      items.push({ kind: "remote", key: `gh:${r.id}`, r, pushedAt: r.pushedAt });
    }
  return items.sort((a, b) => b.pushedAt - a.pushedAt);
}

/** طلبات الموافقة/الصلاحيات/الأسئلة المعلّقة في جلسة: من سجلها، وإلا 1 لو حالتها تنتظر (السجل ما وصل بعد) */
export function pendingOf(session: SessionInfo, feed: FeedItem[] | undefined): number {
  const n = (feed ?? []).filter((f) => (f.kind === "edit" || f.kind === "request" || f.kind === "question") && f.state === "pending").length;
  if (n > 0) return n;
  return session.status === "awaiting-approval" || session.status === "awaiting-answer" ? 1 : 0;
}

export interface LiveCounts {
  pending: number;
  /** جلسات شغّالة (تعمل أو تنتظرك) لكل محرّك */
  agents: Partial<Record<Engine, number>>;
  sessionCount: number;
}

/** الأعداد الحيّة لمشروع من الجلسات وسجلاتها (تتحدّث مع كل حدث من الخادم) */
export function liveCounts(entry: Pick<ProjectEntry, "dir">, sessions: SessionInfo[], feeds: Record<string, FeedItem[]>, lost: Record<string, true> = {}): LiveCounts {
  const key = projectKey(entry.dir);
  const out: LiveCounts = { pending: 0, agents: {}, sessionCount: 0 };
  for (const s of sessions) {
    if (projectKey(projectDir(s)) !== key) continue;
    out.sessionCount++;
    if (lost[s.id]) continue;
    out.pending += pendingOf(s, feeds[s.id]);
    if (s.status === "running" || s.status === "awaiting-approval" || s.status === "awaiting-answer") out.agents[s.engine] = (out.agents[s.engine] ?? 0) + 1;
  }
  return out;
}

/** نص «قبل كذا» مختصر بالعربية */
export function agoLabel(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "قبل لحظات";
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? "قبل دقيقة" : m === 2 ? "قبل دقيقتين" : `قبل ${m} دقيقة`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? "قبل ساعة" : h === 2 ? "قبل ساعتين" : `قبل ${h} ساعة`;
  const d = Math.round(h / 24);
  if (d < 30) return d === 1 ? "قبل يوم" : d === 2 ? "قبل يومين" : `قبل ${d} يوم`;
  const mo = Math.round(d / 30);
  if (mo < 12) return mo === 1 ? "قبل شهر" : mo === 2 ? "قبل شهرين" : `قبل ${mo} أشهر`;
  const y = Math.round(mo / 12);
  return y === 1 ? "قبل سنة" : y === 2 ? "قبل سنتين" : `قبل ${y} سنوات`;
}

/** ملخص حالة git للبطاقة */
export function gitSummary(p: ProjectEntry): { state: "unknown" | "notRepo" | "error" | "ok"; clean?: boolean; changed?: number; sync?: string } {
  const g = p.git;
  if (!g) return { state: "unknown" };
  if (!g.isRepo) return { state: "notRepo" };
  if (g.error) return { state: "error" };
  const parts: string[] = [];
  if (g.hasUpstream && g.ahead !== undefined) {
    if (g.ahead) parts.push(`↑${g.ahead}`);
    if (g.behind) parts.push(`↓${g.behind}`);
    if (!g.ahead && !g.behind) parts.push("متزامن");
  }
  return { state: "ok", clean: !g.changed, changed: g.changed ?? 0, sync: parts.join(" ") };
}

/** فيه تصفية فعّالة في نافذة «تخصيص»؟ (للنقطة على الأيقونة) */
export const filtersActive = (f: ProjectFilters) => f.owners.length > 0 || f.visibility !== "all";
