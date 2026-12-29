const { app, BrowserWindow, dialog, ipcMain, Menu, Notification, protocol, session, shell, Tray } = require("electron");
const { readFile } = require("node:fs/promises");
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { isAllowedReleaseUrl } = require("./release-url.cjs");
const { installPermissionHandlers } = require("./permissions.cjs");
const { createBackground, startedHidden } = require("./background.cjs");
const { createUpdater } = require("./updater.cjs");
const { openVoiceTyping } = require("./voice.cjs");
const { APP_ID, createReminders } = require("./reminders.cjs");
const { useExistingData, legacySchemes, moveInterfaceSettings, dropOldLoginItem } = require("./legacy.cjs");
const { useStoreData } = require("./store.cjs");
const { createDesktopLog, createRecovery, trackRun, watchErrors, watchHelpers } = require("./crash.cjs");

let window;
let backend;
let stopping = false;
/** الأيقونة جنب الساعة والتشغيل بالخلفية (يتجهّز بعد ما Electron يجهز) */
let background;
/** المطلوب للنافذة: مخفية (بدأ مع ويندوز أو انقفلت للخلفية). نتبع النية، مو isVisible: قبل ready-to-show النافذة مو ظاهرة بعد */
let windowHidden = false;
const ORIGIN = "seework://app";
// نفس معرّف اختصار المثبّت: بدونه إشعارات ويندوز تطلع باسم وأيقونة Electron
// نسخة المتجر لها معرّفها من الحزمة، والمتجر يحدّثها ويشغّلها مع ويندوز
const fromStore = process.windowsStore === true;
if (process.platform === "win32" && !fromStore) app.setAppUserModelId(APP_ID);
if (fromStore) useStoreData(app);
else useExistingData(app);
/** سجل الانهيار (crash.cjs)؛ يتصل بسجل SeeWork أول ما تتحمّل حزمة الخادم */
const log = createDesktopLog();
watchErrors(process, log);
watchHelpers(app, log);
let recovery;
/** علامة «شغّال»: تنشال مع الخروج العادي */
let run;
protocol.registerSchemesAsPrivileged([{ scheme: "seework", privileges: { standard: true, secure: true, supportFetchAPI: true } }, ...legacySchemes]);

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
  protocol.handle("seework", async (request) => {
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
        "Content-Security-Policy": `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src blob:; font-src 'self'; connect-src 'self' ws://127.0.0.1:${backendPort}; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`,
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

const fromOurWindow = (event) => !!window && event.sender === window.webContents;

ipcMain.handle("seework:window-control", (event, action) => {
  if (!fromOurWindow(event)) return false;
  if (action === "minimize") window.minimize();
  else if (action === "toggle-maximize") window.isMaximized() ? window.unmaximize() : window.maximize();
  else if (action === "close") window.close();
  else return false;
  return true;
});

// الاختصار يروح للنافذة اللي قدام، فما نرسله إلا ونافذتنا هي اللي عليها التركيز
ipcMain.handle("seework:voice-typing", (event) => (fromOurWindow(event) && window.isFocused() ? openVoiceTyping() : false));

// التشغيل بالخلفية ومع ويندوز من صفحة الإعدادات: نفس خيارات قائمة الأيقونة
ipcMain.handle("seework:background-state", (event) => (fromOurWindow(event) && background ? background.state() : null));
ipcMain.handle("seework:background-set", (event, name, value) => (fromOurWindow(event) && background && typeof value === "boolean" ? background.change(name, value) : null));
// نسخة المتجر ومن وقّفه من إدارة المهام: التفعيل من صفحة ويندوز نفسها. عنوان ثابت، مو من الواجهة
ipcMain.handle("seework:startup-settings", async (event) => {
  if (!fromOurWindow(event) || process.platform !== "win32") return false;
  await shell.openExternal("ms-settings:startupapps");
  return true;
});

ipcMain.handle("seework:set-window-style", (event, style) => {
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
ipcMain.handle("seework:open-release-page", async (event, url) => {
  if (!window || event.sender !== window.webContents || !isAllowedReleaseUrl(url)) return false;
  await shell.openExternal(url);
  return true;
});

// التحديث من داخل التطبيق (updater.cjs)؛ من نافذتنا فقط
let updater;
for (const action of ["state", "download", "install", "cancel"]) {
  ipcMain.handle(`seework:update-${action}`, (event, request) => {
    if (!window || event.sender !== window.webContents || !updater) return null;
    return updater[action](request);
  });
}

async function start() {
  updater = createUpdater({
    supported: app.isPackaged && process.platform === "win32" && !fromStore,
    currentVersion: app.getVersion(),
    currentExe: process.execPath,
    dir: path.join(app.getPath("userData"), "update"),
    quit: () => app.quit(),
    onState: (state) => {
      if (window && !window.isDestroyed()) window.webContents.send("seework:update-changed", state);
    },
  });
  // Keep packaged data separate from a simultaneously running development server.
  process.env.SEEWORK_DATA_DIR ??= path.join(app.getPath("userData"), "data");
  if (fromStore) process.env.SEEWORK_STORE = "1";
  Menu.setApplicationMenu(null);
  const runtime = app.isPackaged ? path.join(process.resourcesPath, "runtime") : path.join(__dirname, "runtime");
  const { startServer, getLogger } = await import(pathToFileURL(path.join(runtime, "desktop-server.mjs")).href);
  log.attach(getLogger());
  run = trackRun(path.join(app.getPath("userData"), "running.json"), app.getVersion(), log);
  recovery = createRecovery({
    log,
    dialog,
    locale: app.getLocale(),
    load: (win) => win.loadURL(ORIGIN),
    isHidden: () => windowHidden,
    isQuitting: () => stopping,
  });
  // الوصول البعيد (مطفّي افتراضياً) يقدّم نفس الواجهة المغلّفة للجوال عبر HTTPS
  const onReminder = createReminders({
    Notification,
    iconPath: path.join(__dirname, "icon.ico"),
    log,
    onOpen: () => void showWindow().then(() => window.webContents.send("seework:open-tasks")).catch((err) => log.write("error", "تعذّر فتح النافذة من التذكير", { err })),
  });
  backend = await startServer({ onReminder, port: 0, host: "127.0.0.1", desktopOrigin: "seework://app", appVersion: app.getVersion(), remote: { webRoot: path.join(__dirname, "web") } });
  await moveInterfaceSettings({ app, BrowserWindow, protocol, session, scheme: "seework", log });
  serveFrontend(backend.port);
  installPermissionHandlers(session.defaultSession);
  background = createBackground({
    app,
    fromStore,
    Tray,
    Menu,
    settingsFile: path.join(app.getPath("userData"), "desktop-settings.json"),
    iconPath: path.join(__dirname, "icon.ico"),
    showWindow: () => void showWindow(),
    onChange: (state) => window && !window.isDestroyed() && window.webContents.send("seework:background-changed", state),
  });
  if (!fromStore) dropOldLoginItem(app);
  background.start();
  // مع ويندوز (--hidden): الخادم شغّال والنافذة تتجهّز مخفية، عشان التنبيهات تشتغل وفتحها يكون فوري
  windowHidden = startedHidden(process.argv);
  await openWindow(savedWindowStyle(), undefined, { hidden: windowHidden });
}

/** يقدّم النافذة: من الأيقونة، أو تشغيل نسخة ثانية */
async function showWindow() {
  windowHidden = false;
  if (!window || window.isDestroyed()) await openWindow(savedWindowStyle());
  else await recovery.revive(window);
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

async function openWindow(style, bounds, { hidden = false } = {}) {
  const frameless = style === "seework";
  const next = new BrowserWindow({
    width: bounds?.width ?? 1440,
    height: bounds?.height ?? 960,
    ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: 760,
    minHeight: 560,
    show: false,
    frame: !frameless,
    title: "SeeWork",
    backgroundColor: frameless ? "#201e1c" : "#10151b",
    icon: path.join(__dirname, "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // قارئ PDF حق Chromium، لملفات الوكيل داخل المحادثة
      plugins: true,
      additionalArguments: [`--seework-token=${backend.token}`, `--seework-ws=ws://127.0.0.1:${backend.port}`, `--seework-frameless=${frameless ? "1" : "0"}`, `--seework-updater=${app.isPackaged && process.platform === "win32" ? "1" : "0"}`],
    },
  });
  next.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  next.webContents.on("will-navigate", (event, url) => {
    const target = new URL(url);
    if (target.protocol !== "seework:" || target.host !== "app") event.preventDefault();
  });
  if (!hidden) next.once("ready-to-show", () => next.show());
  // الإقفال (زر النافذة أو زر الواجهة) يخفيها لو التشغيل بالخلفية مفعّل؛ الخروج من قائمة الأيقونة
  next.on("close", (event) => {
    if (background?.handleClose(event, next)) windowHidden = true;
  });
  // إطفاء ويندوز أو تسجيل الخروج: نطلع فعلاً، ما نخفي
  next.on("session-end", () => {
    background?.markQuitting();
    // ويندوز ممكن يقتلنا قبل ما نكمّل الخروج، وهذا مو انهيار
    run?.end();
  });
  // بعد ما يخلص Electron من الحدث نفسه: العملية القديمة لسا تتنظف وقته
  next.webContents.on("render-process-gone", (_event, details) => setImmediate(() => void recovery.gone(next, details)));
  window = next;
  await recovery.open(next);
  return next;
}

let reopening = false;
async function reopenWindow(style) {
  if (!window || reopening) return;
  reopening = true;
  const old = window;
  const maximized = old.isMaximized();
  // نافذة مخفية (بدأ مع ويندوز أو انقفلت للخلفية) تبقى مخفية بعد إعادة الفتح
  const hidden = windowHidden;
  try {
    const next = await openWindow(style, maximized ? undefined : old.getBounds(), { hidden });
    if (maximized && !hidden) next.maximize();
  } finally {
    // نقفل القديمة بعد ما تجهز الجديدة (window-all-closed ما ينطلق لأن الجديدة مفتوحة)
    old.destroy();
    reopening = false;
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  // فتح SeeWork وهو شغّال بالخلفية: تطلع نافذته المخفية
  app.on("second-instance", () => void showWindow());
  app.whenReady().then(start).catch((error) => {
    log.write("error", "تعذّر تشغيل التطبيق", { err: error });
    dialog.showErrorBox("تعذّر تشغيل SeeWork", error.message);
    app.quit();
  });
  app.on("window-all-closed", () => {
    // قبل نافذتنا الأولى ما فيه إلا نافذة نقل الإعدادات (legacy.cjs)، وقفلها مو خروج
    if (window && !background?.keepsRunning()) app.quit();
  });
  app.on("quit", () => {
    run?.end();
    updater?.launchPending();
  });
  app.on("before-quit", (event) => {
    background?.markQuitting();
    if (stopping) return;
    event.preventDefault();
    stopping = true;
    Promise.resolve(backend?.stop()).catch((err) => log.write("error", "تعذّر إيقاف الخادم", { err })).finally(() => app.quit());
  });
}
