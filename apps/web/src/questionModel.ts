import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MULTI_ANSWER_SEPARATOR, type AskQuestion, type Attachment } from "@seework/shared";
import { readBase64 } from "./attachments";

/** اختيار المستخدم لسؤال واحد: الخيارات المختارة (labels) و«إجابة أخرى» */
export interface Draft {
  chosen: string[];
  other: string;
  /** مرفقات الإجابة الحرة (قبل الإرسال)؛ غائبة لو ما فيه */
  files?: DraftFile[];
}

export interface DraftFile {
  id: string;
  file: File;
}

export const emptyDraft = (): Draft => ({ chosen: [], other: "" });

/** ضغطة على خيار: في الاختيار الواحد تستبدل كل شي (وتمسح الإجابة الأخرى)، وفي المتعدد تبدّل الخيار */
export function toggleOption(q: AskQuestion, d: Draft, label: string): Draft {
  if (!q.multiSelect) return { chosen: [label], other: "" }; // الاختيار يلغي الإجابة الحرة ومرفقاتها
  return { ...d, chosen: d.chosen.includes(label) ? d.chosen.filter((x) => x !== label) : [...d.chosen, label] };
}

/** كتابة «إجابة أخرى»: في الاختيار الواحد تلغي الخيار المختار (الجواب واحد) */
export function setOther(q: AskQuestion, d: Draft, other: string): Draft {
  return q.multiSelect ? { ...d, other } : { ...d, chosen: other.trim() ? [] : d.chosen, other };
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

/** زر الإرفاق للإجابة الحرة بس: سؤال بلا خيارات، أو سؤال بخيارات كتب المستخدم فيه «إجابة أخرى» */
export const canAttach = (q: AskQuestion, d: Draft): boolean => q.options.length === 0 || d.other.trim() !== "";

/** المرفقات اللي تنرسل فعلاً: بس للأسئلة اللي إجابتها حرة الحين (لو رجع المستخدم لخيار ما ترسل مرفقاتها) */
export const activeFiles = (q: AskQuestion, d: Draft): DraftFile[] => (canAttach(q, d) ? (d.files ?? []) : []);

export interface AddResult {
  drafts: Draft[];
  tooBig: string[];
  /** كم ملف انرفض لأن عدد مرفقات الجواب وصل الحد */
  dropped: number;
}

/** يضيف ملفات لإجابة سؤال بنفس قيود مرفقات الرسالة: حد حجم الملف، وحد عدد مرفقات الجواب كله */
export function addDraftFiles(questions: AskQuestion[], drafts: Draft[], qi: number, incoming: DraftFile[]): AddResult {
  const tooBig = incoming.filter((f) => f.file.size > MAX_ATTACHMENT_BYTES).map((f) => f.file.name);
  const ok = incoming.filter((f) => f.file.size <= MAX_ATTACHMENT_BYTES);
  const used = questions.reduce((n, q, i) => n + activeFiles(q, drafts[i] ?? emptyDraft()).length, 0);
  const room = Math.max(0, MAX_ATTACHMENTS - used);
  const take = ok.slice(0, room);
  return {
    drafts: drafts.map((d, i) => (i === qi ? { ...d, files: [...(d.files ?? []), ...take] } : d)),
    tooBig,
    dropped: ok.length - take.length,
  };
}

export const removeDraftFile = (d: Draft, id: string): Draft => ({ ...d, files: (d.files ?? []).filter((f) => f.id !== id) });

/** مرفقات الجواب للإرسال (نص السؤال ← ملفات)، أو undefined لو ما فيه */
export async function buildAttachments(questions: AskQuestion[], drafts: Draft[]): Promise<Record<string, Attachment[]> | undefined> {
  const out: Record<string, Attachment[]> = {};
  for (const [i, q] of questions.entries()) {
    const files = activeFiles(q, drafts[i] ?? emptyDraft());
    if (!files.length) continue;
    out[q.question] = await Promise.all(files.map(async ({ file }) => ({ name: file.name, mime: file.type || "application/octet-stream", dataBase64: await readBase64(file) })));
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * SeeWork: Enter في حقل «إجابة أخرى» يرسل الجواب بس لو الحقل نفسه فيه نص والجواب كامل.
 * Enter في حقل فاضي (أو مسافات) ما يرسل شي، حتى لو الخيارات مختارة: الإرسال وقتها بضغطة «إرسال» بس
 */
export function submitsOnEnter(ready: boolean, other: string): boolean {
  return ready && other.trim().length > 0;
}
