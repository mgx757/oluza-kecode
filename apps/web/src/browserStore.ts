import type { BrowserConsoleEntry, BrowserElement, BrowserRequest, BrowserShot, BrowserState, ServerEvent, SourceMatch } from "@seework/shared";

/** المتصفح المدمج: حالته وصوره خارج الـ reducer (الصور كثيرة، وترسمها اللوحة مباشرة) */

/** ملف العنصر المختار في المشروع */
export interface SourceView {
  finding?: boolean;
  /** فاضية = ما لقيناه */
  matches?: SourceMatch[];
  open?: SourceMatch & { text: string; hash: string };
  /** النص اللي ينحفظ الحين */
  saving?: string;
  saved?: boolean;
  error?: string;
}

export interface BrowserView {
  /** اللوحة مفتوحة في هذي النافذة */
  open: boolean;
  /** null = المتصفح مقفول */
  state: BrowserState | null;
  /** سبب رفض آخر أمر */
  error?: string;
  /** آخر عنوان انكتب: يرجع في الخانة لما ينقفل المتصفح */
  address: string;
  messages: BrowserConsoleEntry[];
  requests: BrowserRequest[];
  /** مقارنة قبل وبعد المعروضة */
  compare?: { before: BrowserShot; after: BrowserShot | null };
  /** وضع تحديد العنصر: اللي تحت الماوس، ثم اللي اختاره المستخدم */
  hover?: BrowserElement | null;
  picked?: BrowserElement;
  source?: SourceView;
}

const MAX_ENTRIES = 300;

/** يحدّث الموجود بمعرّفه ويضيف الجديد في الآخر */
function merge<T extends { id: string }>(old: T[], news: T[]): T[] {
  if (!news.length) return old;
  const next = new Map(old.map((x) => [x.id, x]));
  for (const n of news) next.set(n.id, n);
  return [...next.values()].slice(-MAX_ENTRIES);
}

const EMPTY: BrowserView = { open: false, state: null, address: "", messages: [], requests: [] };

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
    else if (e.type === "browser-compare") this.patch(e.sessionId, { compare: { before: e.before, after: e.after }, error: undefined });
    else if (e.type === "browser-element") {
      // المختار يثبت: رد حركة وصل بعده ما يغيّره
      if (e.picked && e.element) this.patch(e.sessionId, { picked: e.element, hover: null, source: undefined });
      else if (!e.picked && !this.get(e.sessionId).picked) this.patch(e.sessionId, { hover: e.element });
    } else if (e.type === "browser-source") {
      const old = this.get(e.sessionId).source;
      // انقفلت البطاقة قبل ما يوصل الرد
      if (!old) return true;
      if (e.error !== undefined) this.patch(e.sessionId, { source: { ...old, finding: false, saving: undefined, error: e.error } });
      else if (e.saved) {
        if (old.open?.file === e.saved.file && old.saving !== undefined) this.patch(e.sessionId, { source: { ...old, open: { ...old.open, text: old.saving, hash: e.saved.hash }, saving: undefined, saved: true, error: undefined } });
      } else {
        const matches = e.matches ?? old.matches;
        const line = matches?.find((m) => m.file === e.open?.file)?.line;
        this.patch(e.sessionId, { source: { matches, ...(e.open ? { open: { ...e.open, line: line ?? e.open.line } } : {}) } });
      }
    } else if (e.type === "browser-log") {
      const v = this.get(e.sessionId);
      this.patch(e.sessionId, { messages: merge(e.reset ? [] : v.messages, e.console), requests: merge(e.reset ? [] : v.requests, e.requests) });
    } else if (e.type === "browser-state") {
      if (e.error !== undefined) this.patch(e.sessionId, { error: e.error });
      else {
        // تحديثات الصفحة توصل لحالها (Chrome يعيد محاولة العنوان اللي ما رد): ما تمسح سبب رفض أمر المستخدم ولا العنوان اللي كتبه
        const before = this.get(e.sessionId).state;
        // الوكيل بدأ يستخدم الصفحة: تنفتح اللوحة عشان المستخدم يشوفه
        const show = !!e.state?.agent && !before?.agent && !e.state.window;
        // الحفظ ممكن يحدّث الصفحة: اللي يعدّل في ملفها ما يضيع عليه
        const keep = this.get(e.sessionId).source?.open ? {} : { picked: undefined, source: undefined };
        this.patch(e.sessionId, { state: e.state ?? null, ...(e.state ? {} : { compare: undefined, hover: null, picked: undefined, source: undefined }), ...(show ? { open: true } : {}), ...(e.state && e.state.url !== before?.url ? { address: e.state.url, error: undefined, hover: null, ...keep } : {}) });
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
