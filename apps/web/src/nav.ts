import { SETTING_SECTIONS, type SettingSection, ACTIVITY_CATEGORIES, ACTIVITY_GROUPS, ACTIVITY_QUERY_KEYS, TASK_STATUSES, type ActivityFilter } from "@seework/shared";
import { parallelToQuery, queryToParallel, type ParallelQuery } from "./parallelQuery";

/** أقسام SeeWork وتنقّلها. الرابط (hash) يتغيّر مع الصفحة: #/workspace/sessions */

/** welcome = الإعداد الأول (#/welcome): ملء الشاشة، خارج القائمة */
export type PageId = "welcome" | "overview" | "projects" | "workspace" | "team" | "tasks" | "review" | "brain" | "skills" | "agents" | "activity" | "settings";

export const NAV: { group: string; items: { id: PageId; label: string }[] }[] = [
  {
    group: "العمل",
    items: [
      { id: "overview", label: "نظرة عامة" },
      { id: "projects", label: "المشاريع" },
      { id: "workspace", label: "مساحة العمل" },
      { id: "team", label: "الفريق" },
      { id: "tasks", label: "المهام" },
    ],
  },
  {
    group: "الكود",
    items: [
      { id: "review", label: "المراجعة وGit" },
      { id: "brain", label: "عقل المشروع" },
      { id: "skills", label: "المهارات" },
    ],
  },
  {
    group: "النظام",
    items: [
      { id: "agents", label: "الوكلاء" },
      { id: "activity", label: "النشاط" },
      { id: "settings", label: "الإعدادات" },
    ],
  },
];

/** صفحات القائمة (الإعداد الأول مو منها) */
export const PAGES: PageId[] = NAV.flatMap((g) => g.items.map((i) => i.id));
export const PAGE_LABEL = { ...Object.fromEntries(NAV.flatMap((g) => g.items.map((i) => [i.id, i.label]))), welcome: "الإعداد الأول" } as Record<PageId, string>;
export const DEFAULT_PAGE: PageId = "overview";
/** صفحة البداية من الإعدادات (النسخة المحلية؛ تنطبق قبل وصول الخادم) */
function startPage(): PageId {
  try {
    const v = (JSON.parse(localStorage.getItem("seework.settings.cache") ?? "{}") as Record<string, unknown>)["general.startPage"];
    return typeof v === "string" && (PAGES as string[]).includes(v) ? (v as PageId) : DEFAULT_PAGE;
  } catch {
    return DEFAULT_PAGE;
  }
}

/** تبويبات مساحة العمل */
export type WorkspaceTab = "sessions" | "editor";
export const WORKSPACE_TABS: { id: WorkspaceTab; label: string }[] = [
  { id: "sessions", label: "Kecode" },
  { id: "editor", label: "المحرر" },
];

/** تبويبات المشاريع (#/projects/all|local|github|hidden) */
export type ProjectsTab = "all" | "local" | "github" | "hidden";
export const PROJECTS_TABS: { id: ProjectsTab; label: string }[] = [
  { id: "all", label: "الكل" },
  { id: "local", label: "محلي" },
  { id: "github", label: "GitHub" },
  { id: "hidden", label: "مخفية" },
];

export interface Route {
  page: PageId;
  /** المشاريع: التبويب النشط (الافتراضي all) */
  projectsTab?: ProjectsTab;
  /** تبويب مساحة العمل (للصفحات الباقية يبقى undefined) */
  tab?: WorkspaceTab;
  /** الجلسات المتوازية: العرض والمرشّحات والجلسات المختارة (#/workspace/sessions?s=…) */
  parallel?: ParallelQuery;
  /** المحرر: مفتاح المشروع المختار */
  project?: string;
  /** المحرر: «local» أو معرّف جلسة */
  ws?: string;
  /** المحرر: ملف يفتح مباشرة (نسبي لجذر المساحة) */
  file?: string;
  /** المراجعة: جلسة محددة (#/review/<sessionId>) */
  session?: string;
  /** النشاط: المرشّحات (#/activity?project=…&group=…) */
  filter?: ActivityFilter;
  /** المهام: المشروع (مفتاحه) والحالة (أو open = المفتوحة) و new = يفتح نافذة مهمة جديدة (#/tasks?project=…&status=…&new=1) */
  tasks?: TasksQuery;
  /** النشاط: الفترة الجاهزة (#/activity?range=7d)؛ «مخصص» = from/to في filter */
  range?: ActivityRange;
  /** المشاريع: مستودع GitHub مفتوح للتصفح عن بعد «owner/repo» (#/projects/remote/<owner>/<repo>) */
  remote?: string;
  /** المهارات: المصدر والمحرّك والبحث والأعلام والترتيب والمختارة (#/skills?src=…&engine=…) */
  skills?: SkillsQuery;
  /** الإعدادات: القسم (#/settings/<section>) */
  settingsSection?: SettingSection;
  /** الفريق: المحادثة المفتوحة (#/team/<id>) */
  team?: string;
  /** عقل المشروع: «القواعد العامة» مفتوحة (#/brain/global) */
  brainScope?: "global";
}

