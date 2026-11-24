import { ENGINES, type FsRoot, type ProjectEntry, type SessionInfo } from "@seework/shared";
import { activeWorktree, unusableReason } from "./sessionUi";
import { projectDir, projectKey } from "./sidebarModel";

/**
 * مساحة العمل المختارة في «المحرر» (بدون React، تُختبر لوحدها).
 * الرابط: #/workspace/<project>/<local|sessionId> — project = مفتاح المشروع، وlocal = المجلد المحلي.
 */

export const LOCAL = "local";
export const LOCAL_LABEL = "المجلد المحلي";
/** مساحة الدمج المعلّق لجلسة: merge:<sessionId> (مجلد المشروع أو النسخة المؤقتة للفرع الهدف) */
export const MERGE_PREFIX = "merge:";
export const mergeWs = (sessionId: string) => `${MERGE_PREFIX}${sessionId}`;

/** جلسات المشروع (نفس المجلد الأصلي) */
export const projectSessions = (project: ProjectEntry, sessions: SessionInfo[]) => sessions.filter((s) => projectKey(projectDir(s)) === projectKey(project.dir));

export type EmptyReason = "no-selection" | "no-worktree" | "no-session";

export type Resolved =
  | { kind: "local"; ws: typeof LOCAL; root: FsRoot; label: string; branch?: string }
  | { kind: "session"; ws: string; root: FsRoot; session: SessionInfo; label: string; branch?: string }
  | { kind: "merge"; ws: string; root: FsRoot; session: SessionInfo; label: string; branch?: string }
  | { kind: "empty"; reason: EmptyReason };

/** المساحة من الرابط: local، أو جلسة لها نسخة (worktree) نشطة؛ غيرها حالة فارغة */
export function resolveWorkspace(project: ProjectEntry | undefined, ws: string | undefined, sessions: SessionInfo[], titleOf: (s: SessionInfo) => string): Resolved {
  if (!project || !ws) return { kind: "empty", reason: "no-selection" };
  if (ws === LOCAL) return { kind: "local", ws: LOCAL, root: { kind: "project", path: project.dir }, label: LOCAL_LABEL, branch: project.git?.branch };
  if (ws.startsWith(MERGE_PREFIX)) {
    const m = projectSessions(project, sessions).find((x) => x.id === ws.slice(MERGE_PREFIX.length));
    if (!m) return { kind: "empty", reason: "no-session" };
    return { kind: "merge", ws, root: { kind: "merge", sessionId: m.id }, session: m, label: `دمج معلّق · ${titleOf(m)}` };
  }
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

// ---------------------------------------------------------------- تبويبات المحرر (مربوطة بمساحتها)

/** مساحة العمل كما تُحفظ في التبويب: الحفظ يروح لجذرها هي دائماً، حتى لو تغيّرت المساحة المختارة بعدها */
export interface WsRef {
  ws: string;
  root: FsRoot;
  label: string;
  branch?: string;
}

export const wsRefOf = (r: Resolved): WsRef | null => (r.kind === "empty" ? null : { ws: r.ws, root: r.root, label: r.label, branch: r.branch });

/** نفس الملف في مساحتين = تبويبان */
export const tabId = (ws: string, path: string) => `${ws}|${path}`;

/** «المساحة · الفرع» (تُعرض LTR) */
export const wsChip = (w: { label: string; branch?: string }) => (w.branch ? `${w.label} · ${w.branch}` : w.label);

/** أمر الحفظ: دائماً لجذر التبويب نفسه */
export function writeRequest(tab: { root: FsRoot; path: string; hash: string | null }, content: string, force = false) {
  return { type: "fs-write" as const, root: tab.root, file: tab.path, content, baseHash: tab.hash, ...(force ? { force: true as const } : {}) };
}

// ---------------------------------------------------------------- «عدّل بالوكيل»

export interface LineRange {
  from: number;
  to: number;
}

/** نص الطلب للوكيل: مسار الملف (نسبي لمساحته) + نطاق الأسطر المحددة لو فيه + طلب المستخدم */
export function buildAgentPrompt(path: string, selection: LineRange | null, userPrompt: string, lead = "عدّل الملف"): string {
  const lines = selection ? (selection.from === selection.to ? `السطر: ${selection.from}` : `الأسطر: ${selection.from}-${selection.to}`) : null;
  return [`${lead}: ${path}`, ...(lines ? [lines] : []), "", userPrompt.trim()].join("\n");
}

/** جلسات المشروع اللي تقبل طلباً (المجلد المحلي: نسأل المستخدم أي واحدة، أو يبدأ جلسة جديدة) */
export const agentCandidates = (project: ProjectEntry | undefined, sessions: SessionInfo[]) => (project ? projectSessions(project, sessions).filter((s) => !unusableReason(s) && !s.workspaceOp) : []);
