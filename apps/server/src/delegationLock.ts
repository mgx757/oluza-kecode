import path from "node:path";

/** صاحب القفل: الجلسة (بمعرّفها) واسمها للرسائل */
export interface LockOwner {
  id: string;
  /** اسم الجلسة كما يعرفه المستخدم (يُحسب وقت الرسالة) */
  label(): string;
}

export class DelegationCancelled extends Error {}

/** مفتاح المجلد: المسار المحلول (وبدون فرق الأحرف على ويندوز) */
export function folderKey(cwd: string): string {
  const resolved = path.resolve(cwd);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * وكيل فرعي واحد في المجلد في نفس الوقت، على مستوى الخادم كله (حتى من جلستين مختلفتين).
 * طلب ثاني من نفس الجلسة (استدعاءان متوازيان للأداة) ينتظر دوره؛ من جلسة ثانية ينرفض باسمها.
 */
export class DelegationLock {
  private held = new Map<string, { owner: LockOwner; wake: Set<() => void> }>();

  /** الجلسة اللي ماسكة قفل المجلد الحين */
  holder(cwd: string): LockOwner | undefined {
    return this.held.get(folderKey(cwd))?.owner;
  }

  /** يمسك القفل ويرجع دالة الفك (مرة وحدة). الإلغاء أثناء الانتظار يرمي DelegationCancelled */
  async acquire(cwd: string, owner: LockOwner, signal: AbortSignal): Promise<() => void> {
    const key = folderKey(cwd);
    for (;;) {
      if (signal.aborted) throw new DelegationCancelled("أُلغي التفويض.");
      const h = this.held.get(key);
      if (!h) {
        const entry = { owner, wake: new Set<() => void>() };
        this.held.set(key, entry);
        let released = false;
        return () => {
          if (released) return;
          released = true;
          if (this.held.get(key) === entry) this.held.delete(key);
          for (const fn of entry.wake) fn();
        };
      }
      if (h.owner.id !== owner.id) throw new Error(`يوجد تفويض قيد التشغيل في المجلد نفسه من جلسة أخرى «${h.owner.label()}». انتظر حتى ينتهي.`);
      await new Promise<void>((resolve) => {
        const done = () => {
          h.wake.delete(done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        h.wake.add(done);
        signal.addEventListener("abort", done, { once: true });
      });
    }
  }
}
