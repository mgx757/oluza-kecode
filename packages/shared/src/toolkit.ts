export type ToolkitKind = "skill" | "agent" | "command" | "mcp" | "plugin";
export type ToolkitScope = "user" | "project";
/** شي مركّب للمحرّكات من ملفاتها (toolkit.ts) */
export interface ToolkitItem {
  kind: ToolkitKind;
  name: string;
  /** المحرّك اللي يقراه */
  engine: "claude-code" | "codex";
  scope: ToolkitScope;
  /** الملف اللي معرّف فيه */
  file: string;
  description?: string;
  model?: string;
  /** إضافة أو خادم مطفّي */
  off?: true;
  /** خادم MCP مضاف من SeeWork: يشتغل مع Claude وCodex، وينحذف ويتطفّى من الصفحة */
  own?: true;
  /** في إعداد Claude العادي بس، فما يشتغل داخل SeeWork */
  outside?: true;
}

export type ToolkitEditable = "skill" | "agent" | "command";
/** إنشاء (بدون file)، أو تعديل ملف من القائمة (file وhash من toolkit-file) */
export interface ToolkitDraft {
  kind: ToolkitEditable;
  engine: "claude-code" | "codex";
  scope: ToolkitScope;
  /** مجلد المشروع المختار في الصفحة */
  dir?: string;
  name: string;
  description: string;
  model?: string;
  body: string;
  file?: string;
  hash?: string;
}
export interface ToolkitFile {
  file: string;
  description: string;
  model: string;
  body: string;
  hash: string;
}

/** خادم MCP جديد: url (ومعه token) أو command (ومعه env: سطر KEY=VALUE لكل متغيّر) */
export interface McpDraft {
  name: string;
  url?: string;
  token?: string;
  command?: string;
  env?: string;
}

/** تطبيقات تنربط بتسجيل دخول من المتصفح (connectors.ts). setup = خطوة في حساب المستخدم أول مرة: عميل Google (واحد لكل خدماته)، أو تطبيق Slack، أو توكن */
export const APP_CONNECTORS = [
  { id: "google", label: "Google Drive", setup: "google" },
  { id: "google-docs", label: "Google Docs", setup: "google" },
  { id: "google-calendar", label: "Google Calendar", setup: "google" },
  { id: "gmail", label: "Gmail", setup: "google" },
  { id: "github", label: "GitHub", setup: "token" },
  { id: "slack", label: "Slack", setup: "slack" },
  { id: "dropbox", label: "Dropbox" },
  { id: "canva", label: "Canva" },
  { id: "notion", label: "Notion" },
  { id: "linear", label: "Linear" },
  { id: "supabase", label: "Supabase" },
  { id: "vercel", label: "Vercel" },
  { id: "lovable", label: "Lovable" },
  { id: "wordpress", label: "WordPress.com" },
  { id: "elevenlabs", label: "ElevenLabs" },
  { id: "heygen", label: "HeyGen" },
  { id: "higgsfield", label: "Higgsfield" },
  { id: "desktop-commander", label: "Remote Desktop Commander" },
] as const satisfies readonly { id: string; label: string; setup?: "google" | "slack" | "token" }[];
/** صلاحيات تطبيق Slack الداخلي: البحث والقراءة والإرسال باسم المستخدم. الواجهة تكتبها في تعريف التطبيق الجاهز */
export const SLACK_SCOPES = ["search:read.public", "search:read.private", "search:read.files", "search:read.users", "channels:history", "groups:history", "im:history", "chat:write", "canvases:read", "canvases:write", "users:read"] as const;
/** تعليمات المشروع اللي يقراها الوكيل مع كل محادثة: ملف لـ Claude، وملف لباقي الوكلاء */
export const INSTRUCTION_FILES = ["CLAUDE.md", "AGENTS.md"] as const;
export interface InstructionFile {
  name: (typeof INSTRUCTION_FILES)[number];
  text: string;
  /** بصمته وقت القراءة؛ بدونها = الملف مو موجود */
  hash?: string;
}

/** أطول تسجيل من المايك */
export const MAX_VOICE_SECONDS = 180;
/** تحويل الصوت لنص على الجهاز (voice.ts) */
export const VOICE_MODELS = ["fast", "accurate"] as const;
export type VoiceModel = (typeof VOICE_MODELS)[number];
export type VoiceState =
  | { state: "unsupported" }
  | {
      /** ready = فيه نموذج جاهز، حتى لو الثاني قاعد ينزل */
      state: "missing" | "ready" | "installing";
      /** اللي يحوّل الكلام الحين */
      model: VoiceModel;
      /** bytes = كم باقي ينزل عشان يشتغل (مع البرنامج لو ما نزل) */
      models: Record<VoiceModel, { installed: boolean; bytes: number }>;
      download?: { model: VoiceModel; percent: number };
      error?: string;
    };

export type AppConnectorId = (typeof APP_CONNECTORS)[number]["id"];
export interface AppConnectorState {
  id: AppConnectorId;
  state: "off" | "waiting" | "on" | "expired";
  /** رابط الدخول وقت الانتظار */
  url?: string;
  error?: string;
}

export type SkillSource = "project" | "user" | "plugin" | "managed" | "system" | "mcp" | "unknown";

/** أوامر ينفّذها SeeWork بنفسه (الواجهة تنفّذها، ولا تنرسل للمحرّك). أوامر المحرّك بنفس الأسماء تُخفى من قائمته */
export type SeeWorkCommandName = "clear" | "model" | "usage" | "memory" | "checks" | "pr" | "export" | "settings" | "help";

export const SEEWORK_COMMANDS: readonly { name: SeeWorkCommandName; description: string; descriptionEn: string; aliases?: string[] }[] = [
  { name: "clear", description: "جلسة جديدة في المجلد نفسه (والنسخة نفسها)، وتبقى القديمة في القائمة", descriptionEn: "New session in the same folder (and the same copy); the old one stays in the list", aliases: ["new", "reset"] },
  { name: "model", description: "اختيار النموذج للرسائل التالية", descriptionEn: "Choose the model for the next messages" },
  { name: "usage", description: "التكلفة: الجلسة والمشروع واليوم والأسبوع", descriptionEn: "Cost: session, project, today and this week", aliases: ["cost", "stats"] },
  { name: "memory", description: "ذاكرة المشروع والذاكرة العامة: القرارات والقواعد والملاحظات", descriptionEn: "Project and general memory: decisions, conventions and notes", aliases: ["remember"] },
  { name: "checks", description: "فحوص المشروع: الأوامر (مثل الاختبارات) وتشغيلها التلقائي", descriptionEn: "Project checks: the commands (like tests) and running them automatically", aliases: ["check"] },
  { name: "pr", description: "مراجعة أي طلب دمج (PR) على GitHub برابطه", descriptionEn: "Review any GitHub pull request by its link" },
  { name: "export", description: "تصدير المحادثة: ملخص أو كاملة، كملف Markdown أو HTML", descriptionEn: "Export the chat: a summary or all of it, as a Markdown or HTML file" },
  { name: "settings", description: "فتح الإعدادات", descriptionEn: "Open settings" },
  { name: "help", description: "كل الأوامر مع وصفها", descriptionEn: "All commands with their descriptions" },
];
