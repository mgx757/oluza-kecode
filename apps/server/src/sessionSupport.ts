import { existsSync, mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_MODEL, ENGINES, MAX_ATTACHMENT_BYTES, MAX_PLAN_CHARS, MODEL_ID, SHELL_TOOLS, type Attachment, type Engine, type HistoryEvent, type UsageTotals } from "@kecode/shared";
import { userDataDir } from "./datadir.js";
import type { EngineUsage, SavedAttachment } from "./engines/types.js";

/** نصوص الجلسة ودوال صغيرة بدون حالة (انفصلت من session.ts) */

const engineFailures = new WeakSet<Error>();

/** Tag errors for the UI while preserving the original error and rejection. */
export function markEngineFailure<T>(error: T): T {
  if (error instanceof Error) engineFailures.add(error);
  return error;
}

export function isEngineFailure(error: unknown): boolean {
  return error instanceof Error && engineFailures.has(error);
}

export const isShell = (tool: string) => (SHELL_TOOLS as readonly string[]).includes(tool);

/** يظهر لما الجلسة ما تقدر تشتغل لأن نسختها انتهت أو انحذفت */
export const WORKSPACE_MISSING_MESSAGE = "نسخة هذه الجلسة (worktree) انحذفت من برا Kecode، فالجلسة ما تقدر تشتغل. تقدر تحذفها من القائمة.";
export const WORKSPACE_ENDED_MESSAGE = "اندمجت تغييرات هذي الجلسة وانحذفت نسختها. أرسل رسالة وتنفتح لها نسخة جديدة.";
/** نسخة انتهت بغير الدمج: جلسات انحفظت قبل توحيد الحذف بحالة discarded («حذف النسخة» القديم) */
export const WORKSPACE_GONE_MESSAGE = "انتهت نسخة هذه الجلسة (worktree)، فالجلسة ما تقدر تشتغل. افتح جلسة جديدة للمتابعة، أو احذفها من القائمة.";
export const DELETE_FAILED_MESSAGE = "تعذّر حذف هذه الجلسة وتوقّف وكيلها؛ أعد محاولة الحذف من القائمة.";

/** الملف المستهدف إن وُجد في مدخلات الأداة (نصّ فقط) */
export function targetFile(input: Record<string, unknown>): string | undefined {
  const f = input.file_path ?? input.notebook_path ?? input.path;
  return typeof f === "string" ? f : undefined;
}

/** ينتظر الوعد حتى مهلة؛ بعدها يرمي رسالة عربية (الوعد الأصلي يكمل وحده) */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}

/** يظهر في سجل جلسة كان فيها دور شغّال لما توقف الخادم */
export const INTERRUPTED_NOTICE = "انقطع الدور بسبب إعادة تشغيل الخادم.";
/** يظهر لما المحرّك ما لقى جلسته السابقة وبدأ جلسة جديدة */
export const RESUME_FAILED_NOTICE =
  "ذاكرة المحادثة السابقة ما انحفظت عند المحرّك، فبدأت جلسة جديدة في نفس المجلد. السجل المعروض هنا باقي، لكن المحرّك ما يتذكّر ما قبل هذا السطر.";

/** تغيّرت الثقة وعملية المحرّك شغّالة بالإعدادات القديمة (يجي معه زر «إعادة التشغيل الآن») */
export const TRUST_CHANGED_RUNNING_NOTICE = "تغيّرت إعدادات الثقة بهذا المجلد. تنطبق من التشغيل الجاي لـ Claude، أو أعد تشغيله الآن (المحادثة تكمل بنفس الذاكرة).";
export const TRUST_CHANGED_IDLE_NOTICE = "تغيّرت إعدادات الثقة بهذا المجلد، وتنطبق من رسالتك الجاية.";
export const ENGINE_RESTARTED_NOTICE = "أُعيد تشغيل Claude. الرسالة الجاية تشتغل بإعدادات المشروع الجديدة وبنفس المحادثة.";
/** نفس سطور الثقة باسم محرّك الجلسة (النص الأصلي مكتوب لـ Claude) */
export const forEngine = (text: string, engine: Engine) => (engine === "claude-code" ? text : text.replace("Claude", ENGINES.find((e) => e.id === engine)?.label ?? engine));

