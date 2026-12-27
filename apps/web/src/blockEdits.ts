/** تعديلات المستخدم على كود ونصوص الردود. على هذا الجهاز بس: الرد الأصلي عند المحرّك ما يتغيّر */
const KEY = "seework.blockEdits";
/** الأقدم ينحذف بعد هذا العدد */
const MAX = 100;

type Saved = [id: string, text: string][];

const idOf = (text: string) => {
  let a = 5381;
  let b = 52711;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = ((a * 33) ^ c) >>> 0;
    b = ((b * 31) ^ c) >>> 0;
  }
  return `${text.length}-${a.toString(36)}${b.toString(36)}`;
};

function read(): Saved {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is [string, string] => Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "string") : [];
  } catch {
    return [];
  }
}

/** النص بعد تعديله، أو null لو ما تعدّل */
export const editedBlock = (original: string): string | null => read().find(([id]) => id === idOf(original))?.[1] ?? null;

/** null أو نفس الأصل: يرجع للأصل */
export function saveBlockEdit(original: string, next: string | null) {
  const id = idOf(original);
  const rest = read().filter(([x]) => x !== id);
  if (next !== null && next !== original) rest.push([id, next]);
  try {
    localStorage.setItem(KEY, JSON.stringify(rest.slice(-MAX)));
  } catch {
    /* المساحة ممتلئة: التعديل يبقى في الصفحة المفتوحة */
  }
}
