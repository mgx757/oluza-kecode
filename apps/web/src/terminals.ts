import { MAX_TERMINAL_INPUT_CHARS, type ClientCommand, type ServerEvent } from "@seework/shared";

/**
 * حالة الطرفيات خارج React: المخرجات تجي كل ~16ms، فما نمررها عبر الـ reducer.
 * القائمة (فتح وخروج وإغلاق) تبلّغ المشتركين بنسخة جديدة، والمخرجات تروح مباشرة لمكوّن الطرفية.
 */

/** آخر كم حرف نحتفظ فيها لكل طرفية (يكفي لإعادة رسمها لو انفكّ مكوّنها، مثل التنقل بين الجلسات) */
export const CLIENT_BUFFER_CHARS = 200 * 1024;

export interface TerminalEntry {
  id: string;
  sessionId: string;
  shell: string;
  /** انتهت الصدفة؛ code = null لو انتهت بدون كود (قتل، أو أُعيد تشغيل الخادم) */
  exited?: { code: number | null };
  /** آخر وصول مخرجات (ms): تقدير لـ«فيه شي شغّال» */
  lastOutputAt?: number;
}

export type TerminalDataEvent = { kind: "data"; data: string } | { kind: "reset" };

interface Internal extends TerminalEntry {
  chunks: string[];
  chars: number;
}

export class TerminalStore {
  private entries = new Map<string, Internal>();
  private listeners = new Set<() => void>();
  private dataListeners = new Map<string, Set<(e: TerminalDataEvent) => void>>();
  /** طرفيات طلب المستخدم إغلاقها: تختفي لما تنتهي بدل سطر «انتهت الطرفية» */
  private closing = new Set<string>();
  /** جلسات طلبنا فيها طرفية من هذي النافذة: أول terminal-opened لها يصير المختار */
  private requested = new Map<string, number>();
  private version = 0;
  /** آخر طرفية انفتحت بطلب من هذي النافذة (المكوّن يختارها) */
  lastRequestedOpen: { sessionId: string; terminalId: string; at: number } | null = null;
  /** آخر رفض من الخادم */
  lastError: { message: string; sessionId?: string; at: number } | null = null;

  getVersion = () => this.version;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private changed() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  subscribeData(id: string, fn: (e: TerminalDataEvent) => void) {
    let set = this.dataListeners.get(id);
    if (!set) this.dataListeners.set(id, (set = new Set()));
    set.add(fn);
    return () => void set!.delete(fn);
  }

  private emitData(id: string, e: TerminalDataEvent) {
    for (const fn of this.dataListeners.get(id) ?? []) fn(e);
  }

  /** الطرفيات المطابقة (بترتيب فتحها): المحرر يعرض كل طرفيات المشروع */
  listWhere(pred: (t: TerminalEntry) => boolean): TerminalEntry[] {
    return [...this.entries.values()].filter(pred);
  }

  /** طرفيات الجلسة بترتيب فتحها */
  list(sessionId: string): TerminalEntry[] {
    return [...this.entries.values()].filter((t) => t.sessionId === sessionId);
  }

  /** المخرجات المحفوظة (للرسم أول ما ينركّب المكوّن) */
  buffered(id: string): string {
    return this.entries.get(id)?.chunks.join("") ?? "";
  }

  /** تسجّل طلب فتح من هذي النافذة */
  requestOpen(sessionId: string) {
    this.requested.set(sessionId, (this.requested.get(sessionId) ?? 0) + 1);
  }

  markClosing(id: string) {
    this.closing.add(id);
  }

  /** يشيل طرفية منتهية من القائمة (زر الإغلاق على تبويب منتهي) */
  remove(id: string) {
    if (!this.entries.delete(id)) return;
    this.closing.delete(id);
    this.dataListeners.delete(id);
    this.changed();
  }

