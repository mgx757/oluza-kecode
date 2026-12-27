/**
 * التطبيق كان اسمه Kecode. هذا الملف يخلي النسخة الجديدة تكمل على بياناته بدون ما تنقلها:
 *   - مجلد البيانات القديم يبقى مكانه ونكمل عليه (نسخ المحادثات وسجلات المحرّكات محفوظة بمساراتها الكاملة).
 *   - إعدادات الواجهة محفوظة في المتصفح تحت العنوان القديم، فننسخها للعنوان الجديد مرة وحدة.
 *   - التشغيل مع ويندوز مسجّل باسم البرنامج القديم، فنشيله (background.cjs يسجّل الجديد).
 */
const { existsSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const OLD_NAME = "Kecode";
const OLD_SCHEME = "kecode";
const MOVED = "renamed.json";
const PRIVILEGES = { standard: true, secure: true, supportFetchAPI: true };

/** قبل requestSingleInstanceLock: القفل من نفس المجلد، فالنسخة القديمة والجديدة ما تشتغلون على نفس البيانات مع بعض */
function useExistingData(app) {
  const now = app.getPath("userData");
  const old = path.join(app.getPath("appData"), OLD_NAME);
  // مجلد محدد يدوياً (--user-data-dir) يبقى مثل ما طُلب، ولا نفتح به البيانات الحقيقية
  if (path.dirname(now) !== path.dirname(old)) return;
  if (!existsSync(path.join(now, "data")) && existsSync(path.join(old, "data"))) app.setPath("userData", old);
}

const legacySchemes = [{ scheme: OLD_SCHEME, privileges: PRIVILEGES }];

/** ينسخ إعدادات الواجهة من العنوان القديم. قبل serveFrontend، لأنه يستخدم العنوان الجديد لحظة بصفحة فاضية */
async function moveInterfaceSettings({ app, BrowserWindow, protocol, session, scheme, log, timeoutMs = 10_000 }) {
  const dir = app.getPath("userData");
  const marker = path.join(dir, MOVED);
  if (path.basename(dir) !== OLD_NAME || existsSync(marker)) return false;
  const blank = () => new Response("<!doctype html><title></title>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
  let win;
  let timer;
  try {
    protocol.handle(OLD_SCHEME, blank);
    protocol.handle(scheme, blank);
    win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const move = async () => {
      await win.loadURL(`${OLD_SCHEME}://app/`);
      const saved = await win.webContents.executeJavaScript("JSON.stringify(Object.entries(localStorage))");
      await win.loadURL(`${scheme}://app/`);
      await win.webContents.executeJavaScript(`for (const [k, v] of JSON.parse(${JSON.stringify(saved)})) if (localStorage.getItem(k) === null) localStorage.setItem(k, v)`);
      session.defaultSession.flushStorageData();
    };
    await Promise.race([move(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeoutMs); })]);
    writeFileSync(marker, JSON.stringify({ v: 1, at: Date.now() }));
    return true;
  } catch (err) {
    // نفتح بالإعدادات الأصلية ونحاول مرة ثانية التشغيلة الجاية؛ القديمة باقية مكانها
    log.write("warn", "تعذّر نقل إعدادات الواجهة من الاسم السابق", { err });
    return false;
  } finally {
    clearTimeout(timer);
    win?.destroy();
    for (const s of [OLD_SCHEME, scheme]) if (protocol.isProtocolHandled(s)) protocol.unhandle(s);
  }
}

function dropOldLoginItem(app, platform = process.platform) {
  if (platform === "win32" && app.isPackaged) app.setLoginItemSettings({ openAtLogin: false, name: `electron.app.${OLD_NAME}` });
}

module.exports = { useExistingData, legacySchemes, moveInterfaceSettings, dropOldLoginItem };
