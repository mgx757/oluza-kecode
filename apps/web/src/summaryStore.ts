import type { ServerEvent } from "@seework/shared";

type Run = { running: boolean; error?: string };
const IDLE: Run = { running: false };

/** الوكيل يكتب ملخص أي محادثة، خارج الـ reducer: نافذة الذاكرة بس تحتاجه */
class SummaryStore {
  private runs = new Map<string, Run>();
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = (sessionId: string) => this.runs.get(sessionId) ?? IDLE;
  handle(e: ServerEvent): boolean {
    if (e.type === "sync") {
      // الخادم انقطع أو اشتغل من جديد: اللي كان يكتب ما بيرد
      if (this.runs.size) this.runs.clear();
    } else if (e.type === "summary-run") this.runs.set(e.sessionId, { running: e.running, ...(e.error ? { error: e.error } : {}) });
    else return false;
    for (const l of this.listeners) l();
    return e.type !== "sync";
  }
}
export const summaryStore = new SummaryStore();
