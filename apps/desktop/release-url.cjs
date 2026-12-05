// رابط صفحة إصدار يُفتح في المتصفح الخارجي من لوحة التحديث: https على github.com وداخل مستودع الإصدارات العام فقط.
// نسخة CommonJS من isAllowedReleaseUrl في packages/shared (main.cjs ما يستورد TypeScript)؛ apps/server/test/release-url.test.ts
// يشغّل نفس الحالات على النسختين، فأي اختلاف بينهم يطلع في الاختبارات.
const RELEASES_REPO = "saleh0x1/kecode-releases";

function isAllowedReleaseUrl(raw) {
  if (typeof raw !== "string" || raw.length > 500) return false;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.port || u.username || u.password) return false;
  const prefix = `/${RELEASES_REPO}`;
  return u.pathname === prefix || u.pathname.startsWith(`${prefix}/`);
}

module.exports = { RELEASES_REPO, isAllowedReleaseUrl };
