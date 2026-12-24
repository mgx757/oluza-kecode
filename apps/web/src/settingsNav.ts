/** طلب فتح الإعدادات من أي مكان (بطاقات المحرّكات وقائمة المحرّك)؛ App يستمع له */
const OPEN_SETTINGS = "kecode:open-settings";
/** section = عنوان قسم في الإعدادات (مثل set-eng) ينعرض بعد ما تنفتح */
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
const OPEN_TASKS = "kecode:open-tasks";
export const openTasks = () => void window.dispatchEvent(new Event(OPEN_TASKS));
export function onOpenTasksRequest(fn: () => void): () => void {
  window.addEventListener(OPEN_TASKS, fn);
  return () => window.removeEventListener(OPEN_TASKS, fn);
}
export function onOpenSettingsRequest(fn: () => void): () => void {
  window.addEventListener(OPEN_SETTINGS, fn);
  return () => window.removeEventListener(OPEN_SETTINGS, fn);
}
