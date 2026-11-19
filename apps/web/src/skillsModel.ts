import { SKILL_SOURCE_LABEL, type SessionInfo, type SkillEngine, type SkillEntry, type SkillSource } from "@kecode/shared";
import { projectKey } from "./sidebarModel";

export interface SkillFilter {
  q: string;
  source: SkillSource | "all";
  engine: SkillEngine | "all";
  /** مفتاح المشروع أو all */
  project: string;
}

export const EMPTY_SKILL_FILTER: SkillFilter = { q: "", source: "all", engine: "all", project: "all" };

export const SKILL_SOURCE_FILTERS: { id: SkillSource | "all"; label: string }[] = [
  { id: "all", label: "كل المصادر" },
  ...(["enterprise", "user", "account", "project", "plugin"] as const).map((id) => ({ id, label: SKILL_SOURCE_LABEL[id] })),
];

const norm = (s: string) => s.toLowerCase();

export function filterSkills(skills: SkillEntry[], f: SkillFilter): SkillEntry[] {
  const q = norm(f.q.trim());
  return skills.filter((s) => {
    if (f.source !== "all" && s.source !== f.source) return false;
    if (f.engine !== "all" && s.engine !== f.engine) return false;
    if (f.project !== "all" && s.project?.key !== f.project) return false;
    if (!q) return true;
    return [s.name, s.description, s.dirName, s.plugin ?? "", s.project?.name ?? ""].some((x) => norm(x).includes(q));
  });
}

/** مشاريع تظهر في مرشّح المشروع (اللي لها مهارات مشروع فقط) */
export function skillProjects(skills: SkillEntry[]): { key: string; name: string }[] {
  const m = new Map<string, string>();
  for (const s of skills) if (s.project) m.set(s.project.key, s.project.name);
  return [...m].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** تلميح «مكرر»: وإذا فيه ترتيب نقول مين يحمّله Claude Code أولاً */
export function duplicateHint(s: SkillEntry): string | null {
  const d = s.duplicate;
  if (!d) return null;
  if (d.first === true) return `مكرر (${d.count}): هذي النسخة اللي يحمّلها Claude أولاً`;
  if (d.first === false) return `مكرر (${d.count}): تتغطّى بنسخة «${d.winner ? SKILL_SOURCE_LABEL[d.winner] : "أخرى"}» يحمّلها Claude أولاً (المؤسسة ثم الشخصي ثم المشروع ثم الحساب)${s.shadowed ? ` — تُستدعى بـ ${s.invoke}` : ""}`;
  return `مكرر (${d.count}): نفس الاسم في أكثر من مكان`;
}

export const SOURCE_TEXT = (s: SkillEntry) => (s.source === "plugin" && s.plugin ? `${SKILL_SOURCE_LABEL.plugin}: ${s.plugin}` : s.source === "project" && s.subdir ? `${SKILL_SOURCE_LABEL.project} · ${s.subdir}` : SKILL_SOURCE_LABEL[s.source]);

/** لون شارة المصدر */
export const SOURCE_TONE: Record<SkillSource, "accent" | "success" | "warning" | "neutral" | "info"> = { enterprise: "warning", user: "accent", account: "info", project: "success", plugin: "neutral" };

/** الجلسات اللي تقبل المهارة: نفس المحرّك، ومهارة المشروع لجلسات مشروعها فقط */
export function compatibleSessions(skill: SkillEntry, sessions: SessionInfo[], dirOfSession: (s: SessionInfo) => string): SessionInfo[] {
  return sessions.filter((s) => s.engine === skill.engine && (!skill.project || projectKey(dirOfSession(s)) === skill.project.key));
}

/** النص اللي يُدرج في خانة الكتابة: المهارة + مسافة، بدون إرسال */
export const insertText = (skill: SkillEntry) => `${skill.invoke} `;

/** يضيف نص المهارة لما في الخانة (بمسافة واحدة بينهم) */
export function appendInvocation(current: string, text: string): string {
  const t = current.trimEnd();
  return t ? `${t} ${text}` : text;
}