/** default أو فاضي = بدون نموذج محدد؛ غير كذا لازم يكون بشكل معرّف نموذج */
export function normalizeModel(model: unknown): string | undefined {
  if (model === undefined || model === null || model === "" || model === DEFAULT_MODEL) return undefined;
  if (typeof model !== "string" || !MODEL_ID.test(model)) throw new Error("اسم النموذج غير صالح.");
  return model;
}

export const uploadsDirFor = (sessionId: string) => path.join(userDataDir(), "uploads", sessionId);

/** يحفظ مرفقات الرسالة في مجلد مرفقات الجلسة؛ planText: تخطيط Codex يحتاج نص الملف نفسه (UTF-8، بحد التخطيط) */
export async function saveAttachments(uploadsDir: string, attachments: Attachment[], planText: () => boolean): Promise<SavedAttachment[]> {
  if (!attachments.length) return [];
  mkdirSync(uploadsDir, { recursive: true });
  const saved: SavedAttachment[] = [];
  for (const a of attachments) {
    const data = Buffer.from(a.dataBase64, "base64");
    if (data.length > MAX_ATTACHMENT_BYTES) throw new Error(`الملف ${a.name} أكبر من الحد المسموح`);
    let text: string | undefined;
    if (planText() && !a.mime.startsWith("image/")) {
      if (data.length > MAX_PLAN_CHARS || data.includes(0)) throw new Error("أرفق صورة أو ملفاً نصياً بحجم 64 كيلوبايت أو أقل للتخطيط.");
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); }
      catch { throw new Error("ملف التخطيط النصي يحتاج ترميز UTF-8."); }
    }
    // نأخذ اسم الملف فقط وننظفه، حتى ما يقدر اسم مثل ../../x يكتب خارج مجلد المرفقات
    const safe = path.basename(a.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") || "file";
    const target = path.join(uploadsDir, `${Date.now().toString(36)}-${safe}`);
    await writeFile(target, data);
    saved.push({ name: a.name, mime: a.mime, path: target, ...(text !== undefined ? { text } : {}) });
  }
  return saved;
}

/**
 * المرفق اللي ما عاد موجوداً على القرص (مثلاً مرفقات قديمة كانت في %TEMP% ونظّفها النظام)
 * نعلّمه missing حتى تعرض الواجهة "المرفق غير متوفر" بدل ما توحي إنه موجود.
 */
export function markMissingFiles(e: HistoryEvent): HistoryEvent {
  if (e.type !== "user-text" || !e.files?.length) return e;
  return { ...e, files: e.files.map((f) => (existsSync(f.path) ? f : { ...f, missing: true })) };
}

/** يجمع الاستخدام المحفوظ مع ما بلّغ عنه المحوّل في هذا التشغيل؛ التكلفة تبقى غير معرّفة إذا ما عندنا ولا قيمة */
export function addUsage(base: UsageTotals, e: EngineUsage): UsageTotals {
  return {
    inputTokens: base.inputTokens + (e.inputTokens ?? 0),
    outputTokens: base.outputTokens + (e.outputTokens ?? 0),
    cacheReadTokens: base.cacheReadTokens + (e.cacheReadTokens ?? 0),
    cacheCreationTokens: base.cacheCreationTokens + (e.cacheCreationTokens ?? 0),
    costUsd: base.costUsd === undefined && e.costUsd === undefined ? undefined : (base.costUsd ?? 0) + (e.costUsd ?? 0),
  };
}

/** نتجاهل الحقول غير المعرّفة حتى ما تمسح القيم السابقة عند الدمج */
export function definedOnly<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
