import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createSdkMcpServer, query, tool, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import {
  COMMAND_BAR_DEFAULT_MODEL,
  COMMAND_BAR_MAX_TEXT,
  COMMAND_BAR_MAX_TOOL_CALLS,
  COMMAND_BAR_TIMEOUT_MS,
  COMMAND_MUTATIONS,
  COMMAND_PAGES,
  MODEL_ID,
  TASK_ENGINES,
  TASK_MAX_TEXT,
  TASK_MAX_TITLE,
  BRAIN_MAX_TITLE,
  commandActionSummary,
  type CommandAction,
  type CommandBarEvent,
  type CommandChoices,
  type CommandContextProject,
  type CommandNavigate,
  type Task,
  type TaskEngine,
  type TaskList,
  type TaskStatus,
} from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { claudeKeyEnv, claudeKeySettings, claudeLoginEnv, type ClaudeLaunch } from "./claudeAuth.js";
import { userDataDir } from "./datadir.js";
import { clip, scope } from "./log.js";

/**
 * شريط الأوامر: Claude عبر Agent SDK بنموذج خفيف (Haiku افتراضياً)، **بدون أي أداة مدمجة** (لا Read ولا Write ولا Bash ولا ويب):
 * فقط أدوات SeeWork داخل العملية (خادم MCP في الذاكرة). القراءة تنفّذ فوراً، والتعديل **يُقترح فقط**: الأداة تسجّل بطاقة
 * وترجع للنموذج «اقتراح بانتظار المستخدم»، والتنفيذ الفعلي من الواجهة بأوامر التطبيق الموجودة بعد ضغطة «تنفيذ».
 * الطلب ما يروح لأي مكان غير نداء Claude هذا (ولا Codex)، وما تنحفظ محادثته (persistSession: false).
 */

const log = scope("server");

export const COMMAND_SERVER = "seework";
const mcpName = (t: string) => `mcp__${COMMAND_SERVER}__${t}`;

/** أدوات Claude Code المدمجة كلها ممنوعة صراحة (فوق tools: [] وcanUseTool)، احتياطاً لو تغيّر الافتراضي */
export const BUILTIN_TOOLS = [
  "Agent", "Task", "Bash", "BashOutput", "KillShell", "PowerShell", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "NotebookRead",
  "Glob", "Grep", "LS", "WebFetch", "WebSearch", "TodoWrite", "ExitPlanMode", "AskUserQuestion", "SlashCommand", "Skill", "ListMcpResources", "ReadMcpResource",
] as const;

export interface CommandProjectRef {
  key: string;
  name: string;
  dir: string;
}

export interface CommandBarDeps {
  projects: () => CommandProjectRef[];
  board: (dir: string) => { lists: TaskList[]; tasks: Task[] };
  /** الجلسات: الشغّالة واللي تنتظر قرار */
  sessions: () => { id: string; project: string; engine: string; status: string; title?: string }[];
  /** null = Claude جاهز؛ غيره = سبب «غير مسجّل» */
  signedIn: () => string | null;
  launch: () => ClaudeLaunch;
  /** فحص عنوان API لطريقة المفتاح (null = سليم) */
  endpointProblem: (cwd: string) => Promise<string | null>;
  /** يشغّل النموذج؛ يُستبدل في الاختبارات */
  runModel?: ModelRunner;
  timeoutMs?: number;
  /** ملف إعداد النموذج */
  settingsFile?: string;
}

/** أداة كما يراها النموذج: الاسم والوصف والمدخلات (zod) والمعالج (يرجّع نصاً للنموذج) */
export interface CommandTool {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  mutation: boolean;
  handler: (args: Record<string, unknown>) => Promise<string> | string;
}

export interface ModelInput {
  prompt: string;
  system: string;
  tools: CommandTool[];
  model: string;
  signal: AbortSignal;
  launch: ClaudeLaunch;
  cwd: string;
}
export type ModelRunner = (input: ModelInput) => Promise<string>;

/** حالة طلب واحد: البطاقات والاختيارات والصفحة وعدد الأدوات */
export class CommandRun {
  calls = 0;
  actions: CommandAction[] = [];
  choices?: CommandChoices;
  navigate?: CommandNavigate;
  /** وصل حد الأدوات */
  limited = false;
}

const STOP_AMBIGUOUS = "AMBIGUOUS: the user is now shown clickable choices. Do not guess and do not call more tools. Reply with one short Arabic sentence asking them to pick.";

