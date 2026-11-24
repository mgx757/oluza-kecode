// ثوابت لا تعتمد على أي ملف آخر (لا imports نسبية): كود وقت الإعداد (vite.config.ts → dev-token.ts)
// يشتغل على Node مباشرة بدون bundler، فما يقدر يمر عبر index.ts اللي يستورد بصيغة .js.

/** مسار الواجهة في وضع التطوير اللي يقدّم رمز الاتصال (Vite middleware) */
export const DEV_TOKEN_PATH = "/__seework/token";
