// نسخة متجر مايكروسوفت (MSIX) من نفس التطبيق المبني: .desktop-release/store/SeeWork.msix
// المتجر يوقّعها بشهادته بعد الرفع، فتطلع من هنا بدون توقيع. تشتغل بعد electron-builder --win dir
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** من Partner Center ← Product identity. لازم تطابق حرف بحرف وإلا يرفض المتجر الحزمة (مو سرية) */
const IDENTITY = {
  name: "OzillaFlow.seework",
  publisher: "CN=EA8578C6-E11D-405A-BCF0-4296B02748A9",
  publisherDisplayName: "Ozilla Flow",
  /** الاسم المحجوز في المتجر */
  displayName: "seework",
};

/**
 * رقم المتجر أربع خانات: الأولى ما تكون 0 والأخيرة لازم 0، وما فيه beta.
 * 0.4.0-beta.26 ← 1.4.26.0، و0.4.0 ← 1.4.999.0، و0.4.1-beta.3 ← 1.4.1003.0: الترتيب يبقى نفسه
 */
function storeVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(version);
  if (!m) throw new Error(`Unsupported version: ${version}`);
  const [major, minor, patch] = m.slice(1, 4).map(Number);
  const build = m[4] === undefined ? 999 : Number(m[4]);
  if (m[4] !== undefined && (build < 1 || build > 998)) throw new Error(`Pre-release number out of range: ${version}`);
  const third = patch * 1000 + build;
  if (third > 65535 || minor > 65535) throw new Error(`Version too large for the Store: ${version}`);
  return `${major + 1}.${minor}.${third}.0`;
}

/**
 * الصلاحيات مثل تطبيق Codex في المتجر: runFullTrust لأنه تطبيق سطح مكتب، وunvirtualizedResources عشان الملفات اللي
 * يكتبها الوكيل والأدوات اللي يثبّتها تكون حقيقية (مو نسخة خاصة بالتطبيق تنحذف معه)، وبياناته نفسها مع نسخة GitHub.
 */
function manifest(version) {
  return `<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:uap5="http://schemas.microsoft.com/appx/manifest/uap/windows10/5"
  xmlns:desktop6="http://schemas.microsoft.com/appx/manifest/desktop/windows10/6"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap uap5 desktop6 rescap">
  <Identity Name="${IDENTITY.name}" Publisher="${IDENTITY.publisher}" Version="${storeVersion(version)}" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>${IDENTITY.displayName}</DisplayName>
    <PublisherDisplayName>${IDENTITY.publisherDisplayName}</PublisherDisplayName>
    <Logo>assets\\StoreLogo.png</Logo>
    <desktop6:FileSystemWriteVirtualization>disabled</desktop6:FileSystemWriteVirtualization>
    <desktop6:RegistryWriteVirtualization>disabled</desktop6:RegistryWriteVirtualization>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources>
    <Resource Language="en-us" />
    <Resource Language="ar-sa" />
  </Resources>
  <Applications>
    <Application Id="SeeWork" Executable="SeeWork.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="${IDENTITY.displayName}" Description="Run AI coding agents on your own projects" BackgroundColor="transparent" Square150x150Logo="assets\\Square150x150Logo.png" Square44x44Logo="assets\\Square44x44Logo.png" />
      <Extensions>
        <uap5:Extension Category="windows.startupTask">
          <uap5:StartupTask TaskId="SeeWorkStartup" Enabled="false" DisplayName="${IDENTITY.displayName}" />
        </uap5:Extension>
      </Extensions>
    </Application>
  </Applications>
  <Capabilities>
    <Capability Name="internetClient" />
    <rescap:Capability Name="runFullTrust" />
    <rescap:Capability Name="unvirtualizedResources" />
    <DeviceCapability Name="microphone" />
  </Capabilities>
</Package>
`;
}
module.exports = { IDENTITY, storeVersion, manifest };
if (require.main !== module) return;

if (process.platform !== "win32") throw new Error("The Store package must be built on Windows.");
const root = path.resolve(__dirname, "..");
const { version } = require(path.join(root, "package.json"));
const app = path.join(root, ".desktop-release", "store-app", "win-unpacked");
const out = path.join(root, ".desktop-release", "store");
if (!fs.existsSync(path.join(app, "SeeWork.exe"))) throw new Error("Build the app first (electron-builder --win dir).");

/** أحدث نسخة مثبّتة من أدوات Windows SDK */
function sdkTool(name) {
  const bin = path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Windows Kits", "10", "bin");
  const dirs = fs.existsSync(bin) ? fs.readdirSync(bin).filter((d) => /^10\./.test(d)).sort((a, b) => b.localeCompare(a, "en", { numeric: true })) : [];
  const found = dirs.map((d) => path.join(bin, d, "x64", name)).find((f) => fs.existsSync(f));
  if (!found) throw new Error(`${name} not found. Install the Windows 10/11 SDK.`);
  return found;
}
function run(command, args) {
  const r = spawnSync(command, args, { cwd: out, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${path.basename(command)} failed:\n${(r.stdout + r.stderr).split(/\r?\n/).filter(Boolean).slice(-12).join("\n")}`);
}

// الملفات تتغلّف من مكانها بقائمة (mapping) بدل ما ننسخ 800 ميجا
fs.rmSync(out, { recursive: true, force: true });
const assets = path.join(out, "layout", "assets");
fs.mkdirSync(assets, { recursive: true });
for (const f of fs.readdirSync(path.join(root, "brand", "msix"))) fs.copyFileSync(path.join(root, "brand", "msix", f), path.join(assets, f));
const layout = path.join(out, "layout");
fs.writeFileSync(path.join(layout, "AppxManifest.xml"), manifest(version));
run(sdkTool("makepri.exe"), ["createconfig", "/cf", "priconfig.xml", "/dq", "en-us", "/o"]);
run(sdkTool("makepri.exe"), ["new", "/pr", layout, "/cf", path.join(out, "priconfig.xml"), "/mn", path.join(layout, "AppxManifest.xml"), "/of", path.join(layout, "resources.pri"), "/o"]);

/** elevate.exe للمثبّت العادي، وملفات pdb للتنقيح */
const skip = (rel) => rel === path.join("resources", "elevate.exe") || rel.endsWith(".pdb");
const files = [];
for (const [from, all] of [[layout, true], [app, false]])
  for (const rel of fs.readdirSync(from, { recursive: true })) if (fs.statSync(path.join(from, rel)).isFile() && (all || !skip(rel))) files.push([path.join(from, rel), rel]);
fs.writeFileSync(path.join(out, "files.txt"), "\ufeff[Files]\r\n" + files.map(([a, b]) => `"${a}" "${b}"`).join("\r\n") + "\r\n");
const target = path.join(out, "SeeWork.msix");
run(sdkTool("makeappx.exe"), ["pack", "/f", path.join(out, "files.txt"), "/p", target, "/o"]);
console.log(`SeeWork.msix ${storeVersion(version)} (${version}): ${files.length} files, ${Math.round(fs.statSync(target).size / 1024 / 1024)} MB`);
