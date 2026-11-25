import { ENGINES, type SessionInfo } from "@seework/shared";

/** المجلد اللي اختاره المستخدم (مو مسار النسخة داخل مجلد البيانات) */
export const projectDir = (s: SessionInfo) => s.workspace?.originalDir ?? s.cwd;
export const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
/** مفتاح المشروع: المسار موحّد الفواصل وحالة الأحرف، فنفس المجلد بكتابتين يكون مشروعاً واحداً */
export const projectKey = (dir: string) => dir.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
/** مجلد الدردشات المنفصلة (أو مساره القديم قبل تغيير الاسم من Kecode): جلساته بدون مشروع */
export const isChatsKey = (key: string, chatsKey?: string | null) => !!chatsKey && (key === chatsKey || key === chatsKey.replace(/\/seework\/chats$/, "/kecode/chats"));
export const engineLabel = (s: SessionInfo) => ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine;

export interface Project {
  key: string;
  dir: string;
  name: string;
  /** الأحدث نشاطاً أولاً */
  sessions: SessionInfo[];
  lastActivity: number;
}

/** المشاريع من الجلسات: المشروع = مجلد الجلسة الأصلي، الأحدث نشاطاً أولاً */
export function groupProjects(sessions: SessionInfo[]): Project[] {
  const map = new Map<string, Project>();
  for (const s of sessions) {
    const dir = projectDir(s);
    const key = projectKey(dir);
    const p = map.get(key) ?? { key, dir, name: folderName(dir), sessions: [], lastActivity: 0 };
    p.sessions.push(s);
    p.lastActivity = Math.max(p.lastActivity, s.lastActivity);
    map.set(key, p);
  }
  const list = [...map.values()];
  for (const p of list) p.sessions.sort((a, b) => b.lastActivity - a.lastActivity);
  return list.sort((a, b) => b.lastActivity - a.lastActivity);
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * فلترة من جهة الواجهة: اسم المشروع يطابق → تظهر كل جلساته، وإلا تظهر الجلسات المطابقة بس
 * (العنوان أو المحرّك). استعلام فاضي يرجّع الكل.
 */
export function filterProjects(projects: Project[], query: string, titleOf: (s: SessionInfo) => string): Project[] {
  const q = norm(query);
  if (!q) return projects;
  const out: Project[] = [];
  for (const p of projects) {
    if (norm(p.name).includes(q) || norm(p.dir).includes(q)) {
      out.push(p);
      continue;
    }
    const sessions = p.sessions.filter((s) => norm(titleOf(s)).includes(q) || norm(engineLabel(s)).includes(q));
    if (sessions.length) out.push({ ...p, sessions });
  }
  return out;
}
