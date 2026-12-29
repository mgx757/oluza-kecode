import { useEffect, useRef, useState } from "react";
import { type ApprovalMode, type SessionInfo } from "@seework/shared";
import { needsFullAccessConfirm } from "./approvalMode";
import { turnMark } from "./delivery";
import { type LineNote } from "./diffModel";
import { activeWorktree } from "./sessionUi";
import type { Server } from "./useServer";

export type SessionDialogsState = ReturnType<typeof useSessionDialogs>;

/** أي نافذة مفتوحة ولأي محادثة: الحذف والدمج والمراجعة وطلب الدمج والفحوص والذاكرة. النوافذ نفسها في SessionDialogs */
export function useSessionDialogs(server: Server, setActiveId: (id: string) => void) {
  const { sessions, feeds, lost, changes, confirm, send } = server;
  /** جلسة نسأل المستخدم يؤكد حذفها */
  const [deleteFor, setDeleteFor] = useState<SessionInfo | null>(null);
  /** عدد الملفات غير المدموجة اللي أكّدها الخادم (هو المرجع لو اختلف عن قائمتنا) */
  const [deleteCount, setDeleteCount] = useState<number | undefined>();
  /** طلبنا تعديلات النسخة للحذف ولسا ما وصل الرد */
  const [deleteAskedAt, setDeleteAskedAt] = useState(0);
  /** «حفظ ودمج أولاً» من نافذة الحذف */
  const [mergeFor, setMergeFor] = useState<SessionInfo | null>(null);
  /** رسالة آخر «حفظ ودمج» لكل جلسة: بطاقة المراجعة تعيد الأمر بنفس الرسالة */
  const mergeMessages = useRef<Record<string, string>>({});
  /** إعدادات المشروع (المجلد الأصلي) */
  const [projectSettingsFor, setProjectSettingsFor] = useState<{ dir: string; start?: "merge" } | null>(null);
  /** نافذة ذاكرة المشروع لجلسة؛ draft = نص من «تذكّر هذا» */
  const [memoryOpen, setMemoryOpen] = useState<{ sessionId: string; draft?: string } | null>(null);
  /** نافذة إعداد الفحوص لجلسة */
  const [checksOpen, setChecksOpen] = useState<string | null>(null);
  /** نافذة «مراجعة التغييرات» (askedAt = آخر طلب تحديث)، وملاحظات الأسطر لكل جلسة، والدور اللي انراجع */
  const [changesReview, setChangesReview] = useState<{ sessionId: string; askedAt: number } | null>(null);
  const [lineNotes, setLineNotes] = useState<Record<string, LineNote[]>>({});
  const [reviewedTurn, setReviewedTurn] = useState<Record<string, string>>({});
  /** نافذة «افتح طلب دمج»؛ at = وقت فتحها (الردود الأقدم ما تنحسب) */
  const [prOpen, setPrOpen] = useState<{ sessionId: string; at: number } | null>(null);
  /** نافذة «راجع بمحرّك ثاني» لجلسة */
  const [reviewOpen, setReviewOpen] = useState<string | null>(null);
  const [prReviewOpen, setPrReviewOpen] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState<string | null>(null);
  /** «وصول كامل» ينتظر التأكيد (مرة لكل جلسة) */
  const [fullFor, setFullFor] = useState<SessionInfo | null>(null);
  /** تغيير وضع الموافقات: من حبة مربع الكتابة أو قائمة ⋯ للجلسة */
  const setApprovalMode = (s: SessionInfo, mode: ApprovalMode) => {
    if (needsFullAccessConfirm(s.id, mode)) return setFullFor(s);
    send({ type: "set-approval-mode", sessionId: s.id, mode });
  };

  /** المراجعة الكاملة: تُحسب للدور الحالي، والتغييرات تنجاب من جديد */
  const openChangesReview = (s: SessionInfo) => {
    setReviewedTurn((m) => ({ ...m, [s.id]: turnMark(feeds[s.id] ?? []) }));
    setChangesReview({ sessionId: s.id, askedAt: Date.now() });
    send({ type: "get-changes", sessionId: s.id });
  };
  // النافذة مفتوحة وخلص دور: نجيب التغييرات الجديدة بدل ما يراجع المستخدم نسخة قديمة
  const reviewingTurn = changesReview ? turnMark(feeds[changesReview.sessionId] ?? []) : null;
  useEffect(() => {
    const id = changesReview?.sessionId;
    if (id && sessions[id] && reviewingTurn !== reviewedTurn[id]) openChangesReview(sessions[id]);
  }, [reviewingTurn]); // eslint-disable-line react-hooks/exhaustive-deps

  /** «حفظ ودمج» من قائمة الجلسة: نفتح الجلسة (النتيجة تظهر فيها) ونجيب التعديلات للنافذة */
  const requestMerge = (s: SessionInfo) => {
    setActiveId(s.id);
    send({ type: "get-changes", sessionId: s.id });
    setMergeFor(s);
  };

  // الخادم يطلب تأكيداً: فيه ملفات ما اندمجت بتنحذف مع الجلسة (العدد عنده هو المرجع)
  useEffect(() => {
    if (!confirm) return;
    server.clearConfirm();
    const s = sessions[confirm.sessionId];
    if (!s) return;
    setDeleteCount(confirm.files);
    setDeleteFor(s);
  }, [confirm]); // eslint-disable-line react-hooks/exhaustive-deps

  /** «حذف» من قائمة الجلسة في القائمة الجانبية = حذف الجلسة، بعد نافذة تأكيد */
  const requestDelete = (s: SessionInfo) => {
    setDeleteCount(undefined);
    setDeleteFor(s);
    // النسخة المستقلة: نجيب التعديلات اللي ما اندمجت عشان نعرضها قبل الحذف
    if (activeWorktree(s) && !lost[s.id]) {
      setDeleteAskedAt(Date.now());
      send({ type: "get-changes", sessionId: s.id });
    }
  };
  const deleteChanges = deleteFor ? changes[deleteFor.id] : undefined;
  const deleteLoading = deleteAskedAt > (deleteChanges?.at ?? 0);

  return {
    deleteFor, setDeleteFor, deleteCount, deleteChanges, deleteLoading, requestDelete, mergeFor, setMergeFor, mergeMessages, requestMerge,
    projectSettingsFor, setProjectSettingsFor, memoryOpen, setMemoryOpen, checksOpen, setChecksOpen, changesReview, setChangesReview, openChangesReview, lineNotes, setLineNotes, reviewedTurn,
    prOpen, setPrOpen, reviewOpen, setReviewOpen, prReviewOpen, setPrReviewOpen, exportOpen, setExportOpen, fullFor, setFullFor, setApprovalMode,
  };
}
