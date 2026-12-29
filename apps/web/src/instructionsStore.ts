import type { ServerEvent } from "@seework/shared";

type Loaded = Extract<ServerEvent, { type: "instructions" }>;

/** آخر رد لتعليمات مشروع: نافذة إعداداته بس تحتاجه */
class InstructionsStore {
  private last: Loaded | null = null;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.last;
  handle(e: ServerEvent): boolean {
    if (e.type !== "instructions") return false;
    // فشل الحفظ: الملفات المعروضة تبقى مع السبب
    this.last = e.error && this.last?.dir === e.dir ? { ...this.last, saved: undefined, error: e.error } as Loaded : e;
    for (const l of this.listeners) l();
    return true;
  }
}
export const instructionsStore = new InstructionsStore();
