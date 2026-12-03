import { useEffect, useState } from "react";
import { APPROVAL_MODES, ENGINES, type ApprovalMode, type ClaudeAuthInfo, type ClaudeKeyTest, type ClientCommand, type SessionInfo, type TrustEntry } from "@kecode/shared";
import { McpServerRow } from "./TrustDialog";
import { defaultApprovalMode, setDefaultApprovalMode } from "./approvalMode";
import { ModeIcon } from "./ApprovalModeUi";
import { notificationsSupported, playTone, type AlertSettings } from "./alerts";
import { EngineCards } from "./EngineUi";
import { COST_SUBSCRIPTION, totalCost, usd, usdFull } from "./cost";
import { Modal } from "./Modal";
import { activeSkin, glassOff, selectSkin, setGlassOff } from "./skin";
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

/** الوضع الافتراضي للموافقات في الجلسات الجديدة (كل جلسة تقدر تغيّره من مربع الكتابة) */
function ApprovalDefaultSection() {
  const [mode, setMode] = useState<ApprovalMode>(defaultApprovalMode);
  return (
    <section aria-labelledby="set-approval" className="field">
      <h3 id="set-approval">الموافقات</h3>
      <div className="seg" role="radiogroup" aria-label="الوضع الافتراضي للجلسات الجديدة">
        {APPROVAL_MODES.map((m) => (
          <label key={m.id} className={mode === m.id ? "on" : ""} title={m.hint}>
            <input
              type="radio"
              name="approval-mode"
              checked={mode === m.id}
              onChange={() => {
                setDefaultApprovalMode(m.id);
                setMode(m.id);
              }}
            />
            <ModeIcon mode={m.id} size={14} />
            {m.label}
          </label>
        ))}
      </div>
      <p className="muted small-text">{APPROVAL_MODES.find((m) => m.id === mode)?.hint}. ينطبق على الجلسات الجديدة، وتقدر تغيّره لكل جلسة من مربع الكتابة.</p>
      {mode === "full" && <p className="note">الجلسات الجديدة بتبدأ بالوصول الكامل بدون نافذة تأكيد. الخطر (برا المجلد، الحذف، git push، .git) يسأل دائماً.</p>}
    </section>
  );
}

export type ClaudeAuthState = { info: ClaudeAuthInfo; error?: string; at: number } | null;
export type KeyTestState = { result: ClaudeKeyTest; message: string } | null;

const KEY_TEST_LABEL: Record<ClaudeKeyTest, string> = { valid: "صالح", invalid: "غير صالح", unreachable: "تعذّر الاتصال" };

/** طريقة المفتاح تخفي الأسرار عن أوامر الوكيل (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB في الخادم) */
export const SCRUB_NOTE = "في هذا الوضع، تُخفى المتغيّرات السرية عن الأوامر التي يشغّلها الوكيل، فقد تحتاج تشغيل أوامر مثل npm publish من الطرفية بنفسك.";

/**
 * قسم Claude: طريقة الاتصال (تسجيل الدخول أو مفتاح API)، ومفتاح API.
 * المفتاح يروح للخادم مرة وحدة عند الحفظ وينمسح من الحقل؛ الواجهة ما تخزّنه ولا يرجع لها (آخر 4 أحرف بس)
 */
