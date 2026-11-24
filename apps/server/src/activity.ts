import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * سجل النشاط: سطر JSON لكل حدث في <مجلد البيانات>/activity.jsonl (إضافة فقط).
 * يكتب فيه: تغيّر وثائق العقل، وتغيّر حالة المهام، وكل موافقة تلقائية في وضع «محمي».
 * فشل الكتابة ما يوقف شي: يُسجَّل تحذير ونكمل.
 */

const log = scope("project");

export const activityFile = () => path.join(userDataDir(), "activity.jsonl");

export type ActivityEvent =
  | { type: "brain-changed"; scope: "global" | "project"; project?: string; added: string[]; removed: string[]; changed: string[] }
  | { type: "task-status"; project: string; taskId: string; title: string; from: string | null; to: string; sessionId?: string; reason?: string }
  /** مهمة تنتظر اعتماديات (لما تدخل الانتظار، أو لما تفشل/تتوقف اعتمادية وهي تنتظرها: reason) */
  | { type: "task-blocked"; project: string; taskId: string; title: string; waitingOn: { id: string; title: string; status: string }[]; reason?: string }
  /** اكتملت كل اعتماديات مهمة منتظرة فدخلت الطابور؛ by = المهمة اللي اعتمادها فك الانتظار */
  | { type: "task-unblocked"; project: string; taskId: string; title: string; by?: string }
  /** «إعادة المحاولة» لمهمة فاشلة أو متوقفة؛ attempt = رقم التشغيل الجاي */
  | { type: "task-retry"; project: string; taskId: string; title: string; from: string; attempt: number }
  /** «إنشاء خطة»: المخطّط رجّع خطة صالحة (مسودة، ما انحفظ منها شي)؛ goal مقصوص */
  | { type: "plan-created"; project: string; planId: string; engine: string; defaultEngine: string; goal: string; tasks: number }
  /** «اعتماد الخطة»: انضافت المهام «جديدة» في القائمة listId */
  | { type: "plan-approved"; project: string; planId: string; listId: string; taskIds: string[] }
  /** المسودة انتركت (أو أُلغي المخطّط قبل ما يخلص: tasks = 0) */
  | { type: "plan-discarded"; project: string; planId: string; tasks: number }
  /** موعد مجدول لمشروع: slot = وقت الموعد؛ missed = فات والخادم مطفي (ما شُغّل)؛ tasks = كم مهمة دخلت الطابور */
  | { type: "schedule-run"; project: string; listId: string; slot: number; result: "started" | "skipped" | "failed" | "missed"; reason?: string; tasks?: number }
  /** استيراد مستودع من GitHub (نسخ بـ gh): المستودع والمجلد والنتيجة */
  | { type: "github-import"; repo: string; folder: string; result: "cloned" | "failed" | "cancelled"; reason?: string }
  /** نسخة مُدارة لمشروع عن بعد (<مجلد البيانات>/repos) */
  | { type: "managed-clone"; project?: string; repo: string; folder: string; result: "cloned" | "failed" | "cancelled"; reason?: string }
  /** جلب النسخة المُدارة قبل جلسة جديدة: behind = كم commit كانت متأخرة، forwarded = تقدّمت للأحدث */
  | { type: "managed-fetch"; project: string; repo: string; result: "updated" | "failed"; behind?: number; forwarded?: boolean; reason?: string }
  /** نقل النسخة المُدارة لمجلد المستخدم (نفس المفتاح والعقل والمهام) */
  | { type: "managed-move"; project: string; repo: string; from: string; to: string; result: "moved" | "failed"; reason?: string }
  /** حذف النسخة المُدارة: auto = الحذف التلقائي للنسخ غير المستخدمة؛ blocked = ما انحذفت والأسباب */
  | { type: "managed-cleanup"; project: string; repo: string; folder: string; by: "auto" | "user"; result: "deleted" | "blocked" | "failed"; reasons?: string[] }
  /** حفظ يدوي من محرر مساحة العمل: الجذر (مسار المشروع أو النسخة) والملف النسبي، والجلسة لو الجذر نسختها */
  /** طرفية انفتحت أو انغلقت: المجلد فقط (بدون أي أمر أو مخرجات) */
  | { type: "terminal-opened" | "terminal-closed"; root: string; sessionId?: string }
  /** إعادة تسمية جلسة من الواجهة */
  | { type: "session-renamed"; sessionId: string; from: string; to: string }
  | { type: "manual-edit"; root: string; file: string; sessionId?: string }
  /** قرار المراجعة مع الملاحظة وبصمة الـ diff اللي انراجع */
  | { type: "review-decision"; project: string; sessionId: string; taskId?: string; decision: "approved" | "changes-requested" | "rejected"; note: string; diffHash: string }
  /** الـ diff تغيّر بعد القرار فرجعت المراجعة «بانتظار المراجعة» */
  | { type: "review-invalidated"; project: string; sessionId: string; taskId?: string; decision: string; reviewedHash: string; diffHash: string }
  /** «تشغيل الفحوص»: الأوامر ونتائجها (بدون المخرجات) */
  | { type: "review-checks"; project: string; sessionId: string; diffHash: string; results: { command: string; required: boolean; exitCode: number | null; durationMs: number }[] }
  /** دمج من المراجعة تم: الهدف ومكان الدمج والـ commit، وafterConflicts لو اكتمل بعد حل تعارض */
  | { type: "merge-done"; project: string; sessionId: string; taskId?: string; target: string; where: "project" | "temp"; commit: string; diffHash: string; afterConflicts?: boolean }
  /** الدمج وقف بتعارضات (يبقى معلّقاً) */
  | { type: "merge-conflicts"; project: string; sessionId: string; taskId?: string; target: string; where: "project" | "temp"; files: string[] }
  /** الدمج المعلّق انلغى: by = user («إلغاء الدمج») أو external (انتهى من برا SeeWork)؛ problem لو ما رجع كل شي */
  | { type: "merge-aborted"; project: string; sessionId: string; taskId?: string; target: string; where: "project" | "temp"; by: "user" | "external"; problem?: string }
  /** «رفع الفرع وفتح PR»: الرابط، أو السبب لو فشل */
  | { type: "review-pr"; project: string; sessionId: string; taskId?: string; base: string; result: "opened" | "failed"; url?: string; reason?: string }
  /** «حذف النسخة والفرع» بعد دمج أو PR: after = merge أو pr */
  | { type: "review-cleanup"; project: string; sessionId: string; taskId?: string; after: "merge" | "pr"; branch: string }
  /** موافقة تلقائية في «محمي»: الأداة والملف فقط (بدون الأمر نفسه أو المحتوى) */
  | { type: "auto-approved"; sessionId: string; requestId: string; tool: string; file?: string; taskId?: string; project?: string; engine?: string }
  /**
   * قرار المستخدم على طلب موافقة (بطاقة): approved أو rejected؛ hold = تصنيف «محمي» للطلب لو انعرف
   * (danger/outside/install/unknown)، والأداة والملف فقط (بدون الأمر أو المحتوى)
   */
  | { type: "approval-decided"; sessionId: string; requestId: string; tool: string; decision: "approved" | "rejected"; file?: string; hold?: string; taskId?: string; project?: string; engine?: string }
  /** طلب في شريط الأوامر: النص (مقصوص) والصفحة وما اقترحه Claude (ملخصات) والنتيجة؛ ما يُنفَّذ منه شي هنا */
  | { type: "command-asked"; reqId: string; text: string; page: string; proposed: string[]; result: string; project?: string }
  /** المستخدم ضغط «تنفيذ» أو «إلغاء» على بطاقة مقترحة: الملخص والقيم كما أُرسلت */
  | { type: "command-executed" | "command-cancelled"; reqId: string; kind: string; summary: string; values: string; project?: string };

const listeners = new Set<(rec: { at: number } & ActivityEvent) => void>();
/** يستمع للأحداث الجديدة بعد كتابتها (للبث الحي)؛ يرجّع دالة الإلغاء */
export function onActivity(fn: (rec: { at: number } & ActivityEvent) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function appendActivity(event: ActivityEvent, at = Date.now()) {
  try {
    mkdirSync(path.dirname(activityFile()), { recursive: true });
    const rec = { at, ...event };
    appendFileSync(activityFile(), JSON.stringify(rec) + "\n");
    for (const fn of listeners) {
      try {
        fn(rec);
      } catch {
        // مستمع معطوب ما يوقف التسجيل
      }
    }
  } catch (err) {
    log.warn("تعذّر تسجيل حدث في سجل النشاط", { data: { type: event.type, reason: (err as Error).message } });
  }
}

/** كل الأحداث (للاختبارات وصفحة النشاط لاحقاً)؛ السطر التالف يُتجاهل */
export function readActivity(): (ActivityEvent & { at: number })[] {
  let text = "";
  try {
    text = readFileSync(activityFile(), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}
