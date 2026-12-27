/**
 * التذكير إشعار ويندوز أصلي: يبقى على الشاشة لين يتعامل معه المستخدم، وفيه «تأجيل» و«تجاهل» من ويندوز نفسه.
 * الجهة (يمين أو يسار) يحددها ويندوز حسب لغته.
 */
const APP_ID = "com.seework.app";

const escape = (text) =>
  String(text ?? "")
    // حروف تحكم ممنوعة في XML
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

const clockOf = (at, lang) => new Intl.DateTimeFormat(lang === "en" ? "en" : "ar-u-nu-latn", { hour: "numeric", minute: "2-digit" }).format(at);

/** سطر تحت العنوان: الموعد، أو إنه فات والتطبيق مقفول */
function footer(r) {
  const time = clockOf(r.at, r.lang);
  if (r.late) return r.lang === "en" ? `Was due at ${time}` : `كان موعده ${time}`;
  return r.lang === "en" ? `Reminder · ${time}` : `تذكير · ${time}`;
}

function reminderXml(r) {
  const en = r.lang === "en";
  const minutes = [5, 10, 30, 60];
  const label = (m) => (m === 60 ? (en ? "1 hour" : "ساعة") : en ? `${m} minutes` : m === 30 ? "30 دقيقة" : `${m} دقائق`);
  return [
    `<toast scenario="reminder" launch="reminder">`,
    `<visual lang="${en ? "en-US" : "ar-SA"}"><binding template="ToastGeneric">`,
    `<text hint-maxLines="2">${escape(r.title)}</text>`,
    ...(r.detail ? [`<text>${escape(r.detail)}</text>`] : []),
    `<text placement="attribution">${escape(footer(r))}</text>`,
    `</binding></visual>`,
    `<actions>`,
    `<input id="snooze" type="selection" defaultInput="10" title="${en ? "Remind me again in" : "ذكّرني بعد"}">`,
    ...minutes.map((m) => `<selection id="${m}" content="${label(m)}"/>`),
    `</input>`,
    `<action activationType="system" arguments="snooze" hint-inputId="snooze" content="${en ? "Snooze" : "تأجيل"}"/>`,
    `<action activationType="system" arguments="dismiss" content="${en ? "Dismiss" : "تم"}"/>`,
    `</actions>`,
    `<audio src="ms-winsoundevent:Notification.Reminder"/>`,
    `</toast>`,
  ].join("");
}

/** يرجّع دالة تعرض التذكير. الإشعارات محفوظة لين تنقفل، وإلا ينجمعون من الذاكرة ويضيع الضغط عليهم */
function createReminders({ Notification, platform = process.platform, iconPath, onOpen, log }) {
  const open = new Set();
  const present = (options, onFail) => {
    const n = new Notification(options);
    const drop = () => open.delete(n);
    open.add(n);
    n.on("click", () => {
      drop();
      onOpen();
    });
    n.on("close", drop);
    n.on("failed", (_event, error) => {
      drop();
      log.write("warn", "ما انعرض التذكير", { err: new Error(String(error)) });
      onFail?.();
    });
    n.show();
  };
  return (r) => {
    const plain = { title: r.title, body: [r.detail, footer(r)].filter(Boolean).join("\n"), icon: iconPath };
    if (platform !== "win32") return present(plain);
    // نسخة ويندوز ما قبلت الشكل الكامل: إشعار عادي أحسن من ولا شي
    present({ toastXml: reminderXml(r) }, () => present(plain));
  };
}

module.exports = { APP_ID, createReminders, reminderXml };
