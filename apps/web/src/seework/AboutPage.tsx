/** «حول»: التحديثات أول (الحالة وزرها، ثم وش الجديد، ثم خياراتها)، وبعدها المطوّر ومستودع التطبيق */
import type { ReactNode } from "react";
import type { ClientCommand, UpdateInfo } from "@seework/shared";
import { composerText as tx, serverText } from "../composerLocale";
import { SeeWorkIcon } from "../icons";
import { Markdown } from "../Markdown";
import { EXTERNAL_REL, externalHref } from "../safeUrl";
import { checkedAtText, releaseDate, updateErrorText, updaterBridge, type UpdaterState } from "../updateModel";
import { Ms } from "./Ms";
import { L } from "./strings";

const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOX = "about-box bg-light-surface-container-low dark:bg-dark-surface-container-low";
const APP_REPO = "https://github.com/mgx757/seework";
/** متجر مايكروسوفت يشترط طريقة يبلّغ فيها المستخدم عن محتوى الذكاء الاصطناعي (11.16) */
const REPORT = `${APP_REPO}/issues/new`;
const PRIVACY = `${APP_REPO}/blob/master/docs/privacy.md`;
const RELEASES = "https://github.com/mgx757/seework-releases/releases";

export function SwAbout(props: { info: UpdateInfo | null; updater: UpdaterState; running: number; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const { info, updater, send } = props;
  const latest = info?.available ? info.latest : undefined;
  const bridge = updaterBridge();
  const off = !props.connected || !info;
  const phase = latest && (updater.version === latest.version || updater.phase === "error") ? updater.phase : "idle";
  const busy = phase === "downloading" || phase === "verifying" || phase === "installing";
  const percent = phase === "downloading" && updater.total ? Math.floor(((updater.received ?? 0) / updater.total) * 100) : null;
  // ملاحظات الجديد لو فيه، وإلا ملاحظات النسخة اللي عندك
  const notes = latest ?? (info?.latest?.version === info?.current ? info?.latest : undefined);

  const status = !info ? "…"
    : info.store ? tx("يتحدّث تلقائياً من متجر مايكروسوفت", "Updated by the Microsoft Store")
    : info.checking ? tx("جارٍ التحقق من الجديد…", "Checking for updates…")
    : phase === "downloading" ? tx(`جارٍ تنزيل الإصدار ${latest!.version}…`, `Downloading version ${latest!.version}…`)
    : phase === "verifying" ? tx("جارٍ التحقق من الملف وتوقيعه…", "Checking the file and its signature…")
    : phase === "installing" ? tx("يُغلق SeeWork وتظهر نافذة التقدّم، ويفتح تلقائياً عند الانتهاء…", "SeeWork is closing. A progress window shows the update, and SeeWork opens again when it's done…")
    : phase === "ready" ? tx(`الإصدار ${latest!.version} جاهز للتثبيت`, `Version ${latest!.version} is ready to install`)
    : latest ? L.updateNotice(latest.version)
    : info.error ? serverText(info.error)
    : info.checkedAt ? tx("لديك آخر إصدار", "You’re up to date")
    : tx("لم يتم التحقق بعد", "Not checked yet");
  const good = !!info && !info.store && !info.checking && !latest && !info.error && !!info.checkedAt;

  const row = (label: string, side: ReactNode, note?: ReactNode) => (
    <label className="about-row">
      <span className={`font-label text-label-lg ${TS}`}>{label}{note && <small>{note}</small>}</span>
      {side}
    </label>
  );
  const toggle = (checked: boolean, set: (on: boolean) => void) => <input type="checkbox" role="switch" className="sw-switch" checked={checked} disabled={off} onChange={(e) => set(e.target.checked)} />;
  const link = (label: string, href: string, text = href.replace("https://github.com/", "")) => (
    <div className="about-row">
      <dt className={`font-label text-label-lg ${TS}`}>{label}</dt>
      <dd className="m-0 min-w-0"><a href={externalHref(href)} target="_blank" rel={EXTERNAL_REL} dir="ltr" className={`inline-flex items-center gap-gutter-xs font-label text-label-lg ${TS} hover:underline`}><span className="truncate" dir="auto">{text}</span><Ms n="open_in_new" className="text-icon-md" /></a></dd>
    </div>
  );
  const check = <button type="button" className="about-main" disabled={off || info?.checking} onClick={() => send({ type: "check-updates" })}><Ms n="sync" className={`text-icon-lg${info?.checking ? " animate-spin" : ""}`} />{tx("تحقق الآن", "Check now")}</button>;
  const go = (run: () => void, icon: "download" | "sync", label: string) => <button type="button" data-go="" className="about-main" disabled={busy} onClick={run}><Ms n={icon} className="text-icon-lg" />{label}</button>;

  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="mx-auto max-w-[1160px] space-y-gutter-lg">
        <h1 className="sr-only">{L.about}</h1>
        <section aria-label={tx("التحديثات", "Updates")} data-sw-glass="tint" className={`${BOX} about-hero`} {...(latest ? { "data-new": "" } : {})}>
          <SeeWorkIcon size={56} label="" />
          <div>
            <p className={`m-0 font-title text-title-lg ${TS}`}><bdi dir="ltr">SeeWork {info?.current ?? ""}</bdi></p>
            <p className="about-status" role="status">
              {good && <Ms n="check" className="text-icon-md text-success" />}
              {status}{percent !== null && <bdi dir="ltr">{percent}%</bdi>}
            </p>
            {phase === "error" && <p className="error-text" role="alert">{updateErrorText(updater.error)}</p>}
            {phase === "ready" && props.running > 0 && <p className="about-status">{tx(`توجد ${props.running} محادثة قيد التشغيل ستتوقف.`, `${props.running} running chat${props.running === 1 ? "" : "s"} will stop.`)}</p>}
          </div>
          {info?.store ? null : !latest ? check
            : !bridge || !latest.sha256 ? <a data-go="" className="about-main" href={externalHref(latest.url)} target="_blank" rel={EXTERNAL_REL}><Ms n="download" className="text-icon-lg" />{tx("تنزيل", "Download")}</a>
            : phase === "ready" ? go(() => void bridge.install(), "sync", L.updateNow)
            : go(() => void bridge.download(latest.version, latest.sha256!), "download", phase === "error" ? tx("حاول مرة أخرى", "Try again") : tx("نزّل التحديث", "Download update"))}
          {phase === "downloading" && <progress max={100} value={percent ?? undefined} aria-label={tx("تنزيل التحديث", "Update download")} />}
        </section>

        {notes?.notes && (
          <section aria-labelledby="about-notes" data-sw-glass="tint" className={BOX}>
            <h2 id="about-notes" className="about-head">{tx("ما الجديد في", "What’s new in")} <bdi dir="ltr">{notes.version}</bdi>{releaseDate(notes.publishedAt) && <small className="about-status">{releaseDate(notes.publishedAt)}</small>}</h2>
            <div className="about-notes sw-legacy"><Markdown text={notes.notes} /></div>
          </section>
        )}

        {!info?.store && <section aria-label={tx("خيارات التحديث", "Update options")} data-sw-glass="tint" className={BOX}>
          {row(tx("التحقق التلقائي", "Check automatically"), toggle(info?.autoCheck ?? true, (enabled) => send({ type: "set-update-auto", enabled })), info && <>{tx("آخر تحقق", "Last checked")}: {checkedAtText(info.checkedAt)}</>)}
          {bridge && row(tx("التنزيل التلقائي", "Download automatically"), toggle(info?.autoDownload ?? true, (autoDownload) => send({ type: "set-update-options", autoDownload })))}
          {row(tx("النسخ التجريبية", "Beta versions"), toggle(info?.beta ?? false, (beta) => send({ type: "set-update-options", beta })))}
        </section>}

        <section data-sw-glass="tint" className={BOX} aria-label={L.about}>
          <dl className="m-0">
            <div className="about-row">
              <dt className={`font-label text-label-lg ${TS}`}>{tx("المطوّر", "Developer")}</dt>
              <dd className={`m-0 font-label text-label-lg ${TS}`} dir="ltr">Saleh Almalki</dd>
            </div>
            {link(tx("مستودع التطبيق", "App repository"), APP_REPO)}
            {!info?.store && link(tx("الإصدارات", "Releases"), RELEASES)}
            {link(tx("الخصوصية", "Privacy"), PRIVACY, tx("سياسة الخصوصية", "Privacy policy"))}
            {link(tx("بلّغ عن مشكلة أو محتوى غير لائق", "Report a problem or inappropriate content"), REPORT, tx("افتح بلاغ", "Open a report"))}
          </dl>
        </section>
      </div>
    </main>
  );
}
