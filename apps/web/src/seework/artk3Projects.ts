/** شريط المشاريع في ARTK3 (Artk3Shell.tsx): كل مشروع بمحادثاته وحالته، وحروف ولون لصورته */
import type { SessionInfo } from "@seework/shared";
import { groupProjects, isScratch, projectDir, projectKey, type Project } from "../sidebarModel";
import { chatState, type ChatState } from "./chatState";

export interface RailGroup {
  key: string;
  /** null = المحادثات بدون مشروع */
  project: Project | null;
  /** المثبّتة أول، وبعدها بترتيب القائمة */
  sessions: SessionInfo[];
  state: ChatState;
}

export const LOOSE_KEY = "loose";
const URGENCY: readonly ChatState[] = ["waiting", "running", "error", "unmerged", "idle"];
/** أهم حالة بين المحادثات: اللي تنتظرك تغلب الباقي */
export const topState = (sessions: SessionInfo[]): ChatState => {
  const states = sessions.map(chatState);
  return URGENCY.find((s) => states.includes(s)) ?? "idle";
};

/** المشاريع من useTreeModel بدون المثبّتة، فنرجّع كل مثبّتة لمشروعها. مشروع كل محادثاته مثبّتة يطلع آخر شي */
export function railGroups(model: { projects: Project[]; pinnedList: SessionInfo[]; chats: SessionInfo[] }): RailGroup[] {
  const pinnedOf = (key: string) => model.pinnedList.filter((s) => !isScratch(s) && projectKey(projectDir(s)) === key);
  const listed = new Set(model.projects.map((p) => p.key));
  const onlyPinned = groupProjects(model.pinnedList.filter((s) => !isScratch(s) && !listed.has(projectKey(projectDir(s)))));
  const loose = [...model.pinnedList.filter(isScratch), ...model.chats];
  const group = (key: string, project: Project | null, sessions: SessionInfo[]): RailGroup => ({ key, project, sessions, state: topState(sessions) });
  return [
    ...(loose.length ? [group(LOOSE_KEY, null, loose)] : []),
    ...model.projects.map((p) => group(p.key, p, [...pinnedOf(p.key), ...p.sessions])),
    ...onlyPinned.map((p) => group(p.key, p, p.sessions)),
  ];
}

/** ضغطة على المشروع: آخر محادثة كنت فيها هناك، وإلا الأحدث نشاطاً */
export function entryChat(group: RailGroup, lastId: string | undefined): string | undefined {
  if (lastId && group.sessions.some((s) => s.id === lastId)) return lastId;
  return [...group.sessions].sort((a, b) => b.lastActivity - a.lastActivity)[0]?.id;
}

/** حرفين لصورة المشروع: أول حرف من أول كلمتين، أو أول حرفين من كلمة وحدة. «ال» التعريف ما تنحسب */
export function initials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).map((w) => (/^\u0627\u0644\p{L}{2,}/u.test(w) ? w.slice(2) : w)).filter(Boolean);
  if (words.length === 0) return "?";
  const chars = words.length > 1 ? [...words[0]!][0]! + [...words[1]!][0]! : [...words[0]!].slice(0, 2).join("");
  return chars.toUpperCase();
}

/** ألوان صور المشاريع: الكتابة عليها بيضاء (التباين في test/artk-designs.test.ts) */
export const AVATAR_COLORS = ["#b8327a", "#2563c9", "#0f766e", "#b4470f", "#7a45e0", "#4d7c0f"] as const;
/** لون ثابت لكل مشروع من مفتاحه (مو من ترتيبه، فما يتغيّر لو تحرّك)؛ لو اللون ماخوذ ياخذ اللي بعده، فما يتكرر لون وفيه فاضي */
export function avatarColors(keys: string[]): Record<string, string> {
  const size = AVATAR_COLORS.length;
  const used = new Array<number>(size).fill(0);
  const out: Record<string, string> = {};
  for (const key of [...keys].sort()) {
    let h = 0;
    for (const c of key) h = (h * 31 + c.codePointAt(0)!) >>> 0;
    const least = Math.min(...used);
    let i = h % size;
    while (used[i] !== least) i = (i + 1) % size;
    used[i]!++;
    out[key] = AVATAR_COLORS[i]!;
  }
  return out;
}
