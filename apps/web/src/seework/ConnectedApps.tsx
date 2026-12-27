import { useEffect, useState } from "react";
import { APP_CONNECTORS, type AppConnectorId, type AppConnectorState, type ClientCommand } from "@seework/shared";
import canva from "../assets/apps/canva.svg";
import googleDocs from "../assets/apps/googledocs.svg";
import googleDrive from "../assets/apps/googledrive.svg";
import linear from "../assets/apps/linear.svg";
import notion from "../assets/apps/notion.svg";
import { composerText as tx, serverText } from "../composerLocale";
import { MaskIcon } from "../icons";
import { Modal } from "../Modal";
import { EXTERNAL_REL, externalHref } from "../safeUrl";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";

/** صفحة Google اللي تنشئ العميل وتفعّل خدماته بخطوات قصيرة (من دليل Google لخوادم MCP) */
const GOOGLE_SETUP = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";
const BTN = `shrink-0 rounded border ${BOV} px-gutter-sm py-gutter-xs font-label text-label-md ${TS} disabled:opacity-50`;

/** شعارات كل خدمة بلونها */
const LOGOS: Record<AppConnectorId, { src: string; color?: string }[]> = {
  google: [{ src: googleDocs, color: "#4285f4" }, { src: googleDrive, color: "#4285f4" }],
  canva: [{ src: canva, color: "#00c4cc" }],
  notion: [{ src: notion }],
  linear: [{ src: linear, color: "#5e6ad2" }],
};

