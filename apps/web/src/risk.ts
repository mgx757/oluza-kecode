import { requestCommand, requestPath, requestRisks, riskLevel, type PendingTool } from "@kecode/shared";
import { inTerminal } from "./keys";

// requestCommand وrequestPath وrequestRisks انتقلت لـ shared (الخادم يحتاجها لوضع الموافقات)
export { requestCommand, requestPath, requestRisks };

/**
 * «موافقة على الكل» تشمل كل المعلّق إلا الخطر (حذف، كتابة فوق، git هدّام، كتابة برا المجلد):
 * هذي تحتاج موافقة بقصد. «خارج المشروع» (قراءة بس) تدخل فيها.
 */
export function splitBulk<T extends { kind: string; request?: PendingTool }>(pending: T[], cwd: string): { bulk: T[]; risky: T[] } {
  const risky = pending.filter((p) => p.kind === "request" && p.request && riskLevel(requestRisks(p.request, cwd)) === "danger");
  return { risky, bulk: pending.filter((p) => !risky.includes(p)) };
}

/** اختصار لوحة المفاتيح في بطاقة الموافقة: Y موافقة، N رفض مع سبب. ما يشتغل داخل حقل كتابة ولا الطرفية ولا مع Ctrl/Alt/Meta */
export function cardShortcut(e: {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  editable: boolean;
  /** بطاقة خطر (أحمر): Y معطّل، والموافقة بالزر فقط */
  danger?: boolean;
  /** التركيز داخل الطرفية: ما يشتغل أبداً */
  terminal?: boolean;
}): "approve" | "reject" | null {
  if (e.terminal || e.editable || e.ctrlKey || e.altKey || e.metaKey) return null;
  // code مو key: يشتغل حتى والكيبورد عربي (Y = غ، N = ى)
  if (e.code === "KeyY") return e.danger ? null : "approve";
  if (e.code === "KeyN") return "reject";
  return null;
}

/** قرار اختصار البطاقة لضغطة؛ داخل الطرفية أو حقل كتابة = لا شي */
export function cardKeyAction(e: { code: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; target: EventTarget | null }, danger = false) {
  const t = e.target as { closest?: (sel: string) => unknown } | null;
  const editable = !!(t && typeof t.closest === "function" && t.closest("input, textarea, select, [contenteditable='true']"));
  return cardShortcut({ code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, editable, danger, terminal: inTerminal(e.target) });
}

/** ينقل التركيز لبطاقة طلب (زر «التالي») */
export function focusCard(key: string) {
  const el = document.getElementById(`card-${key}`);
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.focus({ preventScroll: true });
}
