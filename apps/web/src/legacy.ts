import { LEGACY_NAME } from "@seework/shared";

/** إعدادات الواجهة المحفوظة قبل تغيير الاسم تكمل بالاسم الجديد. الموجود بالاسم الجديد ما ينلمس */
export function moveSavedKeys(store: Storage): number {
  const old = `${LEGACY_NAME}.`;
  const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter((k): k is string => !!k?.startsWith(old));
  for (const k of keys) {
    const next = `seework.${k.slice(old.length)}`;
    if (store.getItem(next) === null) store.setItem(next, store.getItem(k)!);
    store.removeItem(k);
  }
  return keys.length;
}

// يشتغل مع أول استيراد في main.tsx: باقي الوحدات تقرا المحفوظ وهي تتحمّل
try {
  moveSavedKeys(localStorage);
} catch {
  // تخزين المتصفح ممنوع أو ممتلئ: نكمل بالإعدادات الأصلية
}
