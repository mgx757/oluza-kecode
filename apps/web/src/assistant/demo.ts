import { composerText as tx } from "../composerLocale";
import type { MsName } from "../seework/icons.gen";
import type { Mood } from "./orb";

/** محادثات تمثيلية لمعاينة التصميم: ما تنفّذ شي. لما نشغّل البوت فعلياً ينحذف هذا الملف */
export type Beat =
  | { at: number; mood: Mood }
  /** خطوة تنضاف شغّالة، وتكتمل مع اللي بعدها */
  | { at: number; step: string }
  | { at: number; say: string }
  /** بطاقة قرار: البوت يوقف لين يرد المستخدم */
  | { at: number; ask: { title: string; detail: string; yes: string } };

export interface Suggestion { icon: MsName; text: string; beats: Beat[]; /** بعد الموافقة */ after?: Beat[] }

export const suggestions = (): Suggestion[] => [
  {
    icon: "checklist",
    text: tx("وزّع مهام مشروع shop على الوكلاء", "Split the shop project’s tasks between agents"),
    beats: [
      { at: 0, mood: "think" },
      { at: 1300, mood: "work" },
      { at: 1300, step: tx("قرأت 6 مهام في shop", "Read 6 tasks in shop") },
      { at: 2500, step: tx("سلّمت 3 مهام إلى Claude", "Gave 3 tasks to Claude") },
      { at: 3600, step: tx("سلّمت 3 مهام إلى Codex", "Gave 3 tasks to Codex") },
      { at: 4800, mood: "happy" },
      { at: 4800, say: tx("وُزّعت المهام الست. بدأ الوكيلان العمل، وسأنبّهك عند أول موافقة.", "All six tasks are assigned. Both agents have started, and I’ll tell you when one needs approval.") },
    ],
  },
  {
    icon: "rate_review",
    text: tx("ما الذي ينتظر موافقتي؟", "What is waiting for my approval?"),
    beats: [
      { at: 0, mood: "think" },
      { at: 1200, mood: "alert" },
      { at: 1200, ask: { title: tx("Codex يريد تشغيل أمر", "Codex wants to run a command"), detail: "pnpm install zod", yes: tx("اسمح", "Allow") } },
    ],
    after: [
      { at: 0, mood: "happy" },
      { at: 200, say: tx("سمحت بالأمر، ولا شيء آخر ينتظرك.", "Allowed. Nothing else is waiting for you.") },
    ],
  },
  {
    icon: "error",
    text: tx("لماذا فشل آخر فحص؟", "Why did the last check fail?"),
    beats: [
      { at: 0, mood: "work" },
      { at: 200, step: tx("فتحت نتيجة الفحص", "Opened the check result") },
      { at: 1500, step: tx("قرأت cart.test.ts", "Read cart.test.ts") },
      { at: 2800, mood: "error" },
      { at: 2800, say: tx("اختبار واحد فشل: المجموع يُحسب قبل الخصم. يستطيع Claude إصلاحه في المحادثة نفسها.", "One test failed: the total is calculated before the discount. Claude can fix it in the same chat.") },
    ],
  },
  {
    icon: "tune",
    text: tx("حوّل المظهر إلى الأسود", "Switch the look to black"),
    beats: [
      { at: 0, mood: "work" },
      { at: 200, step: tx("غيّرت اللون إلى Pure Black", "Changed the colour to Pure Black") },
      { at: 1400, mood: "happy" },
      { at: 1400, say: tx("صار المظهر أسود. قل «تراجع» لإعادته كما كان.", "The look is black now. Say “undo” to bring it back.") },
    ],
  },
];

/** أي كلام يكتبه المستخدم في المعاينة */
export const freeReply = (): Beat[] => [
  { at: 0, mood: "think" },
  { at: 1700, mood: "happy" },
  { at: 1700, say: tx("هذه معاينة للتصميم، فلا أنفّذ الطلبات بعد. جرّب أحد الاقتراحات لترى كيف سأعمل.", "This is a design preview, so I don’t run requests yet. Try a suggestion to see how I’ll work.") },
];

export const moodLabel = (m: Mood) =>
  ({
    idle: tx("جاهز", "Ready"),
    listen: tx("أستمع إليك", "Listening"),
    think: tx("أفكّر", "Thinking"),
    work: tx("أعمل", "Working"),
    happy: tx("تم", "Done"),
    alert: tx("أحتاج إلى ردّك", "I need your answer"),
    error: tx("وجدت مشكلة", "Found a problem"),
    sleep: tx("نائم", "Asleep"),
  })[m];