const norm = (s: string) => s.trim().toLowerCase();

/** مطابقة اسم: تطابق تام (مفتاح/اسم/مجلد) ثم جزئي؛ أكثر من واحد = غامض */
export function matchByName<T>(items: readonly T[], q: string, names: (t: T) => string[]): { one?: T; many: T[] } {
  const n = norm(q);
  if (!n) return items.length === 1 ? { one: items[0], many: [] } : { many: [...items] };
  const exact = items.filter((i) => names(i).some((x) => norm(x) === n));
  if (exact.length === 1) return { one: exact[0], many: [] };
  if (exact.length > 1) return { many: exact };
  const part = items.filter((i) => names(i).some((x) => norm(x).includes(n) || n.includes(norm(x))));
  if (part.length === 1) return { one: part[0], many: [] };
  return { many: part };
}

const baseName = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;

/** الأدوات (v1). القراءة تنفّذ فوراً؛ التعديل يضيف بطاقة فقط */
export function buildTools(deps: CommandBarDeps, run: CommandRun): CommandTool[] {
  const projects = () => deps.projects();
  const ask = (question: string, options: { label: string; value: string }[]) => {
    run.choices = { question, options: options.slice(0, 8) };
    return STOP_AMBIGUOUS;
  };
  /** يحل المشروع أو يعرض اختيارات */
  const project = (q: unknown): CommandProjectRef | string => {
    const all = projects();
    if (!all.length) return "ERROR: no projects are registered in SeeWork.";
    const m = matchByName(all, typeof q === "string" ? q : "", (p) => [p.key, p.name, baseName(p.dir)]);
    if (m.one) return m.one;
    const pool = m.many.length ? m.many : all;
    return ask(m.many.length ? "أي مشروع تقصد؟" : "ما لقيت المشروع؛ اختر واحداً:", pool.map((p) => ({ label: p.name, value: `المشروع: ${p.name}` })));
  };
  const listOf = (lists: TaskList[], q: string, projectName: string): TaskList | string | null => {
    const m = matchByName(lists, q, (l) => [l.name, l.id]);
    if (m.one) return m.one;
    if (m.many.length) return ask("أي قائمة تقصد؟", m.many.map((l) => ({ label: l.name, value: `القائمة: ${l.name} في ${projectName}` })));
    return null;
  };
  const propose = (a: Omit<CommandAction, "id">) => {
    const action = { id: randomUUID(), ...a } as CommandAction;
    run.actions.push(action);
    return `PROPOSED (not executed): ${commandActionSummary(action)}. The user must review it and press «تنفيذ»; you cannot execute it. Mention it briefly.`;
  };
  const engine = z.enum(TASK_ENGINES as unknown as [string, ...string[]]);
  const statuses = ["new", "queued", "blocked", "running", "review", "done", "failed", "stopped"] as const;

  return [
    {
      name: "list_projects",
      description: "List registered SeeWork projects with their task lists and open-task counts.",
      shape: {},
      mutation: false,
      handler: () =>
        JSON.stringify(
          projects().map((p) => {
            const b = deps.board(p.dir);
            return { key: p.key, name: p.name, lists: b.lists.map((l) => l.name), openTasks: b.tasks.filter((t) => t.status !== "done").length };
          }),
        ),
    },
    {
      name: "list_tasks",
      description: "List tasks (id, title, status, engine, list), optionally filtered by project name, status and engine.",
      shape: { project: z.string().optional(), status: z.enum(statuses).optional(), engine: engine.optional() },
      mutation: false,
      handler: (a) => {
        let pool = projects();
        if (a.project) {
          const p = project(a.project);
          if (typeof p === "string") return p;
          pool = [p];
        }
        const out = pool.flatMap((p) => {
          const b = deps.board(p.dir);
          const listName = new Map(b.lists.map((l) => [l.id, l.name]));
          return b.tasks
            .filter((t) => (!a.status || t.status === a.status) && (!a.engine || t.engine === a.engine))
            .map((t) => ({ project: p.name, id: t.id, title: t.title, status: t.status, engine: t.engine, list: listName.get(t.listId) ?? "" }));
        });
        return JSON.stringify(out.slice(0, 50)) + (out.length > 50 ? `\n(${out.length - 50} more not shown)` : "");
      },
    },
    {
      name: "get_status",
      description: "Pending approvals, running sessions and tasks awaiting review.",
      shape: {},
      mutation: false,
      handler: () => {
        const s = deps.sessions();
        const review = projects().flatMap((p) => deps.board(p.dir).tasks.filter((t) => t.status === "review").map((t) => ({ project: p.name, title: t.title })));
        return JSON.stringify({
          pendingApprovals: s.filter((x) => x.status === "awaiting-approval" || x.status === "awaiting-answer"),
          running: s.filter((x) => x.status === "running"),
          awaitingReview: review,
        });
      },
    },
    {
      name: "open_page",
      description: `Open a SeeWork page for the user (runs immediately). page is one of: ${COMMAND_PAGES.join(", ")}. Optional filters: project (name), group (activity group id), q (activity search), session (review session id).`,
      shape: { page: z.enum(COMMAND_PAGES), project: z.string().optional(), group: z.string().optional(), q: z.string().optional(), session: z.string().optional() },
      mutation: false,
      handler: (a) => {
        const nav: CommandNavigate = { page: a.page as CommandNavigate["page"] };
        if (a.project) {
          const p = project(a.project);
          if (typeof p === "string") return p;
          nav.project = p.key;
        }
        if (typeof a.group === "string" && a.group) nav.group = clip(a.group, 40);
        if (typeof a.q === "string" && a.q) nav.q = clip(a.q, 200);
        if (typeof a.session === "string" && a.session) nav.session = clip(a.session, 64);
        run.navigate = nav;
        return `OPENED page ${nav.page}.`;
      },
    },
    {
      name: "search",
      description: "Search project names, list names and task titles.",
      shape: { query: z.string() },
      mutation: false,
      handler: (a) => {
        const n = norm(String(a.query ?? ""));
        if (!n) return "[]";
        const hits: { type: string; project: string; name: string; id?: string; status?: TaskStatus }[] = [];
        for (const p of projects()) {
          if (norm(p.name).includes(n)) hits.push({ type: "project", project: p.name, name: p.name });
          const b = deps.board(p.dir);
          for (const l of b.lists) if (norm(l.name).includes(n)) hits.push({ type: "list", project: p.name, name: l.name });
          for (const t of b.tasks) if (norm(t.title).includes(n)) hits.push({ type: "task", project: p.name, name: t.title, id: t.id, status: t.status });
        }
        return JSON.stringify(hits.slice(0, 20));
      },
    },
    {
      name: "create_task",
      description: "PROPOSE a new task (shown to the user as an editable card; never executed by you). list = list name (new list if it doesn't exist; empty = first list). dependsOn = task ids in the same project.",
      shape: {
        project: z.string(),
        title: z.string(),
        description: z.string().optional(),
        acceptanceCriteria: z.array(z.string()).optional(),
        engine: engine.optional(),
        list: z.string().optional(),
        dependsOn: z.array(z.string()).optional(),
      },
      mutation: true,
      handler: (a) => {
        const p = project(a.project);
        if (typeof p === "string") return p;
        const b = deps.board(p.dir);
        let list = "";
        if (typeof a.list === "string" && a.list.trim()) {
          const l = listOf(b.lists, a.list, p.name);
          if (typeof l === "string") return l;
          list = l ? l.name : clip(a.list.trim(), TASK_MAX_TITLE);
        } else list = b.lists[0]?.name ?? "";
        const ids = new Set(b.tasks.map((t) => t.id));
        return propose({
          kind: "create_task",
          project: p.key,
          title: clip(String(a.title ?? "").trim(), TASK_MAX_TITLE),
          description: clip(String(a.description ?? ""), TASK_MAX_TEXT),
          acceptanceCriteria: (Array.isArray(a.acceptanceCriteria) ? a.acceptanceCriteria : []).map(String).filter(Boolean).slice(0, 20),
          engine: (TASK_ENGINES as readonly unknown[]).includes(a.engine) ? (a.engine as TaskEngine) : "claude-code",
          list,
          dependsOn: (Array.isArray(a.dependsOn) ? a.dependsOn.map(String) : []).filter((d) => ids.has(d)),
        } as Omit<CommandAction, "id">);
      },
    },
    {
      name: "run_task",
      description: "PROPOSE running one task whose status is new (taskId = id or exact title).",
      shape: { taskId: z.string() },
      mutation: true,
      handler: (a) => {
        const q = String(a.taskId ?? "");
        const found = projects().flatMap((p) => deps.board(p.dir).tasks.map((t) => ({ p, t })));
        const byId = found.find((x) => x.t.id === q);
        const m = byId ? { one: byId, many: [] } : matchByName(found, q, (x) => [x.t.title]);
        if (!m.one) {
          if (!m.many.length) return "ERROR: task not found. Use list_tasks or search first.";
          return ask("أي مهمة تقصد؟", m.many.map((x) => ({ label: `${x.t.title} — ${x.p.name}`, value: `المهمة: ${x.t.id}` })));
        }
        if (m.one.t.status !== "new") return `ERROR: only new tasks can run; this one is ${m.one.t.status}.`;
        return propose({ kind: "run_task", project: m.one.p.key, taskId: m.one.t.id, title: m.one.t.title } as Omit<CommandAction, "id">);
      },
    },
    {
      name: "run_list",
      description: "PROPOSE running all new tasks in a list.",
      shape: { project: z.string(), list: z.string() },
      mutation: true,
      handler: (a) => {
        const p = project(a.project);
        if (typeof p === "string") return p;
        const b = deps.board(p.dir);
        const l = listOf(b.lists, String(a.list ?? ""), p.name);
        if (typeof l === "string") return l;
        if (!l) return ask("أي قائمة تقصد؟", b.lists.map((x) => ({ label: x.name, value: `القائمة: ${x.name} في ${p.name}` })));
        const taskIds = b.tasks.filter((t) => t.listId === l.id && t.status === "new").map((t) => t.id);
        if (!taskIds.length) return `ERROR: list «${l.name}» has no new tasks.`;
        return propose({ kind: "run_list", project: p.key, listId: l.id, list: l.name, taskIds } as Omit<CommandAction, "id">);
      },
    },
    {
      name: "start_session",
      description: "PROPOSE starting an agent session in a project. mode: worktree (isolated copy, default) or direct.",
      shape: { project: z.string(), engine: engine.optional(), prompt: z.string(), mode: z.enum(["worktree", "direct"]).optional() },
      mutation: true,
      handler: (a) => {
        const p = project(a.project);
        if (typeof p === "string") return p;
        return propose({
          kind: "start_session",
          project: p.key,
          engine: (TASK_ENGINES as readonly unknown[]).includes(a.engine) ? a.engine : "claude-code",
          prompt: clip(String(a.prompt ?? ""), TASK_MAX_TEXT),
          mode: a.mode === "direct" ? "direct" : "worktree",
        } as Omit<CommandAction, "id">);
      },
    },
    {
      name: "add_brain_doc",
      description: "PROPOSE adding a markdown doc to the project brain. scope: global (all projects) or project (needs project).",
      shape: { scope: z.enum(["global", "project"]), project: z.string().optional(), title: z.string(), content: z.string() },
      mutation: true,
      handler: (a) => {
        let key: string | undefined;
        if (a.scope === "project") {
          const p = project(a.project);
          if (typeof p === "string") return p;
          key = p.key;
        }
        return propose({ kind: "add_brain_doc", scope: a.scope === "project" ? "project" : "global", ...(key ? { project: key } : {}), title: clip(String(a.title ?? "").trim(), BRAIN_MAX_TITLE), content: clip(String(a.content ?? ""), TASK_MAX_TEXT) } as Omit<CommandAction, "id">);
      },
    },
    {
      name: "ask_choice",
      description: "Ask the user to pick one of a few options (clickable) instead of guessing. Each option value is appended to their request.",
      shape: { question: z.string(), options: z.array(z.object({ label: z.string(), value: z.string() })).min(2).max(8) },
      mutation: false,
      handler: (a) => ask(clip(String(a.question ?? ""), 200), (a.options as { label: string; value: string }[]).map((o) => ({ label: clip(o.label, 80), value: clip(o.value, 200) }))),
    },
  ];
}