/** «owner/repo» صالح للرابط (نفس قواعد الخادم تقريباً؛ الخادم يتحقق من جديد) */
const REMOTE_SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;

export type ActivityRange = "today" | "7d" | "30d" | "custom";
const RANGES: ActivityRange[] = ["today", "7d", "30d", "custom"];

export interface SkillsQuery {
  src?: string;
  engine?: "claude-code" | "codex";
  q?: string;
  /** أعلام مفصولة بفاصلة: manual, dup, ro */
  flags?: string;
  sort?: "mtime";
  /** معرّف المهارة المفتوحة */
  sel?: string;
}

const SKILL_FLAGS = new Set(["manual", "dup", "ro"]);
export function skillsToQuery(v: SkillsQuery): string {
  const q = new URLSearchParams();
  if (v.src && v.src !== "all") q.set("src", v.src);
  if (v.engine) q.set("engine", v.engine);
  if (v.q) q.set("q", v.q);
  if (v.flags) q.set("flags", v.flags);
  if (v.sort === "mtime") q.set("sort", "mtime");
  if (v.sel) q.set("sel", v.sel);
  return q.toString();
}
export function queryToSkills(query: string): SkillsQuery {
  const q = new URLSearchParams(query);
  const out: SkillsQuery = {};
  const src = q.get("src");
  const engine = q.get("engine");
  const flags = (q.get("flags") ?? "").split(",").filter((f) => SKILL_FLAGS.has(f));
  if (src && src.length < 300) out.src = src;
  if (engine === "claude-code" || engine === "codex") out.engine = engine;
  if (q.get("q")) out.q = q.get("q")!.slice(0, 200);
  if (flags.length) out.flags = flags.join(",");
  if (q.get("sort") === "mtime") out.sort = "mtime";
  if (q.get("sel")) out.sel = q.get("sel")!.slice(0, 200);
  return out;
}

export interface TasksQuery {
  project?: string;
  status?: string;
  new?: boolean;
}

/** حالات مرشّح المهام المقبولة في الرابط */
export const TASKS_STATUS_QUERY: readonly string[] = ["open", ...TASK_STATUSES];

export function tasksToQuery(t: TasksQuery): string {
  const q = new URLSearchParams();
  if (t.project) q.set("project", t.project);
  if (t.status && TASKS_STATUS_QUERY.includes(t.status)) q.set("status", t.status);
  if (t.new) q.set("new", "1");
  return q.toString();
}

export function queryToTasks(query: string): TasksQuery {
  const q = new URLSearchParams(query);
  const out: TasksQuery = {};
  const project = q.get("project");
  const status = q.get("status");
  if (project) out.project = project;
  if (status && TASKS_STATUS_QUERY.includes(status)) out.status = status;
  if (q.get("new") === "1") out.new = true;
  return out;
}

const NUMERIC_FILTERS = new Set(["from", "to"]);

