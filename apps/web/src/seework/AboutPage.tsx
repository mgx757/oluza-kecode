/** «حول»: التحديثات أول، وبعدها المطوّر ومستودع التطبيق */
import type { ClientCommand, UpdateInfo } from "@seework/shared";
import { composerText as tx } from "../composerLocale";
import { SeeWorkIcon } from "../icons";
import { EXTERNAL_REL, externalHref } from "../safeUrl";
import { UpdateProgress, UpdatesSection } from "../Updates";
import { updaterBridge, type UpdaterState } from "../updateModel";
import { Ms } from "./Ms";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOX = "rounded-xl border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-lg";
const APP_REPO = "https://github.com/mgx757/seework";
const RELEASES = "https://github.com/mgx757/seework-releases/releases";

export function SwAbout(props: { info: UpdateInfo | null; updater: UpdaterState; running: number; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const { info, updater } = props;
  const latest = info?.available ? info.latest : undefined;
  const bridge = updaterBridge();
  const ready = updater.phase === "ready" && updater.version === latest?.version;
  const busy = updater.phase === "downloading" || updater.phase === "verifying" || updater.phase === "installing";
  const link = (label: string, href: string) => (
    <div className="flex items-center justify-between gap-gutter-md py-gutter-sm">
      <dt className={`font-label text-label-lg ${TV}`}>{label}</dt>
      <dd className="m-0 min-w-0"><a href={externalHref(href)} target="_blank" rel={EXTERNAL_REL} dir="ltr" className={`inline-flex items-center gap-gutter-xs font-label text-label-lg ${TS} underline underline-offset-4`}>{href.replace("https://", "")}<Ms n="open_in_new" className="text-[14px]" /></a></dd>
    </div>
  );
  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="mx-auto max-w-[1160px] space-y-gutter-lg">
        <header className="flex items-center gap-gutter-md">
          <SeeWorkIcon size={52} label="" />
          <div>
            <h1 className={`m-0 font-title text-title-lg ${TS}`} dir="ltr">SeeWork</h1>
            <p className={`m-0 font-body text-body-md ${TV}`}>{tx("الإصدار", "Version")} <bdi dir="ltr">{info?.current ?? "…"}</bdi></p>
          </div>
        </header>
        <div className={`${BOX} sw-legacy`}>
          <UpdatesSection info={info} connected={props.connected} send={props.send}>
            {latest && (
              <div className="about-update">
                <strong>{L.updateNotice(latest.version)}</strong>
                {bridge && latest.sha256 ? (
                  <>
                    {updater.phase !== "idle" && <UpdateProgress state={updater} running={props.running} />}
                    {ready
                      ? <button type="button" className="btn primary" onClick={() => void bridge.install()}>{L.updateNow}</button>
                      : <button type="button" className="btn primary" disabled={busy} onClick={() => void bridge.download(latest.version, latest.sha256!)}>{updater.phase === "error" ? tx("جرّب مرة ثانية", "Try again") : tx("نزّل التحديث", "Download update")}</button>}
                  </>
                ) : <a className="btn primary" href={externalHref(latest.url)} target="_blank" rel={EXTERNAL_REL}>{tx("تنزيل", "Download")}</a>}
                {latest.notes && <details><summary>{tx("وش الجديد", "What’s new")}</summary><pre className="release-notes" dir="auto">{latest.notes}</pre></details>}
              </div>
            )}
          </UpdatesSection>
        </div>
        <section className={BOX} aria-label={L.about}>
          <dl className="m-0 divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
            <div className="flex items-center justify-between gap-gutter-md py-gutter-sm">
              <dt className={`font-label text-label-lg ${TV}`}>{tx("المطوّر", "Developer")}</dt>
              <dd className={`m-0 font-label text-label-lg ${TS}`} dir="ltr">Saleh Almalki</dd>
            </div>
            {link(tx("مستودع التطبيق", "App repository"), APP_REPO)}
            {link(tx("الإصدارات", "Releases"), RELEASES)}
          </dl>
        </section>
      </div>
    </main>
  );
}
