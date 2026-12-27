/**
 * انهيار تطبيق سطح المكتب: ينكتب في سجل SeeWork نفسه، والنافذة ترجع لحالها لو طاحت عملية الواجهة.
 * الخادم والوكلاء في العملية الرئيسية، فطيحة الواجهة ما توقفهم.
 *
 * ما نشغّل crashReporter: ملفاته نسخة من ذاكرة العملية، وفيها رمز الاتصال ومحادثات المستخدم.
 *
 * Electron ينمرّر من برّا عشان المنطق ينختبر بدون Electron.
 */
const fs = require("node:fs");

/** طاحت الواجهة مرة ثانية خلال هذي المدة: إعادة التحميل ما تنفع، فنسأل بدل ما ندور */
const RELOAD_GAP_MS = 60_000;
/** خطأ يتكرر بلا توقف (مؤقّت مثلاً) ما يعبّي القرص */
const MAX_ERRORS = 20;
const ERRORS_WINDOW_MS = 60_000;
const MAX_WAITING = 50;
/** فشل التحميل يوصل قبل حدث الطيحة بلحظة */
const GONE_WAIT_MS = 1000;

const STRINGS = {
  ar: {
    title: "واجهة SeeWork توقفت",
    message: "واجهة SeeWork توقفت مرتين ورا بعض.",
    detail: "الوكلاء ما زالوا يشتغلون. التفاصيل في سجل SeeWork.",
    retry: "حمّل الواجهة من جديد",
    close: "أقفل النافذة",
  },
  en: {
    title: "The SeeWork window stopped",
    message: "The SeeWork window stopped twice in a row.",
    detail: "Your agents are still working. Details are in the SeeWork log.",
    retry: "Reload the window",
    close: "Close the window",
  },
};

/** سجل العملية الرئيسية. المسجّل يجي مع حزمة الخادم، فاللي يصير قبلها ينتظر */
function createDesktopLog() {
  let logger = null;
  const waiting = [];
  function write(level, msg, fields) {
    if (logger) logger.write(level, "desktop", msg, fields);
    else if (waiting.length < MAX_WAITING) waiting.push([level, msg, fields]);
  }
  return {
    write,
    attach(next) {
      logger = next;
      for (const entry of waiting.splice(0)) write(...entry);
    },
  };
}

/** أخطاء العملية الرئيسية اللي ما مسكها أحد: تنكتب والتطبيق يكمل، بدل ما تطلع نافذة Electron الإنجليزية ويضيع الخطأ */
function watchErrors(proc, log, now = Date.now) {
  let since = -Infinity;
  let count = 0;
  const report = (msg) => (err) => {
    if (now() - since >= ERRORS_WINDOW_MS) {
      if (count > MAX_ERRORS) log.write("error", "أخطاء متكررة ما انكتبت كلها", { data: { skipped: count - MAX_ERRORS } });
      since = now();
      count = 0;
    }
    if (++count <= MAX_ERRORS) log.write("error", msg, { err });
  };
  proc.on("uncaughtException", report("خطأ غير متوقع في التطبيق (uncaughtException)"));
  proc.on("unhandledRejection", report("وعد مرفوض بدون معالجة في التطبيق (unhandledRejection)"));
}

/** عمليات Chromium المساعدة (الرسوميات والشبكة): Chromium يرجّعها لحاله، ونكتبها لأنها تفسّر شاشة سوداء أو طيحة بعدها */
function watchHelpers(app, log) {
  app.on("child-process-gone", (_event, d) => {
    if (d.reason === "clean-exit") return;
    log.write("warn", "توقفت عملية مساعدة في التطبيق", { data: { type: d.type, name: d.name || d.serviceName, reason: d.reason, exitCode: d.exitCode } });
  });
}

