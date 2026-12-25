import type { BrowserState, ServerEvent } from "@kecode/shared";

/** المتصفح المدمج: حالته وصوره خارج الـ reducer (الصور كثيرة، وترسمها اللوحة مباشرة) */

export interface BrowserView {
  /** اللوحة مفتوحة في هذي النافذة */
  open: boolean;
  /** null = المتصفح مقفول */
  state: BrowserState | null;
  /** سبب رفض آخر أمر */
  error?: string;
  /** آخر عنوان انكتب: يرجع في الخانة لما ينقفل المتصفح */
  address: string;
}

const EMPTY: BrowserView = { open: false, state: null, address: "" };

class BrowserStore {
  private views = new Map<string, BrowserView>();
  private listeners = new Set<() => void>();
  private frames = new Map<string, (data: string) => void>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  get = (sessionId: string | undefined): BrowserView => (sessionId && this.views.get(sessionId)) || EMPTY;

  patch(sessionId: string, p: Partial<BrowserView>) {
    this.views.set(sessionId, { ...this.get(sessionId), ...p });
    for (const l of this.listeners) l();
  }

  toggle(sessionId: string) {
    this.patch(sessionId, { open: !this.get(sessionId).open });
  }

  /** اللوحة المفتوحة ترسم الصور بنفسها */
  onFrame(sessionId: string, fn: (data: string) => void) {
    this.frames.set(sessionId, fn);
    return () => {
      if (this.frames.get(sessionId) === fn) this.frames.delete(sessionId);
    };
  }

  handle(e: ServerEvent): boolean {
    if (e.type === "browser-frame") this.frames.get(e.sessionId)?.(e.data);
    else if (e.type === "browser-state") {
      if (e.error !== undefined) this.patch(e.sessionId, { error: e.error });
      else {
        // تحديثات الصفحة توصل لحالها (Chrome يعيد محاولة العنوان اللي ما رد): ما تمسح سبب رفض أمر المستخدم ولا العنوان اللي كتبه
        const before = this.get(e.sessionId).state;
        this.patch(e.sessionId, { state: e.state ?? null, ...(e.state && e.state.url !== before?.url ? { address: e.state.url, error: undefined } : {}) });
      }
    } else return false;
    return true;
  }
}

export const browserStore = new BrowserStore();

/** روابط خوادم محلية انذكرت في المحادثة، الأحدث أول */
export function localLinks(text: string, max = 4): string[] {
  const found = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{2,5})?(?:\/[\w\-./~%?=&#]*)?/gi) ?? [];
  const clean = found.map((u) => u.replace(/[.,?&#]+$/, "").replace(/\/$/, ""));
  return [...new Set(clean.reverse())].slice(0, max);
}
