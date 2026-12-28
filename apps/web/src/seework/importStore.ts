import type { ServerEvent } from "@seework/shared";

type ImportEvent = Extract<ServerEvent, { type: "import-chats" }>;

/** رد نافذة الاستيراد، خارج الـ reducer: النافذة بس تحتاجه. رد الاستيراد ما فيه قائمة، فتبقى المعروضة */
class ImportStore {
  private last: ImportEvent | null = null;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.last;
  private set(v: ImportEvent | null) {
    this.last = v;
    for (const l of this.listeners) l();
  }
  clear() {
    this.set(null);
  }
  handle(e: ServerEvent): boolean {
    if (e.type !== "import-chats") return false;
    this.set({ ...e, ...(!e.chats && this.last?.chats ? { chats: this.last.chats } : {}) });
    return true;
  }
}
export const importStore = new ImportStore();
