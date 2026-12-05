const { contextBridge, ipcRenderer } = require("electron");

const argument = (name) => process.argv.find((item) => item.startsWith(name))?.slice(name.length);
contextBridge.exposeInMainWorld("kecode", {
  token: argument("--kecode-token="),
  wsUrl: argument("--kecode-ws="),
  /** يفتح صفحة إصدار في المتصفح الخارجي؛ العملية الرئيسية ترفض أي رابط خارج مستودع الإصدارات */
  openReleasePage: (url) => ipcRenderer.invoke("kecode:open-release-page", String(url)),
});
