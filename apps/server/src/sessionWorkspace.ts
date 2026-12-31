import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { PLAN_READ_ONLY, type HistoryEvent, type WorkspaceOp } from "@seework/shared";
import { isScratchPath } from "./datadir.js";
import { recordMerge } from "./engineStats.js";
import {
  PrError,
  cleanPrText,
  openPr,
  prTarget,
  suggestBody,
  suggestTitle,
  type GhRunner,
} from "./pr.js";
import {
  advanceCopy,
  discardWorktree,
  mergeWorktree,
  reopenCopy,
  unmergedCount,
  workspaceChanges,
  type MergeReviewReply,
} from "./workspace.js";
import { describeCopy } from "./projects.js";
import { cleanConfigDir } from "./projectTrust.js";
import { applyPackagesChoice, packagesPrompt } from "./packages.js";
import { acceptCheckFiles, autoChecksBlocked } from "./checkGuard.js";
import { moveBase } from "./sessionUpdate.js";
import { LARGE_READS_PROMPT } from "./fileReads.js";
import { generalMemory, memoryPrompt, readMemory, removeChatMemory, saveSummary, summarizeHistory } from "./projectMemory.js";
import { sinceText } from "./sessionSummary.js";
import type { Session } from "./session.js";

/**
 * يحذف الجلسة كلها: يوقف الوكيل ويقتل عملياته، ويحذف النسخة (worktree) وفرعها لو موجودة، ثم ملفات الجلسة
 * (الوصف والسجل والمرفقات). لو في النسخة ملفات ما اندمجت لازم confirmFiles = عددها بالضبط (تأكيد صريح)،
 * وإلا يرجع needConfirm بالعدد بدون ما يلمس شي. لو تعذّر حذف النسخة تبقى ملفات الجلسة (حتى ما تضيع النسخة يتيمة)
 * وتُقفل الجلسة، وإعادة الحذف تكمّل.
 */
export async function deleteSession(s: Session, confirmFiles?: number): Promise<{ needConfirm: number } | { ok: true }> {
  if (s.switchingEngine) throw new Error("جارٍ تبديل المحرّك.");
  if (s.changingMode) throw new Error("جارٍ تبديل وضع التخطيط.");
  if (s.workspaceOp) throw new Error("توجد عملية قيد التشغيل على النسخة؛ انتظر حتى تنتهي.");
  if (confirmFiles === undefined) s.autoSummary();
  const ws = s.workspace;
  const hasWorktree = ws.mode === "worktree" && ws.state === "active";
  let pending = 0;
  // نسخة يشاركنا فيها جلسة ثانية (بعد /clear): تبقى لها، وما فيه شي بيضيع بحذفنا
  const shared = hasWorktree && s.sharers().length > 0;
  // القفل من أول لحظة: رسالة تدخل أثناء عدّ الملفات كانت تشتغل في نسخة بتنحذف
  s.setWorkspaceOp("deleting");
  try {
    if (hasWorktree && !ws.missing && !shared) {
      pending = await unmergedCount(ws);
      if (pending > 0 && confirmFiles !== pending) {
        s.setWorkspaceOp(null);
        return { needConfirm: pending };
      }
    }
    // الوكيل وعملياته لازم تموت قبل حذف النسخة (عمليته ماسكة مجلدها)
    await s.close();
    if (hasWorktree && !shared) {
      try {
        await discardWorktree(ws);
      } catch (err) {
        // نسخة انحذفت من برا والمستودع الأصلي ما عاد يردّ: ما نمنع حذف الجلسة بسببها
        if (!ws.missing) throw err;
        s.log.warn("تعذّر تنظيف نسخة مفقودة؛ نكمل حذف الجلسة", { err });
      }
    }
  } catch (err) {
    // فشل قبل ما يتوقف الوكيل (مثل عدّ الملفات): الجلسة سليمة وتبقى تشتغل
    if (!s.closed) {
      s.setWorkspaceOp(null);
      throw err;
    }
    s.deleteFailed = true;
    s.workspaceOp = null;
    // الجلسة مقفلة (closed) فنبث حالتها بأنفسنا حتى ينفك قفل الواجهة
    s.emit({ type: "session", session: s.info() });
    s.log.warn("تعذّر حذف الجلسة", { err });
    throw err;
  }
  s.workspaceOp = null;
  s.store?.remove(s.id);
  rmSync(s.uploadsDir, { recursive: true, force: true });
  if (s.workspace.scratch) removeChatMemory(s.id);
  rmSync(cleanConfigDir(s.id), { recursive: true, force: true });
  // المحادثة السريعة: مجلدها المؤقت ينحذف معها، إلا لو جلسة ثانية (بعد /clear) لسا تستخدمه
  if (ws.scratch && isScratchPath(ws.originalDir)) {
    const same = (o: Session) => o !== s && !o.closed && path.resolve(o.workspace.originalDir) === path.resolve(ws.originalDir);
    if (!s.siblings(s).some(same)) rmSync(ws.originalDir, { recursive: true, force: true });
  }
  s.log.info("حُذفت الجلسة وملفاتها", { data: { worktree: hasWorktree, files: pending, ...(hasWorktree ? { branch: ws.branch } : {}) } });
  return { ok: true };
}

