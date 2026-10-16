import { commandRisks, isInside, type CommandRisk, type PendingTool } from "@kecode/shared";

/** نص الأمر في طلب أداة (Bash/PowerShell/Shell)، أو null لو الأداة مو أمر */
export const requestCommand = (r: PendingTool): string | null => (typeof r.input.command === "string" ? r.input.command : null);

/** مخاطر طلب أداة: مخاطر الأمر، ومسار ملف (file_path/path) برا مجلد الجلسة */
export function requestRisks(r: PendingTool, cwd: string): CommandRisk[] {
  const command = requestCommand(r);
  const risks = command ? commandRisks(command, cwd) : [];
  for (const k of ["file_path", "notebook_path", "path"] as const) {
    const p = r.input[k];
    if (typeof p === "string" && p && cwd && !isInside(p, cwd) && !risks.some((x) => x.kind === "outside")) risks.push({ kind: "outside", label: `مسار برا مجلد الجلسة: ${p}` });
  }
  return risks;
}

/** اختصار لوحة المفاتيح في بطاقة الموافقة: Y موافقة، N رفض مع سبب. ما يشتغل داخل حقل كتابة ولا مع Ctrl/Alt/Meta */
export function cardShortcut(e: { code: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; editable: boolean }): "approve" | "reject" | null {
  if (e.editable || e.ctrlKey || e.altKey || e.metaKey) return null;
  // code مو key: يشتغل حتى والكيبورد عربي (Y = غ، N = ى)
  if (e.code === "KeyY") return "approve";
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
