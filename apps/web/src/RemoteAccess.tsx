import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import type { ClientCommand, RemoteDeviceInfo, RemoteProblem, RemoteStatus } from "@seework/shared";
import { useArmed } from "./armDelay";
import { composerText as tx, isEnglish, serverText } from "./composerLocale";
import { isRemoteMode } from "./deviceAuth";
import { Modal } from "./Modal";
import { remoteStore, useRemote } from "./remoteStore";
import { openSettings } from "./settingsNav";

type Send = (cmd: ClientCommand) => boolean;

/** QR كـ SVG من مربعات (بدون innerHTML) */
export function QrCode(props: { text: string; size?: number }) {
  const cells = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(props.text);
    qr.make();
    const n = qr.getModuleCount();
    const dark: string[] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) dark.push(`M${c + 4} ${r + 4}h1v1h-1z`);
    return { n: n + 8, d: dark.join("") };
  }, [props.text]);
  return (
    <svg className="remote-qr" viewBox={`0 0 ${cells.n} ${cells.n}`} width={props.size ?? 220} height={props.size ?? 220} role="img" aria-label={tx("رمز QR لربط الجهاز", "QR code to link the device")} shapeRendering="crispEdges">
      <rect width={cells.n} height={cells.n} fill="#fff" />
      <path d={cells.d} fill="#000" />
    </svg>
  );
}

const PROBLEM_HELP: Record<RemoteProblem, [string, string]> = {
  "tailscale-missing": ["ثبّت Tailscale على هذا الكمبيوتر وعلى جوالك، وسجّل دخول بنفس الحساب.", "Install Tailscale on this computer and on your phone, and sign in with the same account."],
  "tailscale-stopped": ["شغّل Tailscale على هذا الكمبيوتر وتأكد إنه متصل.", "Start Tailscale on this computer and make sure it's connected."],
  "https-disabled": ["من لوحة Tailscale (DNS): فعّل MagicDNS وHTTPS Certificates، ثم جرّب مرة ثانية.", "In the Tailscale admin console (DNS), enable MagicDNS and HTTPS Certificates, then try again."],
  "cert-failed": ["تعذّر الحصول على الشهادة من Tailscale. تأكد من الاتصال وجرّب مرة ثانية.", "Couldn't get the certificate from Tailscale. Check the connection and try again."],
  "no-web-build": ["الوصول البعيد يقدّم الواجهة المبنية بس. ابنِها بـ pnpm build أو استخدم نسخة سطح المكتب.", "Remote access only serves the built interface. Build it with pnpm build or use the desktop app."],
  "port-busy": ["المنفذ مستخدم من برنامج ثاني. غيّره بـ SEEWORK_REMOTE_PORT.", "The port is in use by another program. Change it with SEEWORK_REMOTE_PORT."],
  failed: ["تعذّر التشغيل. التفاصيل في سجل SeeWork.", "Couldn't start. Details are in the SeeWork log."],
};

const timeAgo = (t?: number) => {
  if (!t) return tx("ما ظهر بعد", "Not seen yet");
  const m = Math.round((Date.now() - t) / 60_000);
  if (m < 1) return tx("الحين", "Just now");
  if (m < 60) return tx(`قبل ${m} د`, `${m} min ago`);
  const h = Math.round(m / 60);
  if (h < 48) return tx(`قبل ${h} س`, `${h} h ago`);
  return new Date(t).toLocaleDateString(isEnglish() ? "en-US" : undefined);
};