export async function merge(s: Session, message: string, review?: MergeReviewReply): Promise<{ ok: boolean; message: string }> {
  s.guardWorkspaceOp();
  const others = s.sharers().length;
  if (others) throw new Error(`هذه النسخة تعمل عليها ${others === 1 ? "جلسة أخرى" : `${others} جلسات أخرى`} (بعد /clear). احذف الجلسات الأخرى أولاً، ثم ادمج.`);
  s.autoSummary();
  s.setWorkspaceOp("merging");
  try {
    // الطرفيات تنقفل قبل الـ commit: أمر شغّال فيها ممكن يعدّل ملفات النسخة وسط الحفظ والدمج
    // (فتح طرفية جديدة ممنوع وworkspaceOp = merging)
    await s.releaseWorkspace();
    // تعريف الفحوص اللي بيجي من فرع المستخدم ما يحتاج موافقة ثانية، إلا لو الوكيل كان مغيّره قبل
    const checksOk = !!s.checksSeen && !(await autoChecksBlocked(s));
    const r = await mergeWorktree(s.workspace, message, review);
    s.log.info(r.merged ? "حُفظت النسخة ودُمجت" : "لا يوجد ما يُدمج", { data: { commits: r.commits, branch: s.workspace.branch, into: s.workspace.baseBranch } });
    if (!r.merged) return { ok: false, message: r.message };
    // الدمج تم: النسخة تبقى والمحادثة تكمل عليها. فشل اللي بعده ما يلغي نجاح الدمج
    recordMerge(s);
    await continueAfterMerge(s, checksOk).catch((err) => s.log.warn("دُمجت النسخة لكن تعذّر تحديثها بعد الدمج", { err }));
    const text = `${r.message} يمكنك المتابعة في المحادثة نفسها.`;
    s.publish({ type: "notice", sessionId: s.id, text });
    if (r.unscanned) s.publish({ type: "notice", sessionId: s.id, text: UNSCANNED_PACKAGES });
    s.saveMeta();
    return { ok: true, message: text };
  } catch (err) {
    s.log.warn("تعذّر الحفظ والدمج", { err });
    throw err;
  } finally {
    s.setWorkspaceOp(null);
  }
}

/** النسخة تبدأ من آخر الفرع الأصلي بعد الدمج، فالتغييرات الجاية تنحسب من هنا */
async function continueAfterMerge(s: Session, checksOk: boolean): Promise<void> {
  s.workspace.mergedAt = Date.now();
  s.unmerged = 0;
  delete s.workspace.resolved;
  moveBase(s, await advanceCopy(s.workspace));
  if (checksOk) await acceptCheckFiles(s);
}

