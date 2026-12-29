/**
 * نسخة المتجر: ويندوز يحوّل كل ملف جديد في AppData لمكان خاص بالتطبيق ويحذفه معه، فبيانات المستخدم تنحفظ برّا AppData
 * (~/.seework): تبقى لو انحذف التطبيق، وما تختلط بنسخة GitHub اللي بياناتها في AppData.
 */
const { mkdirSync } = require("node:fs");
const path = require("node:path");

/** قبل requestSingleInstanceLock وقبل أي ملف ينكتب. مجلد محدد بـ --user-data-dir يبقى زي ما هو */
function useStoreData(app) {
  if (path.dirname(app.getPath("userData")) !== app.getPath("appData")) return;
  const dir = path.join(app.getPath("home"), ".seework");
  mkdirSync(dir, { recursive: true });
  app.setPath("userData", dir);
}

module.exports = { useStoreData };
