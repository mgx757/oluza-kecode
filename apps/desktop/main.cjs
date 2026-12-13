const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } = require("electron");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { isAllowedReleaseUrl } = require("./release-url.cjs");

let window;
let backend;
let stopping = false;
protocol.registerSchemesAsPrivileged([{ scheme: "kecode", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function serveFrontend(backendPort) {
  const root = path.join(__dirname, "web");
  protocol.handle("kecode", async (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405 });
    }
    try {
      const url = new URL(request.url);
      if (url.host !== "app") return new Response(null, { status: 403 });
      const pathname = decodeURIComponent(url.pathname);
      const file = path.resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
      if (!file.startsWith(root + path.sep)) {
        return new Response(null, { status: 403 });
      }
      const contents = await readFile(file);
      return new Response(request.method === "HEAD" ? null : contents, { headers: {
        "Content-Type": mime[path.extname(file)] ?? "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws://127.0.0.1:${backendPort}; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`,
      } });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

// «تنزيل» في لوحة التحديث: يفتح صفحة الإصدار في المتصفح الخارجي. نقبل من نافذتنا فقط، والرابط على مستودع الإصدارات فقط
ipcMain.handle("kecode:open-release-page", async (event, url) => {
  if (!window || event.sender !== window.webContents || !isAllowedReleaseUrl(url)) return false;
  await shell.openExternal(url);
  return true;
});

async function start() {
  // Keep packaged data separate from a simultaneously running development server.
  process.env.KECODE_DATA_DIR ??= path.join(app.getPath("userData"), "data");
  Menu.setApplicationMenu(null);
  const runtime = app.isPackaged ? path.join(process.resourcesPath, "runtime") : path.join(__dirname, "runtime");
  const { startServer } = await import(pathToFileURL(path.join(runtime, "desktop-server.mjs")).href);
  // الوصول البعيد (مطفّي افتراضياً) يقدّم نفس الواجهة المغلّفة للجوال عبر HTTPS
  backend = await startServer({ port: 0, host: "127.0.0.1", desktopOrigin: "kecode://app", appVersion: app.getVersion(), remote: { webRoot: path.join(__dirname, "web") } });
  serveFrontend(backend.port);
  const origin = "kecode://app";
  window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 760,
    minHeight: 560,
    show: false,
    title: "Kecode",
    backgroundColor: "#10151b",
    icon: path.join(__dirname, "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [`--kecode-token=${backend.token}`, `--kecode-ws=ws://127.0.0.1:${backend.port}`],
    },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    const target = new URL(url);
    if (target.protocol !== "kecode:" || target.host !== "app") event.preventDefault();
  });
  window.once("ready-to-show", () => window.show());
  await window.loadURL(origin);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  app.whenReady().then(start).catch((error) => {
    dialog.showErrorBox("تعذّر تشغيل Kecode", error.message);
    app.quit();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (stopping) return;
    event.preventDefault();
    stopping = true;
    Promise.resolve(backend?.stop()).catch((error) => console.error("تعذّر إيقاف الخادم", error)).finally(() => app.quit());
  });
}
