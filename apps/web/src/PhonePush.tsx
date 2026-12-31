import { useEffect, useRef, useState } from "react";
import type { ClientCommand } from "@seework/shared";
import { composerText as tx, isEnglish } from "./composerLocale";
import { currentSubscription, pushSupport, subscribePush, unsubscribePush, usePushInfo, type PushSupport } from "./pushClient";

const lang = () => (isEnglish() ? "en" : "ar") as "ar" | "en";

/** إشعارات هذا الجوال: تطلع في الإعدادات لما يكون التطبيق مفتوح من جهاز مربوط بس */
export function PhonePushSection({ connected, send, support = pushSupport() }: { connected: boolean; send: (cmd: ClientCommand) => boolean; support?: PushSupport }) {
  const info = usePushInfo();
  const [local, setLocal] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const synced = useRef(false);
  const on = !!info?.subscribed && local === true;

  useEffect(() => {
    if (connected && support === "ok") send({ type: "push-get" });
  }, [connected, support]); // eslint-disable-line react-hooks/exhaustive-deps

  // المتصفح ممكن يجدّد اشتراكه أو يحذفه لحاله، واللغة ممكن تغيّرت: نحدّث نسخة الخادم مرة
  useEffect(() => {
    if (!info || support !== "ok") return;
    let live = true;
    void currentSubscription(info.publicKey).then((subscription) => {
      if (!live) return;
      setLocal(!!subscription);
      if (subscription && info.subscribed && !synced.current) {
        synced.current = true;
        send({ type: "push-subscribe", subscription, lang: lang(), actions: info.actions });
      }
    }, () => live && setLocal(false));
    return () => {
      live = false;
    };
  }, [info, support]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = async (next: boolean) => {
    if (!info) return;
    setNote(null);
    setBusy(true);
    try {
      if (!next) {
        send({ type: "push-unsubscribe" });
        await unsubscribePush();
        return setLocal(false);
      }
      const r = await subscribePush(info.publicKey);
      if (r.ok) {
        synced.current = true;
        setLocal(true);
        send({ type: "push-subscribe", subscription: r.subscription, lang: lang(), actions: false });
      } else if (r.reason === "denied") setNote(tx("يمنع المتصفح الإشعارات لهذا الموقع. اسمح بها من إعدادات الموقع، ثم حاول مرة أخرى.", "The browser blocks notifications for this site. Allow them in the site settings, then try again."));
      else if (r.reason === "no-worker") setNote(tx("ما زال التطبيق يجهّز نفسه. حدّث الصفحة وحاول مرة أخرى.", "The app is still getting ready. Reload the page and try again."));
      else setNote(tx("تعذّر على المتصفح تفعيل الإشعارات. تأكد من اتصال الجوال بالإنترنت وحاول مرة أخرى.", "The browser couldn't turn on notifications. Check the phone's internet connection and try again."));
    } finally {
      setBusy(false);
    }
  };

  const setActions = async (actions: boolean) => {
    const subscription = info && (await currentSubscription(info.publicKey).catch(() => null));
    if (subscription) send({ type: "push-subscribe", subscription, lang: lang(), actions });
  };

  const disabled = !connected || busy || !info;
  return (
    <section aria-labelledby="set-phone-push" className="field">
      <h3 id="set-phone-push">{tx("إشعارات هذا الجوال", "Notifications on this phone")}</h3>
      {support === "ios-install" ? (
        <p className="muted small-text">{tx("على iPhone، أضف SeeWork إلى الشاشة الرئيسية من زر المشاركة، وافتحه من هناك، ثم فعّل الإشعارات.", "On iPhone, add SeeWork to the Home Screen from the Share button, open it from there, then turn on notifications.")}</p>
      ) : support === "unsupported" ? (
        <p className="muted small-text">{tx("هذا المتصفح لا يدعم الإشعارات.", "This browser doesn't support notifications.")}</p>
      ) : (
        <>
          <label className="check-row">
            <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => void toggle(e.target.checked)} />
            {tx("نبّهني حتى والتطبيق مغلق", "Notify me even when the app is closed")}
          </label>
          <p className="muted small-text">
            {tx(
              "يصلك عندما يحتاج الوكيل إلى موافقتك أو جوابك، أو ينتهي عمل طويل، أو يكون معلّقاً. يمر الإشعار عبر خدمة متصفحك (مثل Google أو Apple) ومحتواه مشفّر.",
              "You're notified when an agent needs your approval or answer, finishes a long task, or may be stuck. Notifications go through your browser's service (such as Google or Apple) and their content is encrypted.",
            )}
          </p>
          {on && (
            <>
              <label className="check-row">
                <input type="checkbox" checked={info?.actions ?? false} disabled={disabled} onChange={(e) => void setActions(e.target.checked)} />
                {tx("أزرار الموافقة والرفض في الإشعار", "Approve and reject buttons in the notification")}
              </label>
              <p className="muted small-text">
                {tx(
                  "يمكن الضغط عليها من شاشة القفل دون فتح الجوال. يظهر زر الموافقة للأوامر التي تُعرض كاملة فقط، والبقية تفتحها وتقرر من التطبيق. لا يعرض iPhone الأزرار.",
                  "They may work from the lock screen without unlocking the phone. Approve appears only for commands shown in full; for anything else, open the app to decide. iPhone doesn't show the buttons.",
                )}
              </p>
              <div className="row">
                <button type="button" className="btn small" disabled={disabled} onClick={() => send({ type: "push-test" })}>
                  {tx("أرسل إشعاراً تجريبياً", "Send a test notification")}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {note && (
        <p className="muted small-text" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
