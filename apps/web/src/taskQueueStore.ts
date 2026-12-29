import type { QueuedTask, ServerEvent } from "@seework/shared";

const NONE: QueuedTask[] = [];

/** المهام اللي تنتظر دورها على محرّكها، خارج الـ reducer: لوحة المهام بس تحتاجها */
class TaskQueueStore {
  private waiting: QueuedTask[] = NONE;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.waiting;
  handle(e: ServerEvent): boolean {
    // اتصال جديد: الخادم يرسل القائمة بعده لو فيها شي
    if (e.type !== "task-queue" && !(e.type === "sync" && this.waiting.length)) return false;
    this.waiting = e.type === "task-queue" && e.waiting.length ? e.waiting : NONE;
    for (const l of this.listeners) l();
    return e.type === "task-queue";
  }
}
export const taskQueueStore = new TaskQueueStore();
