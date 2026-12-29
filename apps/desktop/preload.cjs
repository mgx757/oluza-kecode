const { contextBridge, ipcRenderer } = require("electron");

const argument = (name) => process.argv.find((item) => item.startsWith(name))?.slice(name.length);
contextBridge.exposeInMainWorld("seework", {
  token: argument("--seework-token="),
  wsUrl: argument("--seework-ws="),
  /** يفتح صفحة إصدار في المتصفح الخارجي؛ العملية الرئيسية ترفض أي رابط خارج مستودع الإصدارات */
  openReleasePage: (url) => ipcRenderer.invoke("seework:open-release-page", String(url)),
  /** التحديث من داخل التطبيق؛ غير موجود في نسخة التطوير، فالواجهة تفتح صفحة الإصدار */
  ...(argument("--seework-updater=") === "1"
    ? {
        updater: {
          state: () => ipcRenderer.invoke("seework:update-state"),
          download: (version, sha256) => ipcRenderer.invoke("seework:update-download", { version: String(version), sha256: String(sha256) }),
          install: () => ipcRenderer.invoke("seework:update-install"),
          cancel: () => ipcRenderer.invoke("seework:update-cancel"),
          onChange: (listener) => {
            const handler = (_event, state) => listener(state);
            ipcRenderer.on("seework:update-changed", handler);
            return () => ipcRenderer.removeListener("seework:update-changed", handler);
          },
        },
      }
    : {}),
  /** النافذة بدون إطار (شكل SeeWork): الواجهة ترسم الشريط العلوي وأزرار النافذة */
  frameless: argument("--seework-frameless=") === "1",
  /** إملاء ويندوز في الحقل اللي عليه المؤشر */
  ...(process.platform === "win32" ? { voiceTyping: () => ipcRenderer.invoke("seework:voice-typing") } : {}),
  /** ضغط المستخدم على إشعار تذكير */
  onOpenTasks: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("seework:open-tasks", handler);
    return () => ipcRenderer.removeListener("seework:open-tasks", handler);
  },
  /** يبقى شغّال بالخلفية، ويبدأ مع ويندوز */
  background: {
    state: () => ipcRenderer.invoke("seework:background-state"),
    set: (name, value) => ipcRenderer.invoke("seework:background-set", String(name), value === true),
    openStartupSettings: () => ipcRenderer.invoke("seework:startup-settings"),
    onChange: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on("seework:background-changed", handler);
      return () => ipcRenderer.removeListener("seework:background-changed", handler);
    },
  },
  windowControl: (action) => ipcRenderer.invoke("seework:window-control", String(action)),
  /** "native" أو "seework": يحفظ الشكل ويعيد فتح النافذة لو تغيّر */
  setWindowStyle: (style) => ipcRenderer.invoke("seework:set-window-style", String(style)),
});
