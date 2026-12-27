/**
 * أذونات Chromium في نافذة سطح المكتب. بدون معالج، Electron يوافق على كل طلب (كاميرا، موقع…) بدون ما يسأل.
 * نسمح بس لأصلنا (seework://app)، وبس: الإشعارات، والمايك (صوت فقط)، والكتابة للحافظة، وتكبير الفيديو لكامل الشاشة. كل شي ثاني مرفوض.
 */
const PLAIN = new Set(["notifications", "clipboard-sanitized-write", "fullscreen"]);

/** أصلنا: seework://app (URL.origin يرجّع "null" للمخططات المخصصة، فنقارن المخطط والمضيف) */
function isAppUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "seework:" && parsed.host === "app";
  } catch {
    return false;
  }
}

/** طلب إذن: media لازم تكون كل أنواعها صوت (طلب فيه فيديو يُرفض كله) */
function allowRequest(permission, details) {
  if (!details || details.isMainFrame === false || !isAppUrl(details.requestingUrl)) return false;
  if (permission === "media") return Array.isArray(details.mediaTypes) && details.mediaTypes.length > 0 && details.mediaTypes.every((type) => type === "audio");
  return PLAIN.has(permission);
}

/** فحص إذن (permissions.query، enumerateDevices…): نفس القاعدة */
function allowCheck(permission, requestingOrigin, details) {
  if (details?.isMainFrame === false || !isAppUrl(requestingOrigin || details?.requestingUrl)) return false;
  if (permission === "media") return details?.mediaType === "audio";
  return PLAIN.has(permission);
}

function installPermissionHandlers(session) {
  session.setPermissionRequestHandler((_contents, permission, callback, details) => callback(allowRequest(permission, details)));
  session.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => allowCheck(permission, requestingOrigin, details));
}

module.exports = { allowCheck, allowRequest, installPermissionHandlers, isAppUrl };
