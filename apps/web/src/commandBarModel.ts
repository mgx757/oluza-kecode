import {
  COMMAND_BAR_MAX_TEXT,
  COMMAND_BAR_RECENT,
  acceptanceText,
  type BrainDoc,
  type BrainScope,
  type ClientCommand,
  type CommandAction,
  type CommandContextProject,
  type CommandNavigate,
} from "@seework/shared";
import type { Route } from "./nav";

/**
 * شريط الأوامر في الواجهة: البطاقة (بعد تعديل المستخدم) → أوامر التطبيق الموجودة نفسها، فيمر التنفيذ بنفس تحقق الخادم
 * وموافقاته وسجل نشاطه. ما فيه أي مسار تنفيذ غير ضغطة «تنفيذ».
 */

export const RECENT_KEY = "seework.commandBar.recent";

export function loadRecent(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): string[] {
  try {
    const v = JSON.parse(storage?.getItem(RECENT_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, COMMAND_BAR_RECENT) : [];
  } catch {
    return [];
  }
}

/** الأحدث أولاً، بدون تكرار، وآخر 10 */
export function pushRecent(list: readonly string[], text: string): string[] {
  const t = text.trim();
  if (!t) return [...list];
  return [t, ...list.filter((x) => x !== t)].slice(0, COMMAND_BAR_RECENT);
}

export function saveRecent(list: readonly string[], storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* التخزين ممنوع: نكمل بدونه */
  }
}

/** نقر اختيار: الطلب الأصلي + سطر التوضيح */
export const withChoice = (text: string, value: string) => `${text.trim()}\n${value}`.slice(0, COMMAND_BAR_MAX_TEXT);

export type Execution =
  | { error: string }
  | { commands: ClientCommand[] }
  /** العقل يُحفظ كقائمة كاملة: الواجهة تجيب الوثائق الحالية (brain-get) ثم تضيف الوثيقة وترسل brain-save */
  | { brain: { scope: BrainScope; path?: string; title: string; content: string } };

/** البطاقة → أوامر التطبيق الموجودة */
export function actionCommands(a: CommandAction, projects: readonly CommandContextProject[]): Execution {
  const p = "project" in a && a.project ? projects.find((x) => x.key === a.project) : undefined;
  const needProject = a.kind !== "add_brain_doc" || a.scope === "project";
  if (needProject && !p) return { error: "اختر المشروع." };
  const dir = p?.dir ?? "";
  switch (a.kind) {
    case "create_task": {
      const title = a.title.trim();
      if (!title) return { error: "عنوان المهمة مطلوب." };
      const name = a.list.trim();
      const list = name ? p!.lists.find((l) => l.name.trim().toLowerCase() === name.toLowerCase()) : p!.lists[0];
      const criteria = a.acceptanceCriteria.map((c) => c.trim()).filter(Boolean);
      return {
        commands: [
          {
            type: "task-save",
            path: dir,
            task: {
              listId: list?.id ?? (name ? "" : "default"),
              ...(!list && name ? { newList: name } : {}),
              title,
              description: a.description,
              ...(criteria.length ? { acceptance: acceptanceText(criteria) } : {}),
              engine: a.engine,
              approvalMode: "protected",
              ...(a.dependsOn.length ? { dependsOn: a.dependsOn } : {}),
            },
          },
        ],
      };
    }
    case "run_task":
      return { commands: [{ type: "task-run", path: dir, taskId: a.taskId }] };
    case "run_list":
      if (!a.taskIds.length) return { error: "ما فيه مهام جديدة في القائمة." };
      return { commands: [{ type: "task-run-many", path: dir, taskIds: a.taskIds }] };
    case "start_session":
      if (!a.prompt.trim()) return { error: "اكتب رسالة البداية." };
      return { commands: [{ type: "start-session", cwd: dir, engine: a.engine, isolation: a.mode, prompt: a.prompt }] };
    case "add_brain_doc":
      if (!a.title.trim()) return { error: "عنوان الوثيقة مطلوب." };
      return { brain: { scope: a.scope, ...(a.scope === "project" ? { path: dir } : {}), title: a.title.trim(), content: a.content } };
  }
}

/** الوثائق الحالية + الجديدة (معرّف جديد، فما تستبدل شي) */
export function appendDoc(existing: readonly BrainDoc[], doc: { title: string; content: string }, id: string, now = Date.now()): BrainDoc[] {
  return [...existing, { id, title: doc.title, content: doc.content, updatedAt: now }];
}

/** open_page → مسار الواجهة */
export function routeOf(n: CommandNavigate): Route {
  switch (n.page) {
    case "workspace":
      return { page: "workspace", tab: "sessions" };
    case "review":
      return n.session ? { page: "review", session: n.session } : { page: "review" };
    case "activity": {
      const filter = { ...(n.project ? { project: n.project } : {}), ...(n.group ? { group: n.group as never } : {}), ...(n.q ? { q: n.q } : {}) };
      return Object.keys(filter).length ? { page: "activity", filter } : { page: "activity" };
    }
    default:
      return { page: n.page };
  }
}

/** تعديل حقل في البطاقة (يحافظ على النوع) */
export function editAction<A extends CommandAction>(a: A, patch: Partial<Omit<A, "id" | "kind">>): A {
  return { ...a, ...patch };
}
