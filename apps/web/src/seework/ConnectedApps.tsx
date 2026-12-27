import { useEffect, useState } from "react";
import { APP_CONNECTORS, type AppConnectorId, type AppConnectorState, type ClientCommand } from "@kecode/shared";
import { composerText as tx, serverText } from "../composerLocale";
import { Modal } from "../Modal";
import { EXTERNAL_REL, externalHref } from "../safeUrl";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";

/** صفحة Google اللي تنشئ العميل وتفعّل خدماته بخطوات قصيرة (من دليل Google لخوادم MCP) */
const GOOGLE_SETUP = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";
const BTN = `shrink-0 rounded border ${BOV} px-gutter-sm py-gutter-xs font-label text-label-md ${TS} disabled:opacity-50`;

const about = (id: AppConnectorId) =>
  ({
    google: tx("يقرا ملفاتك ومستنداتك، وينشئ ويعدّل المستندات", "Reads your files and documents, and creates and edits documents"),
    canva: tx("ينشئ تصاميمك ويقراها ويعدّلها", "Creates, reads and edits your designs"),
    notion: tx("يبحث في صفحاتك ويكتب فيها", "Searches and writes in your pages"),
    linear: tx("يقرا مهامك وينشئها ويحدّثها", "Reads, creates and updates your issues"),
  })[id];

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
      <p className={`font-body text-body-sm ${TV}`}>{tx("اربط تطبيقاتك عشان الوكيل يشتغل فيها. تشتغل مع Claude وCodex في المحادثات الجديدة.", "Connect your apps so the agent can work in them. They work with Claude and Codex in new chats.")}</p>
      <ul className={`divide-y divide-light-outline-variant dark:divide-dark-outline-variant border-y ${BOV}`}>
        {APP_CONNECTORS.map((a) => {
          const s = apps?.find((x) => x.id === a.id);
          const state = s?.state ?? "off";
          const start = () => ("setup" in a && state === "off" ? setSetup(a.id) : send({ type: "connect-app", id: a.id }));
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-gutter-sm py-gutter-sm">
              <div className="min-w-40 flex-1">
                <p className={`font-label text-label-md ${TS}`}><bdi>{a.label}</bdi></p>
                <p className={`font-body text-body-sm ${TV}`}>
                  {state === "waiting" ? tx("أكمل تسجيل الدخول في متصفحك", "Finish signing in in your browser") : state === "expired" ? tx("انتهى الدخول. اربطه من جديد", "The sign-in ended. Connect it again") : about(a.id)}
                </p>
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
                  {state !== "on" && <button type="button" className={BTN} disabled={!connected || !apps} aria-label={`${tx("اربط", "Connect")} ${a.label}`} onClick={start}>{tx("اربط", "Connect")}</button>}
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
    <Modal title={tx(`اربط ${label}`, `Connect ${label}`)} onClose={props.onClose} className="review-dialog">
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
