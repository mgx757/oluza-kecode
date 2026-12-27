import { useEffect, useState } from "react";
import { APP_CONNECTORS, SLACK_SCOPES, type AppConnectorId, type AppConnectorState, type ClientCommand } from "@seework/shared";
import booking from "../assets/apps/bookingdotcom.svg";
import canva from "../assets/apps/canva.svg";
import dropbox from "../assets/apps/dropbox.svg";
import elevenlabs from "../assets/apps/elevenlabs.svg";
import figma from "../assets/apps/figma.svg";
import gmail from "../assets/apps/gmail.svg";
import googleCalendar from "../assets/apps/googlecalendar.svg";
import googleDocs from "../assets/apps/googledocs.svg";
import googleDrive from "../assets/apps/googledrive.svg";
import linear from "../assets/apps/linear.svg";
import lovable from "../assets/apps/lovable.svg";
import notion from "../assets/apps/notion.svg";
import spotify from "../assets/apps/spotify.svg";
import supabase from "../assets/apps/supabase.svg";
import vercel from "../assets/apps/vercel.svg";
import wordpress from "../assets/apps/wordpress.svg";
import { composerText as tx, serverText } from "../composerLocale";
import { CopyButton } from "../EngineUi";
import { GithubMark, MaskIcon } from "../icons";
import { Modal } from "../Modal";
import { EXTERNAL_REL, externalHref } from "../safeUrl";
import { Ms } from "./Ms";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";

/** صفحة Google اللي تنشئ العميل وتفعّل خدماته بخطوات قصيرة (من دليل Google لخوادم MCP) */
const GITHUB_TOKENS = "https://github.com/settings/personal-access-tokens/new";
const GOOGLE_SETUP = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";
const CARD = `flex flex-wrap items-center gap-gutter-sm rounded-xl border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low px-gutter-md py-gutter-sm min-h-14`;
const BTN = `shrink-0 rounded border ${BOV} px-gutter-sm py-gutter-xs font-label text-label-md ${TS} disabled:opacity-50`;

const ICON = `shrink-0 inline-flex size-9 items-center justify-center rounded-lg border ${BOV} ${TS} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high transition-colors disabled:opacity-50`;

type Logo = { src: string; color?: string; full?: true };
/** شعارات كل خدمة بلونها. اللي ما له شعار برخصة مفتوحة يطلع بأول حرف */
const LOGOS: Record<string, Logo[]> = {
  google: [{ src: googleDocs, color: "#4285f4" }, { src: googleDrive, color: "#4285f4" }],
  "google-calendar": [{ src: googleCalendar, color: "#4285f4" }],
  gmail: [{ src: gmail, color: "#ea4335" }],
  dropbox: [{ src: dropbox, color: "#0061ff" }],
  canva: [{ src: canva, color: "#00c4cc" }],
  notion: [{ src: notion }],
  linear: [{ src: linear, color: "#5e6ad2" }],
  supabase: [{ src: supabase, color: "#3fcf8e" }],
  vercel: [{ src: vercel }],
  lovable: [{ src: lovable, full: true }],
  wordpress: [{ src: wordpress, color: "#3858e9" }],
  elevenlabs: [{ src: elevenlabs }],
  figma: [{ src: figma, full: true }],
  spotify: [{ src: spotify, color: "#1ed760" }],
  booking: [{ src: booking, color: "#2f6fe0" }],
};
function AppLogo({ id, label }: { id: string; label: string }) {
  if (id === "github") return <GithubMark size={20} />;
  const logos = LOGOS[id];
  if (!logos) return <span className="inline-grid size-5 place-items-center rounded bg-light-surface-container-high dark:bg-dark-surface-container-high font-label text-label-sm" aria-hidden="true">{label[0]}</span>;
  return <>{logos.map((l) => (l.full ? <img key={l.src} src={l.src} alt="" width={20} height={20} /> : <MaskIcon key={l.src} size={20} src={l.src} {...(l.color ? { color: l.color } : {})} />))}</>;
}

/** خدمات ما تفتح الربط لتطبيقنا للحين. نعرضها مع السبب بدل زر ما يشتغل */
const CLOSED: { id: string; label: string; why: () => string }[] = [
  { id: "outlook", label: "Outlook", why: () => tx("مايكروسوفت تفتحه لحسابات الشركات بس، وبموافقة مسؤول الشركة.", "Microsoft opens this to work accounts only, with an administrator’s approval.") },
  { id: "teams", label: "Microsoft Teams", why: () => tx("مايكروسوفت تفتحه لحسابات الشركات بس، وبموافقة مسؤول الشركة.", "Microsoft opens this to work accounts only, with an administrator’s approval.") },
  { id: "booking", label: "Booking.com", why: () => tx("متاح لشركاء Booking.com المسجّلين بس.", "Only for registered Booking.com partners.") },
  { id: "spotify", label: "Spotify", why: () => tx("خادمهم تجريبي لشركاء محددين، وما يقبل تطبيقات جديدة.", "Their server is a pilot for selected partners and takes no new apps.") },
  { id: "linkedin", label: "LinkedIn", why: () => tx("ما عندهم خادم رسمي للحسابات الشخصية.", "They have no official server for personal accounts.") },
];

