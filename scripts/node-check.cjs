// Node 24.15.0 على ويندوز ينهار أحياناً مع الاتصالات المحلية بالكود 0xC0000409 وبدون أي رسالة: libuv يمرّر
// بنية بدون حجمها لـ RtlGetVersion فتنكتب خارج مكانها. اتصلح في 24.16.0 (nodejs/node#62561).
// يظهر عندنا كـ "Worker exited unexpectedly" في الاختبارات، أو توقف مفاجئ للخادم أو لبناء المثبّت.

/** نص التنبيه لو إصدار Node هذا فيه الخطأ، وإلا null */
function nodeWarning(version = process.versions.node, platform = process.platform) {
  if (platform !== "win32" || version !== "24.15.0") return null;
  return "Node 24.15.0 على ويندوز فيه خطأ يوقف العمليات فجأة (0xC0000409). حدّثه إلى 24.16.0 أو أحدث. التفاصيل في docs/troubleshooting.md";
}

/** يطبع التنبيه مرة وحدة؛ ما يوقف شي */
function warnBrokenNode() {
  const text = nodeWarning();
  // vitest يحمّل إعداداته مرة لكل مجموعة اختبارات، والأبناء يرثون المتغير
  if (!text || process.env.SEEWORK_NODE_WARNED) return;
  process.env.SEEWORK_NODE_WARNED = "1";
  console.warn(`\n⚠ ${text}\n`);
}

module.exports = { nodeWarning, warnBrokenNode };
