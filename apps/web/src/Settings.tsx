import { useState } from "react";
import { ENGINES, type SessionInfo } from "@kecode/shared";
import { notificationsSupported, playTone, type AlertSettings } from "./alerts";
import { EngineCards } from "./EngineUi";
import { COST_SUBSCRIPTION, totalCost, usd, usdFull } from "./cost";
import { Modal } from "./Modal";
import { num } from "./sessionUi";
import type { Theme } from "./theme";
import type { EnginesInfo } from "./useServer";

/** إجمالي تكلفة الجلسات؛ كل الجلسات بدون تكلفة ومحرّكاتها تعمل بالاشتراك: «ضمن اشتراكك» بدل «غير متوفر» */
export function TotalCost({ sessions }: { sessions: SessionInfo[] }) {
  if (!sessions.length) return <p className="muted">لا توجد جلسات بعد.</p>;
  const { total, missing } = totalCost(sessions);
  const subscription = total === undefined && sessions.every((s) => ENGINES.find((e) => e.id === s.engine)?.reportsCost === false);
  return (
    <div className="total-cost">
      <span>إجمالي الجلسات</span>
      <strong className="mono" dir="ltr" title={usdFull(total)}>
        {subscription ? COST_SUBSCRIPTION : usd(total)}
      </strong>
      {missing > 0 && total !== undefined && (
        <small className="muted total-note">
          لا يشمل {num(missing)} {missing === 1 ? "جلسة" : "جلسات"} بدون تكلفة متوفرة
        </small>
      )}
    </div>
  );
}

/** التنبيهات: الصوت ومستواه، وإشعارات المتصفح (الإذن يُطلب لما يتفعّل الإعداد أول مرة، مو عند فتح التطبيق) */
function AlertsSection({ alerts, onAlerts }: { alerts: AlertSettings; onAlerts: (a: AlertSettings) => void }) {
  const [note, setNote] = useState<string | null>(null);
  const supported = notificationsSupported();
  const toggleNotify = async (on: boolean) => {
    setNote(null);
    if (!on) return onAlerts({ ...alerts, notify: false });
    if (!supported) return setNote("المتصفح ما يدعم الإشعارات.");
    let perm = Notification.permission;
    if (perm === "default") perm = await Notification.requestPermission();
    if (perm !== "granted") {
      setNote("المتصفح مانع الإشعارات لهذا الموقع. فعّلها من إعدادات الموقع في المتصفح ثم جرّب مرة ثانية.");
      return onAlerts({ ...alerts, notify: false });
    }
    onAlerts({ ...alerts, notify: true });
  };
  return (
    <section aria-labelledby="set-alerts" className="field">
      <h3 id="set-alerts">التنبيهات</h3>
      <label className="check-row">
        <input type="checkbox" checked={alerts.sound} onChange={(e) => onAlerts({ ...alerts, sound: e.target.checked })} />
        صوت لما يوصل طلب موافقة أو سؤال، وصوت أخف لما تخلص الجلسة
      </label>
      <div className="row volume-row">
        <label htmlFor="set-volume" className="muted small-text">
          مستوى الصوت
        </label>
        <input
          id="set-volume"
          type="range"
          min={0}
          max={100}
          step={5}
          disabled={!alerts.sound}
          value={Math.round(alerts.volume * 100)}
          onChange={(e) => onAlerts({ ...alerts, volume: Number(e.target.value) / 100 })}
          aria-valuetext={`${Math.round(alerts.volume * 100)}٪`}
        />
        <button type="button" className="btn small" disabled={!alerts.sound} onClick={() => playTone("request", alerts.volume)}>
          تجربة
        </button>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={alerts.notify} disabled={!supported} onChange={(e) => void toggleNotify(e.target.checked)} />
        إشعار من المتصفح لما تكون النافذة مو ظاهرة
      </label>
      {note && (
        <p className="muted small-text" role="status">
          {note}
        </p>
      )}
    </section>
  );
}

/** نافذة الإعدادات: المظهر، التنبيهات، المحرّكات، وإجمالي التكلفة */
export function SettingsDialog(props: {
  sessions: SessionInfo[];
  engines: EnginesInfo | null;
  checking: boolean;
  theme: Theme;
  onTheme: (t: Theme) => void;
  alerts: AlertSettings;
  onAlerts: (a: AlertSettings) => void;
  onRecheck: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title="الإعدادات" onClose={props.onClose} className="settings">
      <div className="modal-body">
        <fieldset className="field">
          <legend>المظهر</legend>
          <div className="seg">
            {(["dark", "light"] as const).map((t) => (
              <label key={t} className={props.theme === t ? "on" : ""}>
                <input type="radio" name="theme" checked={props.theme === t} onChange={() => props.onTheme(t)} />
                {t === "dark" ? "داكن" : "فاتح"}
              </label>
            ))}
          </div>
        </fieldset>

        <AlertsSection alerts={props.alerts} onAlerts={props.onAlerts} />

        <section aria-labelledby="set-eng" className="field">
          <div className="row">
            <h3 id="set-eng">المحرّكات</h3>
            <button type="button" className="btn small push" disabled={props.checking} onClick={props.onRecheck}>
              {props.checking ? "جارٍ الفحص…" : "إعادة الفحص"}
            </button>
          </div>
          <EngineCards engines={props.engines} />
        </section>

        <section aria-labelledby="set-cost" className="field">
          <h3 id="set-cost">التكلفة</h3>
          <TotalCost sessions={props.sessions} />
        </section>
      </div>
    </Modal>
  );
}
