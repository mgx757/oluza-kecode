import type { FeedItem } from "./useServer";

/** سقف سياق الدردشة المنقول لمشروع: آخر الرسائل النصية، وبعدد أحرف محدود */
const MAX_MESSAGES = 20;
const MAX_CHARS = 6000;

/**
 * سياق الدردشة: آخر رسائل المستخدم والوكيل النصية (الأحدث يبقى لو تعدّت السقف). null = ما فيه رسائل.
 * ليش مو ملخص المحرّك: أمر compact يختصر ذاكرة الجلسة نفسها وما يرجّع نص الملخص في أي محرّك.
 */
export function chatContext(feed: FeedItem[] | undefined): string | null {
  const texts = (feed ?? []).flatMap((f) => ((f.kind === "user" || f.kind === "assistant") && f.text.trim() ? [`${f.kind === "user" ? "المستخدم" : "الوكيل"}: ${f.text.trim()}`] : []));
  if (!texts.length) return null;
  const chars = [...texts.slice(-MAX_MESSAGES).join("\n\n")];
  return chars.length > MAX_CHARS ? `…${chars.slice(-MAX_CHARS).join("")}` : chars.join("");
}

/** النص الجاهز في مربع كتابة الجلسة الجديدة */
export const movePrompt = (title: string, context: string) => `سياق من دردشة سابقة «${title}»:\n${context}\n\nكمّل من هنا.`;
