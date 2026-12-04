/**
 * أقل إصدار codex مدعوم: نفس الإصدار اللي ولّدنا منه أنواع البروتوكول (codex-protocol/package.json)
 * وجرّبنا عليه فعلياً. البروتوكول (codex app-server) موسوم تجريبي ويتغير بين الإصدارات:
 * على 0.130.0 مثلاً فشل كل دور بالنموذج الافتراضي، وتغيّرت حقول initialize والطلبات.
 */
export const MIN_CODEX_VERSION = "0.162.1";

/** يقارن إصدارين x.y.z (يتجاهل أي لاحقة بعد الرقم الثالث): سالب لو a أقدم */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => (v.match(/(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1, 4).map(Number);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * أقل إصدار opencode مدعوم: الإصدار اللي قرينا منه مواصفة V2 HttpApi (GET /openapi.json) وجرّبنا عليه الصلاحيات فعلياً
 * (docs/opencode-compat.md). الواجهة موسومة تجريبية (إصدار المواصفة 0.0.1)، فالأقدم unsupported.
 */
export const MIN_OPENCODE_VERSION = "2.4.4";
