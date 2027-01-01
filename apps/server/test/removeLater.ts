import { rmSync } from "node:fs";

/**
 * يحذف مجلد اختبار مؤقت. ويندوز يقفل المجلد لحظات بعد موت العملية، وmaxRetries في rmSync ما يعيد المحاولة مع هذا الخطأ
 * في Node 24، فنعيدها بأنفسنا بدل ما يفشل الاختبار في التنظيف.
 */
export async function removeLater(...dirs: string[]) {
  for (const dir of dirs)
    for (let i = 0; ; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch (err) {
        if (i >= 150) throw err;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
}