/** رسالة لجلسة انحذفت نسختها بعد الدمج (قبل ما تصير الجلسات تكمل): نفتح لها نسخة جديدة ثم ترسل الرسالة */
export async function reopenMerged(s: Session): Promise<void> {
  if (s.workspace.mode !== "worktree" || s.workspace.state !== "merged" || s.closed || s.workspaceOpBlock) return;
  if (s.workspaceOp) throw new Error("جارٍ فتح نسخة للجلسة؛ انتظر حتى ينتهي.");
  s.setWorkspaceOp("updating");
  let copied: string | null = null;
  try {
    const { base, copy } = await reopenCopy(s.workspace);
    s.workspace.state = "active";
    s.workspace.mergedAt ??= Date.now();
    s.unmerged = 0;
    delete s.workspace.packagesLink;
    delete s.workspace.packagesLinks;
    delete s.workspace.packagesDismissed;
    moveBase(s, base);
    s.saveMeta();
    copied = describeCopy(copy);
  } catch (err) {
    s.log.warn("تعذّر فتح نسخة جديدة لجلسة مدموجة", { err });
    throw err;
  } finally {
    s.setWorkspaceOp(null);
  }
  s.log.info("فُتحت نسخة جديدة لجلسة مدموجة", { data: { branch: s.workspace.branch, from: s.workspace.baseBranch } });
  s.publish({ type: "notice", sessionId: s.id, text: `فُتحت نسخة جديدة لهذه الجلسة من آخر ${s.workspace.baseBranch ?? "HEAD"}، فيمكنك المتابعة.` });
  if (copied) s.publish({ type: "notice", sessionId: s.id, text: copied });
  await applyPackagesChoice(s);
}

/** «افتح طلب دمج»: يتأكد من gh والمستودع ويقترح عنواناً ووصفاً، بدون أي تغيير */
export async function preparePr(s: Session, gh: GhRunner) {
  s.guardWorkspaceOp();
  const target = await prTarget(s.workspace, gh);
  const branch = s.workspace.branch!;
  const { files } = await workspaceChanges(s.workspace, s.workspace.worktreePath!);
  const first = s.store?.readEvents(s.id).find((e): e is Extract<HistoryEvent, { type: "user-text" }> => e.type === "user-text")?.text;
  const draftId = randomUUID();
  s.prDraft = { id: draftId, target };
  s.log.info("جُهّز طلب دمج بانتظار تأكيد المستخدم", { data: { files: files.length, base: target.base } });
  return { draftId, ...target, branch, title: suggestTitle(first, branch), body: suggestBody(files), files: files.length };
}

const UNSCANNED_PACKAGES = "تعذّر على SeeWork فحص ثغرات كل الحزم الجديدة (لا يوجد اتصال بسجل npm، أو حزم من سجل خاص).";

/** يفتح الطلب بعد تأكيد المستخدم: commit لغير المحفوظ، push لفرع الجلسة، وgh pr create */
export async function createPr(s: Session, draftId: unknown, title: unknown, body: unknown, gh: GhRunner, allow?: unknown): Promise<{ url: string; existed: boolean }> {
  s.guardWorkspaceOp();
  const draft = s.prDraft;
  if (!draft || draft.id !== draftId) throw new PrError("انتهى هذا التأكيد؛ افتح نافذة طلب الدمج مرة أخرى.");
  const text = cleanPrText(title, body);
  // التجهيز يبقى صالحاً لو فشل الفتح (مثلاً الرفع)، فإعادة المحاولة من نفس النافذة تكفي
  s.setWorkspaceOp("opening-pr");
  try {
    const r = await openPr(s.workspace, draft.target, text, gh, typeof allow === "string" ? allow : undefined);
    s.log.info(r.existed ? "طلب الدمج مفتوح من قبل لفرع الجلسة" : "فُتح طلب دمج لفرع الجلسة", { data: { commits: r.commits, base: draft.target.base } });
    s.prDraft = null;
    const old = s.workspace.pr;
    s.workspace.pr = { url: r.url, ...(old?.auto && old.url === r.url ? { auto: old.auto } : {}) };
    s.saveMeta();
    s.publish({ type: "notice", sessionId: s.id, text: r.existed ? `طلب الدمج مفتوح من قبل لهذا الفرع: ${r.url}` : `فُتح طلب الدمج (PR): ${r.url}` });
    if (r.unscanned) s.publish({ type: "notice", sessionId: s.id, text: UNSCANNED_PACKAGES });
    return { url: r.url, existed: r.existed };
  } catch (err) {
    s.log.warn("تعذّر فتح طلب الدمج", { err });
    throw err;
  } finally {
    s.setWorkspaceOp(null);
  }
}

