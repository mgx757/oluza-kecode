/** «مشاركة المحادثة» من أي قائمة: تفتح نافذة التقرير (نسخ أو حفظ كملف). App يسجّل الفتح */
let open: ((sessionId: string) => void) | null = null;
export const onShareChat = (run: typeof open) => { open = run; };
export const shareChat = (sessionId: string) => open?.(sessionId);
