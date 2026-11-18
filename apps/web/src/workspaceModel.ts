import { ENGINES, type FsRoot, type ProjectEntry, type SessionInfo } from "@kecode/shared";
import { activeWorktree } from "./sessionUi";
import { projectDir, projectKey } from "./sidebarModel";

/**
 * مساحة العمل المختارة في «المحرر» (بدون React، تُختبر لوحدها).
 * الرابط: #/workspace/<project>/<local|sessionId> — project = مفتاح المشروع، وlocal = المجلد المحلي.
 */

export const LOCAL = "local";
export const LOCAL_LABEL = "المجلد المحلي";

/** جلسات المشروع (نفس المجلد الأصلي) */
export const projectSessions = (project: ProjectEntry, sessions: SessionInfo[]) => sessions.filter((s) => projectKey(projectDir(s)) === projectKey(project.dir));

export type EmptyReason = "no-selection" | "no-worktree" | "no-session";

export type Resolved =
  | { kind: "local"; ws: typeof LOCAL; root: FsRoot; label: string; branch?: string }
  | { kind: "session"; ws: string; root: FsRoot; session: SessionInfo; label: string; branch?: string }
  | { kind: "empty"; reason: EmptyReason };

/** المساحة من الرابط: local، أو جلسة لها نسخة (worktree) نشطة؛ غيرها حالة فارغة */
export function resolveWorkspace(project: ProjectEntry | undefined, ws: string | undefined, sessions: SessionInfo[], titleOf: (s: SessionInfo) => string): Resolved {
  if (!project || !ws) return { kind: "empty", reason: "no-selection" };
  if (ws === LOCAL) return { kind: "local", ws: LOCAL, root: { kind: "project", path: project.dir }, label: LOCAL_LABEL, branch: project.git?.branch };
  const s = projectSessions(project, sessions).find((x) => x.id === ws);
  if (!s) return { kind: "empty", reason: "no-session" };
  if (!activeWorktree(s)) return { kind: "empty", reason: "no-worktree" };
  return { kind: "session", ws: s.id, root: { kind: "session", sessionId: s.id }, session: s, label: titleOf(s), branch: s.workspace.branch };
}

export interface WsOptionGroup {
  engine: string;
  label: string;
  items: { value: string; label: string; branch?: string; title: string }[];
}

/** خيارات القائمة: المجلد المحلي + كل جلسة للمشروع لها نسخة نشطة، مجمّعة بالمحرّك (Claude / Codex) */
export function workspaceOptions(project: ProjectEntry | undefined, sessions: SessionInfo[], titleOf: (s: SessionInfo) => string): WsOptionGroup[] {
  if (!project) return [];
  const withTree = projectSessions(project, sessions).filter(activeWorktree);
  const groups: WsOptionGroup[] = [];
  for (const e of ENGINES) {
    const items = withTree
      .filter((s) => s.engine === e.id)
      .sort((a, b) => b.lastActivity - a.lastActivity)
      .map((s) => ({ value: s.id, title: titleOf(s), branch: s.workspace.branch, label: `${titleOf(s)} · ${s.workspace.branch ?? ""}`.replace(/ · $/, "") }));
    if (items.length) groups.push({ engine: e.id, label: e.label, items });
  }
  return groups;
}

/** المشروع من الرابط (مفتاحه)، وإلا مشروع الجلسة المفتوحة، وإلا أول مشروع */
export function pickProject(projects: ProjectEntry[], urlKey: string | undefined, activeSession: SessionInfo | undefined): ProjectEntry | undefined {
  const byKey = (k: string) => projects.find((p) => projectKey(p.dir) === projectKey(k));
  if (urlKey) {
    const p = byKey(urlKey);
    if (p) return p;
  }
  return (activeSession && byKey(projectDir(activeSession))) || projects[0];
}
