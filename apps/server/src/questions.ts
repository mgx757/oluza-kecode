import { MAX_ANSWER_CHARS, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, type AskQuestion, type Attachment } from "@seework/shared";

const str = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * أسئلة AskUserQuestion من مدخلات الأداة (شكلها في SDK: AskUserQuestionInput).
 * خيارات فاضية = سؤال بإجابة حرة (تعرض البطاقة خانة «إجابة أخرى» دايماً).
 * يرجع null لو الشكل مو متوقع، فتنعرض الأداة كطلب موافقة عادي بدل بطاقة ناقصة.
 */
export function parseQuestions(input: Record<string, unknown>): AskQuestion[] | null {
  const raw = input.questions;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 4) return null;
  const out: AskQuestion[] = [];
  const seen = new Set<string>();
  for (const q of raw as Record<string, unknown>[]) {
    if (!q || !str(q.question) || seen.has(q.question) || !Array.isArray(q.options)) return null;
    const options = (q.options as Record<string, unknown>[]).map((o) => (o && str(o.label) ? { label: o.label, description: typeof o.description === "string" ? o.description : "" } : null));
    if (options.some((o) => !o)) return null;
    seen.add(q.question);
    out.push({ question: q.question, header: typeof q.header === "string" ? q.header : "", options: options as AskQuestion["options"], multiSelect: q.multiSelect === true });
  }
  return out;
}

/**
 * يتحقق من جواب المستخدم: كل سؤال له جواب نصي غير فارغ، وما فيه مفاتيح لأسئلة ما انسألت.
 * يرجع الأجوبة مرتبة ومنظفة، أو يرمي برسالة عربية.
 */
export function checkAnswers(questions: AskQuestion[], answers: unknown): Record<string, string> {
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) throw new Error("الجواب غير صالح.");
  const given = answers as Record<string, unknown>;
  const asked = new Set(questions.map((q) => q.question));
  if (Object.keys(given).some((k) => !asked.has(k))) throw new Error("الجواب فيه سؤال ما انسأل.");
  const out: Record<string, string> = {};
  for (const q of questions) {
    const a = given[q.question];
    if (!str(a)) throw new Error("جاوب على كل الأسئلة أولاً.");
    if (a.length > MAX_ANSWER_CHARS) throw new Error("الجواب أطول من المسموح.");
    out[q.question] = a.trim();
  }
  return out;
}

/**
 * يتحقق من مرفقات الجواب قبل ما نكتب أي شي على القرص: مفاتيحها أسئلة انسألت، الشكل سليم، العدد الكلي
 * بحد مرفقات الرسالة، وكل ملف بحد حجم المرفق (نحسبه من طول base64 بدون فك الترميز).
 * يرجع القائمة مرتبة بترتيب الأسئلة مع الحجم للسجل، أو يرمي برسالة عربية. الواجهة ممكن ترسل أكثر من الحد، فما نثق فيها.
 */
export function checkAnswerAttachments(questions: AskQuestion[], raw: unknown): { question: string; attachment: Attachment; size: number }[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("المرفقات غير صالحة.");
  const given = raw as Record<string, unknown>;
  const asked = new Set(questions.map((q) => q.question));
  if (Object.keys(given).some((k) => !asked.has(k))) throw new Error("المرفقات فيها سؤال ما انسأل.");
  const out: { question: string; attachment: Attachment; size: number }[] = [];
  for (const q of questions) {
    const list = given[q.question];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw new Error("المرفقات غير صالحة.");
    for (const a of list as Record<string, unknown>[]) {
      if (!a || typeof a.name !== "string" || !a.name || typeof a.mime !== "string" || typeof a.dataBase64 !== "string") throw new Error("المرفقات غير صالحة.");
      const b64 = a.dataBase64;
      const size = Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
      if (size > MAX_ATTACHMENT_BYTES) throw new Error(`الملف ${a.name} أكبر من الحد المسموح`);
      out.push({ question: q.question, attachment: { name: a.name, mime: a.mime, dataBase64: b64 }, size });
    }
  }
  if (out.length > MAX_ATTACHMENTS) throw new Error(`الحد الأقصى ${MAX_ATTACHMENTS} مرفقات في الجواب.`);
  return out;
}
