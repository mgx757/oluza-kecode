import { MAX_ANSWER_CHARS, type AskQuestion } from "@kecode/shared";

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
