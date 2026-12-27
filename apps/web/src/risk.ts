import { isInside, isReadRequest, requestCommand, requestPath, requestRisks, sensitiveTargets, type PendingTool } from "@seework/shared";
import { hasHiddenChars } from "./hiddenChars";
import { inTerminal } from "./keys";
import { isShortcut } from "./shortcuts";

// requestCommand وrequestPath وrequestRisks انتقلت لـ shared (الخادم يحتاجها لوضع الموافقات)
export { requestCommand, requestPath, requestRisks };

/**
 * يدخل في موافقة جماعية (شريط «موافقة على القراءات» وزر «موافقة على الكل» في بطاقة القراءات)؟
 * طلب قراءة، داخل مجلد الجلسة (المسار ومجلد العمل)، بدون أي خطر وبدون ملف حساس وبدون حروف مخفية أو متشابهة. غير كذا: قرار لحاله.
 */
export function bulkApprovable(request: PendingTool, cwd: string): boolean {
  const own = request.input.cwd;
  if (typeof own === "string" && own.trim() && !isInside(own, cwd)) return false;
  // البطاقة عليها تنبيه: ما ينوافق عليها وأنت ما قريتها
  if (hasHiddenChars(requestCommand(request), requestPath(request))) return false;
  return isReadRequest(request.tool, request.input) && requestRisks(request, cwd).length === 0 && sensitiveTargets(request).length === 0;
}

/**
 * «موافقة على الكل» تشمل طلبات القراءة بس (أدوات القراءة وأوامر الطرفية للقراءة) داخل مجلد الجلسة.
 * أي أمر ثاني، أو تعديل ملفات، أو قراءة خارج المشروع، أو أي شي فيه خطر: موافقة وحدة وحدة من بطاقته.
 * التفويض والأسئلة ما تدخل الشريط أصلاً (isPendingApproval).
 */
export function splitBulk<T extends { kind: string; request?: PendingTool }>(pending: T[], cwd: string): { bulk: T[]; risky: T[] } {
  const bulk = pending.filter((p) => p.kind === "request" && !!p.request && bulkApprovable(p.request, cwd));
  return { bulk, risky: pending.filter((p) => !bulk.includes(p)) };
}

/**
 * مدخلات أمر الطرفية غير الأمر نفسه والوصف ومجلد العمل (اللي ينعرضون لحالهم): run_in_background، dangerouslyDisableSandbox، timeout…
 * تنعرض في البطاقة لأنها تغيّر اللي ينفّذ. null = ما فيه شي ثاني.
 */
export function extraCommandInput(input: Record<string, unknown>): Record<string, unknown> | null {
  const rest = Object.fromEntries(Object.entries(input).filter(([k]) => k !== "command" && k !== "description" && k !== "cwd"));
  return Object.keys(rest).length ? rest : null;
}

/** اختصار لوحة المفاتيح في بطاقة الموافقة (Y موافقة، N رفض، لين يغيّرها المستخدم). ما يشتغل داخل حقل كتابة ولا الطرفية */
export function cardShortcut(e: {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey?: boolean;
  editable: boolean;
  /** بطاقة خطر (أحمر): Y معطّل، والموافقة بالزر فقط */
  danger?: boolean;
  /** التركيز داخل الطرفية: ما يشتغل أبداً */
  terminal?: boolean;
}): "approve" | "reject" | null {
  if (e.terminal || e.editable) return null;
  // code مو key: يشتغل حتى والكيبورد عربي (Y = غ، N = ى)
  if (isShortcut(e, "approve")) return e.danger ? null : "approve";
  if (isShortcut(e, "reject")) return "reject";
  return null;
}

/** قرار اختصار البطاقة لضغطة؛ داخل الطرفية أو حقل كتابة = لا شي */
export function cardKeyAction(e: { code: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey?: boolean; target: EventTarget | null }, danger = false) {
  const t = e.target as { closest?: (sel: string) => unknown } | null;
  const editable = !!(t && typeof t.closest === "function" && t.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])"));
  return cardShortcut({ code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, ...(e.shiftKey ? { shiftKey: true } : {}), editable, danger, terminal: inTerminal(e.target) });
}

/** ينقل التركيز لبطاقة طلب (زر «التالي») */
export function focusCard(key: string) {
  const el = document.getElementById(`card-${key}`);
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.focus({ preventScroll: true });
}