/** ربط التطبيقات بتسجيل دخول من المتصفح. يطلع في «التخصيص» على الكمبيوتر بس */
export function ConnectedApps(props: { apps: AppConnectorState[] | null; connected: boolean; send: (cmd: ClientCommand) => unknown }) {
  const { apps, connected, send } = props;
  const [setup, setSetup] = useState<AppConnectorId | null>(null);
  const [removing, setRemoving] = useState<AppConnectorId | null>(null);
  useEffect(() => {
    if (connected) send({ type: "list-apps" });
  }, [connected, send]);
  return (
    <section aria-labelledby="connected-apps" className="space-y-gutter-sm">
      <h2 id="connected-apps" className={`font-title text-title-md ${TS}`}>{tx("التطبيقات", "Apps")}</h2>
      <ul className={`divide-y divide-light-outline-variant dark:divide-dark-outline-variant border-y ${BOV}`}>
        {APP_CONNECTORS.map((a) => {
          const s = apps?.find((x) => x.id === a.id);
          const state = s?.state ?? "off";
          const start = () => ("setup" in a && state === "off" ? setSetup(a.id) : send({ type: "connect-app", id: a.id }));
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-gutter-sm py-gutter-sm">
              <span className={`shrink-0 inline-flex items-center gap-gutter-xs ${TS}`}>{LOGOS[a.id].map((l) => <MaskIcon key={l.src} size={20} {...l} />)}</span>
              <div className="min-w-40 flex-1">
                <p className={`font-label text-label-md ${TS}`}><bdi>{a.label}</bdi></p>
                {(state === "waiting" || state === "expired") && (
                  <p className={`font-body text-body-sm ${TV}`}>
                    {state === "waiting" ? tx("أكمل تسجيل الدخول في متصفحك", "Finish signing in in your browser") : tx("انتهى الدخول، ويحتاج ربط من جديد", "The sign-in ended. Connect it again")}
                  </p>
                )}
                {s?.error && <p className="error-text" role="alert">{serverText(s.error)}</p>}
              </div>
              {state === "waiting" ? (
                <>
                  {s?.url && <a className={BTN} href={externalHref(s.url)} target="_blank" rel={EXTERNAL_REL}>{tx("افتح صفحة الدخول", "Open the sign-in page")}</a>}
                  <button type="button" className={BTN} onClick={() => send({ type: "disconnect-app", id: a.id })}>{tx("إلغاء", "Cancel")}</button>
                </>
              ) : removing === a.id && state !== "off" ? (
                <>
                  <button type="button" className={BTN} onClick={() => { send({ type: "disconnect-app", id: a.id }); setRemoving(null); }}>{tx("نعم، افصله", "Yes, disconnect")}</button>
                  <button type="button" className={BTN} onClick={() => setRemoving(null)}>{tx("خله", "Keep")}</button>
                </>
              ) : (
                <>
                  {state !== "on" && <button type="button" className={BTN} disabled={!connected || !apps} aria-label={`${tx("ربط", "Connect")} ${a.label}`} onClick={start}>{tx("ربط", "Connect")}</button>}
                  {state === "on" && <span className={`font-label text-label-md ${TV}`}>{tx("مربوط", "Connected")}</span>}
                  {state === "off" && s?.error && !("setup" in a) && <button type="button" className={BTN} onClick={() => setSetup(a.id)}>{tx("بيانات عميل", "Use my client")}</button>}
                  {state !== "off" && <button type="button" className={BTN} disabled={!connected} aria-label={`${tx("افصل", "Disconnect")} ${a.label}`} onClick={() => setRemoving(a.id)}>{tx("افصل", "Disconnect")}</button>}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {setup && <ClientDialog id={setup} onClose={() => setSetup(null)} onSubmit={(clientId, clientSecret) => { send({ type: "connect-app", id: setup, clientId, ...(clientSecret ? { clientSecret } : {}) }); setSetup(null); }} />}
    </section>
  );
}

function ClientDialog(props: { id: AppConnectorId; onClose: () => void; onSubmit: (id: string, secret: string) => void }) {
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const google = props.id === "google";
  const label = APP_CONNECTORS.find((a) => a.id === props.id)!.label;
  const ready = !!id.trim() && (!google || !!secret.trim());
  return (
    <Modal title={tx(`ربط ${label}`, `Connect ${label}`)} onClose={props.onClose} className="review-dialog">
      <form onSubmit={(e) => { e.preventDefault(); if (ready) props.onSubmit(id.trim(), secret.trim()); }}>
        <div className="modal-body">
          {google ? (
            <>
              <p className="muted">{tx("Google تطلب من كل مستخدم ينشئ رقم ربط خاص فيه. تسويها مرة وحدة.", "Google asks each user to create their own client. You do this once.")}</p>
              <ol className="mcp-steps">
                <li><a href={externalHref(GOOGLE_SETUP)} target="_blank" rel={EXTERNAL_REL}>{tx("افتح صفحة إعداد Google", "Open the Google setup page")}</a>{tx(" وسجّل بحسابك.", " and sign in.")}</li>
                <li>{tx("كمّل الخطوات، واختر نوع التطبيق Desktop app.", "Follow the steps and choose Desktop app as the application type.")}</li>
                <li>{tx("انسخ Client ID وClient secret والصقهم هنا.", "Copy the Client ID and Client secret and paste them here.")}</li>
              </ol>
              <p className="muted">{tx("لو تركت التطبيق في وضع Testing عند Google، ينتهي الدخول كل 7 أيام وتربطه من جديد.", "If the app stays in Testing at Google, the sign-in ends every 7 days and you connect it again.")}</p>
            </>
          ) : (
            <p className="muted">{tx("أنشئ عميل OAuth في حسابك عند الخدمة، وحط عنوان الرجوع هذا فيه:", "Create an OAuth client in your account at the service, with this redirect address:")} <bdi dir="ltr">http://127.0.0.1:47613/callback</bdi></p>
          )}
          <label className="pr-review-field">Client ID<input type="text" dir="ltr" required autoComplete="off" spellCheck={false} value={id} onChange={(e) => setId(e.target.value)} /></label>
          <label className="pr-review-field">{google ? "Client secret" : tx("Client secret (اختياري)", "Client secret (optional)")}<input type="password" dir="ltr" required={google} autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} /></label>
          <p className="muted">{tx("تنحفظ في مخزن كلمات المرور على جهازك، والوكيل ما يشوفها.", "They are kept in your computer's password store, and the agent never sees them.")}</p>
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>{tx("إلغاء", "Cancel")}</button>
          <button type="submit" className="btn primary" disabled={!ready}>{tx("كمّل لتسجيل الدخول", "Continue to sign-in")}</button>
        </footer>
      </form>
    </Modal>
  );
}
