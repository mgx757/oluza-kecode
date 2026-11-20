/**
 * مكتبة المهارات (Skills): قراءة فقط. الخادم يكتشف ملفات SKILL.md من المجلدات المعروفة ويرسل ملخصاً،
 * والتفاصيل (النص والملفات) تُطلب لكل مهارة بمعرّفها؛ الواجهة ما ترسل مسارات أبداً.
 */
import type { Engine } from "./index.js";

/** أقصى حجم لملف SKILL.md */
export const SKILL_MAX_BYTES = 256 * 1024;

export type SkillSource = "enterprise" | "user" | "account" | "project" | "plugin";
export const SKILL_SOURCE_LABEL: Record<SkillSource, string> = { enterprise: "المؤسسة", user: "شخصي", account: "الحساب", project: "مشروع", plugin: "إضافة" };
/** مساحة اسم مهارات حساب claude.ai (synced) */
export const ACCOUNT_NAMESPACE = "anthropic-skills";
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
  /** اسم الإضافة (مهارات الإضافات فقط): الاستدعاء /<plugin>:<skill> */
  plugin?: string;
  /** مهارة مشروع داخل مجلد فرعي (apps/web مثلاً): الاستدعاء /<subdir>:<skill> */
  subdir?: string;
  /** disable-model-invocation: true → يستدعيها المستخدم يدوياً فقط */
  manualOnly?: boolean;
  /** مجلد المهارة (يُعرض LTR) */
  path: string;
  /** كل الملفات في مجلد المهارة، بما فيها SKILL.md */
  fileCount: number;
  /** آخر تعديل لملف SKILL.md (ملي ثانية) للترتيب */
  updatedAt?: number;
  /** نص الاستدعاء اللي يُدرج في الرسالة: /name لـ Claude و$name لـ Codex. مهارة الحساب المتغطّاة: /anthropic-skills:name لأنها الصيغة اللي تشتغل فعلاً */
  invoke: string;
  /** صيغ ثانية تشغّل نفس المهارة (مهارة الحساب بدون تعارض: /anthropic-skills:name بجانب /name) */
  aliases?: string[];
  /** مهارة حساب غطّتها مهارة بنفس الاسم (مؤسسة/شخصي/مشروع): ما تشتغل بالاسم المجرّد */
  shadowed?: boolean;
  /** سبب تعذّر قراءتها (حجم كبير، رابط خارج المجلد…) */
  error?: string;
  /** نفس الاسم موجود في مصادر ثانية لنفس المحرّك */
  duplicate?: {
    count: number;
    /** true = اللي يحمّلها Claude أولاً، false = تتغطّى، بدون قيمة = ما فيه ترتيب */
    first?: boolean;
    /** مصدر النسخة الفائزة (لما يكون فيه ترتيب) */
    winner?: SkillSource;
  };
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

export const SKILLS_DOCS_URL = "https://code.claude.com/docs/en/skills";
