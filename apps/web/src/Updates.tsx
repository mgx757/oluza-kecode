import { useEffect, useRef, useState } from "react";
import type { ClientCommand, EngineStatus, UpdateInfo } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { Ms } from "./seework/Ms";
import { CopyButton } from "./EngineUi";
import { Modal } from "./Modal";
import { autoDownloadTarget, checkedAtText, openReleasePage, outdatedEngines, releaseDate, updateErrorText, updaterBridge, type UpdaterState } from "./updateModel";

/** حالة التنزيل في عملية سطح المكتب؛ idle في المتصفح والجوال */
function useUpdaterState(): UpdaterState {
  const updater = updaterBridge();
  const [state, setState] = useState<UpdaterState>({ phase: "idle" });
  useEffect(() => {
    if (!updater) return;
    let live = true;
    const off = updater.onChange((s) => setState(s));
    void updater.state().then((s) => live && s && setState(s), () => {});
    return () => {
      live = false;
      off();
    };
  }, [updater]);
  return state;
}

/** ينزّل الإصدار الجديد في الخلفية ويرجّع رقمه لما يجهز للتثبيت. اللي أوقفه المستخدم أو رفضه الفحص ما ينعاد لحاله، وانقطاع الاتصال ينعاد مع التحقق الجاي */
export function useAutoDownload(info: UpdateInfo | null): string | null {
  const state = useUpdaterState();
  const tried = useRef("");
  const target = autoDownloadTarget(info);
  useEffect(() => {
    const updater = updaterBridge();
    if (!updater || !target) return;
    if (tried.current === target.version && !(state.phase === "error" && state.error === "network")) return;
    tried.current = target.version;
    void updater.download(target.version, target.sha256);
  }, [target?.version, info?.checkedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.phase === "ready" ? state.version ?? null : null;
}

/**
 * لوحة الإصدار الجديد: تنفتح بس لما يضغط المستخدم سطر «إصدار جديد» أو «عرض» في الإعدادات (ما تنفتح لحالها).
 * الملاحظات تنعرض نصاً عادياً: React يهرّب أي HTML فيها، فما يتنفذ شي من محتوى الإصدار.
 */
export function UpdatePanel(props: {
  info: UpdateInfo;
  engines?: EngineStatus[];
  /** محادثات شغّالة الحين: التثبيت يوقفها */
  running?: number;
  send: (cmd: ClientCommand) => boolean;
  onRemindLater: (version: string) => void;
  onClose: () => void;
}) {
  const latest = props.info.latest;
  const [openFailed, setOpenFailed] = useState(false);
  const old = outdatedEngines(props.engines);
  const updater = updaterBridge();
  const state = useUpdaterState();
  if (!latest) return null;
  const date = releaseDate(latest.publishedAt);
  // بدون SHA256 منشور ما نقدر نتحقق من الملف، فيبقى التنزيل من الصفحة
  const inApp = updater && latest.sha256 ? { updater, sha256: latest.sha256 } : null;
  const busy = state.phase === "downloading" || state.phase === "verifying" || state.phase === "installing";
  return (
    <Modal title={tx(`إصدار جديد ${latest.version}`, `New version ${latest.version}`)} onClose={props.onClose} className="update-panel">
      <div className="modal-body">
        <dl className="update-versions">
          <dt>{tx("الإصدار الحالي", "Current version")}</dt>
          <dd className="mono" dir="ltr">{props.info.current}</dd>
          <dt>{tx("الإصدار الجديد", "New version")}</dt>
          <dd className="mono" dir="ltr">{latest.version}</dd>
          {date && (
            <>
              <dt>{tx("تاريخ النشر", "Published")}</dt>
              <dd>{date}</dd>
            </>
          )}
        </dl>

        <section aria-labelledby="update-notes" className="field">
          <h3 id="update-notes">{tx("ملاحظات الإصدار", "Release notes")}</h3>
          {latest.notes ? <pre className="release-notes" dir="auto">{latest.notes}</pre> : <p className="muted small-text">{tx("ما فيه ملاحظات لهذا الإصدار.", "No notes for this release.")}</p>}
        </section>

        {latest.sha256 && (
          <section aria-labelledby="update-sha" className="field">
            <h3 id="update-sha">SHA256 (SeeWork-Setup.exe)</h3>
            <div className="row update-sha">
              <code className="mono" dir="ltr">{latest.sha256}</code>
              <CopyButton text={latest.sha256} />
            </div>
            <p className="muted small-text">{tx("قارنه بـ SHA256 للملف بعد تنزيله قبل تشغيله.", "Compare it with the downloaded file’s SHA256 before you run it.")}</p>
          </section>
        )}

        {old.length > 0 && (
          <p className="muted small-text update-engines" role="note">
            {tx("محرّكات مثبّتة أقدم من أقل إصدار مدعوم: ", "Installed engines older than the minimum supported version: ")}
            {old.map((e, i) => (
              <span key={e.label}>
                {i > 0 && tx("، ", ", ")}
                {e.label}
                {e.version && <bdi dir="ltr"> ({e.version})</bdi>}
              </span>
            ))}
            {tx(". حدّثها من الإعدادات ← المحرّكات.", ". Update them from Settings → Engines.")}
          </p>
        )}

        {inApp && state.phase !== "idle" && <UpdateProgress state={state} running={props.running ?? 0} />}
        {openFailed && <p className="form-error" role="alert">{tx("تعذّر فتح صفحة الإصدار.", "Couldn’t open the release page.")}</p>}

        <div className="modal-actions">
          <button
            type="button"
            className="btn"
            onClick={() => {
              props.send({ type: "skip-update", version: latest.version });
              props.onClose();
            }}
          >
            {tx("تخطَّ هذا الإصدار", "Skip this version")}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              props.onRemindLater(latest.version);
              props.onClose();
            }}
          >
            {tx("ذكّرني لاحقًا", "Remind me later")}
          </button>
          <button
            type="button"
            className={inApp ? "btn" : "btn primary"}
            onClick={() => {
              setOpenFailed(false);
              void openReleasePage(latest.url).then((ok) => setOpenFailed(!ok));
            }}
          >
            {inApp ? tx("صفحة الإصدار", "Release page") : tx("تنزيل", "Download")}
          </button>
          {inApp && state.phase === "downloading" && (
            <button type="button" className="btn" onClick={() => void inApp.updater.cancel()}>
              {tx("أوقف التنزيل", "Stop download")}
            </button>
          )}
          {inApp && state.phase === "ready" && state.version === latest.version ? (
            <button type="button" className="btn primary" onClick={() => void inApp.updater.install()}>
              {tx("ثبّت وأعد التشغيل", "Install and restart")}
            </button>
          ) : (
            inApp && (
              <button type="button" className="btn primary" disabled={busy} onClick={() => void inApp.updater.download(latest.version, inApp.sha256)}>
                {state.phase === "error" ? tx("جرّب مرة ثانية", "Try again") : tx("نزّل التحديث", "Download update")}
              </button>
            )
          )}
        </div>
      </div>
    </Modal>
  );
}