/** تعريف جاهز لتطبيق Slack: يلصقه المستخدم في صفحة Slack فيطلع بصلاحياته وعنوان الرجوع */
const SLACK_MANIFEST = JSON.stringify({
  display_information: { name: "SeeWork" },
  oauth_config: { redirect_urls: ["http://localhost:47613/callback"], scopes: { user: SLACK_SCOPES }, pkce_enabled: true },
  settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: true, is_mcp_enabled: true },
}, null, 2);

/** ربط التطبيقات بتسجيل دخول من المتصفح. يطلع في «المكونات الإضافية» على الكمبيوتر بس. figma: خادمها المحلي ينضاف للمحرّكات من نافذة خوادم MCP */
export function ConnectedApps(props: { apps: AppConnectorState[] | null; connected: boolean; send: (cmd: ClientCommand) => unknown; figma: { on: boolean; add: () => void } }) {
  const { apps, connected, send } = props;
  const [why, setWhy] = useState<string | null>(null);
  // عميل Google من خدمة مربوطة يكفي الباقي، فما نطلب الإعداد مرة ثانية
  const googleReady = APP_CONNECTORS.some((a) => "setup" in a && a.setup === "google" && (apps?.find((x) => x.id === a.id)?.state ?? "off") !== "off");
  const [setup, setSetup] = useState<AppConnectorId | null>(null);
  const [removing, setRemoving] = useState<AppConnectorId | null>(null);
  useEffect(() => {
    if (connected) send({ type: "list-apps" });
  }, [connected, send]);
  return (
    <section aria-labelledby="connected-apps" className="space-y-gutter-sm">
      <h2 id="connected-apps" className="sr-only">{tx("التطبيقات", "Apps")}</h2>
      <ul className="grid grid-cols-1 md:grid-cols-2 gap-gutter-sm">
        {APP_CONNECTORS.map((a) => {
          const s = apps?.find((x) => x.id === a.id);
          const state = s?.state ?? "off";
          const needsSetup = "setup" in a && state === "off" && !(a.setup === "google" && googleReady);
          const start = () => (needsSetup || ("setup" in a && a.setup === "token") ? setSetup(a.id) : send({ type: "connect-app", id: a.id }));
          return (
            <li key={a.id} className={CARD}>
              <span className={`shrink-0 inline-flex items-center gap-gutter-xs ${TS}`}><AppLogo id={a.id} label={a.label} /></span>
              <div className="min-w-28 flex-1">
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
                  {state === "on" && <Ms n="check" className="text-[18px] text-success" />}
                  {state === "on" && <span className="sr-only">{tx("مربوط", "Connected")}</span>}
                  {state === "off" && s?.error && !("setup" in a) && <button type="button" className={BTN} onClick={() => setSetup(a.id)}>{tx("بيانات عميل", "Use my client")}</button>}
                  {state !== "on" && <button type="button" className={ICON} disabled={!connected || !apps} title={tx("ربط", "Connect")} aria-label={`${tx("ربط", "Connect")} ${a.label}`} onClick={start}><Ms n="link" className="text-[18px]" /></button>}
                  {state !== "off" && <button type="button" className={ICON} disabled={!connected} title={tx("افصل", "Disconnect")} aria-label={`${tx("افصل", "Disconnect")} ${a.label}`} onClick={() => setRemoving(a.id)}><Ms n="link_off" className="text-[18px]" /></button>}
                </>
              )}
            </li>
          );
        })}
        <li className={CARD}>
          <span className="shrink-0 inline-flex"><AppLogo id="figma" label="Figma" /></span>
          <p className={`min-w-28 flex-1 font-label text-label-md ${TS}`}><bdi>Figma</bdi></p>
          {props.figma.on
            ? <><Ms n="check" className="text-[18px] text-success" /><span className="sr-only">{tx("مربوط", "Connected")}</span></>
            : <button type="button" className={ICON} disabled={!connected} title={tx("ربط", "Connect")} aria-label={`${tx("ربط", "Connect")} Figma`} onClick={props.figma.add}><Ms n="link" className="text-[18px]" /></button>}
        </li>
        {CLOSED.map((a) => (
          <li key={a.id} className={CARD}>
            <span className={`shrink-0 inline-flex opacity-60 ${TS}`}><AppLogo id={a.id} label={a.label} /></span>
            <div className="min-w-28 flex-1">
              <p className={`font-label text-label-md ${TV}`}><bdi>{a.label}</bdi></p>
              {why === a.id && <p role="status" className={`font-body text-body-sm ${TV}`}>{a.why()}</p>}
            </div>
            <button type="button" className={ICON} aria-expanded={why === a.id} title={tx("غير متاح الحين: عرض السبب", "Not available yet: show why")} aria-label={`${a.label}: ${tx("غير متاح الحين، عرض السبب", "not available yet, show why")}`} onClick={() => setWhy(why === a.id ? null : a.id)}><Ms n="info" className="text-[18px]" /></button>
          </li>
        ))}
      </ul>
      {setup && <ClientDialog id={setup} onClose={() => setSetup(null)} onSubmit={(clientId, clientSecret) => { send({ type: "connect-app", id: setup, ...(clientId ? { clientId } : {}), ...(clientSecret ? { clientSecret } : {}) }); setSetup(null); }} />}
    </section>
  );
}

