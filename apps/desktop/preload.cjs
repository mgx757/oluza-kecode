const { contextBridge, ipcRenderer } = require("electron");

const argument = (name) => process.argv.find((item) => item.startsWith(name))?.slice(name.length);
contextBridge.exposeInMainWorld("kecode", {
  token: argument("--kecode-token="),
  wsUrl: argument("--kecode-ws="),
  /** يفتح صفحة إصدار في المتصفح الخارجي؛ العملية الرئيسية ترفض أي رابط خارج مستودع الإصدارات */
  openReleasePage: (url) => ipcRenderer.invoke("kecode:open-release-page", String(url)),
  /** التحديث من داخل التطبيق؛ غير موجود في نسخة التطوير، فالواجهة تفتح صفحة الإصدار */
  ...(argument("--kecode-updater=") === "1"
    ? {
        updater: {
          state: () => ipcRenderer.invoke("kecode:update-state"),
          download: (version, sha256) => ipcRenderer.invoke("kecode:update-download", { version: String(version), sha256: String(sha256) }),
          install: () => ipcRenderer.invoke("kecode:update-install"),
          cancel: () => ipcRenderer.invoke("kecode:update-cancel"),
          onChange: (listener) => {
            const handler = (_event, state) => listener(state);
            ipcRenderer.on("kecode:update-changed", handler);
            return () => ipcRenderer.removeListener("kecode:update-changed", handler);
          },
        },
      }
    : {}),
  /** النافذة بدون إطار (شكل SeeWork): الواجهة ترسم الشريط العلوي وأزرار النافذة */
  frameless: argument("--kecode-frameless=") === "1",
  /** إملاء ويندوز في الحقل اللي عليه المؤشر */
  ...(process.platform === "win32" ? { voiceTyping: () => ipcRenderer.invoke("kecode:voice-typing") } : {}),
  windowControl: (action) => ipcRenderer.invoke("kecode:window-control", String(action)),
  /** "native" أو "seework": يحفظ الشكل ويعيد فتح النافذة لو تغيّر */
  setWindowStyle: (style) => ipcRenderer.invoke("kecode:set-window-style", String(style)),
});
