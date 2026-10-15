import { defaultTokenFile } from "./auth.js";
import { getLogger, scope } from "./log.js";
import { startServer } from "./server.js";

// أول شي: نُنشئ المسجّل (يحذف السجلات القديمة) ونعرّف المستخدم بمكان ملف السجل
const logFile = getLogger().currentFile();
if (logFile) console.log(`Kecode: ملف السجل: ${logFile}`);
const log = scope("server");

const PORT = Number(process.env.KECODE_PORT ?? 4317);
// نستمع على الجهاز المحلي فقط: الخادم يقدر ينفّذ أوامر على جهازك
const HOST = process.env.KECODE_HOST ?? "127.0.0.1";

// نسجّل الأخطاء غير المتوقعة بدل ما يطيح الخادم بصمت وتنقطع كل الجلسات
process.on("uncaughtException", (err) => log.error("خطأ غير متوقع (uncaughtException)", { err }));
process.on("unhandledRejection", (err) => log.error("وعد مرفوض بدون معالجة (unhandledRejection)", { err }));

try {
  // في التشغيل المستقل (pnpm dev) نكتب الرمز في ملف خاص بالمستخدم لتقرأه واجهة Vite؛ ما نطبع الرمز نفسه
  const tokenFile = defaultTokenFile();
  const server = await startServer({ port: PORT, host: HOST, tokenFile });
  console.log(`Kecode: رمز الاتصال محفوظ في ${tokenFile}`);

  const shutdown = (signal: string) => {
    log.info("وصلت إشارة إيقاف", { data: { signal } });
    // لو علق الإغلاق (اتصال ما انقطع) ننهي العملية بعد ثانية
    setTimeout(() => process.exit(0), 1000).unref();
    void server.stop().then(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
} catch (err) {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "EADDRINUSE" || code === "EACCES") {
    console.error(`Kecode: المنفذ ${PORT} مستخدم أو محجوز من النظام.`);
    console.error(`  لمعرفة من يستخدمه: netstat -ano | findstr ${PORT}`);
    console.error(`  أو جرّب منفذ ثاني: KECODE_PORT=7431 وVITE_KECODE_WS=ws://127.0.0.1:7431`);
    log.error("فشل التشغيل: المنفذ مستخدم أو محجوز", { err, data: { port: PORT } });
  } else log.error("فشل تشغيل الخادم", { err });
  process.exit(1);
}
