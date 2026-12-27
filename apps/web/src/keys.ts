/**
 * التركيز داخل الطرفية: كل اختصارات الواجهة (Y/N للموافقة، Ctrl+K، Escape للقوائم…) ما تشتغل أبداً،
 * لأن الكتابة في الطرفية ما لازم توافق على أي بطاقة ولا تحرّك الواجهة. الاستثناء الوحيد اختصار إخفاء اللوحة (shortcuts.ts).
 */
export const TERMINAL_ATTR = "data-terminal";

export function inTerminal(target: EventTarget | null | undefined): boolean {
  const el = target as { closest?: (sel: string) => unknown } | null | undefined;
  return !!(el && typeof el.closest === "function" && el.closest(`[${TERMINAL_ATTR}]`));
}

