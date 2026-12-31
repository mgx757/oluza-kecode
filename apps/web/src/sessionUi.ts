import { ENGINES, type SessionInfo, type SessionStatus } from "@seework/shared";
import { composerText as tx } from "./composerLocale";

export const num = (n: number) => n.toLocaleString("en-US");

/** نسخة الجلسة موجودة وشغّالة */
export const activeWorktree = (s: SessionInfo) => s.workspace?.mode === "worktree" && s.workspace.state === "active" && !s.workspace.missing;

/** سبب إن الجلسة ما تقبل رسائل (نسختها انتهت أو انحذفت) */
export function unusableReason(s: SessionInfo): string | null {
  const ws = s.workspace;
  if (ws?.missing) return tx("حُذفت نسخة هذه الجلسة (worktree) من خارج SeeWork، فلا يمكن تشغيل الجلسة. يمكنك حذفها من القائمة.", "This session's copy (worktree) was deleted outside SeeWork, so the session can't run. You can delete it from the list.");
  // أي حالة ثانية (مثل discarded من «حذف النسخة» القديم في جلسات محفوظة قبل توحيد الحذف)
  if (ws?.mode === "worktree" && ws.state && ws.state !== "active" && ws.state !== "merged") return tx("انتهت نسخة هذه الجلسة، فلا يمكن تشغيلها. افتح جلسة جديدة للمتابعة، أو احذفها من القائمة.", "This session's copy has ended, so it can't run. Open a new session to continue, or delete it from the list.");
  return null;
}

/** جلسة من إصدار قديم انحذفت نسختها بعد الدمج: تقبل رسائل، وأولها تفتح لها نسخة جديدة. null = نسختها موجودة */
export function closedCopyNote(s: SessionInfo): string | null {
  if (s.workspace?.mode !== "worktree" || s.workspace.state !== "merged") return null;
  return tx("دُمجت تغييرات هذه الجلسة وحُذفت نسختها. أرسل رسالة لتُفتح لها نسخة جديدة.", "This session's changes were merged and its copy was deleted. Send a message and a new copy opens for it.");
}

/** «حفظ ودمج» أو حذف الجلسة شغّال: الكتابة والموافقات مقفلة حتى يخلص */
export function workspaceOpLabel(s: SessionInfo): string | null {
  if (s.workspaceOp === "merging") return tx("جارٍ الدمج…", "Merging…");
  if (s.workspaceOp === "deleting") return tx("جارٍ حذف الجلسة…", "Deleting session…");
  if (s.workspaceOp === "moving") return tx("جارٍ نقل المحادثة…", "Moving chat…");
  if (s.workspaceOp === "opening-pr") return tx("جارٍ فتح طلب الدمج…", "Opening the pull request…");
  if (s.workspaceOp === "updating") return tx("جارٍ تحديث نسخة الجلسة…", "Updating the session copy…");
  return null;
}

/** سبب تعطّل «حفظ ودمج» في قائمة الجلسة (null = متاح) */
export function mergeBlockReason(s: SessionInfo, connected: boolean): string | null {
  if (isBusy(s.status)) return tx("أوقف الجلسة أولاً", "Stop the session first");
  if (s.install?.running) return tx("تثبيت الحزم قيد التشغيل", "Package install is running");
  if (s.workspace?.conflicts?.length) return tx("حل التعارض أولاً", "Resolve the conflicts first");
  return workspaceOpLabel(s) ?? (connected ? null : tx("غير متصل بالخادم", "Not connected to the server"));
}

/** الدور شغّال: يعمل أو ينتظر موافقة أو جواب */
export const isBusy = (status: SessionStatus) => status === "running" || status === "awaiting-approval" || status === "awaiting-answer";

/** run = يعمل، wait = ينتظر موافقة أو جواب، idle = جاهز/منتهية، err = خطأ أو انقطاع */
export type StatusKind = "run" | "wait" | "idle" | "err";

export function sessionStatus(s: SessionInfo, lost: boolean): { label: string; kind: StatusKind } {
  if (lost) return { label: tx("انقطعت", "Disconnected"), kind: "err" };
  if (s.workspace?.missing) return { label: tx("النسخة مفقودة", "Copy missing"), kind: "err" };
  if (unusableReason(s)) return { label: tx("انتهت", "Ended"), kind: "idle" };
  switch (s.status) {
    case "running":
      if (s.quietSince !== undefined) return { label: tx("قد يكون معلّقاً", "May be stuck"), kind: "wait" };
      return { label: tx("يعمل", "Running"), kind: "run" };
    case "awaiting-approval":
      return { label: tx("ينتظر موافقتك", "Awaiting approval"), kind: "wait" };
    case "awaiting-answer":
      return { label: tx("ينتظر إجابتك", "Awaiting your answer"), kind: "wait" };
    case "error":
      return { label: tx("خطأ", "Error"), kind: "err" };
    default:
      return { label: tx("جاهز", "Ready"), kind: "idle" };
  }
}

export const engineName = (id: string) => ENGINES.find((e) => e.id === id)?.label ?? id;

export function lsGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
export function lsSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* المتصفح يمنع التخزين */
  }
}
