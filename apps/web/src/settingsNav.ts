import type { Engine } from "@seework/shared";

/** طلب فتح الإعدادات من أي مكان (بطاقات المحرّكات وقائمة المحرّك)؛ App يستمع له */
const OPEN_SETTINGS = "seework:open-settings";
const OPEN_AGENTS = "seework:open-agents";
/** صفحة الوكلاء، ومعها إعدادات وكيل واحد (حسابه أو مفتاحه) */
export const openAgents = (engine?: Engine) => void window.dispatchEvent(new CustomEvent(OPEN_AGENTS, { detail: engine ?? null }));
export function onOpenAgentsRequest(fn: (engine: Engine | null) => void): () => void {
  const on = (e: Event) => fn((e as CustomEvent<Engine | null>).detail);
  window.addEventListener(OPEN_AGENTS, on);
  return () => window.removeEventListener(OPEN_AGENTS, on);
}
/** section = عنوان قسم في الإعدادات (مثل set-remote) ينعرض بعد ما تنفتح */
export const openSettings = (section?: string) => {
  window.dispatchEvent(new Event(OPEN_SETTINGS));
  if (!section) return;
  // النافذة تنرسم بعد الحدث: نحاول كم مرة لين يظهر القسم
  let tries = 0;
  const reveal = () => {
    const el = document.getElementById(section);
    if (el) {
      el.scrollIntoView({ block: "start" });
      return;
    }
    if (++tries < 20) requestAnimationFrame(reveal);
  };
  requestAnimationFrame(reveal);
};
/** فتح صفحة المهام من داخل المحادثة (بطاقة «انضافت للمهام») */
const OPEN_TASKS = "seework:open-tasks";
export const openTasks = () => void window.dispatchEvent(new Event(OPEN_TASKS));
export function onOpenTasksRequest(fn: () => void): () => void {
  window.addEventListener(OPEN_TASKS, fn);
  return () => window.removeEventListener(OPEN_TASKS, fn);
}
export function onOpenSettingsRequest(fn: () => void): () => void {
  window.addEventListener(OPEN_SETTINGS, fn);
  return () => window.removeEventListener(OPEN_SETTINGS, fn);
}
