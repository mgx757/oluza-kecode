/** مسار الواجهة في وضع التطوير اللي يقدّم رمز الاتصال (Vite middleware) */
export const DEV_TOKEN_PATH = "/__seework/token";

/** بروتوكول فرعي ثابت يختاره الخادم؛ والرمز نفسه يُرسل كبروتوكول ثاني بهذه البادئة */
export const WS_PROTOCOL = "seework.v1";
export const WS_TOKEN_PREFIX = "seework.token.";
/**
 * بروتوكول فرعي إضافي: العميل يتعهّد إن أول رسالة منه resume (ولو فاضي)، فالخادم يحجز أحداث الجلسات لين توصل
 * بدون مهلة. بدونه (عميل قديم) البث الحي يبدأ بعد مهلة قصيرة، وresume يوصل بعدها يكرر أحداث انبثّت
 */
export const WS_RESUME_PROTOCOL = "seework.resume";

/** هل العميل عرض WS_RESUME_PROTOCOL في Sec-WebSocket-Protocol؟ */
export function offersResume(header: string | string[] | undefined): boolean {
  return (Array.isArray(header) ? header.join(",") : (header ?? "")).split(",").some((p) => p.trim() === WS_RESUME_PROTOCOL);
}
