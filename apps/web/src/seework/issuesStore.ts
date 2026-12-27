import type { ServerEvent } from "@seework/shared";

type IssuesEvent = Extract<ServerEvent, { type: "issues" }>;

/** آخر رد لكل محادثة، خارج الـ reducer: النافذة بس تحتاجه */
class IssuesStore {
  private last: { sessionId: string; event: IssuesEvent } | null = null;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.last;
  clear() {
    this.last = null;
    for (const l of this.listeners) l();
  }
  handle(e: ServerEvent): boolean {
    if (e.type !== "issues") return false;
    // رد الإضافة ما فيه قائمة: تبقى المعروضة
    const prev = this.last?.sessionId === e.sessionId ? this.last.event : undefined;
    this.last = { sessionId: e.sessionId, event: { ...e, ...(!e.issues && prev?.issues ? { issues: prev.issues } : {}), ...(!e.repo && prev?.repo ? { repo: prev.repo } : {}) } };
    for (const l of this.listeners) l();
    return true;
  }
}
export const issuesStore = new IssuesStore();