/** كل أداة: حد الاستدعاءات، وما بعد الاختيارات ما فيه شي */
export function guardTools(tools: CommandTool[], run: CommandRun, max = COMMAND_BAR_MAX_TOOL_CALLS): CommandTool[] {
  return tools.map((t) => ({
    ...t,
    handler: async (args) => {
      if (run.choices) return STOP_AMBIGUOUS;
      if (++run.calls > max) {
        run.limited = true;
        return `ERROR: tool limit (${max}) reached. Stop calling tools and reply now.`;
      }
      try {
        return await t.handler(args ?? {});
      } catch (err) {
        return `ERROR: ${clip((err as Error).message, 200)}`;
      }
    },
  }));
}

export const SYSTEM_PROMPT = `You are the command bar inside SeeWork, a local app that runs coding agents on the user's projects.
Reply in Arabic, in one or two short sentences. Use only the provided tools.
- Read-only tools (list_projects, list_tasks, get_status, search, open_page) run immediately.
- create_task, run_task, run_list, start_session and add_brain_doc only PROPOSE an action card; the user executes it. Never claim something was done.
- If a project, list or task is ambiguous or unknown, do not guess: the tools show the user choices, or call ask_choice.
- You cannot read files, run commands or browse the web.`;

/** الرسالة: السياق (أسماء المشاريع ومفاتيحها وأسماء القوائم والصفحة) ثم الطلب. ما فيه شي من الملفات */
export function buildPrompt(text: string, page: string, projects: CommandContextProject[]): string {
  const lines = projects.map((p) => `- ${p.name} (key: ${p.key}) — lists: ${p.lists.map((l) => l.name).join(", ") || "-"}`);
  return `Current page: ${page}\nProjects:\n${lines.join("\n") || "(none)"}\n\nRequest:\n${text}`;
}

