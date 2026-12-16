const { contextBridge, ipcRenderer } = require("electron");

const argument = (name) => process.argv.find((item) => item.startsWith(name))?.slice(name.length);
contextBridge.exposeInMainWorld("kecode", {
  token: argument("--kecode-token="),
  wsUrl: argument("--kecode-ws="),
  /** يفتح صفحة إصدار في المتصفح الخارجي؛ العملية الرئيسية ترفض أي رابط خارج مستودع الإصدارات */
  openReleasePage: (url) => ipcRenderer.invoke("kecode:open-release-page", String(url)),
  /** النافذة بدون إطار (شكل SeeWork): الواجهة ترسم الشريط العلوي وأزرار النافذة */
  frameless: argument("--kecode-frameless=") === "1",
  windowControl: (action) => ipcRenderer.invoke("kecode:window-control", String(action)),
  /** "native" أو "seework": يحفظ الشكل ويعيد فتح النافذة لو تغيّر */
  setWindowStyle: (style) => ipcRenderer.invoke("kecode:set-window-style", String(style)),
  /** شفافية النافذة (Mica/Acrylic): الحالة، والتغيير ("off" | "mica" | "acrylic")، والاشتراك في تغيّر الحالة (النظام يطفّي التأثيرات مثلاً) */
  transparency: {
    get: () => ipcRenderer.invoke("kecode:transparency-get"),
    set: (mode) => ipcRenderer.invoke("kecode:transparency-set", String(mode)),
    onState: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("kecode:transparency", listener);
      return () => ipcRenderer.removeListener("kecode:transparency", listener);
    },
  },
});
