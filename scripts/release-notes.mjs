// يجهّز ملاحظات إصدار GitHub من CHANGELOG.md لعلامة v* (يستدعيه CI قبل نشر الإصدار).
//
// node scripts/release-notes.mjs <tag> <sha256> <out-file>
//
// يرفض (يخرج برمز 1 ورسالة) لو:
// - العلامة مو بصيغة vX.Y.Z أو vX.Y.Z-beta.N أو vX.Y.Z-rc.N
// - رقمها يختلف عن version في package.json (التطبيق يقارن بهذا الرقم، فلازم يتطابقون)
// - ما في CHANGELOG.md قسم لهذا الرقم، أو القسم فاضي
// ويطبع في stdout سطر prerelease=true|false (العلامات اللي فيها -beta أو -rc تنشر كإصدار تجريبي).
// الملاحظات تنتهي بسطر SHA256 اللي يقرأه التطبيق ويعرضه في لوحة التحديث.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [tag, sha256, out] = process.argv.slice(2);

function fail(message) {
  console.error(`release-notes: ${message}`);
  process.exit(1);
}

if (!tag || !sha256 || !out) fail("الاستخدام: node scripts/release-notes.mjs <tag> <sha256> <out-file>");
const m = /^v(\d+\.\d+\.\d+(?:-(?:beta|rc)\.\d+)?)$/.exec(tag);
if (!m) fail(`العلامة ${tag} مو بصيغة vX.Y.Z أو vX.Y.Z-beta.N أو vX.Y.Z-rc.N`);
const version = m[1];
if (!/^[0-9a-f]{64}$/.test(sha256)) fail("SHA256 لازم 64 حرف hex صغير");

const { version: pkgVersion } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
if (pkgVersion !== version) fail(`العلامة ${tag} ما تطابق version في package.json (${pkgVersion})`);

// قسم الإصدار: من «## [X.Y.Z]» لين العنوان اللي بعده من نفس المستوى
const lines = readFileSync(path.join(root, "CHANGELOG.md"), "utf8").split(/\r?\n/);
const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
if (start < 0) fail(`ما فيه قسم «## [${version}]» في CHANGELOG.md`);
let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
if (end < 0) end = lines.length;
const body = lines.slice(start + 1, end).join("\n").trim();
if (!body) fail(`قسم ${version} في CHANGELOG.md فاضي`);

writeFileSync(out, `${body}\n\nSHA256 (SeeWork-Setup.exe): ${sha256}\n`, "utf8");
console.log(`prerelease=${version.includes("-")}`);