/** خيارات SDK: بدون أدوات مدمجة، وأدوات SeeWork فقط، وبدون إعدادات المستخدم والمشروع، وبدون حفظ المحادثة */
export function sdkOptions(input: ModelInput, abortController: AbortController): Options {
  const server = createSdkMcpServer({
    name: COMMAND_SERVER,
    version: "1.0.0",
    tools: input.tools.map((t) => tool(t.name, t.description, t.shape, async (args) => ({ content: [{ type: "text" as const, text: await t.handler(args as Record<string, unknown>) }] }))),
  });
  const allowed = new Set(input.tools.map((t) => mcpName(t.name)));
  const auth = input.launch;
  return {
    model: input.model,
    cwd: input.cwd,
    systemPrompt: input.system,
    tools: [],
    allowedTools: [...allowed],
    disallowedTools: [...BUILTIN_TOOLS],
    mcpServers: { [COMMAND_SERVER]: server },
    strictMcpConfig: true,
    settingSources: [],
    persistSession: false,
    maxTurns: COMMAND_BAR_MAX_TOOL_CALLS + 2,
    permissionMode: "default",
    abortController,
    canUseTool: async (name) => (allowed.has(name) ? { behavior: "allow" } : { behavior: "deny", message: "Only SeeWork command-bar tools are available." }),
    ...(auth.mode === "apiKey" && auth.key ? { env: claudeKeyEnv(process.env, auth.key), settings: claudeKeySettings() } : auth.mode === "claudeLogin" ? { env: claudeLoginEnv(process.env) } : {}),
  };
}

