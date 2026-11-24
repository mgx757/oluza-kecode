/** ترحيل لمرة واحدة: مفاتيح localStorage ذات البادئة القديمة (kecode.) تُنسخ إلى seework. */
export function migrateLegacyStorage(storage: Storage | undefined = globalThis.localStorage): void {
  try {
    if (!storage) return;
    const old: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith("kecode.")) old.push(k);
    }
    for (const k of old) {
      const next = `seework.${k.slice("kecode.".length)}`;
      if (storage.getItem(next) === null) storage.setItem(next, storage.getItem(k) ?? "");
      storage.removeItem(k);
    }
  } catch {
    /* التخزين غير متاح */
  }
}
migrateLegacyStorage();