/**
 * علامة «شغّال» على القرص: لو بقت من تشغيل سابق فالعملية الرئيسية ماتت بدون ما تقفل، وهذا ما يقدر أي معالج يكتبه وقتها.
 * ينادى بعد قفل النسخة الواحدة، فما فيه تطبيق ثاني شغّال بنفس الملف.
 */
function trackRun(file, version, log) {
  let left;
  try {
    left = fs.readFileSync(file, "utf8");
  } catch {
    // ما فيه علامة: التشغيل السابق انقفل عادي
  }
  if (left !== undefined) {
    let run = {};
    try {
      run = JSON.parse(left) ?? {};
    } catch {
      // انقطع وهو يكتبها؛ وجودها يكفي
    }
    log.write("error", "التشغيل السابق انتهى فجأة: انهيار، أو إنهاء من مدير المهام، أو انقطاع الكهرباء", {
      data: { startedAt: typeof run.startedAt === "string" ? run.startedAt : undefined, version: typeof run.version === "string" ? run.version : undefined },
    });
  }
  try {
    fs.writeFileSync(file, JSON.stringify({ startedAt: new Date().toISOString(), version }));
  } catch {
    // بدون العلامة يضيع سطر في السجل بس
  }
  return {
    end() {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // مقفول من برنامج ثاني
      }
    },
  };
}

/**
 * deps: { log, dialog, load, isHidden, isQuitting, locale?, now? }
 * load(win): يحمّل الواجهة في نفس النافذة من جديد (وعد)
 */
function createRecovery(deps) {
  const { log, dialog, load, isHidden, isQuitting } = deps;
  const now = deps.now ?? Date.now;
  const t = String(deps.locale ?? "").toLowerCase().startsWith("ar") ? STRINGS.ar : STRINGS.en;
  let last = -Infinity;

  async function reload(win) {
    try {
      await load(win);
      log.write("info", "رجعت واجهة التطبيق");
    } catch (err) {
      // طاحت وهي تتحمّل: حدث gone الثاني يتولاها
      log.write("warn", "ما اكتمل تحميل واجهة التطبيق", { err });
    }
  }

  return {
    /** أول تحميل لنافذة جديدة. لو طاحت وهي تتحمّل يرجّعها gone، وما يطيح التطبيق والوكلاء معها */
    async open(win) {
      const crashed = new Promise((resolve) => win.webContents.once("render-process-gone", () => resolve(true)));
      try {
        await load(win);
      } catch (err) {
        if (!(await Promise.race([crashed, new Promise((resolve) => setTimeout(resolve, GONE_WAIT_MS, false))]))) throw err;
      }
    },
    /** حدث render-process-gone */
    async gone(win, details) {
      if (isQuitting() || win.isDestroyed()) return;
      log.write("error", "توقفت واجهة التطبيق", { data: { reason: details.reason, exitCode: details.exitCode, hidden: isHidden() } });
      const again = now() - last < RELOAD_GAP_MS;
      last = now();
      if (!again) return reload(win);
      // مخفية: ما نطلّع نافذة سؤال من لا شي؛ showWindow يحمّلها لما يفتحها المستخدم
      if (isHidden()) return;
      // النافذة بدون إطار أزرارها من الواجهة نفسها، فبدون هذا السؤال ما يقدر المستخدم حتى يقفلها
      const { response } = await dialog.showMessageBox(win, { type: "error", title: t.title, message: t.message, detail: t.detail, buttons: [t.retry, t.close], defaultId: 0, cancelId: 1, noLink: true });
      if (isQuitting() || win.isDestroyed()) return;
      if (response === 0) return reload(win);
      win.close();
    },
    /** قبل ما تنعرض النافذة: لو واجهتها ميتة نحمّلها */
    async revive(win) {
      if (win.webContents.isCrashed()) await reload(win);
    },
  };
}

module.exports = { RELOAD_GAP_MS, MAX_ERRORS, ERRORS_WINDOW_MS, createDesktopLog, watchErrors, watchHelpers, trackRun, createRecovery };
