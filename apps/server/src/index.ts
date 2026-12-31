import { readFileSync } from "node:fs";
import { defaultTokenFile } from "./auth.js";
import { getLogger, scope } from "./log.js";
import { cleanupStaleProcesses, killTrackedProcesses, once } from "./procs.js";
import { startServer } from "./server.js";

// أول شي: نُنشئ المسجّل (يحذف السجلات القديمة) ونعرّف المستخدم بمكان ملف السجل
const logFile = getLogger().currentFile();
if (logFile) console.log(`SeeWork: ملف السجل: ${logFile}`);
const log = scope("server");

const PORT = Number(process.env.SEEWORK_PORT ?? 4317);
// نستمع على الجهاز المحلي فقط: الخادم يقدر ينفّذ أوامر على جهازك
const HOST = process.env.SEEWORK_HOST ?? "127.0.0.1";

// نسجّل الأخطاء غير المتوقعة بدل ما يطيح الخادم بصمت وتنقطع كل الجلسات
process.on("uncaughtException", (err) => log.error("خطأ غير متوقع (uncaughtException)", { err }));
process.on("unhandledRejection", (err) => log.error("وعد مرفوض بدون معالجة (unhandledRejection)", { err }));

try {
  // عمليات (Claude/Codex/تثبيت) بقيت شغّالة من تشغيل سابق مات بدون تنظيف: نقتلها قبل ما نفتح المنفذ
  await cleanupStaleProcesses().catch((err) => log.warn("تعذّر تنظيف عمليات التشغيل السابق", { err }));
  // في التشغيل المستقل (pnpm dev) نكتب الرمز في ملف خاص بالمستخدم لتقرأه واجهة Vite؛ ما نطبع الرمز نفسه
  const tokenFile = defaultTokenFile();
  // الإصدار من package.json حق الخادم (يتحدّث مع باقي الحزم)؛ نفس المسار من src/ ومن dist/
  const { version: appVersion } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  const server = await startServer({ port: PORT, host: HOST, tokenFile, appVersion });
  console.log(`SeeWork: رمز الاتصال محفوظ في ${tokenFile}`);

  // الإغلاق مرة وحدة مهما تكررت الإشارات: نوقف الخادم (يقفل الجلسات)، ثم نقتل أي عملية محرّك بقيت وننتظر taskkill
  const stopAll = once(async () => {
    await server.stop().catch((err) => log.error("تعذّر إيقاف الخادم بشكل منظّم", { err }));
    await killTrackedProcesses().catch((err) => log.error("تعذّر إنهاء عمليات المحرّكات", { err }));
  });
  const shutdown = (signal: string) => {
    log.info("وصلت إشارة إيقاف", { data: { signal } });
    // لو علق الإغلاق (اتصال ما انقطع) ننهي العملية بعد 5 ثواني؛ مهلة أطول من قبل لأن taskkill يحتاج وقتاً
    // (وما يفوت شي: process 'exit' يقتل المتبقي بشكل متزامن)
    setTimeout(() => process.exit(0), 5000).unref();
    void stopAll().then(() => process.exit(0));
  };
  // SIGHUP: إغلاق نافذة الطرفية؛ SIGBREAK: Ctrl+Break وإغلاق النافذة على ويندوز.
  // tsx watch على غير ويندوز يرسل SIGTERM عند إعادة التشغيل؛ على ويندوز يقتل العملية قتلاً مباشراً
  // فما نقدر نلتقطه، والتنظيف يصير في التشغيل التالي من سجل العمليات (cleanupStaleProcesses)
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) process.on(sig, () => shutdown(sig));
} catch (err) {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "EADDRINUSE" || code === "EACCES") {
    console.error(`SeeWork: المنفذ ${PORT} مستخدم أو محجوز من النظام.`);
    console.error(`  لمعرفة من يستخدمه: netstat -ano | findstr ${PORT}`);
    console.error(`  أو جرّب منفذاً آخر: SEEWORK_PORT=7431 وVITE_SEEWORK_WS=ws://127.0.0.1:7431`);
    log.error("فشل التشغيل: المنفذ مستخدم أو محجوز", { err, data: { port: PORT } });
  } else log.error("فشل تشغيل الخادم", { err });
  process.exit(1);
}
