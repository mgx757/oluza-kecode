const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, shell } = require("electron");
const os = require("node:os");
const { readFile } = require("node:fs/promises");
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { isAllowedReleaseUrl } = require("./release-url.cjs");
const { installPermissionHandlers } = require("./permissions.cjs");
const glass = require("./glass.cjs");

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

/**
 * شكل النافذة: "native" (إطار ويندوز) أو "seework" (بدون إطار: الشريط العلوي وأزرار النافذة من الواجهة، على اليسار مثل التصميم).
 * الواجهة تختار الشكل مع ثيمها، والعملية الرئيسية تحفظه وتعيد فتح النافذة لو تغيّر.
 */
const WINDOW_STYLES = new Set(["native", "seework"]);
function windowStyleFile() {
  return path.join(app.getPath("userData"), "window-style.json");
}
function savedWindowStyle() {
  try {
    const style = JSON.parse(readFileSync(windowStyleFile(), "utf8")).style;
    return WINDOW_STYLES.has(style) ? style : "native";
  } catch {
    return "native";
  }
}

/**
 * شفافية النافذة (Mica/Acrylic): الاختيار ينحفظ في userData، والحالة الفعلية تنحسب من النظام (glass.cjs) وتنرسل للواجهة.
 * التغيير ينطبق مباشرة بـ setBackgroundMaterial (بدون إعادة فتح)، وتأثيرات الشفافية في ويندوز تتابَع من nativeTheme.
 */
function transparencyFile() {
  return path.join(app.getPath("userData"), "window-transparency.json");
}
function savedTransparency() {
  try {
    return glass.parseMode(JSON.parse(readFileSync(transparencyFile(), "utf8")).mode);
  } catch {
    return "off";
  }
}
function transparencyState(mode = savedTransparency(), frameless = true) {
  return glass.resolve({ mode, platform: process.platform, release: os.release(), frameless, reducedTransparency: nativeTheme.prefersReducedTransparency, forcedColors: nativeTheme.inForcedColorsMode });
}
const SOLID_BACKGROUND = "#201e1c";
function applyTransparency(win, state) {
  if (!win || win.isDestroyed()) return;
  if (process.platform === "win32" && state.supported) {
    try {
      win.setBackgroundMaterial(state.material);
    } catch (error) {
      console.error("setBackgroundMaterial", error);
    }
  }
  win.setBackgroundColor(state.effective ? "#00000000" : SOLID_BACKGROUND);
  if (!win.webContents.isDestroyed()) win.webContents.send("kecode:transparency", state);
}
nativeTheme.on("updated", () => applyTransparency(window, transparencyState(savedTransparency(), windowIsFrameless)));
let windowIsFrameless = true;

const fromOurWindow = (event) => !!window && event.sender === window.webContents;

ipcMain.handle("kecode:window-control", (event, action) => {
  if (!fromOurWindow(event)) return false;
  if (action === "minimize") window.minimize();
  else if (action === "toggle-maximize") window.isMaximized() ? window.unmaximize() : window.maximize();
  else if (action === "close") window.close();
  else return false;
  return true;
});

ipcMain.handle("kecode:transparency-get", (event) => (fromOurWindow(event) ? transparencyState(savedTransparency(), windowIsFrameless) : null));
ipcMain.handle("kecode:transparency-set", (event, mode) => {
  if (!fromOurWindow(event) || !glass.MODES.has(mode)) return null;
  try {
    writeFileSync(transparencyFile(), JSON.stringify({ mode }));
  } catch {
    return null;
  }
  const state = transparencyState(mode, windowIsFrameless);
  applyTransparency(window, state);
  return state;
});

ipcMain.handle("kecode:set-window-style", (event, style) => {
  if (!fromOurWindow(event) || !WINDOW_STYLES.has(style)) return false;
  if (style === savedWindowStyle()) return false;
  try {
    writeFileSync(windowStyleFile(), JSON.stringify({ style }));
  } catch {
    return false;
  }
  // الإطار ما يتغيّر في نافذة مفتوحة: نفتح نافذة جديدة بنفس المكان والحجم ونقفل القديمة
  setImmediate(() => void reopenWindow(style));
  return true;
});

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
  installPermissionHandlers(session.defaultSession);
  await openWindow(savedWindowStyle());
}

async function openWindow(style, bounds) {
  const origin = "kecode://app";
  const frameless = style === "seework";
  windowIsFrameless = frameless;
  const transparency = transparencyState(savedTransparency(), frameless);
  const next = new BrowserWindow({
    width: bounds?.width ?? 1440,
    height: bounds?.height ?? 960,
    ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: 760,
    minHeight: 560,
    show: false,
    frame: !frameless,
    title: frameless ? "SeeWork" : "Kecode",
    backgroundColor: transparency.effective ? "#00000000" : frameless ? SOLID_BACKGROUND : "#10151b",
    ...(process.platform === "win32" && transparency.supported ? { backgroundMaterial: transparency.material } : {}),
    icon: path.join(__dirname, "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [`--kecode-token=${backend.token}`, `--kecode-ws=ws://127.0.0.1:${backend.port}`, `--kecode-frameless=${frameless ? "1" : "0"}`],
    },
  });
  next.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  next.webContents.on("will-navigate", (event, url) => {
    const target = new URL(url);
    if (target.protocol !== "kecode:" || target.host !== "app") event.preventDefault();
  });
  next.once("ready-to-show", () => next.show());
  window = next;
  await next.loadURL(origin);
  return next;
}

let reopening = false;
async function reopenWindow(style) {
  if (!window || reopening) return;
  reopening = true;
  const old = window;
  const maximized = old.isMaximized();
  try {
    const next = await openWindow(style, maximized ? undefined : old.getBounds());
    if (maximized) next.maximize();
  } finally {
    // نقفل القديمة بعد ما تجهز الجديدة (window-all-closed ما ينطلق لأن الجديدة مفتوحة)
    old.destroy();
    reopening = false;
  }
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
