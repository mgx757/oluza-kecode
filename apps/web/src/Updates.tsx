import { useState } from "react";
import type { ClientCommand, EngineStatus, UpdateInfo } from "@kecode/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { CopyButton } from "./EngineUi";
import { Modal } from "./Modal";
import { checkedAtText, openReleasePage, outdatedEngines, releaseDate } from "./updateModel";

/**
 * لوحة الإصدار الجديد: تنفتح بس لما يضغط المستخدم سطر «إصدار جديد» أو «عرض» في الإعدادات (ما تنفتح لحالها).
 * الملاحظات تنعرض نصاً عادياً: React يهرّب أي HTML فيها، فما يتنفذ شي من محتوى الإصدار.
 */
export function UpdatePanel(props: {
  info: UpdateInfo;
  engines?: EngineStatus[];
  send: (cmd: ClientCommand) => boolean;
  onRemindLater: (version: string) => void;
  onClose: () => void;
}) {
  const latest = props.info.latest;
  const [openFailed, setOpenFailed] = useState(false);
  const old = outdatedEngines(props.engines);
  if (!latest) return null;
  const date = releaseDate(latest.publishedAt);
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
            <h3 id="update-sha">SHA256 (Kecode-Setup.exe)</h3>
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
            className="btn primary"
            onClick={() => {
              setOpenFailed(false);
              void openReleasePage(latest.url).then((ok) => setOpenFailed(!ok));
            }}
          >
            {tx("تنزيل", "Download")}
          </button>
        </div>
      </div>
    </Modal>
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
        <button type="button" className="btn small push" disabled={offline || info?.checking} onClick={() => props.send({ type: "check-updates" })}>
          {info?.checking ? tx("جارٍ التحقق…", "Checking…") : tx("تحقق الآن", "Check now")}
        </button>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={info?.autoCheck ?? true} disabled={offline} onChange={(e) => props.send({ type: "set-update-auto", enabled: e.target.checked })} />
        {tx("تحقق تلقائيًا من وجود إصدار جديد (كل 6 ساعات)", "Automatically check for a new version (every 6 hours)")}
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
      <p className="muted small-text">{tx("Kecode يشعرك بالإصدار الجديد بس؛ التنزيل والتثبيت يدويان.", "Kecode only lets you know about a new version; downloading and installing are manual.")}</p>
    </section>
  );
}
