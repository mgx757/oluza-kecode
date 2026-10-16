import { ENGINES, type SessionInfo } from "@kecode/shared";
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

/** نافذة الإعدادات: المظهر، المحرّكات، وإجمالي التكلفة (كانت في القائمة القديمة) */
export function SettingsDialog(props: {
  sessions: SessionInfo[];
  engines: EnginesInfo | null;
  checking: boolean;
  theme: Theme;
  onTheme: (t: Theme) => void;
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