  /** يعالج أحداث الطرفية؛ يرجع true لو الحدث للطرفية */
  handle(e: ServerEvent): boolean {
    switch (e.type) {
      case "terminal-opened": {
        const known = this.entries.get(e.terminalId);
        if (known) {
          // إعادة اتصال: الخادم يعيد إرسال المخرجات المحفوظة كاملة بعد هذا الحدث، فنبدأ من جديد
          known.chunks = [];
          known.chars = 0;
          delete known.exited;
          this.emitData(e.terminalId, { kind: "reset" });
        } else {
          this.entries.set(e.terminalId, { id: e.terminalId, sessionId: e.sessionId, shell: e.shell, chunks: [], chars: 0 });
          const n = this.requested.get(e.sessionId) ?? 0;
          if (n > 0) {
            if (n === 1) this.requested.delete(e.sessionId);
            else this.requested.set(e.sessionId, n - 1);
            this.lastRequestedOpen = { sessionId: e.sessionId, terminalId: e.terminalId, at: Date.now() };
          }
        }
        this.changed();
        return true;
      }
      case "terminal-output": {
        const t = this.entries.get(e.terminalId);
        if (!t) return true;
        t.chunks.push(e.data);
        t.lastOutputAt = Date.now();
        t.chars += e.data.length;
        while (t.chars > CLIENT_BUFFER_CHARS && t.chunks.length > 1) t.chars -= t.chunks.shift()!.length;
        this.emitData(e.terminalId, { kind: "data", data: e.data });
        return true;
      }
      case "terminal-exit": {
        if (this.closing.has(e.terminalId)) {
          this.remove(e.terminalId);
          return true;
        }
        const t = this.entries.get(e.terminalId);
        if (t) {
          t.exited = { code: e.code };
          this.changed();
        }
        return true;
      }
      case "terminal-error": {
        this.lastError = { message: e.message, ...(e.sessionId ? { sessionId: e.sessionId } : {}), at: Date.now() };
        // طلب فتح رُفض: ما عاد ننتظر له terminal-opened
        if (e.sessionId && !e.terminalId) {
          const n = this.requested.get(e.sessionId) ?? 0;
          if (n <= 1) this.requested.delete(e.sessionId);
          else this.requested.set(e.sessionId, n - 1);
        }
        this.changed();
        return true;
      }
      case "session-deleted":
        for (const t of [...this.entries.values()]) if (t.sessionId === e.sessionId) this.remove(t.id);
        return false;
      case "sync": {
        // اتصال جديد: أي طرفية حيّة عندنا وما رجعت من الخادم انتهت (أُعيد تشغيله مثلاً)
        const alive = new Set(e.terminalIds ?? []);
        let any = false;
        for (const t of this.entries.values()) {
          if (alive.has(t.id) || t.exited) continue;
          if (this.closing.has(t.id)) {
            this.entries.delete(t.id);
            this.closing.delete(t.id);
          } else t.exited = { code: null };
          any = true;
        }
        this.requested.clear();
        if (any) this.changed();
        return false;
      }
      default:
        return false;
    }
  }
}

export const terminalStore = new TerminalStore();

/** يقسم المدخلات الكبيرة (لصق نص طويل) لرسائل ضمن حد الخادم */
export function inputCommands(terminalId: string, data: string): ClientCommand[] {
  const out: ClientCommand[] = [];
  for (let i = 0; i < data.length; i += MAX_TERMINAL_INPUT_CHARS) out.push({ type: "terminal-input", terminalId, data: data.slice(i, i + MAX_TERMINAL_INPUT_CHARS) });
  return out;
}

/** عنوان سطر نهاية الطرفية */
export function exitLabel(code: number | null): string {
  return code === null ? "انتهت الطرفية" : `انتهت الطرفية (الكود ${code})`;
}

/** حدود ارتفاع اللوحة بالبكسل: أقل شي 120، وأكثر شي 70٪ من ارتفاع النافذة */
export const TERMINAL_MIN_HEIGHT = 120;
export function clampTerminalHeight(h: number, viewport: number): number {
  const max = Math.max(TERMINAL_MIN_HEIGHT, Math.floor(viewport * 0.7));
  return Math.round(Math.min(max, Math.max(TERMINAL_MIN_HEIGHT, h)));
}
