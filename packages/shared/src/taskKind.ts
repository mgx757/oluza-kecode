/**
 * نوع المهمة من نص رسالة المستخدم، بالكلمات وبدون ما نسأل نموذج: نستخدمه لتقسيم نتائج المحرّكات
 * ولاقتراح المحرّك قبل الإرسال. أول فعل في الرسالة يغلب («أصلح الزر وأضف اختبار» = إصلاح).
 * null = ما نعرف («كمّل»، «طيب»)، والأفضل نقول ما نعرف على إننا نخمّن.
 */
export const TASK_KINDS = ["fix", "feature", "refactor", "tests", "docs", "question"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** اللي يهمنا أول الرسالة: بعدها سجلات وكود ملصوق فيها كلمات ما تخص الطلب */
const KIND_CHARS = 400;

// حدود الكلمة: \b ما تعرف العربي. قبل الكلمة العربية نقبل و/ف/ال
const enWords = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${words})(?![\\p{L}\\p{N}_-])`, "iu");
const arWords = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])[وف]?(?:${words})(?![\\p{L}\\p{N}])`, "u");

const KIND_MAKE_EN = "add|write|create|generate|update|improve|increase|cover";
const KIND_MAKE_AR = "اضف|ضيف|اضافه|اكتب|سو|سوي|انشي|انشاء|حدث|زد|زود|حسن";
const KIND_PATTERNS: Array<[TaskKind, RegExp[]]> = [
  ["tests", [enWords(`(?:${KIND_MAKE_EN})\\b[^.\\n]{0,40}?\\b(?:tests?|specs?|test coverage)`), arWords(`(?:${KIND_MAKE_AR})[^.\\n]{0,40}?(?<!\\p{L})(?:ال)?(?:اختبار|اختبارات|تستات)`), enWords("test")]],
  ["docs", [enWords(`(?:${KIND_MAKE_EN})\\b[^.\\n]{0,40}?\\b(?:docs?|documentation|readme|changelog|jsdoc|comments?)`), arWords(`(?:${KIND_MAKE_AR})[^.\\n]{0,40}?(?<!\\p{L})(?:ال)?(?:توثيق|دليل|تعليقات|readme)`), enWords("document|docs"), arWords("وثق|توثيق")]],
  ["fix", [enWords("fix(?:es|ed|ing)?|repair|resolve|debug|bug|broken|crash(?:es|ed|ing)?|error|fails?|failing|not working|doesn't work"), arWords("اصلح|صلح|اصلاح|تصليح|عالج|حل|خطا|مشكله|عطل|خربان|يعلق|ما يشتغل|ما تشتغل|ما يظهر|ما تظهر|ما يفتح|ما تفتح")]],
  ["refactor", [enWords("refactor(?:ing)?|clean ?up|simplify|rename|restructure|reorganize|split|extract|dedupe|optimi[sz]e"), arWords("نظف|رتب|بسط|اعد هيكله|اعاده هيكله|اعد تنظيم|اعد تسميه|غير اسم|قسم|حسن الكود|حسن الاداء")]],
  ["feature", [enWords("add|build|create|implement|make|support|introduce|write|develop|integrate|change|update"), arWords("اضف|ضيف|اضافه|ابن|ابني|سو|سوي|انشي|انشاء|نفذ ميزه|ميزه|طور|خل|خلي|ابي|ابغي|اكتب|غير|حدث|اربط")]],
  ["question", [enWords("why|how|what|where|which|when|who|explain|describe|review|compare|is there|does|can you tell"), arWords("ليش|لماذا|كيف|ايش|وش|شنو|ما هو|ما هي|وين|اين|متي|كم|هل|اشرح|وضح|راجع|قارن")]],
];

const kindText = (text: string) =>
  text.slice(0, KIND_CHARS).normalize("NFKC").replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[ئ]/g, "ي").replace(/’/g, "'");

export function taskKind(text: string): TaskKind | null {
  const t = kindText(text);
  let best: { kind: TaskKind; at: number } | null = null;
  // بنفس الموضع يغلب الأول في القائمة: «أضف اختبارات» = اختبارات، مو ميزة
  for (const [kind, patterns] of KIND_PATTERNS) {
    for (const p of patterns) {
      const at = p.exec(t)?.index ?? -1;
      if (at >= 0 && (!best || at < best.at)) best = { kind, at };
    }
  }
  return best?.kind ?? null;
}
