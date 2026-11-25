import { mkdirSync } from "node:fs";
import path from "node:path";
import { userDataDir } from "./datadir.js";

/**
 * مجلد «الدردشات المنفصلة»: جلسات ما هي مربوطة بمشروع. مجلد واحد داخل مجلد بيانات SeeWork (مو داخل أي مشروع للمستخدم)،
 * فتتجمّع كل الدردشات المنفصلة تحت «مشروع» واحد في القائمة، وما نلمس أي مجلد ثاني. مو مستودع git، فالجلسة فيه مباشرة (direct).
 */
export const chatsDir = () => path.join(userDataDir(), "chats");

const dirKey = (dir: string) => path.resolve(dir).replace(/\\/g, "/").toLowerCase();

/** المجلد هو مجلد الدردشات المنفصلة (أو مساره القديم قبل تغيير الاسم من Kecode) */
export function isChatsDir(dir: string): boolean {
  const chats = dirKey(chatsDir());
  const key = dirKey(dir);
  return key === chats || key === chats.replace(/\/seework\/chats$/, "/kecode/chats");
}

/** ينشئه لو ما هو موجود؛ undefined لو تعذّر (القرص ممتلئ أو ممنوع)، فالواجهة ترجع تطلب مجلداً */
export function ensureChatsDir(): string | undefined {
  try {
    mkdirSync(chatsDir(), { recursive: true });
    return chatsDir();
  } catch {
    return undefined;
  }
}
