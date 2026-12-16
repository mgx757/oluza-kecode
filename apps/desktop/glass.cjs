/**
 * شفافية نافذة SeeWork (ويندوز 11: Mica أو Acrylic عبر backgroundMaterial في Electron 45).
 * منطق صرف بدون Electron عشان ينختبر: الدعم، والرجوع للصلب (solid) تلقائياً.
 * - backgroundMaterial يحتاج ويندوز 11 22H2 (بناء 22621) فما فوق. ويندوز 10 وlinux وmacOS: صلب دائماً (macOS vibrancy مو في هذا الإصدار).
 * - يرجع صلب لو النظام مطفّي «تأثيرات الشفافية» (nativeTheme.prefersReducedTransparency) أو في التباين العالي (inForcedColorsMode).
 * - وضع توفير البطارية ما له API في Electron 45 (powerMonitor فيه on-battery بس، وهذا مو توفير البطارية)، فما نربط به.
 */
const MODES = new Set(["off", "mica", "acrylic"]);
const MIN_BUILD = 22621;

/** رقم البناء من os.release() مثل "10.0.22631" */
function windowsBuild(release) {
  const m = /^10\.0\.(\d+)/.exec(String(release ?? ""));
  return m ? Number(m[1]) : 0;
}

/** { supported, reason }: reason = null | "platform" | "windows10" */
function support(platform, release) {
  if (platform !== "win32") return { supported: false, reason: "platform" };
  return windowsBuild(release) >= MIN_BUILD ? { supported: true, reason: null } : { supported: false, reason: "windows10" };
}

const parseMode = (value) => (MODES.has(value) ? value : "off");

/**
 * الحالة الفعلية: material لـ BrowserWindow، وeffective = هل الواجهة ترسم طبقاتها الشفافة.
 * fallback = ليش رجعنا صلب رغم إن المستخدم اختار تأثير (null لو ما رجعنا).
 */
function resolve({ mode, platform, release, frameless = true, reducedTransparency = false, forcedColors = false }) {
  const chosen = parseMode(mode);
  const { supported, reason } = support(platform, release);
  const base = { mode: chosen, supported, reason, material: "none", effective: false, fallback: null };
  if (chosen === "off") return base;
  if (!supported || !frameless) return { ...base, fallback: "unsupported" };
  if (reducedTransparency) return { ...base, fallback: "reduced-transparency" };
  if (forcedColors) return { ...base, fallback: "forced-colors" };
  return { ...base, material: chosen, effective: true };
}

module.exports = { MODES, MIN_BUILD, windowsBuild, support, parseMode, resolve };
