import { allowedParentOrigins, type AttentionMessage } from "@seework/shared";

// الأصل الإضافي للتطوير يحقنه Vite وقت التشغيل؛ في الاختبارات (بدون define) يكون غير معرّف
const extraParent = typeof __EXTRA_PARENT_ORIGIN__ === "string" ? __EXTRA_PARENT_ORIGIN__ : null;

const isAllowedParent = (origin: string | undefined, extra: string | null = extraParent): origin is string => !!origin && allowedParentOrigins(extra).includes(origin);

/** قيمة ?cwd= المقبولة: مسار مطلق فقط (ويندوز: C:\ أو C:/ أو UNC، يونكس: /). غيره يُتجاهل */
export function parseCwdParam(search: string): string | null {
  const raw = new URLSearchParams(search).get("cwd")?.trim();
  if (!raw || raw.includes("\0")) return null;
  const winDrive = /^[A-Za-z]:[\\/]/;
  const unc = /^\\\\[^\\]/;
  return winDrive.test(raw) || unc.test(raw) || raw.startsWith("/") ? raw : null;
}

/** أصل الإطار الأب لو كنا مضمّنين وكان أصله في القائمة المسموحة، وإلا null */
export function allowedParentOrigin(win: Pick<Window, "parent" | "location" | "document"> = window, extra: string | null = extraParent): string | null {
  if (win.parent === (win as unknown as Window)) return null;
  const ancestors = (win.location as Location & { ancestorOrigins?: ArrayLike<string> }).ancestorOrigins;
  let origin: string | undefined = ancestors?.[0];
  if (!origin && win.document.referrer) {
    try {
      origin = new URL(win.document.referrer).origin;
    } catch {
      origin = undefined;
    }
  }
  return isAllowedParent(origin, extra) ? origin : null;
}

export const attentionMessage = (pending: number, working: boolean): AttentionMessage => ({ type: "seework:attention", pending, working });

/** يرسل للأب بالأصل المحدد بالضبط (ليس *)؛ يرجع false لو ما فيه أب مسموح */
export function postAttention(pending: number, working: boolean, win: Window = window, extra: string | null = extraParent): boolean {
  const origin = allowedParentOrigin(win, extra);
  if (!origin) return false;
  win.parent.postMessage(attentionMessage(pending, working), origin);
  return true;
}
