/** أوامر فحص المشروع (زر «شغّل الفحوص»): ما تنشغّل إلا بطلب المستخدم، أو بعد كل دور غيّر ملفات لو فعّل auto */
export interface ChecksConfig {
  commands: string[];
  /** يشغّل الفحوص تلقائياً بعد كل دور غيّر ملفات (مطفأ افتراضياً) */
  auto: boolean;
  /** لو فشلت الفحوص التلقائية: يرسل الفشل للوكيل يصلحه ويعيد الفحص، بحد أقصى */
  fix?: boolean;
  /** لغة رسالة الإصلاح (لغة الواجهة وقت الحفظ) */
  lang?: "ar" | "en";
}

export const MAX_CHECK_COMMANDS = 8;

/** نتيجة أمر فحص واحد؛ output = آخر جزء من المخرجات */
/** خطوة في خطة الوكيل (update_plan) */
export interface AgentPlanStep {
  step: string;
  status: "pending" | "in_progress" | "completed";
}
export const AGENT_PLAN_STATUSES = ["pending", "in_progress", "completed"] as const;
export const MAX_AGENT_PLAN_STEPS = 20;
export const MAX_AGENT_PLAN_STEP_CHARS = 200;

export interface CheckRun {
  command: string;
  ok: boolean;
  code?: number;
  output: string;
  /** سبب غير الكود: ما انشغّل، تجاوز المهلة، أُوقف، أو ما انشغّل لأن اللي قبله فشل بإيقاف */
  message?: string;
}

/** آخر جزء من مخرجات الأمر الفاشل اللي نرسله للوكيل */
export const FAILURE_OUTPUT_CHARS = 3000;

/** رسالة «صلّح الفحوص» للوكيل: الأوامر اللي فشلت وآخر جزء من مخرجاتها. auto = أرسلها SeeWork لحاله ويعيد الفحص بنفسه */
export function checksFailurePrompt(results: readonly CheckRun[], english: boolean, auto = false): string {
  const t = (ar: string, en: string) => (english ? en : ar);
  const tail = (s: string) => (s.length > FAILURE_OUTPUT_CHARS ? `…\n${s.slice(s.length - FAILURE_OUTPUT_CHARS)}` : s);
  const parts = results
    .filter((r) => !r.ok && !r.message?.startsWith("ما انشغّل"))
    .map((r) => {
      const status = r.code !== undefined ? t(`الكود ${r.code}`, `exit code ${r.code}`) : (r.message ?? t("فشل", "failed"));
      return `$ ${r.command} (${status})\n\`\`\`\n${tail(r.output.trim()) || t("(بدون مخرجات)", "(no output)")}\n\`\`\``;
    });
  const head = auto
    ? t(
        "فشلت فحوص المشروع بعد التغييرات. صلّح السبب، ولا تحذف الاختبارات أو تعطّلها عشان تنجح. SeeWork بيعيد الفحص بعد ما تخلص:",
        "The project checks failed after the changes. Fix the cause, and don’t delete or disable tests to make them pass. SeeWork will run the checks again when you finish:",
      )
    : t("فشلت فحوص المشروع بعد التغييرات. صلّحها وشغّلها مرة ثانية للتأكد:", "The project checks failed after the changes. Please fix them, then run them again to confirm:");
  return `${head}\n\n${parts.join("\n\n")}`;
}