/** التشغيل الحقيقي: آخر نص من النموذج (نتيجة success أو آخر رسالة نصية) */
export const sdkRunModel: ModelRunner = async (input) => {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  input.signal.addEventListener("abort", onAbort, { once: true });
  let last = "";
  try {
    const q = query({ prompt: input.prompt, options: sdkOptions(input, ctrl) });
    for await (const m of q as AsyncIterable<SDKMessage>) {
      if (m.type === "assistant") {
        const text = (m.message.content as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
        if (text.trim()) last = text;
      } else if (m.type === "result") {
        if (m.subtype === "success" && typeof m.result === "string" && m.result.trim()) last = m.result;
      }
    }
  } finally {
    input.signal.removeEventListener("abort", onAbort);
  }
  return last.trim();
};

class Timeout extends Error {}
class Cancelled extends Error {}

export class CommandBar {
  private readonly deps: CommandBarDeps;
  private readonly running = new Map<string, AbortController>();
  private model: string;
  private readonly file: string;

  constructor(deps: CommandBarDeps) {
    this.deps = deps;
    this.file = deps.settingsFile ?? path.join(userDataDir(), "command-bar.json");
    this.model = this.readModel();
  }

  private readModel(): string {
    try {
      const m = (JSON.parse(readFileSync(this.file, "utf8")) as { model?: unknown }).model;
      return typeof m === "string" && MODEL_ID.test(m) ? m : COMMAND_BAR_DEFAULT_MODEL;
    } catch {
      return COMMAND_BAR_DEFAULT_MODEL;
    }
  }

  getModel() {
    return this.model;
  }

  setModel(model: unknown): string {
    if (typeof model !== "string" || !MODEL_ID.test(model)) throw new Error("اسم النموذج غير صالح.");
    this.model = model;
    mkdirSync(path.dirname(this.file), { recursive: true });
    atomicWriteFileSync(this.file, JSON.stringify({ model }));
    return model;
  }

  cancel(reqId: string) {
    this.running.get(reqId)?.abort(new Cancelled());
  }

  /** المشاريع وقوائمها (للسياق وللبطاقات) */
  context(): CommandContextProject[] {
    return this.deps.projects().map((p) => ({ key: p.key, name: p.name, dir: p.dir, lists: this.deps.board(p.dir).lists.map((l) => ({ id: l.id, name: l.name })) }));
  }

  /** طلب واحد → حدث النتيجة. ما يرمي: كل فشل يرجع كحالة */
  async ask(reqId: string, rawText: unknown, rawPage: unknown): Promise<CommandBarEvent> {
    const base = { type: "command-bar" as const, reqId };
    const text = typeof rawText === "string" ? rawText.trim() : "";
    if (!text) return { ...base, state: "error", error: "اكتب طلبك أولاً." };
    if (text.length > COMMAND_BAR_MAX_TEXT) return { ...base, state: "error", error: `الطلب أطول من ${COMMAND_BAR_MAX_TEXT} حرف.` };
    const page = typeof rawPage === "string" && (COMMAND_PAGES as readonly string[]).includes(rawPage) ? rawPage : "overview";
    const notSigned = this.deps.signedIn();
    if (notSigned) return { ...base, state: "not-signed-in", error: notSigned };
    const cwd = path.join(userDataDir(), "command-bar");
    mkdirSync(cwd, { recursive: true });
    const endpoint = await this.deps.endpointProblem(cwd);
    if (endpoint) return { ...base, state: "error", error: endpoint };

    const run = new CommandRun();
    const projects = this.context();
    const ctrl = new AbortController();
    this.running.set(reqId, ctrl);
    const timer = setTimeout(() => ctrl.abort(new Timeout()), this.deps.timeoutMs ?? COMMAND_BAR_TIMEOUT_MS);
    const runModel = this.deps.runModel ?? sdkRunModel;
    try {
      const work = runModel({ prompt: buildPrompt(text, page, projects), system: SYSTEM_PROMPT, tools: guardTools(buildTools(this.deps, run), run), model: this.model, signal: ctrl.signal, launch: this.deps.launch(), cwd });
      // المهلة والإلغاء يحسمون حتى لو المشغّل ما احترم الإشارة
      const aborted = new Promise<never>((_, reject) => ctrl.signal.addEventListener("abort", () => reject(ctrl.signal.reason), { once: true }));
      const reply = await Promise.race([work, aborted]);
      const ev: CommandBarEvent = {
        ...base,
        state: "done",
        reply: clip(reply || (run.actions.length ? "جهّزت لك اقتراحاً؛ راجعه واضغط «تنفيذ»." : run.choices ? run.choices.question : "تم."), 2000),
        ...(run.actions.length ? { actions: run.actions, projects } : {}),
        ...(run.choices ? { choices: run.choices } : {}),
        ...(run.navigate ? { navigate: run.navigate } : {}),
      };
      return ev;
    } catch (err) {
      const reason = ctrl.signal.reason;
      if (reason instanceof Timeout) return { ...base, state: "timeout", error: `ما رد Claude خلال ${Math.round((this.deps.timeoutMs ?? COMMAND_BAR_TIMEOUT_MS) / 1000)} ثانية. جرّب طلباً أقصر.` };
      if (reason instanceof Cancelled) return { ...base, state: "cancelled" };
      log.warn("فشل طلب شريط الأوامر", { data: { reason: clip((err as Error).message, 200) } });
      return { ...base, state: "error", error: clip((err as Error).message || "تعذّر الاتصال بـ Claude.", 300) };
    } finally {
      clearTimeout(timer);
      this.running.delete(reqId);
    }
  }
}

/** للسجل: الإجراء كما نفّذه المستخدم (بدون المعرّف)؛ null لو الشكل غير معروف */
export function outcomeRecord(action: unknown): { kind: string; summary: string; values: string; project?: string } | null {
  const a = action as CommandAction | null;
  if (!a || typeof a !== "object" || !(COMMAND_MUTATIONS as readonly unknown[]).includes(a.kind)) return null;
  let summary: string;
  try {
    summary = commandActionSummary(a);
  } catch {
    return null;
  }
  const { id: _id, ...values } = a;
  return { kind: a.kind, summary: clip(summary, 300), values: clip(JSON.stringify(values), 2000), ...("project" in a && typeof a.project === "string" ? { project: clip(a.project, 64) } : {}) };
}
