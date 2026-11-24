import { SKILL_SOURCE_LABEL, type SessionInfo, type SkillEngine, type SkillEntry, type SkillSource } from "@seework/shared";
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

// ---------------------------------------------------------------- عرض الصفحة: المصدر والمحرّك والبحث والأعلام والترتيب (في الرابط)

/** المصدر في الشريط: الكل، أو مصدر، أو مشروع بعينه (project:<مفتاح>)، أو إضافة بعينها (plugin:<اسم>) */
export type SkillSrc = string;
export type SkillSort = "name" | "mtime";
export interface SkillFlags {
  manual?: boolean;
  dup?: boolean;
  ro?: boolean;
}
export interface SkillView {
  src: SkillSrc;
  engine: SkillEngine | "all";
  q: string;
  flags: SkillFlags;
  sort: SkillSort;
}
export const DEFAULT_SKILL_VIEW: SkillView = { src: "all", engine: "all", q: "", flags: {}, sort: "name" };

/** للقراءة فقط: مهارات الحساب (تُعدَّل من claude.ai) */
export const isReadOnly = (s: SkillEntry) => s.source === "account";

export function matchSrc(s: SkillEntry, src: SkillSrc): boolean {
  if (src === "all") return true;
  if (src.startsWith("project:")) return s.source === "project" && s.project?.key === src.slice(8);
  if (src.startsWith("plugin:")) return s.source === "plugin" && s.plugin === src.slice(7);
  return s.source === src;
}

/** المصدر والمحرّك والبحث والأعلام (كلها مع بعض)، ثم الترتيب */
export function viewSkills(skills: SkillEntry[], v: SkillView): SkillEntry[] {
  const q = norm(v.q.trim());
  const out = skills.filter((s) => {
    if (!matchSrc(s, v.src)) return false;
    if (v.engine !== "all" && s.engine !== v.engine) return false;
    if (v.flags.manual && !s.manualOnly) return false;
    if (v.flags.dup && !s.duplicate) return false;
    if (v.flags.ro && !isReadOnly(s)) return false;
    if (!q) return true;
    return [s.name, s.description, s.dirName, s.plugin ?? "", s.project?.name ?? ""].some((x) => norm(x).includes(q));
  });
  return out.sort((a, b) => (v.sort === "mtime" ? (b.updatedAt ?? 0) - (a.updatedAt ?? 0) : 0) || a.name.localeCompare(b.name));
}

export const flagsActive = (f: SkillFlags) => !!(f.manual || f.dup || f.ro);

/** اسم المصدر المختار (عنوان الرأس) */
export function srcTitle(src: SkillSrc, projects: { key: string; name: string }[]): string {
  if (src === "all") return "كل المهارات";
  if (src.startsWith("project:")) return `مشروع: ${projects.find((p) => p.key === src.slice(8))?.name ?? "؟"}`;
  if (src.startsWith("plugin:")) return `إضافة: ${src.slice(7)}`;
  return src === "project" ? "مهارات المشاريع" : src === "plugin" ? "الإضافات" : SKILL_SOURCE_LABEL[src as SkillSource] ?? src;
}

/** أسماء الإضافات اللي لها مهارات */
export function skillPlugins(skills: SkillEntry[]): string[] {
  return [...new Set(skills.filter((s) => s.source === "plugin" && s.plugin).map((s) => s.plugin!))].sort((a, b) => a.localeCompare(b));
}

/** اسم النسخة حسب مصدرها في جملة الأولوية */
const COPY_NAME: Record<SkillSource, string> = { enterprise: "نسخة المؤسسة", user: "النسخة الشخصية", project: "نسخة المشروع", account: "نسخة الحساب", plugin: "نسخة الإضافة" };

/**
 * شرح الأولوية لما يتكرر الاسم: الفائزة «تتغلب على نسخة المشروع»، والمتغطّية «تتغلب عليها النسخة الشخصية»
 * (مع الصيغة اللي تشتغل بها لو انغطّت)؛ null لو ما فيه تكرار أو ما فيه ترتيب معروف
 */
export function precedenceText(s: SkillEntry, peers: SkillEntry[]): string | null {
  const d = s.duplicate;
  if (!d || d.first === undefined) return null;
  if (d.first) {
    const losers = [...new Set(peers.map((p) => p.source))].filter((x) => x !== s.source);
    return losers.length ? `تتغلب على ${losers.map((x) => COPY_NAME[x]).join(" و")} (Claude يحمّل المؤسسة ثم الشخصي ثم المشروع ثم الحساب).` : "هذي النسخة اللي يحمّلها Claude أولاً.";
  }
  const w = d.winner ? COPY_NAME[d.winner] : "نسخة ثانية";
  return `تتغلب عليها ${w}، فـ Claude ما يحمّل هذي بالاسم المجرّد${s.shadowed ? `؛ تُستدعى بـ ${s.invoke}` : ""}.`;
}