/** وين وصل التنزيل أو التثبيت */
function UpdateProgress({ state, running }: { state: UpdaterState; running: number }) {
  if (state.phase === "error") return <p className="form-error" role="alert">{updateErrorText(state.error)}</p>;
  if (state.phase === "downloading") {
    const percent = state.total ? Math.floor(((state.received ?? 0) / state.total) * 100) : null;
    return (
      <div className="field" role="status">
        <span>{tx("جارٍ التنزيل…", "Downloading…")} {percent !== null && <bdi dir="ltr">{percent}%</bdi>}</span>
        <progress max={100} value={percent ?? undefined} aria-label={tx("تنزيل التحديث", "Update download")} />
      </div>
    );
  }
  if (state.phase === "verifying") return <p role="status">{tx("نتحقق من الملف وتوقيعه…", "Checking the file and its signature…")}</p>;
  if (state.phase === "installing") return <p role="status">{tx("يقفل SeeWork ويبدأ المثبّت…", "SeeWork is closing and the installer will start…")}</p>;
  return (
    <p role="status">
      {tx("التحديث جاهز. بيقفل SeeWork ويفتح المثبّت.", "The update is ready. SeeWork will close and open the installer.")}
      {running > 0 && <strong> {tx(`فيه ${running} محادثة شغّالة بتوقف.`, `${running} running chat${running === 1 ? "" : "s"} will stop.`)}</strong>}
    </p>
  );
}

/** قسم التحديثات في الإعدادات: التحقق التلقائي، «تحقق الآن»، وآخر وقت تحقق */
export function UpdatesSection(props: { info: UpdateInfo | null; connected: boolean; send: (cmd: ClientCommand) => boolean; onOpenPanel: () => void }) {
  const info = props.info;
  const offline = !props.connected || !info;
  return (
    <section aria-labelledby="set-updates" className="field">
      <div className="row">
        <h3 id="set-updates">{tx("التحديثات", "Updates")}</h3>
        <button type="button" className="icon-btn push" title={info?.checking ? tx("جارٍ التحقق…", "Checking…") : tx("تحقق الآن", "Check now")} aria-label={info?.checking ? tx("جارٍ التحقق…", "Checking…") : tx("تحقق الآن", "Check now")} disabled={offline || info?.checking} onClick={() => props.send({ type: "check-updates" })}>
          <Ms n="sync" className={`text-[17px]${info?.checking ? " animate-spin" : ""}`} />
        </button>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={info?.autoCheck ?? true} disabled={offline} onChange={(e) => props.send({ type: "set-update-auto", enabled: e.target.checked })} />
        {tx("تحقق تلقائيًا من وجود إصدار جديد (كل 6 ساعات)", "Automatically check for a new version (every 6 hours)")}
      </label>
      {updaterBridge() && (
        <label className="check-row">
          <input type="checkbox" checked={info?.autoDownload ?? true} disabled={offline} onChange={(e) => props.send({ type: "set-update-options", autoDownload: e.target.checked })} />
          {tx("نزّل الإصدار الجديد تلقائيًا، والتثبيت بضغطة منك", "Download new versions automatically; you choose when to install")}
        </label>
      )}
      <label className="check-row">
        <input type="checkbox" checked={info?.beta ?? false} disabled={offline} onChange={(e) => props.send({ type: "set-update-options", beta: e.target.checked })} />
        {tx("استقبل النسخ التجريبية", "Get beta versions")}
      </label>
      {info && (
        <p className="muted small-text" role="status">
          {tx("الإصدار الحالي", "Current version")} <bdi dir="ltr">{info.current}</bdi> · {tx("آخر تحقق", "Last checked")}: {checkedAtText(info.checkedAt)}
          {info.checkedAt && !info.available && !info.error ? ` · ${tx("عندك آخر إصدار", "You’re up to date")}` : ""}
        </p>
      )}
      {info?.error && <p className="muted small-text">{serverText(info.error)}</p>}
      {info?.available && info.latest && (
        <div className="row">
          <span>{tx(`إصدار جديد ${info.latest.version}`, `New version ${info.latest.version}`)}</span>
          <button type="button" className="btn small" onClick={props.onOpenPanel}>
            {tx("عرض", "View")}
          </button>
        </div>
      )}
    </section>
  );
}