export function ClaudeSection(props: { auth: ClaudeAuthState; keyTest: KeyTestState; onClearKeyTest: () => void; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const [key, setKey] = useState("");
  const [sentAt, setSentAt] = useState(0);
  // ننتظر نتيجة اختبار طلبناه: تنتهي أول ما توصل النتيجة
  const [waitingTest, setWaitingTest] = useState(false);
  const testing = waitingTest && !props.keyTest;
  const info = props.auth?.info;
  // الخطأ يخص آخر أمر أرسلناه من هنا
  const error = props.auth?.error && props.auth.at >= sentAt ? props.auth.error : null;
  const offline = !props.connected;
  if (!info) return null;
  const run = (cmd: ClientCommand) => {
    setSentAt(Date.now());
    props.onClearKeyTest();
    return props.send(cmd);
  };
  const apiKey = info.mode === "apiKey";
  return (
    <section aria-labelledby="set-claude" className="field">
      <h3 id="set-claude">Claude</h3>
      <div className="seg" role="radiogroup" aria-label="طريقة الاتصال بـ Claude">
        {(["claudeLogin", "apiKey"] as const).map((m) => (
          <label key={m} className={info.mode === m ? "on" : ""}>
            <input type="radio" name="claude-auth" checked={info.mode === m} disabled={offline} onChange={() => run({ type: "set-claude-auth", mode: m })} />
            {m === "apiKey" ? "مفتاح API" : "تسجيل دخول Claude Code"}
          </label>
        ))}
      </div>
      {apiKey ? (
        <>
          {info.keySaved ? (
            <p className="key-saved">
              المفتاح: <span className="mono" dir="ltr">محفوظ ••••{info.keyHint}</span>
            </p>
          ) : (
            <p className="muted small-text">ما فيه مفتاح محفوظ. أنشئ مفتاحاً من Claude Console والصقه هنا.</p>
          )}
          <form
            className="row key-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (!key.trim()) return;
              if (run({ type: "save-claude-key", key: key.trim() })) setKey("");
            }}
          >
            <label htmlFor="set-claude-key" className="sr-only">
              مفتاح API
            </label>
            <input
              id="set-claude-key"
              className="input mono grow"
              type="password"
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              placeholder={info.keySaved ? "مفتاح جديد بدل المحفوظ" : "sk-ant-…"}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button type="submit" className="btn small primary" disabled={offline || !key.trim()}>
              حفظ المفتاح
            </button>
          </form>
          <p className="muted small-text">{SCRUB_NOTE}</p>
          <div className="row">
            <button
              type="button"
              className="btn small"
              disabled={offline || !info.keySaved || testing}
              onClick={() => {
                if (run({ type: "test-claude-key" })) setWaitingTest(true);
              }}
            >
              {testing ? "جاري الاختبار…" : "اختبار المفتاح"}
            </button>
            <button type="button" className="btn small danger" disabled={offline || !info.keySaved} onClick={() => run({ type: "delete-claude-key" })}>
              حذف المفتاح
            </button>
            {props.keyTest && (
              <span className={`key-test ${props.keyTest.result}`} role="status">
                {KEY_TEST_LABEL[props.keyTest.result]}: {props.keyTest.message}
              </span>
            )}
          </div>
        </>
      ) : (
        <p className="muted small-text">يستخدم Kecode تسجيل دخول Claude Code الموجود على هذا الجهاز.</p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {info.storeError && (
        <p className="form-error" role="alert">
          {info.storeError}
        </p>
      )}
      <p className="muted small-text">المفتاح يُحفظ في مخزن كلمات المرور في نظامك، ولا يغادر جهازك إلا إلى Anthropic.</p>
    </section>
  );
}

/**
 * المجلدات اللي انحفظ لها قرار ثقة: تغيير القرار، والموافقة على خوادم MCP لكل خادم لحاله، و«انسَ القرار»
 * (أول جلسة جاية تسأل من جديد). التغيير يطبّق من التشغيل الجاي لـ Claude في الجلسات المفتوحة
 */
function TrustSection(props: { list: { entries: TrustEntry[]; error?: string } | null; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const { send, connected } = props;
  useEffect(() => {
    if (connected) send({ type: "list-trust" });
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const entries = props.list?.entries ?? [];
  return (
    <section aria-labelledby="set-trust" className="field">
      <h3 id="set-trust">المجلدات الموثوقة</h3>
      <p className="muted small-text">مجلد موثوق تنحمّل منه سكلز Claude ووكلاؤه وأوامره، وخوادم MCP اللي وافقت عليها. إعدادات المشروع نفسها (قواعد السماح وhooks) ما تنحمّل أبداً.</p>
      {props.list?.error && <p className="form-error">{props.list.error}</p>}
      {!props.list ? (
        <p className="muted small-text">جاري التحميل…</p>
      ) : !entries.length ? (
        <p className="muted small-text">ما فيه قرارات محفوظة بعد. نافذة الثقة تطلع أول مرة تفتح جلسة على مجلد فيه إعدادات لـ Claude.</p>
      ) : (
        <ul className="trust-entries">
          {entries.map((e) => (
            <li key={e.root} className="box">
              <div className="row">
                <bdi dir="ltr" className="mono grow trust-root" title={e.root}>
                  {e.root}
                </bdi>
                <span className={`small-text ${e.decision === "trusted" ? "accent" : "muted"}`}>{e.missing ? "المجلد ما عاد موجوداً" : e.decision === "trusted" ? "موثوق" : "بدون إعدادات المشروع"}</span>
              </div>
              {e.decision === "trusted" && e.mcp.length > 0 && (
                <ul className="mcp-list">
                  {e.mcp.map((m) => (
                    <McpServerRow key={m.name} server={m} checked={m.state === "approved"} disabled={!connected} onChange={(v) => send({ type: "set-trust", root: e.root, decision: "trusted", mcp: { [m.name]: v } })} />
                  ))}
                </ul>
              )}
              <div className="modal-actions">
                {!e.missing && (
                  <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "set-trust", root: e.root, decision: e.decision === "trusted" ? "untrusted" : "trusted" })}>
                    {e.decision === "trusted" ? "إلغاء الثقة" : "أثق بهذا المجلد"}
                  </button>
                )}
                <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "forget-trust", root: e.root })}>
                  انسَ القرار
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** نافذة الإعدادات: المظهر، التنبيهات، Claude، المجلدات الموثوقة، المحرّكات، وإجمالي التكلفة */
export function SettingsDialog(props: {
  sessions: SessionInfo[];
  engines: EnginesInfo | null;
  checking: boolean;
  theme: Theme;
  onTheme: (t: Theme) => void;
  alerts: AlertSettings;
  onAlerts: (a: AlertSettings) => void;
  onRecheck: () => void;
  claudeAuth: ClaudeAuthState;
  keyTest: KeyTestState;
  onClearKeyTest: () => void;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean;
  trustList: { entries: TrustEntry[]; error?: string } | null;
  onClose: () => void;
}) {
  const [skin, setSkin] = useState(activeSkin);
  const [solid, setSolid] = useState(glassOff);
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
          <div className="seg skin-choice" role="group" aria-label="شكل الواجهة">
            {(["classic", "v2"] as const).map((value) => (
              <label key={value} className={skin === value ? "on" : ""}>
                <input
                  type="radio"
                  name="skin"
                  checked={skin === value}
                  onClick={() => {
                    // A URL preview can already be selected when the user chooses to keep it.
                    if (skin === value) selectSkin(value);
                  }}
                  onChange={() => {
                    selectSkin(value);
                    setSkin(value);
                  }}
                />
                {value === "classic" ? "الشكل الكلاسيكي" : "الشكل الجديد (تجريبي)"}
              </label>
            ))}
          </div>
          <label className="check-row" title={skin === "v2" ? undefined : "الشفافية للشكل الجديد فقط"}>
            <input
              type="checkbox"
              checked={solid}
              onChange={(e) => {
                setGlassOff(e.target.checked);
                setSolid(e.target.checked);
              }}
            />
            تقليل الشفافية
            <small className="muted"> · أسطح صلبة بدل الزجاج في الشكل الجديد</small>
          </label>
        </fieldset>

        <ApprovalDefaultSection />

        <AlertsSection alerts={props.alerts} onAlerts={props.onAlerts} />

        <ClaudeSection auth={props.claudeAuth} keyTest={props.keyTest} onClearKeyTest={props.onClearKeyTest} connected={props.connected} send={props.send} />

        <TrustSection list={props.trustList} connected={props.connected} send={props.send} />

        <section aria-labelledby="set-eng" className="field">
          <div className="row">
            <h3 id="set-eng">المحرّكات</h3>
            <button type="button" className="btn small push" disabled={props.checking} onClick={props.onRecheck}>
              {props.checking ? "جارٍ الفحص…" : "إعادة الفحص"}
            </button>
          </div>
          <EngineCards engines={props.engines} inSettings />
        </section>

        <section aria-labelledby="set-cost" className="field">
          <h3 id="set-cost">التكلفة</h3>
          <TotalCost sessions={props.sessions} />
        </section>
      </div>
    </Modal>
  );
}
