const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** كل ملفات .cjs في apps/desktop عدا هذا السكربت. نفس القائمة للنسخ ولـ electron-builder، فملف جديد يطلبه main.cjs ما ينسى */
function desktopFilesIn(dir) {
  return fs.readdirSync(dir).filter((file) => file.endsWith(".cjs") && file !== path.basename(__filename)).sort();
}
/**
 * كل require("./...") لازم يكون ملفاً من القائمة، وإلا يفشل التجهيز هنا بدل ما يتعطل التطبيق عند التشغيل.
 * نقارن بالقائمة نفسها لا بمجلد .desktop-build: ملف قديم باقٍ فيه من تجهيز سابق يخفي النقص.
 */
function assertLocalRequires(dir, files) {
  for (const file of files) {
    for (const [, request] of fs.readFileSync(path.join(dir, file), "utf8").matchAll(/require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
      const target = path.posix.normalize(request);
      if (!files.includes(target) && !files.includes(`${target}.cjs`)) throw new Error(`${file} requires ${request}, which is not copied to the desktop app (add it as a .cjs file next to main.cjs in apps/desktop).`);
    }
  }
}
module.exports = { desktopFilesIn, assertLocalRequires };
// الاختبارات تطلب الدالتين بس، والتجهيز يشتغل لما ينشغّل السكربت مباشرة
if (require.main !== module) return;
require("../../scripts/node-check.cjs").warnBrokenNode();

const desktopFiles = desktopFilesIn(__dirname);
assertLocalRequires(__dirname, desktopFiles);

const root = path.resolve(__dirname, "../..");
const stage = path.join(root, ".desktop-build");
const runtime = path.join(stage, "runtime");
const lockedRuntime = path.join(__dirname, "runtime");
const { version } = require(path.join(root, "package.json"));
const { dependencies } = require(path.join(lockedRuntime, "package.json"));
const signed = process.argv.includes("--signed");
const certificateSha1 = process.env.SEEWORK_SIGN_CERT_SHA1?.trim();

if (signed && process.platform !== "win32") throw new Error("Signed Windows installers must be built on Windows.");
if (signed && !process.env.WIN_CSC_LINK?.trim() && !process.env.CSC_LINK?.trim() && !certificateSha1) {
  throw new Error("No Windows signing certificate configured. Set WIN_CSC_LINK or SEEWORK_SIGN_CERT_SHA1. For local testing, use desktop:build:unsigned.");
}
if (signed && certificateSha1 && !/^[\da-f]{40}$/i.test(certificateSha1)) throw new Error("SEEWORK_SIGN_CERT_SHA1 must be a 40-character certificate thumbprint.");

function run(command, args, cwd = root) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(npm_|pnpm_|INIT_CWD$)/i.test(key)) delete env[key];
  const result = spawnSync(command, args, { cwd, env, stdio: ["ignore", "inherit", "inherit"], shell: process.platform === "win32" && command === "pnpm" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed with exit code ${result.status}`);
}

for (const [name, pinned] of Object.entries(dependencies)) {
  const installed = require(path.join(root, "apps", "server", "node_modules", name, "package.json")).version;
  if (installed !== pinned) throw new Error(`Desktop runtime pins ${name} to ${pinned}, but the server uses ${installed}. Update and test both lockfiles together.`);
}

// هذي المجلدات تنشحن كاملة: ملفات بناء سابق فيها كانت تدخل المثبّت
for (const dir of ["bin", "web"]) fs.rmSync(path.join(stage, dir), { recursive: true, force: true });
fs.mkdirSync(runtime, { recursive: true });
for (const file of ["package.json", "pnpm-lock.yaml"]) fs.copyFileSync(path.join(lockedRuntime, file), path.join(runtime, file));
const install = ["--dir", ".desktop-build/runtime", "install", "--prod", "--frozen-lockfile", "--ignore-scripts", "--node-linker=hoisted", "--ignore-workspace"];
try {
  run("pnpm", [...install, "--offline"]);
} catch {
  run("pnpm", [...install, "--prefer-offline", "--fetch-retries=1"]);
}
// من داخل apps/web: مسارات Tailwind (postcss.config وcontent) نسبية لمجلد التشغيل، ومن الجذر يفشل البناء
run(process.execPath, ["node_modules/vite/bin/vite.js", "build"], path.join(root, "apps", "web"));
run(process.execPath, [
  "apps/server/node_modules/esbuild/bin/esbuild",
  "apps/server/src/server.ts",
  "--bundle",
  "--platform=node",
  "--format=esm",
  "--target=node20",
  ...Object.keys(dependencies).map((name) => `--external:${name}`),
  "--outfile=.desktop-build/runtime/desktop-server.mjs",
]);
// `seework run` من الطرفية (bin/seework.cmd)
run(process.execPath, [
  "apps/server/node_modules/esbuild/bin/esbuild",
  "apps/server/src/cli-main.ts",
  "--bundle",
  "--platform=node",
  "--format=esm",
  "--target=node20",
  ...Object.keys(dependencies).map((name) => `--external:${name}`),
  "--outfile=.desktop-build/runtime/seework-cli.mjs",
]);
fs.mkdirSync(path.join(stage, "bin"), { recursive: true });
fs.copyFileSync(path.join(__dirname, "seework.cmd"), path.join(stage, "bin", "seework.cmd"));
// خادم MCP المحلي لأداة التفويض (Codex ووكلاء ACP): الخادم يدوّر عليه جنب desktop-server.mjs
fs.copyFileSync(path.join(root, "apps", "server", "src", "seework-mcp.mjs"), path.join(runtime, "seework-mcp.mjs"));
fs.cpSync(path.join(root, "apps", "web", "dist"), path.join(stage, "web"), { recursive: true, force: true });
for (const file of desktopFiles) fs.copyFileSync(path.join(__dirname, file), path.join(stage, file));
fs.copyFileSync(path.join(root, "brand", "favicon.ico"), path.join(stage, "icon.ico"));
fs.copyFileSync(path.join(__dirname, "installer.nsh"), path.join(stage, "installer.nsh"));
fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({
  name: "seework-desktop",
  version,
  productName: "SeeWork",
  main: "main.cjs",
  private: true,
  build: {
    appId: "com.seework.app",
    productName: "SeeWork",
    electronVersion: require("electron/package.json").version,
    directories: { output: signed ? "../.desktop-release/signed" : "../.desktop-release/unsigned" },
    forceCodeSigning: signed,
    asar: true,
    npmRebuild: false,
    files: [...desktopFiles, "icon.ico", "web/**/*"],
    extraResources: [
      { from: "runtime", to: "runtime", filter: ["desktop-server.mjs", "seework-cli.mjs", "seework-mcp.mjs", "package.json"] },
      { from: "bin", to: "bin" },
      { from: "runtime/node_modules", to: "runtime/node_modules" },
    ],
    win: {
      target: ["nsis"],
      icon: "icon.ico",
      signExecutable: signed,
      ...(signed ? { signtoolOptions: { signingHashAlgorithms: ["sha256"], ...(certificateSha1 ? { certificateSha1 } : {}) } } : {}),
    },
    // معرّف المثبّت من أول نسخة: يخلي النسخة الجديدة تتثبّت فوق القديمة حتى لو تغيّر الاسم وappId. لا يتغيّر
    nsis: { guid: "e10f87f1-2dfb-524b-8701-93fd2dfc97b1", artifactName: "SeeWork-Setup.${ext}", oneClick: false, allowToChangeInstallationDirectory: true, include: "installer.nsh" },
  },
}, null, 2));
