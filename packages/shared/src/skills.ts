/**
 * مكتبة المهارات (Skills): قراءة فقط. الخادم يكتشف ملفات SKILL.md من المجلدات المعروفة ويرسل ملخصاً،
 * والتفاصيل (النص والملفات) تُطلب لكل مهارة بمعرّفها؛ الواجهة ما ترسل مسارات أبداً.
 */
import type { Engine } from "./index.js";

/** أقصى حجم لملف SKILL.md */
export const SKILL_MAX_BYTES = 256 * 1024;

export type SkillSource = "user" | "project" | "plugin";
export const SKILL_SOURCE_LABEL: Record<SkillSource, string> = { user: "شخصي", project: "مشروع", plugin: "إضافة" };
export type SkillEngine = Extract<Engine, "claude-code" | "codex">;

export interface SkillEntry {
  /** معرّف ثابت من المسار الحقيقي؛ كل أوامر التفاصيل تستخدمه */
  id: string;
  /** من frontmatter (أو اسم المجلد) */
  name: string;
  dirName: string;
  description: string;
  source: SkillSource;
  engine: SkillEngine;
  project?: { key: string; name: string };
  /** اسم الإضافة (مهارات الإضافات فقط) */
  plugin?: string;
  /** مجلد المهارة (يُعرض LTR) */
  path: string;
  /** كل الملفات في مجلد المهارة، بما فيها SKILL.md */
  fileCount: number;
  /** نص الاستدعاء اللي يُدرج في الرسالة: /name لـ Claude و$name لـ Codex */
  invoke: string;
  /** سبب تعذّر قراءتها (حجم كبير، رابط خارج المجلد…) */
  error?: string;
  /** نفس الاسم موجود في مصادر ثانية لنفس المحرّك */
  duplicate?: { count: number; /** true = اللي يحمّله Claude Code أولاً، false = يتغطّى، بدون قيمة = ما فيه ترتيب */ first?: boolean };
}

export interface SkillRoot {
  label: string;
  path: string;
  exists: boolean;
}

export interface SkillDetail {
  id: string;
  /** نص SKILL.md بدون الـ frontmatter */
  body: string;
  /** كل حقول frontmatter كما هي (الاسم والوصف أول شي) */
  frontmatter: [string, string][];
  files: { name: string; size: number }[];
  path: string;
  file: string;
  error?: string;
}

/** نص الاستدعاء حسب المحرّك */
export function skillInvoke(engine: SkillEngine, name: string, plugin?: string): string {
  if (engine === "codex") return `$${name}`;
  return `/${plugin ? `${plugin}:` : ""}${name}`;
}

export const SKILLS_DOCS_URL = "https://docs.claude.com/en/docs/claude-code/skills";
