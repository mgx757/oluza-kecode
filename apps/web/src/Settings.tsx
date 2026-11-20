import { useEffect, useState } from "react";
import { BrainEditor } from "./Brain";
import { ENGINES, type ClaudeAuthInfo, type ClaudeKeyTest, type ClientCommand, type GithubRemoteState, type SessionInfo } from "@kecode/shared";
import { NOTIF_GROUPS, type NotifTypes } from "./notificationsModel";
import { notificationsSupported, playTone, type AlertSettings } from "./alerts";
import { EngineCards } from "./EngineUi";
import { COST_SUBSCRIPTION, totalCost, usd, usdFull } from "./cost";
import { CREDITS, KECODE_VERSION } from "./brand";
import { KecodeIcon } from "./icons";
import { PageHead, serverCheckStatus } from "./PageParts";
import { checkForUpdate, type UpdateResult } from "./updates";
import { num } from "./sessionUi";
import { prefersReducedTransparency, useGlass, type Theme } from "./theme";
import type { BrainState, EnginesInfo } from "./useServer";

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
function AlertsSection({ alerts, onAlerts, types, onTypes }: { alerts: AlertSettings; onAlerts: (a: AlertSettings) => void; types: NotifTypes; onTypes: (t: NotifTypes) => void }) {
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
      <fieldset className="notif-types">
        <legend className="muted small-text">أنواع التنبيهات (الجرس والصوت وإشعار المتصفح)</legend>
        {NOTIF_GROUPS.map((g) => (
          <label key={g.id} className="check-row">
            <input type="checkbox" checked={types[g.id]} onChange={(e) => onTypes({ ...types, [g.id]: e.target.checked })} />
            {g.label}
          </label>
        ))}
      </fieldset>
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

/** «حول Kecode»: الإصدار، وفحص التحديث (من GitHub مباشرة) */
export function AboutCard() {
  const [update, setUpdate] = useState<UpdateResult | "checking" | null>(null);
  const check = () => {
    if (update === "checking") return;
    setUpdate("checking");
    void checkForUpdate(KECODE_VERSION || "0.0.0").then(setUpdate);
  };
  return (
    <section aria-labelledby="set-about" className="card settings-card about-box">
      <div className="row">
        <KecodeIcon size={48} />
        <div className="about-title">
          <h2 id="set-about" className="brand-name">
            Kecode
          </h2>
          <span className="mono muted" dir="ltr">
            {KECODE_VERSION ? `v${KECODE_VERSION}` : ""}
          </span>
        </div>
        <button type="button" className="btn small push" disabled={update === "checking"} onClick={check}>
          {update === "checking" ? "جاري البحث…" : "فحص التحديث"}
        </button>
      </div>
      <p className="about-credits muted small-text">
        من تطوير {CREDITS.org} · المطوّر {CREDITS.developer}{" "}
        <bdi dir="ltr" className="mono">
          {CREDITS.handle}
        </bdi>
        {(CREDITS.website || CREDITS.contact) && (
          <>
            <br />
            {[CREDITS.website && `الموقع: ${CREDITS.website}`, CREDITS.contact && `التواصل: ${CREDITS.contact}`].filter(Boolean).join(" · ")}
          </>
        )}
      </p>
      {update && update !== "checking" && (
        <p className="about-update" role="status" aria-live="polite">
          {update.kind === "latest" ? (
            "أنت على آخر إصدار."
          ) : update.kind === "available" ? (
            <>
              فيه إصدار جديد <bdi dir="ltr" className="mono">v{update.latest}</bdi>{" "}
              <a href={update.url} target="_blank" rel="noreferrer noopener">
                فتح صفحة الإصدار
              </a>
            </>
          ) : update.kind === "none" ? (
            "ما فيه إصدارات منشورة بعد."
          ) : (
            update.message
          )}
        </p>
      )}
    </section>
  );
}

/** تحقق من الخادم: يعيد فحص المحرّكات (رحلة كاملة للخادم) ويعرض حالة الاتصال */
export function ServerCheck(props: { connected: boolean; checking: boolean; checkedAt?: number; onCheck: () => void }) {
  const st = serverCheckStatus(props);
  return (
    <section aria-labelledby="set-server" className="card settings-card">
      <h2 id="set-server">الخادم</h2>
      <div className="server-check">
        <span className={`badge tone-${st.tone}`} role="status">
          <span className="dot" aria-hidden="true" />
          {st.text}
        </span>
        <button type="button" className="btn small" disabled={!props.connected || props.checking} onClick={props.onCheck}>
          {props.checking ? "جارٍ التحقق…" : "تحقق من الخادم"}
        </button>
      </div>
    </section>
  );
}

/** «المظهر الزجاجي»: مفعّل افتراضياً ومحفوظ؛ الإيقاف يرجّع الأسطح الصلبة */
function GlassToggle() {
  const [glass, setGlass] = useGlass();
  const reduced = prefersReducedTransparency();
  return (
    <>
      <label className="check-row">
        <input type="checkbox" checked={glass} onChange={(e) => setGlass(e.target.checked)} />
        المظهر الزجاجي
      </label>
      {reduced && <p className="muted small-text">نظامك يطلب تقليل الشفافية، فالأسطح تبقى صلبة.</p>}
    </>
  );
}

/** «حذف النسخ غير المستخدمة بعد N يوم» (0 = أبداً) */
function CleanupDays(props: { days: number; connected: boolean; onSave: (d: number) => void }) {
  const [v, setV] = useState(String(props.days));
  useEffect(() => setV(String(props.days)), [props.days]);
  const n = Number(v);
  const ok = Number.isInteger(n) && n >= 0 && n <= 3650;
  return (
    <div className="field">
      <label className="row" style={{ gap: 8, alignItems: "center" }}>
        <span>حذف النسخ المُدارة غير المستخدمة بعد</span>
        <input type="number" min={0} max={3650} step={1} value={v} onChange={(e) => setV(e.target.value)} style={{ width: 80 }} aria-label="عدد الأيام" />
        <span>يوم</span>
        <button type="button" className="btn small" disabled={!props.connected || !ok || n === props.days} onClick={() => props.onSave(n)}>
          حفظ
        </button>
      </label>
      <p className="muted small-text">0 = ما نحذف تلقائياً. ما نحذف أبداً نسخة فيها commits ما اندفعت أو تغييرات ما انحفظت أو جلسات شغّالة؛ السبب يظهر على بطاقة المشروع.</p>
    </div>
  );
}

/** الإعدادات › GitHub: أي ملّاك ومنظمات تظهر مستودعاتهم في المشاريع، والمستودعات المخفية */
export function GithubSection(props: { remote: GithubRemoteState | null; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const { remote, send } = props;
  const excluded = new Set(remote?.excludedOwners ?? []);
  const toggle = (owner: string, include: boolean) => {
    const next = new Set(excluded);
    if (include) next.delete(owner);
    else next.add(owner);
    send({ type: "github-remote-settings", excludedOwners: [...next] });
  };
  return (
    <section aria-labelledby="set-github" className="card settings-card">
      <h2 id="set-github">GitHub</h2>
      {!remote ? (
        <p className="muted">جارٍ التحميل…</p>
      ) : remote.signedOut || (!remote.owners.length && !remote.error) ? (
        <p className="muted">سجّل دخول GitHub CLI (gh auth login) وتظهر مستودعاتك في المشاريع تلقائياً.</p>
      ) : (
        <>
          <p className="muted">مستودعات هؤلاء الملّاك تظهر في صفحة المشاريع تلقائياً.</p>
          {remote.error && <p className="card-note">{remote.error}</p>}
          <fieldset className="gh-owners" disabled={!props.connected}>
            <legend className="sr-only">الملّاك والمنظمات</legend>
            {[...new Set([...remote.owners, ...remote.excludedOwners])].map((o) => (
              <label key={o}>
                <input type="checkbox" checked={!excluded.has(o)} onChange={(e) => toggle(o, e.target.checked)} />
                <bdi dir="ltr">{o}</bdi>
              </label>
            ))}
          </fieldset>
          <CleanupDays days={remote.cleanupDays} connected={props.connected} onSave={(d) => send({ type: "github-remote-settings", cleanupDays: d })} />
          <h3 className="small-text">المستودعات المخفية</h3>
          {remote.hidden.length === 0 ? (
            <p className="muted small-text">ما فيه مستودعات مخفية.</p>
          ) : (
            <ul className="gh-hidden">
              {remote.hidden.map((h) => (
                <li key={h.id}>
                  <bdi dir="ltr">{h.nameWithOwner}</bdi>
                  <button type="button" className="btn small push" disabled={!props.connected} onClick={() => send({ type: "github-remote-settings", unhide: h.id })}>
                    إظهار
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** «إعادة الإعداد»: يفتح الإعداد الأول (#/welcome) من الخطوة الأولى */
export function RerunOnboarding(props: { onRerun: () => void }) {
  return (
    <section aria-labelledby="set-onboarding" className="card settings-card">
      <div className="row">
        <div>
          <h2 id="set-onboarding">الإعداد الأول</h2>
          <p className="muted small-text">افتح خطوات الترحيب والربط والجاهزية من جديد.</p>
        </div>
        <button type="button" className="btn small push" onClick={props.onRerun}>
          إعادة الإعداد
        </button>
      </div>
    </section>
  );
}

/** صفحة الإعدادات: المظهر، التنبيهات، Claude، الخادم، المحرّكات، التكلفة، وحول */
export function SettingsPage(props: {
  sessions: SessionInfo[];
  engines: EnginesInfo | null;
  checking: boolean;
  theme: Theme;
  onTheme: (t: Theme) => void;
  alerts: AlertSettings;
  onAlerts: (a: AlertSettings) => void;
  notifTypes: NotifTypes;
  onNotifTypes: (t: NotifTypes) => void;
  onRecheck: () => void;
  claudeAuth: ClaudeAuthState;
  keyTest: KeyTestState;
  onClearKeyTest: () => void;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean;
  brain: BrainState | null;
  /** القائمة التلقائية من GitHub (الملّاك والمخفية) */
  githubRemote?: GithubRemoteState | null;
  /** «إعادة الإعداد»: يفتح #/welcome */
  onRerunOnboarding?: () => void;
}) {
  const { send, connected } = props;
  useEffect(() => {
    if (!connected) return;
    send({ type: "brain-get" });
    send({ type: "github-remote-get" });
  }, [connected, send]);
  return (
    <div className="page settings">
      <PageHead title="الإعدادات" sub="المظهر والتنبيهات واتصال Claude والخادم." />

      <section className="card settings-card">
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
          <GlassToggle />
        </fieldset>
      </section>

      <div className="card settings-card">
        <AlertsSection alerts={props.alerts} onAlerts={props.onAlerts} types={props.notifTypes} onTypes={props.onNotifTypes} />
      </div>

      <div className="card settings-card">
        <ClaudeSection auth={props.claudeAuth} keyTest={props.keyTest} onClearKeyTest={props.onClearKeyTest} connected={props.connected} send={props.send} />
      </div>

      <section aria-labelledby="set-rules" className="card settings-card">
        <h2 id="set-rules">القواعد العامة</h2>
        <p className="muted">قواعد تنضاف لتعليمات كل جلسة جديدة في كل مشاريعك، قبل وثائق المشروع (عقل المشروع).</p>
        {props.brain ? (
          <BrainEditor saved={props.brain.global} error={props.brain.error} connected={connected} emptyHint="ما فيه قواعد عامة بعد. أضف وثيقة (مثلاً: أسلوب الكتابة، ما تبي الوكيل يسويه)." onSave={(docs) => send({ type: "brain-save", scope: "global", docs })} />
        ) : (
          <p className="muted">جارٍ التحميل…</p>
        )}
      </section>

      <GithubSection remote={props.githubRemote ?? null} connected={connected} send={send} />

      <ServerCheck connected={props.connected} checking={props.checking} checkedAt={props.engines?.checkedAt} onCheck={props.onRecheck} />

      <section aria-labelledby="set-eng" className="card settings-card">
        <div className="row">
          <h2 id="set-eng">المحرّكات</h2>
          <button type="button" className="btn small push" disabled={props.checking} onClick={props.onRecheck}>
            {props.checking ? "جارٍ الفحص…" : "إعادة الفحص"}
          </button>
        </div>
        <EngineCards engines={props.engines} inSettings />
      </section>

      <section aria-labelledby="set-cost" className="card settings-card">
        <h2 id="set-cost">التكلفة</h2>
        <TotalCost sessions={props.sessions} />
      </section>

      {props.onRerunOnboarding && <RerunOnboarding onRerun={props.onRerunOnboarding} />}

      <AboutCard />
    </div>
  );
}
