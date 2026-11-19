/**
 * شريط الأوامر (✦ في الشريط العلوي): المستخدم يكتب طلباً، وClaude (عبر Agent SDK، بدون أدوات Claude Code المدمجة)
 * يرد بنص قصير وبطاقات إجراءات مقترحة. الإجراءات اللي تغيّر شي ما ينفّذها النموذج أبداً: تنفّذ بضغطة «تنفيذ» من
 * المستخدم عبر أوامر التطبيق الموجودة (task-save، task-run، start-session، brain-save) بنفس التحقق والموافقات.
 */
import type { BrainScope, Isolation, TaskEngine } from "./index.js";

/** النموذج الافتراضي للشريط (يتغيّر من قائمة الشريط) */
export const COMMAND_BAR_DEFAULT_MODEL = "haiku";
export const COMMAND_BAR_MODELS: readonly { id: string; label: string }[] = [
  { id: "haiku", label: "Haiku" },
  { id: "sonnet", label: "Sonnet" },
  { id: "opus", label: "Opus" },
];
/** أقصى عدد استدعاءات أدوات للطلب الواحد */
export const COMMAND_BAR_MAX_TOOL_CALLS = 6;
/** مهلة الطلب الواحد */
export const COMMAND_BAR_TIMEOUT_MS = 30_000;
/** أقصى طول للطلب */
export const COMMAND_BAR_MAX_TEXT = 2_000;
/** آخر الأوامر المحفوظة في الواجهة */
export const COMMAND_BAR_RECENT = 10;

/** الصفحات اللي يقدر open_page يفتحها (نفس PageId في الواجهة) */
export const COMMAND_PAGES = ["overview", "projects", "workspace", "chats", "tasks", "review", "brain", "skills", "agents", "activity", "settings"] as const;
export type CommandPage = (typeof COMMAND_PAGES)[number];

/** صفحة يفتحها open_page: الصفحة ومرشّحاتها (project = مفتاح المشروع، group/q لمرشّحات النشاط) */
export interface CommandNavigate {
  page: CommandPage;
  project?: string;
  group?: string;
  q?: string;
  session?: string;
}

/** إجراء مقترح (بطاقة). project = مفتاح المشروع في السجل؛ الخادم يحل الأسماء قبل ما يرجّعه */
export type CommandAction =
  | {
      id: string;
      kind: "create_task";
      project: string;
      title: string;
      description: string;
      acceptanceCriteria: string[];
      engine: TaskEngine;
      /** اسم القائمة؛ لو مو موجودة تنشأ (newList). فاضي = أول قائمة */
      list: string;
      /** معرّفات مهام نفس المشروع */
      dependsOn: string[];
    }
  | { id: string; kind: "run_task"; project: string; taskId: string; title: string }
  | { id: string; kind: "run_list"; project: string; listId: string; list: string; /** المهام الجديدة وقت الاقتراح */ taskIds: string[] }
  | { id: string; kind: "start_session"; project: string; engine: TaskEngine; prompt: string; mode: Isolation }
  | { id: string; kind: "add_brain_doc"; scope: BrainScope; project?: string; title: string; content: string };

export type CommandActionKind = CommandAction["kind"];
export const COMMAND_MUTATIONS: readonly CommandActionKind[] = ["create_task", "run_task", "run_list", "start_session", "add_brain_doc"];

export const COMMAND_ACTION_LABEL: Record<CommandActionKind, string> = {
  create_task: "مهمة جديدة",
  run_task: "تشغيل مهمة",
  run_list: "تشغيل قائمة",
  start_session: "جلسة جديدة",
  add_brain_doc: "وثيقة في عقل المشروع",
};

/** سؤال توضيح باختيارات قابلة للنقر (مشروع أو قائمة غامضة)؛ النقر يعيد الطلب مع الاختيار */
export interface CommandChoices {
  question: string;
  /** label للعرض، value يُلحق بالطلب */
  options: { label: string; value: string }[];
}

/** ما تحتاجه البطاقات للتعديل: المشاريع وقوائمها */
export interface CommandContextProject {
  key: string;
  name: string;
  dir: string;
  lists: { id: string; name: string }[];
}

export type CommandBarState = "running" | "done" | "error" | "not-signed-in" | "timeout" | "cancelled";

export type CommandBarEvent = {
  type: "command-bar";
  reqId: string;
  state: CommandBarState;
  reply?: string;
  actions?: CommandAction[];
  choices?: CommandChoices;
  navigate?: CommandNavigate;
  projects?: CommandContextProject[];
  error?: string;
};

/** ملخص سطر واحد للإجراء (للسجل والبطاقة) */
export function commandActionSummary(a: CommandAction): string {
  switch (a.kind) {
    case "create_task":
      return `مهمة جديدة «${a.title}»`;
    case "run_task":
      return `تشغيل «${a.title}»`;
    case "run_list":
      return `تشغيل القائمة «${a.list}» (${a.taskIds.length} مهمة)`;
    case "start_session":
      return `جلسة ${a.engine === "codex" ? "Codex" : "Claude"} جديدة`;
    case "add_brain_doc":
      return `وثيقة «${a.title}» (${a.scope === "global" ? "عامة" : "المشروع"})`;
  }
}
