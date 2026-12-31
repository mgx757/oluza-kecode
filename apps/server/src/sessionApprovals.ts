import { PLAN_READ_ONLY, isReadOnlyCommand } from "@seework/shared";
import { canAutoApprove } from "./approvalScope.js";
import { describeUse, recordAudit } from "./auditLog.js";
import { PLAN_TOOLS } from "./engines/planning.js";
import { clip } from "./log.js";
import { checkAnswerAttachments, checkAnswers } from "./questions.js";
import { protectOriginalPackages } from "./packages.js";
import { isShell, saveAttachments } from "./sessionSupport.js";
import type { Waiter } from "./sessionTypes.js";
import type { Session } from "./session.js";

/**
 * الموافقة على أمر shell تأخذ لقطة الملفات أولاً (حد أقصى 5 ثواني) ثم تسمح للمحرّك ينفّذه.
 */
export async function approve(s: Session, id: string, auto = false) {
  const w = s.waiters.get(id);
  // السؤال ما يُوافق عليه بدون جواب (مثلاً «موافقة على الكل»)؛ ينحل بـ answer أو reject
  if (!w || w.questions) return;
  s.waiters.delete(id);
  const interruptRevision = s.interruptRevision;
  // أوامر القراءة (ls، Test-Path، git status…) ما تغيّر ملفات: لا لقطة ولا بطاقة «تغييرات غير معروفة»
  if (w.callId && isShell(w.tool) && !isReadOnlyCommand(String(w.input.command ?? ""))) await s.files.snapshotBefore(id, w.callId, String(w.input.command ?? ""), w.sub);
  if (s.closed || w.signal.aborted || interruptRevision !== s.interruptRevision || s.changingMode || (w.planning() && !PLAN_TOOLS.includes(w.tool))) {
    if (w.callId) s.files.dropShellRun(w.callId);
    w.resolve({ approved: false, reason: PLAN_READ_ONLY });
    if (!s.closed) s.publish({ type: "approval-resolved", sessionId: s.id, id, approved: false, cancelled: true, ...subTag(w) });
    return;
  }
  if (w.callId && isShell(w.tool)) s.commandCalls.set(w.callId, id);
  // قبل ما يبدأ التنفيذ: الأداة ممكن توقف كل شي بعدها
  if (auto) {
    const files = w.auto?.kind === "edit" ? w.auto.files.map((f) => `${f.delete ? "delete " : ""}${f.filePath}${f.movePath ? ` -> ${f.movePath}` : ""}`) : undefined;
    recordAudit(s, { tool: w.tool, what: describeUse(w.input, files), why: s.approvalMode === "full" ? "full" : w.auto && canAutoApprove("partial", w.auto, s.cwd, s.ownFolder) ? "partial" : "policy", engine: w.engine, ...(w.sub ? { sub: true } : {}) });
  }
  if (isShell(w.tool)) protectOriginalPackages(s, String(w.input.command ?? ""));
  w.resolve({ approved: true, input: w.input });
  s.logDecision(w, auto ? "auto-approved" : "approved");
  s.afterDecision(id, true, undefined, auto, undefined, w.sub);
}

export function reject(s: Session, id: string, reason?: unknown) {
  const w = s.waiters.get(id);
  if (!w) return;
  const note = typeof reason === "string" ? reason.trim() : "";
  s.waiters.delete(id);
  w.resolve(note ? { approved: false, reason: note } : { approved: false });
  s.logDecision(w, "rejected");
  s.afterDecision(id, false, undefined, false, note || undefined, w.sub);
}

/**
 * جواب المستخدم على AskUserQuestion: يرجع للمحرّك كمدخلات الأداة نفسها مع answers
 * (صيغة SDK: updatedInput.answers = نص السؤال ← الجواب). جواب ناقص يرمي ويبقى السؤال معلّقاً.
 */
export function answer(s: Session, id: string, answers: unknown, attachments?: unknown): void | Promise<void> {
  const w = s.waiters.get(id);
  if (!w?.questions) return;
  const clean = checkAnswers(w.questions, answers);
  const files = checkAnswerAttachments(w.questions, attachments);
  if (w.saving) throw new Error("جارٍ حفظ مرفقات الجواب.");
  if (!files.length) return s.finishAnswer(id, w, clean);
  w.saving = true;
  return (async () => {
    let text = clean;
    try {
      // المرفقات للقراءة بس، فمسموحة في وضع التخطيط؛ ما نحتاج نص الملف مضمّناً (planText = false)
      const saved = await saveAttachments(s.uploadsDir, files.map((f) => f.attachment), () => false);
      text = { ...clean };
      files.forEach((f, i) => {
        text[f.question] += `
[مرفق: ${f.attachment.name} — ${saved[i].path}]`;
      });
    } finally {
      w.saving = false;
    }
    // انلغى السؤال أو انقفلت الجلسة وإحنا نحفظ: ما فيه شي نرجّعه للمحرّك
    if (s.closed || s.waiters.get(id) !== w) return;
    s.finishAnswer(id, w, text, files.map((f) => ({ name: f.attachment.name, size: f.size })));
  })();
}

export function finishAnswer(s: Session, id: string, w: Waiter, answers: Record<string, string>, files?: { name: string; size: number }[]) {
  s.waiters.delete(id);
  w.resolve({ approved: true, input: { ...w.input, answers } });
  // الجواب نفسه ما يُكتب في السجل (ممكن يكون نصاً حراً من المستخدم)، ولا محتوى المرفقات: أسماء الملفات وأحجامها بس
  s.logDecision(w, "answered", files);
  s.afterDecision(id, true, answers, false, undefined, w.sub);
}

export function logDecision(s: Session, w: Pick<Waiter, "tool" | "file">, decision: "approved" | "auto-approved" | "rejected" | "cancelled" | "answered", files?: { name: string; size: number }[]) {
  s.log.info("قرار الموافقة", { data: { tool: w.tool, file: w.file, decision, ...(files?.length ? { files: files.map((f) => `${f.name} (${f.size} B)`).join(", ") } : {}) } });
}

const subTag = (w: Pick<Waiter, "sub">) => (w.sub ? { sub: w.sub } : {});

/**
 * تنهي الموافقات المعلّقة كـ "أُلغي" بدون لمس حالة الجلسة (يقررها من استدعى).
 * only = طلبات وكيل فرعي واحد بس (معرّف التفويض)
 */
export function cancelAll(s: Session, reason: string, only?: string) {
  for (const [id, w] of [...s.waiters]) {
    if (only !== undefined && w.sub !== only) continue;
    s.waiters.delete(id);
    w.resolve({ approved: false, reason });
    s.logDecision(w, "cancelled");
    s.publish({ type: "approval-resolved", sessionId: s.id, id, approved: false, cancelled: true, ...subTag(w) });
  }
}

export function afterDecision(s: Session, id: string, approved: boolean, answers?: Record<string, string>, auto = false, reason?: string, sub?: string) {
  s.publish({ type: "approval-resolved", sessionId: s.id, id, approved, ...(answers ? { answers } : {}), ...(auto ? { auto: true as const } : {}), ...(reason ? { reason: clip(reason, 2000) } : {}), ...(sub ? { sub } : {}) });
  s.setStatus(s.waitingStatus());
}