/** مرشّحات النشاط → سلسلة استعلام (بدون ?)؛ الفارغ يُحذف */
export function filterToQuery(f: ActivityFilter): string {
  const q = new URLSearchParams();
  for (const k of ACTIVITY_QUERY_KEYS) {
    const v = f[k];
    if (Array.isArray(v)) {
      if (v.length) q.set(k, v.join(","));
    } else if (v !== undefined && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

/** استعلام → مرشّحات؛ القيم الغريبة (مجموعة مجهولة، رقم فاسد) تُتجاهل */
export function queryToFilter(query: string): ActivityFilter {
  const q = new URLSearchParams(query);
  const out: Record<string, string | number | string[]> = {};
  for (const k of ACTIVITY_QUERY_KEYS) {
    const v = q.get(k);
    if (!v) continue;
    if (NUMERIC_FILTERS.has(k)) {
      const n = Number(v);
      if (Number.isFinite(n)) out[k] = n;
    } else if (k === "group") {
      if (ACTIVITY_GROUPS.some((g) => g.id === v)) out[k] = v;
    } else if (k === "groups") {
      const list = v.split(",").filter((x) => ACTIVITY_CATEGORIES.some((c) => c.id === x));
      if (list.length) out[k] = list;
    } else if (k === "projects") {
      const list = v.split(",").filter(Boolean).slice(0, 50);
      if (list.length) out[k] = list;
    } else if (k === "actor") {
      if (v === "user" || v === "auto" || v === "agent") out[k] = v;
    } else out[k] = v;
  }
  return out as ActivityFilter;
}

const dec = (s: string | undefined) => {
  if (!s) return undefined;
  try {
    return decodeURIComponent(s) || undefined;
  } catch {
    return undefined;
  }
};

/** يحلّل الـ hash. أي شي مجهول يرجع للصفحة الافتراضية (بدون رمي خطأ) */
export function parseHash(hash: string): Route {
  const [path, query = ""] = hash.replace(/^#\/?/, "").split("?", 2);
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "welcome") return { page: "welcome" };
  // روابط «المحادثات» القديمة (#/chats/<id>) = نفس الجلسة في Kecode
  if (parts[0] === "chats") {
    const s = dec(parts[1]);
    return { page: "workspace", tab: "sessions", ...(s ? { parallel: { s } } : {}) };
  }
  const page = (PAGES as string[]).includes(parts[0] ?? "") ? (parts[0] as PageId) : startPage();
  if (page === "workspace") {
    const second = parts[1];
    // #/workspace/<project>/<ws> = المحرر مع مساحة مختارة (واي اسم غير التبويبين المعروفين هو مفتاح مشروع)
    if (second && second !== "sessions" && second !== "parallel" && second !== "editor") {
      const project = dec(second);
      const ws = dec(parts[2]);
      const file = dec(parts.slice(3).join("/"));
      return project && ws ? { page, tab: "editor", project, ws, ...(file ? { file } : {}) } : { page, tab: "sessions" };
    }
    if (second === "editor") return { page, tab: "editor" };
    const parallel = queryToParallel(query);
    return Object.keys(parallel).length ? { page, tab: "sessions", parallel } : { page, tab: "sessions" };
  }
  if (page === "projects" && parts[1] === "remote") {
    const slug = `${dec(parts[2]) ?? ""}/${dec(parts[3]) ?? ""}`;
    return REMOTE_SLUG.test(slug) ? { page, remote: slug } : { page };
  }
  if (page === "projects") {
    const t = parts[1];
    return t === "all" || t === "local" || t === "github" || t === "hidden" ? { page, projectsTab: t } : { page };
  }
  if (page === "skills") {
    const skills = queryToSkills(query);
    return Object.keys(skills).length ? { page, skills } : { page };
  }
  if (page === "settings") return SETTING_SECTIONS.some((x) => x.id === parts[1]) ? { page, settingsSection: parts[1] as SettingSection } : { page };
  if (page === "brain") return parts[1] === "global" ? { page, brainScope: "global" } : { page };
  if (page === "team") {
    const team = dec(parts[1]);
    return team ? { page, team } : { page };
  }
  if (page === "review") {
    const session = dec(parts[1]);
    return session ? { page, session } : { page };
  }
  if (page === "tasks") {
    const tasks = queryToTasks(query);
    return Object.keys(tasks).length ? { page, tasks } : { page };
  }
  if (page === "activity") {
    const filter = queryToFilter(query);
    const range = new URLSearchParams(query).get("range") as ActivityRange | null;
    return { page, ...(Object.keys(filter).length ? { filter } : {}), ...(range && RANGES.includes(range) ? { range } : {}) };
  }
  return { page };
}

/** الرابط الكامل للمسار؛ مساحة العمل دائماً مع تبويبها */
export function hashFor(route: Route): string {
  if (route.page === "workspace") {
    if (route.tab === "editor" && route.project && route.ws) return `#/workspace/${encodeURIComponent(route.project)}/${encodeURIComponent(route.ws)}${route.file ? `/${encodeURIComponent(route.file)}` : ""}`;
    const q = route.tab !== "editor" && route.parallel ? parallelToQuery(route.parallel) : "";
    return `#/workspace/${route.tab ?? "sessions"}${q ? `?${q}` : ""}`;
  }
  if (route.page === "projects" && route.remote && REMOTE_SLUG.test(route.remote)) {
    const [o, r] = route.remote.split("/");
    return `#/projects/remote/${encodeURIComponent(o!)}/${encodeURIComponent(r!)}`;
  }
  if (route.page === "projects" && route.projectsTab) return `#/projects/${route.projectsTab}`;
  if (route.page === "skills" && route.skills) {
    const q = skillsToQuery(route.skills);
    if (q) return `#/skills?${q}`;
  }
  if (route.page === "settings" && route.settingsSection) return `#/settings/${route.settingsSection}`;
  if (route.page === "brain" && route.brainScope === "global") return "#/brain/global";
  if (route.page === "team" && route.team) return `#/team/${encodeURIComponent(route.team)}`;
  if (route.page === "review" && route.session) return `#/review/${encodeURIComponent(route.session)}`;
  if (route.page === "tasks" && route.tasks) {
    const q = tasksToQuery(route.tasks);
    if (q) return `#/tasks?${q}`;
  }
  if (route.page === "activity" && (route.filter || route.range)) {
    const q = [route.range && route.range !== "7d" ? `range=${route.range}` : "", route.filter ? filterToQuery(route.filter) : ""].filter(Boolean).join("&");
    if (q) return `#/activity?${q}`;
  }
  return `#/${route.page}`;
}

/** مسار الصفحة (breadcrumb): المشروع ثم القسم ثم التبويب/الجلسة */
export function breadcrumbs(route: Route, opts: { project?: string; session?: string }): string[] {
  const trail = [opts.project ?? "بدون مشروع", PAGE_LABEL[route.page]];
  if (route.page === "workspace") trail.push(WORKSPACE_TABS.find((t) => t.id === route.tab)?.label ?? "");
  else if (route.page === "review" && opts.session) trail.push(opts.session);
  return trail.filter(Boolean);
}
