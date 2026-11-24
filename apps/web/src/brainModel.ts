import { BRAIN_MAX_BYTES, BRAIN_MAX_DOCS, BRAIN_MAX_TITLE, type BrainApplied, type BrainBudget, type BrainDoc } from "@seework/shared";

/** منطق محرر عقل المشروع (بدون React): الإضافة والتسمية والحذف وحدود الحجم */

const bytes = (s: string) => new TextEncoder().encode(s).length;

export const docBytes = (d: BrainDoc) => bytes(d.title) + bytes(d.content);
export const brainUsage = (docs: BrainDoc[]) => ({ count: docs.length, bytes: docs.reduce((n, d) => n + docBytes(d), 0) });

/** سبب يمنع الحفظ (نفس حدود الخادم)، أو null لو سليم */
export function brainProblem(docs: BrainDoc[]): string | null {
  if (docs.length > BRAIN_MAX_DOCS) return `الحد الأقصى ${BRAIN_MAX_DOCS} وثيقة.`;
  if (docs.some((d) => !d.title.trim())) return "عنوان الوثيقة مطلوب.";
  if (docs.some((d) => d.title.trim().length > BRAIN_MAX_TITLE)) return `عنوان الوثيقة أطول من ${BRAIN_MAX_TITLE} حرف.`;
  if (brainUsage(docs).bytes > BRAIN_MAX_BYTES) return `حجم الوثائق يتعدى ${BRAIN_MAX_BYTES / 1024} كيلوبايت.`;
  return null;
}

export const newDocId = (): string => globalThis.crypto?.randomUUID?.() ?? `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** وثيقة جديدة بعنوان فريد («وثيقة جديدة»، «وثيقة جديدة 2»…) */
export function addDoc(docs: BrainDoc[], id: string = newDocId(), now = Date.now()): BrainDoc[] {
  const base = "وثيقة جديدة";
  const taken = new Set(docs.map((d) => d.title));
  let title = base;
  for (let n = 2; taken.has(title); n++) title = `${base} ${n}`;
  return [...docs, { id, title, content: "", updatedAt: now }];
}

export const renameDoc = (docs: BrainDoc[], id: string, title: string): BrainDoc[] => docs.map((d) => (d.id === id ? { ...d, title } : d));
export const editDoc = (docs: BrainDoc[], id: string, content: string): BrainDoc[] => docs.map((d) => (d.id === id ? { ...d, content } : d));
export const deleteDoc = (docs: BrainDoc[], id: string): BrainDoc[] => docs.filter((d) => d.id !== id);

/** هل المسودة تختلف عن المحفوظ (العنوان أو المحتوى أو العدد) */
export function brainDirty(saved: BrainDoc[], draft: BrainDoc[]): boolean {
  if (saved.length !== draft.length) return true;
  return draft.some((d, i) => saved[i].id !== d.id || saved[i].title !== d.title || saved[i].content !== d.content);
}

/** الوثيقة المحددة بعد تغيّر القائمة: نفسها لو باقية، وإلا الأولى */
export const pickSelected = (docs: BrainDoc[], id: string | null) => (docs.some((d) => d.id === id) ? id : (docs[0]?.id ?? null));

export const SOURCE_LABEL: Record<BrainApplied["source"], string> = { global: "عامة", project: "المشروع" };

/** تقدير توكنز المحقون للعرض: «≈ 1,250 توكن» */
export const tokensLabel = (b: Pick<BrainBudget, "tokens">) => `≈ ${b.tokens.toLocaleString("en-US")} توكن`;
export const budgetKb = (bytes: number) => Math.round(bytes / 1024);

/** يحرّك وثيقة لموضع (ترتيب الحقن) */
export function moveDocTo(docs: BrainDoc[], id: string, to: number): BrainDoc[] {
  const from = docs.findIndex((d) => d.id === id);
  if (from < 0) return docs;
  const next = docs.slice();
  const [d] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, d!);
  return next;
}

/** عنوان فريد بنفس الأساس («قواعد الكود»، «قواعد الكود 2»…) */
export function uniqueTitle(docs: BrainDoc[], base: string): string {
  const taken = new Set(docs.map((d) => d.title));
  let title = base;
  for (let n = 2; taken.has(title); n++) title = `${base} ${n}`;
  return title;
}

/** وثيقة جديدة بعنوان ومحتوى (قالب أو استيراد) في آخر القائمة */
export function addFilled(docs: BrainDoc[], title: string, content: string, id: string = newDocId(), now = Date.now()): BrainDoc[] {
  return [...docs, { id, title: uniqueTitle(docs, title), content, updatedAt: now }];
}

/** نسخة من وثيقة تحتها مباشرة («… (نسخة)») */
export function duplicateDoc(docs: BrainDoc[], id: string, newId: string = newDocId(), now = Date.now()): BrainDoc[] {
  const i = docs.findIndex((d) => d.id === id);
  if (i < 0) return docs;
  const src = docs[i]!;
  const copy: BrainDoc = { id: newId, title: uniqueTitle(docs, `${src.title} (نسخة)`), content: src.content, updatedAt: now };
  return [...docs.slice(0, i + 1), copy, ...docs.slice(i + 1)];
}

/** قوالب «وثيقة جديدة» */
export const BRAIN_TEMPLATES: { id: string; title: string; content: string }[] = [
  { id: "code", title: "قواعد الكود", content: "# قواعد الكود\n\n- اللغة والأسلوب: \n- التسمية: \n- الاختبارات: \n- لا تضف تبعيات جديدة بدون سبب واضح.\n" },
  { id: "arch", title: "قرارات معمارية", content: "# قرارات معمارية\n\n## <القرار>\n- السياق: \n- القرار: \n- السبب: \n- البدائل المرفوضة: \n" },
  { id: "cmds", title: "أوامر المشروع", content: "# أوامر المشروع\n\n```sh\n# التثبيت\n\n# التشغيل\n\n# الاختبارات\n\n# فحص الأنواع / lint\n```\n" },
  { id: "dont", title: "ممنوعات", content: "# ممنوعات\n\n- لا تعدّل: \n- لا تشغّل: \n- لا تدفع (push) أو تنشر بدون طلب صريح.\n" },
];

/** الحجم بالكيلوبايت للعرض (منزلة وحدة) */
export const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
