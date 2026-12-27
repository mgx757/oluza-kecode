import type { SeeWorkToolResult, SeeWorkToolSpec } from "./engines/types.js";
import { redactSecrets } from "./log.js";
import { memoryScope } from "./projectMemory.js";
import type { Session } from "./session.js";
import { readTasks, taskSessions } from "./tasks.js";

/**
 * list_projects: مشاريع المستخدم من جلساته (نفس تجميع صفحة المشاريع) ومهامها المفتوحة. قراءة بس.
 * ما ترجع عناوين المحادثات ولا نصها ولا تفاصيل المهام. الاسم اسم المجلد: الاسم اللي يغيّره المستخدم محفوظ في الواجهة بس.
 * تنعرض لو الإعداد agentListsProjects مفعّل، وتتأكد منه وقت الاستدعاء بعد (seeworkTools.ts).
 */
export const PROJECT_TOOL_NAME = "list_projects";

const MAX_PROJECTS = 40;
const MAX_TASKS_EACH = 10;

export const projectToolSpec = (): SeeWorkToolSpec => ({
  name: PROJECT_TOOL_NAME,
  description: [
    "List the user's projects in SeeWork, the same ones as on its Projects page: folder, last activity, number of chats, other chats that are working or waiting for the user, and open tasks.",
    "Call it first, before searching files, when the user says things like \"my projects\", \"check the projects page\" or \"what is running or waiting\" in any language: they usually mean SeeWork, the app you are running in, unless they clearly mean a page in this project's own code.",
    "Read-only, and it doesn't include what was said in chats. To add, rename or remove a project, use seework_app if you have it.",
    "Names are folder names; the user may have renamed a project in SeeWork.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: { query: { type: "string", description: "Only projects whose name or path contains this text (case-insensitive)." } },
    additionalProperties: false,
  },
});

export interface ProjectRow {
  scope: string;
  dir: string;
  name: string;
  chats: number;
  working: number;
  waiting: number;
  lastActivity: number;
}

const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const pad = (n: number) => String(n).padStart(2, "0");
const localTime = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** المجلد اللي اختاره المستخدم (مو مجلد النسخة)، مثل projectDir في الواجهة */
export const projectDir = (s: Session) => s.workspace.originalDir ?? s.cwd;

/** self: المحادثة اللي طلبت؛ تنحسب من المحادثات، بس مو من الشغّالة (هي شغّالة دايماً وقت الاستدعاء) */
export function projectRows(all: Session[], self: Session): ProjectRow[] {
  const map = new Map<string, ProjectRow>();
  for (const s of all) {
    if (s.closed || s.workspace.scratch) continue;
    const dir = projectDir(s);
    const scope = memoryScope(dir);
    const r = map.get(scope) ?? { scope, dir, name: folderName(dir), chats: 0, working: 0, waiting: 0, lastActivity: 0 };
    r.chats++;
    if (s !== self) {
      if (s.status === "running") r.working++;
      else if (s.status === "awaiting-approval" || s.status === "awaiting-answer") r.waiting++;
    }
    r.lastActivity = Math.max(r.lastActivity, s.lastActivity);
    map.set(scope, r);
  }
  return [...map.values()].sort((a, b) => b.lastActivity - a.lastActivity);
}

function describe(r: ProjectRow, own: boolean): string {
  const state = [r.working ? `${r.working} working` : "", r.waiting ? `${r.waiting} waiting for the user` : ""].filter(Boolean).join(", ");
  const lines = [
    `- ${r.name}${own ? " (this chat's project)" : ""}`,
    `  folder: ${r.dir}`,
    `  last activity: ${localTime(r.lastActivity)}; ${count(r.chats, "chat")}${state ? ` (${state})` : ""}`,
  ];
  const open = readTasks(r.scope).filter((t) => !t.doneAt);
  if (open.length) {
    lines.push(`  ${count(open.length, "open task")}:`);
    for (const t of open.slice(0, MAX_TASKS_EACH)) lines.push(`    - ${redactSecrets(t.title)} (${taskSessions(t).length ? "started" : "not started"})`);
    if (open.length > MAX_TASKS_EACH) lines.push(`    - and ${open.length - MAX_TASKS_EACH} more`);
  }
  return lines.join("\n");
}

export function listProjects(s: Session, args: Record<string, unknown>): SeeWorkToolResult {
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  const all = projectRows(s.siblings(s), s);
  if (!all.length) return { text: "The user has no projects in SeeWork yet.", isError: false };
  const found = query ? all.filter((r) => r.name.toLowerCase().includes(query) || r.dir.toLowerCase().includes(query)) : all;
  if (!found.length) return { text: `No projects match (${all.length} in total).`, isError: false };
  const own = s.workspace.scratch ? null : memoryScope(projectDir(s));
  const shown = found.slice(0, MAX_PROJECTS);
  const head = query ? `${found.length} of ${count(all.length, "project")} match, most recent first:` : `${count(all.length, "project")}, most recent first:`;
  const more = found.length > shown.length ? [`${found.length - shown.length} older ones not shown; use query to find them.`] : [];
  return { text: [head, ...shown.map((r) => describe(r, r.scope === own)), ...more].join("\n"), isError: false };
}
