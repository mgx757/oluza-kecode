/**
 * التركيز داخل الطرفية: كل اختصارات الواجهة (Y/N للموافقة، Ctrl+K، Escape للقوائم…) ما تشتغل أبداً،
 * لأن الكتابة في الطرفية ما لازم توافق على أي بطاقة ولا تحرّك الواجهة. الاستثناء الوحيد Ctrl+` (إخفاء اللوحة).
 */
export const TERMINAL_ATTR = "data-terminal";

export function inTerminal(target: EventTarget | null | undefined): boolean {
  const el = target as { closest?: (sel: string) => unknown } | null | undefined;
  return !!(el && typeof el.closest === "function" && el.closest(`[${TERMINAL_ATTR}]`));
}

/** Ctrl+` يفتح لوحة الطرفية ويقفلها */
export const isTerminalToggle = (e: { ctrlKey: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; code: string }) => e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.code === "Backquote";