/** نص الذاكرة لتعليمات المحرّك عند تشغيله؛ ملخص الجلسة نفسها ما ينضاف (عندها سياقها) */
export function memoryText(s: Session): string {
  try {
    const general = memoryPrompt(readMemory(generalMemory().scope), { general: true });
    const text = memoryPrompt(readMemory(s.memory.scope), { exclude: s.id });
    if (general || text) s.log.info("أُضيفت الذاكرة إلى تعليمات المحرّك", { data: { chars: text.length, general: general.length } });
    return [general, text, packagesPrompt(s), s.nodeNote && `# Node version\n${s.nodeNote}`, s.largeReadsFn() && LARGE_READS_PROMPT].filter(Boolean).join("\n\n");
  } catch (err) {
    s.log.warn("تعذّرت قراءة ذاكرة المشروع", { err });
    return "";
  }
}

/**
 * يحدّث ملخص الجلسة في ذاكرة المشروع من سجلها (بعد كل دور، وقبل الدمج والحذف، ومن زر «احفظ الملخص»).
 * force = المستخدم طلبه: يكتب حتى فوق ملخص عدّله بيده. يرجع المدخلات الجديدة لو تغيّرت
 */
export function saveSessionSummary(s: Session, force = false) {
  if (!s.store) return null;
  const summary = summarizeHistory(s.store.readEvents(s.id), {
    engine: s.engine,
    ...(s.workspace.branch ? { branch: s.workspace.branch } : {}),
  });
  if (!summary) return null;
  const { scope, dir } = s.memory;
  // كتبه الوكيل: نضيف تحته اللي صار بعده بدل ما نمسحه. «احفظ ملخص الجلسة» بيد المستخدم يرجّعه للتلقائي
  const agent = force ? undefined : readMemory(scope).find((e) => e.kind === "summary" && e.sessionId === s.id)?.agent;
  const text = agent ? sinceText(agent, s.allEvents()) : summary;
  if (!text) return null;
  const entries = saveSummary(scope, dir ?? "", s.id, text, { force, ...(agent ? { agent } : {}) });
  if (entries) {
    s.log.info("تحدّث ملخص الجلسة في ذاكرة المشروع", { data: { chars: summary.length } });
    s.emitLive({ type: "memory", sessionId: s.id, scope, dir, entries });
  }
  return entries;
}

export function autoSummary(s: Session) {
  try {
    s.saveSummary();
  } catch (err) {
    s.log.warn("تعذّر حفظ ملخص الجلسة", { err });
  }
}

export function guardWorkspaceOp(s: Session, opts: { whileBusy?: boolean } = {}) {
  if (s.planning || s.changingMode) throw new Error(PLAN_READ_ONLY);
  if (s.busy && !opts.whileBusy) throw new Error("الجلسة تعمل الآن. أوقفها أولاً.");
  if (s.workspaceOp) throw new Error("توجد عملية قيد التشغيل على النسخة؛ انتظر حتى تنتهي.");
  if (s.installProc) throw new Error("تثبيت الحزم قيد التشغيل الآن؛ انتظره أو أوقفه.");
  if (!s.hasActiveWorktree) throw new Error(s.unusable ?? "ليست للجلسة نسخة مستقلة.");
}

/** «حفظ ودمج»؛ يرجع رسالة النتيجة. الفشل يرمي برسالة عربية والنسخة تبقى */
/** يعلّم بداية عملية على النسخة أو نهايتها ويبثها، فتقفل الواجهة الإرسال والموافقات طول العملية */
export function setWorkspaceOp(s: Session, op: WorkspaceOp | null) {
  s.workspaceOp = op;
  s.emitLive({ type: "session", session: s.info() });
  if (!op) s.drainQueue();
}