function ClientDialog(props: { id: AppConnectorId; onClose: () => void; onSubmit: (id: string, secret: string) => void }) {
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const app = APP_CONNECTORS.find((a) => a.id === props.id)!;
  const kind = "setup" in app ? app.setup : "own";
  const google = kind === "google";
  const token = kind === "token";
  const label = app.label;
  const ready = token ? !!secret.trim() : !!id.trim() && (!google || !!secret.trim());
  return (
    <Modal title={tx(`ربط ${label}`, `Connect ${label}`)} onClose={props.onClose} className="review-dialog">
      <form onSubmit={(e) => { e.preventDefault(); if (ready) props.onSubmit(id.trim(), secret.trim()); }}>
        <div className="modal-body">
          {token ? (
            <ol className="mcp-steps">
              <li><a href={externalHref(GITHUB_TOKENS)} target="_blank" rel={EXTERNAL_REL}>{tx("افتح صفحة التوكن في GitHub", "Open GitHub’s token page")}</a>{tx(" واختر المستودعات اللي تبي الوكيل يوصلها بس.", " and choose only the repositories the agent should reach.")}</li>
              <li>{tx("أعطه الصلاحيات اللي تحتاجها، مثل Contents وIssues وPull requests.", "Give it the permissions you need, such as Contents, Issues and Pull requests.")}</li>
              <li>{tx("انسخ التوكن والصقه هنا.", "Copy the token and paste it here.")}</li>
            </ol>
          ) : kind === "slack" ? (
            <>
              <p className="muted">{tx("Slack يطلب تطبيق خاص في مساحة عملك. تسويه مرة وحدة، وممكن يحتاج موافقة مسؤول المساحة.", "Slack asks for an app of your own in your workspace. You do this once, and the workspace admin may need to approve it.")}</p>
              <ol className="mcp-steps">
                <li><a href={externalHref("https://api.slack.com/apps?new_app=1")} target="_blank" rel={EXTERNAL_REL}>{tx("افتح صفحة تطبيقات Slack", "Open Slack’s apps page")}</a>{tx(" واختر From a manifest.", " and choose From a manifest.")}</li>
                <li>{tx("الصق هذا التعريف الجاهز: ", "Paste this ready manifest: ")}<CopyButton text={SLACK_MANIFEST} /></li>
                <li>{tx("انسخ Client ID من صفحة Basic Information والصقه هنا.", "Copy the Client ID from Basic Information and paste it here.")}</li>
              </ol>
            </>
          ) : google ? (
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
          {!token && <label className="pr-review-field">Client ID<input type="text" dir="ltr" required autoComplete="off" spellCheck={false} value={id} onChange={(e) => setId(e.target.value)} /></label>}
          {kind !== "slack" && <label className="pr-review-field">{token ? tx("التوكن", "Token") : google ? "Client secret" : tx("Client secret (اختياري)", "Client secret (optional)")}<input type="password" dir="ltr" required={google || token} autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} /></label>}
          <p className="muted">{tx("تنحفظ في مخزن كلمات المرور على جهازك، والوكيل ما يشوفها.", "They are kept in your computer's password store, and the agent never sees them.")}</p>
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>{tx("إلغاء", "Cancel")}</button>
          <button type="submit" className="btn primary" disabled={!ready}>{token ? tx("ربط", "Connect") : tx("كمّل لتسجيل الدخول", "Continue to sign-in")}</button>
        </footer>
      </form>
    </Modal>
  );
}