/** عدّاد ثواني لين وقت معيّن */
function useCountdown(until?: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

/** قسم «الوصول البعيد» في الإعدادات (على الكمبيوتر بس) */
export function RemoteSection(props: { connected: boolean; send: Send; /** العنوان على البطاقة نفسها */ titled?: boolean }) {
  const { status, pairing } = useRemote();
  const [confirmRevoke, setConfirmRevoke] = useState<RemoteDeviceInfo | null>(null);
  const secs = useCountdown(pairing?.expiresAt);
  useEffect(() => {
    if (props.connected) props.send({ type: "remote-get" });
  }, [props.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  if (isRemoteMode()) return null;
  const s: RemoteStatus | null = status;
  const off = !props.connected || !s;
  const busy = s?.state === "starting";
  return (
    <section aria-labelledby="set-remote" className="field remote-settings">
      <h3 id="set-remote" className={props.titled ? "sr-only" : undefined}>{tx("الوصول البعيد", "Remote access")}</h3>
      <p className="muted">{tx("افتح SeeWork من جوالك عبر Tailscale، بتشفير وبجهاز مربوط بس. متوقف افتراضياً.", "Open SeeWork from your phone over Tailscale, encrypted and only from linked devices. Off by default.")}</p>
      <label className="check-row">
        <input type="checkbox" checked={!!s?.enabled} disabled={off || busy} onChange={(e) => props.send({ type: e.target.checked ? "remote-enable" : "remote-disable" })} />
        {tx("السماح بالوصول من الأجهزة المربوطة", "Allow access from linked devices")}
      </label>
      {s?.state === "starting" && <p className="muted">{tx("يجهّز الشهادة ويفتح المنفذ…", "Getting the certificate and opening the port…")}</p>}
      {s?.state === "error" && (
        <div className="form-error" role="alert">
          <p>{serverText(s.message)}</p>
          {s.problem && <p>{tx(...PROBLEM_HELP[s.problem])}</p>}
          <button type="button" className="btn small" disabled={off} onClick={() => props.send({ type: "remote-enable" })}>{tx("جرّب مرة ثانية", "Try again")}</button>
        </div>
      )}
      {s?.state === "on" && (
        <>
          <p>
            {tx("الرابط:", "Address:")} <code dir="ltr">{s.url}</code>
          </p>
          {!pairing?.url && !pairing?.request && (
            <button type="button" className="btn primary small" disabled={off} onClick={() => props.send({ type: "remote-pair-start" })}>{tx("ربط جهاز جديد", "Link a new device")}</button>
          )}
          {pairing?.url && (
            <div className="remote-pairing">
              <QrCode text={pairing.url} />
              <p>{tx("امسح الرمز بكاميرا الجوال. صالح لمرة وحدة.", "Scan the code with your phone's camera. Single use.")} {secs > 0 && <span className="muted">{tx(`(${secs} ث)`, `(${secs}s)`)}</span>}</p>
              <button type="button" className="btn small" onClick={() => props.send({ type: "remote-pair-cancel" })}>{tx("إلغاء", "Cancel")}</button>
            </div>
          )}
          {pairing?.lockedUntil && <p className="form-error">{tx("الربط مقفول مؤقتاً بعد محاولات فاشلة.", "Linking is temporarily locked after failed attempts.")}</p>}
        </>
      )}
      <h4>{tx("الأجهزة المربوطة", "Linked devices")}</h4>
      {!s?.devices.length ? (
        <p className="muted">{tx("ما فيه أجهزة مربوطة.", "No linked devices.")}</p>
      ) : (
        <ul className="remote-devices">
          {s.devices.map((d) => (
            <li key={d.id}>
              <span className={`remote-dot${d.online ? " on" : ""}`} aria-hidden="true" />
              <div>
                <strong><bdi>{d.name}</bdi></strong>
                <small className="muted">
                  {" "}· {d.kind} · {d.online ? tx("متصل الحين", "Connected now") : timeAgo(d.lastSeenAt)}
                  {d.lastAddress && <> · <bdi dir="ltr">{d.lastAddress}</bdi></>}
                </small>
              </div>
              <button type="button" className="btn small danger push" disabled={off} onClick={() => setConfirmRevoke(d)}>{tx("سحب الصلاحية", "Revoke")}</button>
            </li>
          ))}
        </ul>
      )}
      <details className="remote-notes">
        <summary>{tx("وش يحمي ووش ما يحمي", "What this protects and what it doesn't")}</summary>
        <ul>
          <li>{tx("الجوال المربوط وهو مفتوح يقدر يوافق على كل شي يطلبه الوكيل. قفل الجوال ضروري، ولو ضاع اسحب صلاحيته من هنا فوراً.", "An unlocked linked phone can approve anything the agent asks. Keep your phone locked, and if you lose it, revoke it here at once.")}</li>
          <li>{tx("أي جهاز في الـ tailnet يوصل للمنفذ، والمصادقة بمفتاح الجهاز هي الحماية. ننصح بقاعدة ACL في Tailscale تحصر المنفذ على أجهزتك.", "Any device on your tailnet can reach the port; device-key authentication is what protects it. We recommend a Tailscale ACL rule limiting the port to your own devices.")}</li>
          <li>{tx("شهادة Tailscale تنكتب في سجلات Certificate Transparency العامة: اسم الجهاز واسم الـ tailnet يصيرون معروفين.", "The Tailscale certificate is published in public Certificate Transparency logs, so the machine and tailnet names become public.")}</li>
          <li>{tx("الإعدادات الأمنية (الوصول الكامل، الثقة، المحرّكات، الطرفية، هذا القسم) ما تتغيّر إلا من هذا الكمبيوتر.", "Security settings (full access, trust, engines, the terminal, this section) can only be changed on this computer.")}</li>
        </ul>
      </details>
      {confirmRevoke && (
        <Modal title={tx("سحب صلاحية الجهاز", "Revoke device")} onClose={() => setConfirmRevoke(null)}>
          <p>{tx(`«${confirmRevoke.name}» ينقطع فوراً وما يقدر يتصل مرة ثانية إلا بربط جديد.`, `“${confirmRevoke.name}” is disconnected at once and can't connect again without being linked again.`)}</p>
          <div className="row">
            <button type="button" className="btn danger" onClick={() => {
              props.send({ type: "remote-device-revoke", deviceId: confirmRevoke.id });
              setConfirmRevoke(null);
            }}>{tx("سحب الصلاحية", "Revoke")}</button>
            <button type="button" className="btn" onClick={() => setConfirmRevoke(null)}>{tx("إلغاء", "Cancel")}</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

/** نافذة عامة على الكمبيوتر: جهاز يبي يرتبط، أو تحذير السباق */
export function PairRequestDialog(props: { send: Send }) {
  const { pairing } = useRemote();
  const req = pairing?.request;
  const armed = useArmed(!!req, req?.id ?? null);
  if (isRemoteMode()) return null;
  if (pairing?.outcome === "race") {
    return (
      <Modal title={tx("تحذير: محاولتين بنفس الرمز", "Warning: two attempts with the same code")} onClose={() => remoteStore.dismissOutcome()}>
        <p className="form-error">{tx("محاولتين بنفس الرمز، احتمال أحد صوّره. ابدأ من جديد.", "Two attempts used the same code; someone may have photographed it. Start again.")}</p>
        <p className="muted">{tx("انلغى الطلب، وما انربط أي جهاز.", "The request was cancelled and no device was linked.")}</p>
        <div className="row">
          <button type="button" className="btn primary" onClick={() => {
            remoteStore.dismissOutcome();
            openSettings("set-remote");
          }}>{tx("فتح الوصول البعيد", "Open remote access")}</button>
          <button type="button" className="btn" onClick={() => remoteStore.dismissOutcome()}>{tx("إغلاق", "Close")}</button>
        </div>
      </Modal>
    );
  }
  if (!req) return null;
  const decide = (approve: boolean) => armed && props.send({ type: "remote-pair-decide", requestId: req.id, approve });
  return (
    <Modal title={tx("جهاز يبي يرتبط", "A device wants to link")} onClose={() => decide(false)}>
      <p>
        <strong><bdi>{req.kind}</bdi></strong> <small className="muted">· <bdi dir="ltr">{req.address}</bdi></small>
      </p>
      <p className="remote-code" aria-label={tx("رمز التحقق", "Verification code")}>{req.code.slice(0, 3)} {req.code.slice(3)}</p>
      <p><strong>{tx("تأكد إن جوالك يعرض نفس الأرقام. لو جوالك ما يعرض رقم أو يعرض رقم ثاني، ارفض.", "Make sure your phone shows the same numbers. If your phone shows no number or a different one, decline.")}</strong></p>
      {/* «رفض» في البداية و«موافقة» في النهاية: مو جنب بعض (الطلب يطلع فجأة، واللمس) */}
      <div className="row" data-decision-row="apart" style={{ justifyContent: "space-between" }}>
        <button type="button" className="btn danger" disabled={!armed} onClick={() => decide(false)}>{tx("رفض", "Decline")}</button>
        <button type="button" className="btn primary" disabled={!armed} onClick={() => decide(true)}>{tx("موافقة", "Approve")}</button>
      </div>
    </Modal>
  );
}

/** مؤشر الشريط العلوي: الوصول البعيد شغّال وكم جهاز متصل (على الكمبيوتر)، أو «متصل عن بعد» (على الجوال) */
export function RemoteIndicator() {
  const { status } = useRemote();
  if (isRemoteMode()) return <span className="remote-indicator self" role="status">{tx("متصل عن بعد", "Remote")}</span>;
  if (!status?.enabled || status.state !== "on") return null;
  // عدد الأجهزة المتصلة الحين (الجهاز الواحد ممكن يفتح أكثر من اتصال)
  const devices = status.devices.filter((d) => d.online > 0).length;
  return (
    <button type="button" className="remote-indicator" title={tx(`الوصول البعيد شغّال · ${devices} جهاز متصل`, `Remote access is on · ${devices} connected`)} onClick={() => openSettings("set-remote")}>
      {tx(`عن بعد · ${devices}`, `Remote · ${devices}`)}
    </button>
  );
}
