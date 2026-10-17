import { commandRisks, isInside, READ_REQUEST_TOOLS, riskLevel, type CommandRisk, type PendingTool } from "@kecode/shared";

/** نص الأمر في طلب أداة (Bash/PowerShell/Shell)، أو null لو الأداة مو أمر */
export const requestCommand = (r: PendingTool): string | null => (typeof r.input.command === "string" ? r.input.command : null);

/** المسار المستهدف في مدخلات أداة ملفات (Read/Grep/Glob/LS/NotebookEdit…) */
export function requestPath(r: PendingTool): string | null {
  for (const k of ["file_path", "notebook_path", "path"] as const) {
    const p = r.input[k];
    if (typeof p === "string" && p) return p;
  }
  return null;
}

/**
 * مخاطر طلب أداة: مخاطر الأمر، ومسار ملف برا مجلد الجلسة.
 * أداة قراءة (Read/Grep/Glob/LS) على مسار برا = «خارج المشروع» (تنبيه)، وأي أداة ثانية تكتب برا = خطر.
 */
export function requestRisks(r: PendingTool, cwd: string): CommandRisk[] {
  const command = requestCommand(r);
  const risks = command ? commandRisks(command, cwd) : [];
  const p = requestPath(r);
  if (p && cwd && !isInside(p, cwd) && !risks.some((x) => x.kind === "outside")) {
    const read = (READ_REQUEST_TOOLS as readonly string[]).includes(r.tool);
    risks.push({ kind: "outside", level: read ? "outside" : "danger", label: `مسار برا مجلد الجلسة: ${p}`, path: p });
  }
  return risks;
}

/**
 * «موافقة على الكل» تشمل كل المعلّق إلا الخطر (حذف، كتابة فوق، git هدّام، كتابة برا المجلد):
 * هذي تحتاج موافقة بقصد. «خارج المشروع» (قراءة بس) تدخل فيها.
 */
export function splitBulk<T extends { kind: string; request?: PendingTool }>(pending: T[], cwd: string): { bulk: T[]; risky: T[] } {
  const risky = pending.filter((p) => p.kind === "request" && p.request && riskLevel(requestRisks(p.request, cwd)) === "danger");
  return { risky, bulk: pending.filter((p) => !risky.includes(p)) };
}

/** اختصار لوحة المفاتيح في بطاقة الموافقة: Y موافقة، N رفض مع سبب. ما يشتغل داخل حقل كتابة ولا مع Ctrl/Alt/Meta */
export function cardShortcut(e: { code: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; editable: boolean; /** بطاقة خطر (أحمر): Y معطّل، والموافقة بالزر فقط */ danger?: boolean }): "approve" | "reject" | null {
  if (e.editable || e.ctrlKey || e.altKey || e.metaKey) return null;
  // code مو key: يشتغل حتى والكيبورد عربي (Y = غ، N = ى)
  if (e.code === "KeyY") return e.danger ? null : "approve";
  if (e.code === "KeyN") return "reject";
  return null;
}

/** ينقل التركيز لبطاقة طلب (زر «التالي») */
export function focusCard(key: string) {
  const el = document.getElementById(`card-${key}`);
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.focus({ preventScroll: true });
}
