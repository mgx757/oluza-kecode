import { MULTI_ANSWER_SEPARATOR, type AskQuestion } from "@seework/shared";

/** اختيار المستخدم لسؤال واحد: الخيارات المختارة (labels) و«إجابة أخرى» */
export interface Draft {
  chosen: string[];
  other: string;
}

export const emptyDraft = (): Draft => ({ chosen: [], other: "" });

/** ضغطة على خيار: في الاختيار الواحد تستبدل كل شي (وتمسح الإجابة الأخرى)، وفي المتعدد تبدّل الخيار */
export function toggleOption(q: AskQuestion, d: Draft, label: string): Draft {
  if (!q.multiSelect) return { chosen: [label], other: "" };
  return { chosen: d.chosen.includes(label) ? d.chosen.filter((x) => x !== label) : [...d.chosen, label], other: d.other };
}

/** كتابة «إجابة أخرى»: في الاختيار الواحد تلغي الخيار المختار (الجواب واحد) */
export function setOther(q: AskQuestion, d: Draft, other: string): Draft {
  return q.multiSelect ? { ...d, other } : { chosen: other.trim() ? [] : d.chosen, other };
}

/** نص الجواب بصيغة SDK: label الخيار، أو labels مفصولة بفواصل (بترتيب الخيارات)، أو النص الحر */
export function answerText(q: AskQuestion, d: Draft): string {
  const other = d.other.trim();
  if (!q.multiSelect) return other || d.chosen[0] || "";
  const labels = q.options.map((o) => o.label).filter((l) => d.chosen.includes(l));
  return [...labels, ...(other ? [other] : [])].join(MULTI_ANSWER_SEPARATOR);
}

/** أجوبة كل الأسئلة (نص السؤال ← الجواب)، أو null لو فيه سؤال بدون جواب */
export function buildAnswers(questions: AskQuestion[], drafts: Draft[]): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [i, q] of questions.entries()) {
    const a = answerText(q, drafts[i] ?? emptyDraft());
    if (!a) return null;
    out[q.question] = a;
  }
  return out;
}

/** العكس: من جواب محفوظ إلى ما يتعلّم في البطاقة المقفلة (الخيارات المختارة، والباقي «إجابة أخرى») */
export function parseAnswer(q: AskQuestion, answer: string | undefined): Draft {
  if (!answer) return emptyDraft();
  const labels = new Set(q.options.map((o) => o.label));
  if (!q.multiSelect) return labels.has(answer) ? { chosen: [answer], other: "" } : { chosen: [], other: answer };
  const parts = answer.split(MULTI_ANSWER_SEPARATOR);
  return { chosen: parts.filter((p) => labels.has(p)), other: parts.filter((p) => !labels.has(p)).join(MULTI_ANSWER_SEPARATOR) };
}
