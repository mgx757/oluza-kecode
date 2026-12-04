const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const stage = path.join(root, ".desktop-build");
const runtime = path.join(stage, "runtime");

function run(command, args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(npm_|pnpm_|INIT_CWD$)/i.test(key)) delete env[key];
  const result = spawnSync(command, args, { cwd: root, env, stdio: ["ignore", "inherit", "inherit"], shell: process.platform === "win32" && command === "pnpm" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed with exit code ${result.status}`);
}

fs.mkdirSync(runtime, { recursive: true });
const dependencies = require(path.join(root, "apps", "server", "package.json")).dependencies;
const runtimeDependencies = Object.fromEntries(
  Object.keys(dependencies).filter((name) => name !== "@kecode/shared").map((name) => {
    const installed = path.join(root, "apps", "server", "node_modules", name, "package.json");
    return [name, JSON.parse(fs.readFileSync(installed, "utf8")).version];
  }),
);
const manifest = JSON.stringify({ name: "kecode-runtime", version: "0.1.0", private: true, dependencies: runtimeDependencies }, null, 2);
const runtimeManifest = path.join(runtime, "package.json");
const installedManifest = path.join(runtime, ".installed-manifest");
if (!fs.existsSync(installedManifest) || fs.readFileSync(installedManifest, "utf8") !== manifest || !fs.existsSync(path.join(runtime, "node_modules"))) {
  fs.writeFileSync(runtimeManifest, manifest);
  const install = ["--dir", ".desktop-build/runtime", "install", "--prod", "--ignore-scripts", "--node-linker=hoisted", "--ignore-workspace"];
  try {
    run("pnpm", [...install, "--offline"]);
  } catch {
    run("pnpm", [...install, "--prefer-offline", "--fetch-retries=1"]);
  }
  fs.writeFileSync(installedManifest, manifest);
}
run(process.execPath, ["apps/web/node_modules/vite/bin/vite.js", "build", "apps/web", "--config", "apps/web/vite.config.ts"]);
run(process.execPath, [
  "apps/server/node_modules/esbuild/bin/esbuild",
  "apps/server/src/server.ts",
  "--bundle",
  "--platform=node",
  "--format=esm",
  "--target=node20",
  "--external:@anthropic-ai/claude-agent-sdk",
  "--external:ws",
  "--external:node-pty",
  "--external:@napi-rs/keyring",
  "--outfile=.desktop-build/runtime/desktop-server.mjs",
]);
fs.cpSync(path.join(root, "apps", "web", "dist"), path.join(stage, "web"), { recursive: true, force: true });
for (const file of ["main.cjs", "preload.cjs"]) fs.copyFileSync(path.join(__dirname, file), path.join(stage, file));
fs.copyFileSync(path.join(root, "brand", "favicon.ico"), path.join(stage, "icon.ico"));
fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({
  name: "kecode-desktop",
  version: "0.1.0",
  productName: "Kecode",
  main: "main.cjs",
  private: true,
  build: {
    appId: "com.oluza.kecode",
    productName: "Kecode",
    electronVersion: require("electron/package.json").version,
    directories: { output: "../.desktop-release" },
    asar: true,
    npmRebuild: false,
    files: ["main.cjs", "preload.cjs", "icon.ico", "web/**/*"],
    extraResources: [
      { from: "runtime", to: "runtime", filter: ["desktop-server.mjs", "package.json"] },
      { from: "runtime/node_modules", to: "runtime/node_modules" },
    ],
    win: { target: ["nsis"], icon: "icon.ico", signExecutable: false },
    nsis: { oneClick: false, allowToChangeInstallationDirectory: true },
  },
}, null, 2));
