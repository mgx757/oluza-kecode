import { useEffect, useRef, useState } from "react";
import { composerText as tx } from "./composerLocale";
import { forgetDevice, isIosBrowserTab, pollPairing, startPairing } from "./deviceAuth";

/** يقرأ السر من الـ fragment ويشيله من الرابط فوراً (ما يبقى في التاريخ ولا يتنسخ مع الرابط) */
export function takePairSecret(win: Pick<Window, "location" | "history"> = window): string | null {
  const raw = win.location.hash.replace(/^#/, "");
  win.history.replaceState(null, "", win.location.pathname);
  return /^[A-Za-z0-9_-]{20,100}$/.test(raw) ? raw : null;
}

type Phase = { kind: "working" } | { kind: "waiting"; code: string; requestId: string } | { kind: "done" } | { kind: "failed"; reason: string };

const FAIL_TEXT: Record<string, [string, string]> = {
  "no-secret": ["الرابط ناقص. امسح رمز QR من الكمبيوتر مرة ثانية.", "The link is incomplete. Scan the QR code on the computer again."],
  expired: ["انتهت صلاحية الرمز. ابدأ «ربط جهاز جديد» من الكمبيوتر مرة ثانية.", "The code expired. Start “Link a new device” on the computer again."],
  denied: ["الرمز غير صالح أو انستخدم قبل. ابدأ من جديد من الكمبيوتر.", "The code is invalid or was already used. Start again on the computer."],
  locked: ["الربط مقفول مؤقتاً بعد محاولات فاشلة. جرّب بعد ربع ساعة.", "Linking is locked for a while after failed attempts. Try again in 15 minutes."],
  race: ["وصلت محاولتين بنفس الرمز، فانلغى الربط احتياطاً. ابدأ من جديد من الكمبيوتر.", "Two attempts used the same code, so linking was cancelled to be safe. Start again on the computer."],
  rejected: ["الكمبيوتر رفض الربط.", "The computer declined the link."],
  cancelled: ["انلغى الربط من الكمبيوتر.", "Linking was cancelled on the computer."],
  "bad-key": ["تعذّر إنشاء مفتاح الجهاز في هذا المتصفح.", "Couldn't create a device key in this browser."],
};
const failText = (reason: string) => {
  const t = FAIL_TEXT[reason] ?? ["تعذّر الربط. ابدأ من جديد من الكمبيوتر.", "Linking failed. Start again on the computer."];
  return tx(t[0], t[1]);
};

/** /pair: يولّد مفتاح الجهاز ويرسل الطلب، ويعرض رمز التحقق اللي لازم يطابق اللي على الكمبيوتر */
export function PairPage() {
  const [phase, setPhase] = useState<Phase>({ kind: "working" });
  const started = useRef(false);

  useEffect(() => {
    // StrictMode يشغّل المؤثر مرتين في التطوير: الطلب الثاني بنفس السر = «سباق»
    if (started.current) return;
    started.current = true;
    const secret = takePairSecret();
    if (!secret) return setPhase({ kind: "failed", reason: "no-secret" });
    let stop = false;
    void (async () => {
      try {
        const r = await startPairing(secret);
        if (!r.ok) {
          await forgetDevice().catch(() => undefined);
          return setPhase({ kind: "failed", reason: r.reason });
        }
        setPhase({ kind: "waiting", code: r.code, requestId: r.requestId });
        while (!stop) {
          await new Promise((res) => setTimeout(res, 1500));
          const status = await pollPairing(r.requestId).catch(() => "pending" as const);
          if (status === "pending") continue;
          if (status === "approved") {
            setPhase({ kind: "done" });
            setTimeout(() => location.replace("/"), 800);
          } else {
            await forgetDevice().catch(() => undefined);
            setPhase({ kind: "failed", reason: status });
          }
          return;
        }
      } catch {
        setPhase({ kind: "failed", reason: "failed" });
      }
    })();
    return () => {
      stop = true;
    };
  }, []);

  return (
    <main className="remote-screen" dir="auto">
      <h1>{tx("ربط هذا الجهاز بـ Kecode", "Link this device to Kecode")}</h1>
      {phase.kind === "working" && <p>{tx("نجهّز مفتاح الجهاز…", "Preparing the device key…")}</p>}
      {phase.kind === "waiting" && (
        <>
          <p>{tx("تأكد إن الكمبيوتر يعرض نفس الأرقام، ثم وافق هناك:", "Make sure the computer shows the same numbers, then approve there:")}</p>
          <p className="remote-code" aria-label={tx("رمز التحقق", "Verification code")}>
            {phase.code.slice(0, 3)} {phase.code.slice(3)}
          </p>
          <p className="remote-hint">{tx("لو الكمبيوتر يعرض رقم ثاني، ارفض هناك وابدأ من جديد.", "If the computer shows a different number, decline there and start again.")}</p>
        </>
      )}
      {phase.kind === "done" && <p>{tx("تم الربط. نفتح Kecode…", "Linked. Opening Kecode…")}</p>}
      {phase.kind === "failed" && <p className="remote-error">{failText(phase.reason)}</p>}
      {isIosBrowserTab() && (
        <p className="remote-hint">
          {tx(
            "على الآيفون: التطبيق المضاف للشاشة الرئيسية له تخزين منفصل عن Safari. لو تبي تستخدمه من الشاشة الرئيسية، أضفه أول ثم اربطه من داخله. وSafari ممكن يمسح الربط لو ما استخدمته أسبوع.",
            "On iPhone: the Home Screen app has storage separate from Safari. To use it from the Home Screen, add it first and link from inside it. Safari may also clear the link after a week without use.",
          )}
        </p>
      )}
    </main>
  );
}

/** الجوال فتح Kecode بدون ما يكون مربوط */
export function UnpairedScreen() {
  return (
    <main className="remote-screen" dir="auto">
      <h1>{tx("هذا الجهاز مو مربوط", "This device isn't linked")}</h1>
      <p>{tx("من الكمبيوتر: الإعدادات ← الوصول البعيد ← «ربط جهاز جديد»، وامسح رمز QR بكاميرا هذا الجهاز.", "On the computer: Settings → Remote access → “Link a new device”, then scan the QR code with this device's camera.")}</p>
      <p className="remote-hint">{tx("لو كان مربوط قبل، يمكن انسحبت صلاحيته من الكمبيوتر.", "If it was linked before, its access may have been revoked on the computer.")}</p>
    </main>
  );
}
