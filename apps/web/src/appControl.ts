import type { AppControlAction } from "@seework/shared";

/** أوامر الوكيل على أشياء محفوظة في الواجهة (أداة seework_app). تجي من الخادم، وتطبّقها App.tsx */
const listeners = new Set<(action: AppControlAction) => void>();

export function onAppControl(fn: (action: AppControlAction) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export const emitAppControl = (action: AppControlAction): void => listeners.forEach((fn) => fn(action));

/** المشاريع المزالة من القائمة: مفتاح المشروع → محادثاته وقت الإزالة. يرجع لو صارت له محادثة جديدة */
const HIDDEN_KEY = "seework.hiddenProjects";
const hiddenListeners = new Set<(hidden: Record<string, string[]>) => void>();

export function readHidden(): Record<string, string[]> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

export function hideProject(key: string, chats: string[]): void {
  const next = { ...readHidden(), [key]: chats };
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
  } catch {
    /* التخزين ممنوع: تختفي لين تتحدّث الصفحة */
  }
  hiddenListeners.forEach((fn) => fn(next));
}

export function onHiddenChange(fn: (hidden: Record<string, string[]>) => void): () => void {
  hiddenListeners.add(fn);
  return () => void hiddenListeners.delete(fn);
}

/** نص بطاقة الموافقة لإجراء يغيّر التطبيق: عنوان وسطر يشرح وش يصير */
export function appRequestText(input: Record<string, unknown>, tx: (ar: string, en: string) => string): { head: string; body: string } | null {
  const name = String(input.name ?? "");
  const project = typeof input.project === "string" && input.project ? tx(` في مشروع ${input.project}`, ` in the project ${input.project}`) : "";
  const files = typeof input.files === "number" ? input.files : 0;
  switch (input.action) {
    case "delete_task":
      return { head: tx("حذف مهمة", "Delete a task"), body: tx(`«${name}»${project}. لا يمكن استعادتها بعد الحذف.`, `“${name}”${project}. It can't be restored.`) };
    case "delete_schedule":
      return { head: tx("حذف مهمة مجدولة", "Delete a scheduled task"), body: tx(`«${name}»${project}. لا يمكن استعادتها بعد الحذف.`, `“${name}”${project}. It can't be restored.`) };
    case "delete_chat":
      return {
        head: tx("حذف محادثة", "Delete a chat"),
        body: files
          ? tx(`«${name}»${project} فيها ${files} ملف معدّل لم يُدمج، وسيُحذف معها.`, `“${name}”${project} has ${files} changed files that were not merged. They are deleted with it.`)
          : tx(`«${name}»${project}. لا يمكن استعادتها بعد الحذف.`, `“${name}”${project}. It can't be restored.`),
      };
    case "start_task":
      return { head: tx("بدء مهمة", "Start a task"), body: tx(`«${name}»${project}، في محادثة جديدة.`, `“${name}”${project}, in a new chat.`) };
    case "add_project":
      return {
        head: tx("إضافة مشروع", "Add a project"),
        body: input.create === true ? tx(`«${name}»، في مجلد جديد فارغ.`, `“${name}”, in a new empty folder.`) : tx(`«${name}»، من مجلد موجود.`, `“${name}”, from an existing folder.`),
      };
    case "new_chat":
      return { head: tx("فتح محادثة جديدة", "Open a new chat"), body: project ? tx(`محادثة${project}.`, `A chat${project}.`) : tx("محادثة بدون مشروع.", "A chat without a project.") };
    default:
      return null;
  }
}
