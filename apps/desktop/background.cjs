/**
 * SeeWork بالخلفية على ويندوز: أيقونة جنب الساعة، إقفال النافذة يخفيها والخادم يكمل (الوكلاء والوصول من
 * الجوال)، و«يبدأ مع ويندوز» بدون نافذة. التطبيق يشتغل في جلسة المستخدم نفسه، فيشوف تسجيلات الدخول
 * (Codex في ~/.codex أو مخزن بيانات الدخول، Claude، Cursor) وساندبوكس Codex يشتغل طبيعي؛ خدمة ويندوز ما تشوفها.
 *
 * Electron ينمرّر من برّا (createBackground) عشان المنطق ينختبر بدون Electron.
 */
const fs = require("node:fs");

/** معامل التشغيل مع ويندوز: يبدأ الخادم والنافذة مخفية */
const HIDDEN_ARG = "--hidden";

const DEFAULTS = Object.freeze({ keepRunning: true, openAtLogin: false, trayHintShown: false });

/** إعدادات التشغيل بالخلفية؛ ملف تالف أو مفقود = الافتراضي */
function readSettings(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      keepRunning: typeof raw?.keepRunning === "boolean" ? raw.keepRunning : DEFAULTS.keepRunning,
      openAtLogin: raw?.openAtLogin === true,
      trayHintShown: raw?.trayHintShown === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function writeSettings(file, settings) {
  try {
    fs.writeFileSync(file, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

const startedHidden = (argv) => argv.includes(HIDDEN_ARG);

const STRINGS = {
  ar: {
    tooltip: "SeeWork: يعمل في الخلفية",
    open: "فتح SeeWork",
    keepRunning: "يبقى قيد التشغيل عند إغلاق النافذة",
    startAtLogin: "يبدأ مع ويندوز",
    startAtLoginInstalled: "يبدأ مع ويندوز (في النسخة المثبّتة فقط)",
    startAtLoginStore: "يبدأ مع ويندوز (من إعدادات ويندوز ← التطبيقات ← بدء التشغيل)",
    quit: "خروج من SeeWork",
    hintTitle: "SeeWork ما زال يعمل",
    hintBody: "يواصل الوكلاء العمل في الخلفية. افتحه من الأيقونة بجانب الساعة، أو اخرج منه من قائمتها.",
  },
  en: {
    tooltip: "SeeWork: running in the background",
    open: "Open SeeWork",
    keepRunning: "Keep running when the window closes",
    startAtLogin: "Start with Windows",
    startAtLoginInstalled: "Start with Windows (installed app only)",
    startAtLoginStore: "Start with Windows (Windows Settings → Apps → Startup)",
    quit: "Quit SeeWork",
    hintTitle: "SeeWork is still running",
    hintBody: "Agents keep working in the background. Open it from the icon by the clock, or quit from its menu.",
  },
};
const stringsFor = (locale) => (String(locale ?? "").toLowerCase().startsWith("ar") ? STRINGS.ar : STRINGS.en);

/**
 * deps: { app, Tray, Menu, settingsFile, iconPath, showWindow, onChange?, platform?, execPath? }
 * onChange: تغيّر إعداد (من القائمة أو من الواجهة)، والحالة مثل state()
 * showWindow: يفتح النافذة (أو ينشئها) ويقدّمها
 */
function createBackground(deps) {
  const { app, Tray, Menu, settingsFile, iconPath, showWindow } = deps;
  const platform = deps.platform ?? process.platform;
  const execPath = deps.execPath ?? process.execPath;
  const t = stringsFor(app.getLocale?.());
  // التسجيل مع ويندوز للنسخة المثبّتة بس: في التطوير يسجّل electron.exe مع مجلد مؤقت
  // ونسخة المتجر مسارها يتغيّر مع كل تحديث: ويندوز يشغّلها من مهمة بدء التشغيل في الحزمة
  const canStartAtLogin = platform === "win32" && app.isPackaged === true && !deps.fromStore;
  let settings = readSettings(settingsFile);
  let tray = null;
  let quitting = false;

  const save = () => writeSettings(settingsFile, settings);

  const loginItem = { path: execPath, args: [HIDDEN_ARG] };

  /** مسجّل عندنا، بس المستخدم وقّفه من إدارة المهام أو إعدادات ويندوز */
  function blockedByWindows() {
    if (!canStartAtLogin || !settings.openAtLogin) return false;
    try {
      return (app.getLoginItemSettings?.(loginItem).launchItems ?? []).some((i) => i.enabled === false);
    } catch {
      return false;
    }
  }

  function applyLoginItem({ keepBlocked = false } = {}) {
    if (!canStartAtLogin) return;
    // التسجيل يرجّع التفعيل في ويندوز: عند كل تشغيل نحترم إيقاف المستخدم من هناك
    const blocked = keepBlocked && blockedByWindows();
    // يمسح التسجيل لما يكون مطفّي، فإطفاؤه من هنا يشيله من بدء التشغيل
    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, ...loginItem, ...(blocked ? { enabled: false } : {}) });
  }

  /** للواجهة. startAtLogin: store = من إعدادات ويندوز بس، وunavailable = نسخة التطوير */
  const state = () => ({
    keepRunning: settings.keepRunning,
    openAtLogin: canStartAtLogin && settings.openAtLogin,
    startAtLogin: canStartAtLogin ? "available" : platform === "win32" && deps.fromStore ? "store" : "unavailable",
    blocked: blockedByWindows(),
  });

  /** تغيير من القائمة أو الواجهة. يرجّع الحالة بعده */
  function change(name, value) {
    if (name === "openAtLogin" ? !canStartAtLogin : name !== "keepRunning") return state();
    settings = { ...settings, [name]: !!value };
    save();
    if (name === "openAtLogin") applyLoginItem();
    rebuildMenu();
    const now = state();
    deps.onChange?.(now);
    return now;
  }

  function quit() {
    quitting = true;
    app.quit();
  }

  function menuTemplate() {
    return [
      { id: "open", label: t.open, click: () => showWindow() },
      { type: "separator" },
      {
        id: "keep-running",
        label: t.keepRunning,
        type: "checkbox",
        checked: settings.keepRunning,
        click: (item) => void change("keepRunning", item.checked),
      },
      {
        id: "start-at-login",
        label: canStartAtLogin ? t.startAtLogin : deps.fromStore ? t.startAtLoginStore : t.startAtLoginInstalled,
        type: "checkbox",
        checked: canStartAtLogin && settings.openAtLogin,
        enabled: canStartAtLogin,
        click: (item) => void change("openAtLogin", item.checked),
      },
      { type: "separator" },
      { id: "quit", label: t.quit, click: quit },
    ];
  }

  function rebuildMenu() {
    tray?.setContextMenu(Menu.buildFromTemplate(menuTemplate()));
  }

  return {
    start() {
      tray = new Tray(iconPath);
      tray.setToolTip(t.tooltip);
      tray.on("click", () => showWindow());
      rebuildMenu();
      applyLoginItem({ keepBlocked: true });
    },
    /** before-quit (خروج من أي مكان: القائمة، التحديث، إطفاء ويندوز): الإقفال بعدها ما ينخفي */
    markQuitting() {
      quitting = true;
    },
    get quitting() {
      return quitting;
    },
    /** حدث close للنافذة: يخفيها بدل الإقفال لو التشغيل بالخلفية شغّال. يرجّع true لو أخفاها */
    handleClose(event, win) {
      if (quitting || !tray || !settings.keepRunning) return false;
      event.preventDefault();
      win.hide();
      if (!settings.trayHintShown) {
        // أول مرة بس: تنبيه إن SeeWork ما طلع، عشان ما ينحسب إنه انقفل والوكلاء وقفوا
        tray.displayBalloon?.({ title: t.hintTitle, content: t.hintBody, iconType: "info" });
        settings = { ...settings, trayHintShown: true };
        save();
      }
      return true;
    },
    /** window-all-closed: يبقى شغّال (الأيقونة موجودة والإعداد مفعّل)؟ */
    keepsRunning() {
      return !!tray && settings.keepRunning && !quitting;
    },
    settings: () => ({ ...settings }),
    state,
    change,
    menuTemplate,
  };
}

module.exports = { HIDDEN_ARG, DEFAULTS, readSettings, writeSettings, startedHidden, stringsFor, createBackground };
