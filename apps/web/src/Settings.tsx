import { useEffect, useState } from "react";
import { RemoteSection } from "./RemoteAccess";
import { isRemoteMode } from "./deviceAuth";
import { PhonePushSection } from "./PhonePush";
import { APPROVAL_MODES, DEFAULT_PREFERENCES, DELEGATION_TIMEOUT_RANGE, ENGINES, type ClaudeAuthInfo, type ClaudeKeyTest, type Engine, type ClientCommand, type SessionInfo, type TrustEntry, type UpdateInfo, type Preferences } from "@kecode/shared";
import { HookRow, McpServerRow } from "./TrustDialog";
import { ModeIcon, modeText } from "./ApprovalModeUi";
import { notificationsSupported, playTone, type AlertSettings } from "./alerts";
import { EngineCards } from "./EngineUi";
import { askInAppLogin } from "./engineSetupStore";
import { AcpAgentsSection, type AcpAgentsState } from "./AcpAgents";
import { EngineChoiceSection } from "./AutoEngine";
import { COST_SUBSCRIPTION, COST_SUBSCRIPTION_EN, totalCost, usd, usdFull } from "./cost";
import { composerText as tx } from "./composerLocale";
import { activeLang, selectLang } from "./locale";
import { Modal } from "./Modal";
import { OutputStyleSection } from "./OutputStyle";
import { num } from "./sessionUi";
import type { Theme } from "./theme";
import type { EnginesInfo } from "./useServer";
import { UpdatesSection } from "./Updates";

/** إجمالي تكلفة الجلسات؛ كل الجلسات بدون تكلفة ومحرّكاتها تعمل بالاشتراك: «ضمن اشتراكك» بدل «غير متوفر» */
export function TotalCost({ sessions }: { sessions: SessionInfo[] }) {
  if (!sessions.length) return <p className="muted">{tx("لا توجد جلسات بعد.", "No sessions yet.")}</p>;
  const { total, missing } = totalCost(sessions);
  const subscription = total === undefined && sessions.every((s) => ENGINES.find((e) => e.id === s.engine)?.reportsCost === false);
  return (
    <div className="total-cost">
      <span>{tx("إجمالي الجلسات", "All sessions")}</span>
      <strong className="mono" dir="ltr" title={usdFull(total)}>
        {subscription ? tx(COST_SUBSCRIPTION, COST_SUBSCRIPTION_EN) : usd(total)}
      </strong>
      {missing > 0 && total !== undefined && (
        <small className="muted total-note">
          {tx(`لا يشمل ${num(missing)} ${missing === 1 ? "جلسة" : "جلسات"} بدون تكلفة متوفرة`, `Excludes ${missing} ${missing === 1 ? "session" : "sessions"} with no cost reported`)}
        </small>
      )}
    </div>
  );
}

/** التنبيهات: الصوت ومستواه، وإشعارات المتصفح (الإذن يُطلب لما يتفعّل الإعداد أول مرة، مو عند فتح التطبيق) */
export function AlertsSection({ alerts, onAlerts }: { alerts: AlertSettings; onAlerts: (a: AlertSettings) => void }) {
  const [note, setNote] = useState<string | null>(null);
  const supported = notificationsSupported();
  const toggleNotify = async (on: boolean) => {
    setNote(null);
    if (!on) return onAlerts({ ...alerts, notify: false });
    if (!supported) return setNote(tx("المتصفح ما يدعم الإشعارات.", "This browser doesn't support notifications."));
    let perm = Notification.permission;
    if (perm === "default") perm = await Notification.requestPermission();
    if (perm !== "granted") {
      setNote(tx("المتصفح مانع الإشعارات لهذا الموقع. فعّلها من إعدادات الموقع في المتصفح ثم جرّب مرة ثانية.", "The browser blocks notifications for this site. Allow them in the browser's site settings, then try again."));
      return onAlerts({ ...alerts, notify: false });
    }
    onAlerts({ ...alerts, notify: true });
  };
  return (
    <section aria-labelledby="set-alerts" className="field">
      <h3 id="set-alerts">{tx("التنبيهات", "Alerts")}</h3>
      <label className="check-row">
        <input type="checkbox" checked={alerts.sound} onChange={(e) => onAlerts({ ...alerts, sound: e.target.checked })} />
        {tx("صوت لما يخلص الوكيل ويرد عليك", "Play a sound when the agent finishes and replies")}
      </label>
      <div className="row volume-row">
        <label htmlFor="set-volume" className="muted small-text">
          {tx("مستوى الصوت", "Volume")}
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
          aria-valuetext={tx(`${Math.round(alerts.volume * 100)}٪`, `${Math.round(alerts.volume * 100)}%`)}
        />
        <button type="button" className="btn small" disabled={!alerts.sound} onClick={() => playTone(alerts.volume)}>
          {tx("تجربة", "Test")}
        </button>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={alerts.notify} disabled={!supported} onChange={(e) => void toggleNotify(e.target.checked)} />
        {tx("إشعار من المتصفح لما تكون النافذة مو ظاهرة", "Browser notification when the window isn't visible")}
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
export function ApprovalDefaultSection() {
  const mode = APPROVAL_MODES[0];
  return (
    <section aria-labelledby="set-approval" className="field">
      <h3 id="set-approval">{tx("الموافقات", "Approvals")}</h3>
      <div className="seg" role="radiogroup" aria-label={tx("الوضع الافتراضي للجلسات الجديدة", "Default mode for new sessions")}>
        <label className="on" title={tx(mode.hint, modeText(mode.id).hint)}>
          <input type="radio" name="approval-mode" checked readOnly />
          <ModeIcon mode={mode.id} size={14} />
          {tx(mode.label, modeText(mode.id).label)}
        </label>
      </div>
      <p className="muted small-text">{tx("تبدأ الجلسات الجديدة بوضع «يسأل دائماً». اختر وضعًا آخر من قائمة الموافقات في المحادثة.", "New sessions start in “Always ask”. Pick another mode from the approvals menu in the chat.")}</p>
    </section>
  );
}

export type ClaudeAuthState = { info: ClaudeAuthInfo; error?: string; at: number } | null;
export type KeyTestState = { result: ClaudeKeyTest; message: string } | null;

const KEY_TEST_LABEL: Record<ClaudeKeyTest, [string, string]> = { valid: ["صالح", "Valid"], invalid: ["غير صالح", "Invalid"], unreachable: ["تعذّر الاتصال", "Couldn't connect"] };

/** طريقة المفتاح تخفي الأسرار عن أوامر الوكيل (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB في الخادم) */
export const SCRUB_NOTE = "في هذا الوضع، تُخفى المتغيّرات السرية عن الأوامر التي يشغّلها الوكيل، فقد تحتاج تشغيل أوامر مثل npm publish من الطرفية بنفسك.";
const SCRUB_NOTE_EN = "In this mode, secret variables are hidden from commands the agent runs, so you may need to run commands like npm publish from your own terminal.";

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
      <div className="seg" role="radiogroup" aria-label={tx("طريقة الاتصال بـ Claude", "How to connect to Claude")}>
        {(["claudeLogin", "apiKey"] as const).map((m) => (
          <label key={m} className={info.mode === m ? "on" : ""}>
            <input type="radio" name="claude-auth" checked={info.mode === m} disabled={offline} onChange={() => run({ type: "set-claude-auth", mode: m })} />
            {m === "apiKey" ? tx("مفتاح API", "API key") : tx("تسجيل دخول Claude", "Sign in with Claude")}
          </label>
        ))}
      </div>
      {apiKey ? (
        <>
          {info.keySaved ? (
            <p className="key-saved">
              {tx("المفتاح:", "Key:")} <span className="mono" dir="ltr">{tx("محفوظ", "saved")} ••••{info.keyHint}</span>
            </p>
          ) : (
            <p className="muted small-text">{tx("ما فيه مفتاح محفوظ. أنشئ مفتاحاً من Claude Console والصقه هنا.", "No key saved. Create one in the Claude Console and paste it here.")}</p>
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
              {tx("مفتاح API", "API key")}
            </label>
            <input
              id="set-claude-key"
              className="input mono grow"
              type="password"
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              placeholder={info.keySaved ? tx("مفتاح جديد بدل المحفوظ", "New key to replace the saved one") : "sk-ant-…"}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button type="submit" className="btn small primary" disabled={offline || !key.trim()}>
              {tx("حفظ المفتاح", "Save key")}
            </button>
          </form>
          <p className="muted small-text">{tx(SCRUB_NOTE, SCRUB_NOTE_EN)}</p>
          <div className="row">
            <button
              type="button"
              className="btn small"
              disabled={offline || !info.keySaved || testing}
              onClick={() => {
                if (run({ type: "test-claude-key" })) setWaitingTest(true);
              }}
            >
              {testing ? tx("جاري الاختبار…", "Testing…") : tx("اختبار المفتاح", "Test key")}
            </button>
            <button type="button" className="btn small danger" disabled={offline || !info.keySaved} onClick={() => run({ type: "delete-claude-key" })}>
              {tx("حذف المفتاح", "Delete key")}
            </button>
            {props.keyTest && (
              <span className={`key-test ${props.keyTest.result}`} role="status">
                {tx(...KEY_TEST_LABEL[props.keyTest.result])}: {props.keyTest.message}
              </span>
            )}
          </div>
        </>
      ) : (
        <ClaudeLoginPanel info={info} offline={offline} run={run} />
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
      <p className="muted small-text">{tx("المفتاح يُحفظ في مخزن كلمات المرور في نظامك، ولا يغادر جهازك إلا إلى Anthropic.", "The key is stored in your system's password store and only leaves your device to reach Anthropic.")}</p>
    </section>
  );
}

const logoutConfirm = () =>
  tx("تسجيل الخروج من Claude في Kecode؟ جلسات Claude هنا تتوقف لين تسجّل الدخول من جديد. الطرفية وClaude Desktop ما يتأثرون.", "Sign out of Claude in Kecode? Claude sessions here stop working until you sign in again. Your terminal and Claude Desktop aren't affected.");

/**
 * حساب Claude المسجّل، وتسجيل الدخول (أو بحساب آخر) وتسجيل الخروج.
 * تسجيل الدخول يفتح نفس تأكيد «تسجيل الدخول» في إدارة المحرّكات (EngineSetupDialog)، ما يبدأ شي من هنا مباشرة
 */
function ClaudeLoginPanel({ info, offline, run }: { info: ClaudeAuthInfo; offline: boolean; run: (cmd: ClientCommand) => boolean }) {
  const account = info.account;
  const who = account?.loggedIn ? [account.email, account.orgName && account.orgName !== account.email ? account.orgName : undefined].filter(Boolean).join(" · ") : "";
  return (
    <>
      <p className="muted small-text">
        {account?.loggedIn
          ? who
            ? <>{tx("مسجّل في Claude باسم:", "Signed in to Claude as:")} <bdi dir="ltr" className="mono">{who}</bdi></>
            : tx("مسجّل في Claude.", "Signed in to Claude.")
          : account
            ? tx("Claude غير مسجّل في Kecode. سجّل الدخول من هنا.", "Claude isn't signed in to Kecode. Sign in here.")
            : tx("حساب Claude في Kecode ما انعرف بعد.", "The Claude account signed in to Kecode isn't known yet.")}
      </p>
      <p className="muted small-text">
        {tx("هذا الدخول خاص بـ Kecode: تغييره هنا ما يأثر على Claude في الطرفية أو Claude Desktop.", "This sign-in belongs to Kecode: changing it here doesn't affect Claude in your terminal or Claude Desktop.")}
      </p>
      <div className="row">
        <button type="button" className={`btn small ${account?.loggedIn ? "" : "primary"}`} disabled={offline} onClick={() => askInAppLogin("claude-code")}>
          {account?.loggedIn ? tx("تسجيل الدخول بحساب آخر", "Sign in with another account") : tx("تسجيل الدخول", "Sign in")}
        </button>
        {account?.loggedIn && (
          <button type="button" className="btn small danger" disabled={offline} onClick={() => window.confirm(logoutConfirm()) && run({ type: "claude-logout" })}>
            {tx("تسجيل الخروج", "Sign out")}
          </button>
        )}
      </div>
    </>
  );
}

/**
 * المجلدات اللي انحفظ لها قرار ثقة: تغيير القرار، والموافقة على خوادم MCP لكل خادم لحاله، و«انسَ القرار»
 * (أول جلسة جاية تسأل من جديد). التغيير يطبّق من التشغيل الجاي لـ Claude في الجلسات المفتوحة
 */
export function TrustSection(props: { list: { entries: TrustEntry[]; error?: string } | null; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const { send, connected } = props;
  useEffect(() => {
    if (connected) send({ type: "list-trust" });
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const entries = props.list?.entries ?? [];
  return (
    <section aria-labelledby="set-trust" className="field">
      <h3 id="set-trust">{tx("المجلدات الموثوقة", "Trusted folders")}</h3>
      <p className="muted small-text">{tx("مجلد موثوق تنحمّل منه سكلز Claude ووكلاؤه وأوامره، وخوادم MCP والـ hooks اللي وافقت عليها. قواعد السماح حقت المشروع ما تنحمّل أبداً.", "A trusted folder loads Claude's skills, agents and commands, plus the MCP servers and hooks you approved. The project's own allow rules are never loaded.")}</p>
      {props.list?.error && <p className="form-error">{props.list.error}</p>}
      {!props.list ? (
        <p className="muted small-text">{tx("جاري التحميل…", "Loading…")}</p>
      ) : !entries.length ? (
        <p className="muted small-text">{tx("ما فيه قرارات محفوظة بعد. نافذة الثقة تطلع أول مرة تفتح جلسة على مجلد فيه إعدادات لـ Claude.", "No saved decisions yet. The trust dialog appears the first time you open a session on a folder with Claude settings.")}</p>
      ) : (
        <ul className="trust-entries">
          {entries.map((e) => (
            <li key={`${e.engine ?? "claude-code"}:${e.root}`} className="box">
              <div className="row">
                <bdi dir="ltr" className="mono grow trust-root" title={e.root}>
                  {e.root}
                </bdi>
                <span className={`small-text ${e.decision === "trusted" ? "accent" : "muted"}`}>{ENGINES.find((x) => x.id === (e.engine ?? "claude-code"))?.label ?? e.engine} · {e.missing ? tx("المجلد ما عاد موجوداً", "Folder no longer exists") : e.decision === "trusted" ? tx("موثوق", "Trusted") : tx("بدون إعدادات المشروع", "Without project settings")}</span>
              </div>
              {e.decision === "trusted" && e.mcp.length > 0 && (
                <ul className="mcp-list">
                  {e.mcp.map((m) => (
                    <McpServerRow key={m.name} server={m} checked={m.state === "approved"} disabled={!connected} onChange={(v) => send({ type: "set-trust", root: e.root, decision: "trusted", mcp: { [m.name]: v } })} />
                  ))}
                </ul>
              )}
              {e.decision === "trusted" && !!e.hooks?.length && (
                <ul className="mcp-list" aria-label="Hooks">
                  {e.hooks.map((h) => (
                    <HookRow key={h.key} hook={h} checked={h.state === "approved"} disabled={!connected} onChange={(v) => send({ type: "set-trust", root: e.root, decision: "trusted", hooks: { [h.key]: v } })} />
                  ))}
                </ul>
              )}
              <div className="modal-actions">
                {!e.missing && (
                  <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "set-trust", root: e.root, engine: e.engine, decision: e.decision === "trusted" ? "untrusted" : "trusted" })}>
                    {e.decision === "trusted" ? tx("إلغاء الثقة", "Revoke trust") : tx("أثق بهذا المجلد", "Trust this folder")}
                  </button>
                )}
                <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "forget-trust", root: e.root, engine: e.engine })}>
                  {tx("انسَ القرار", "Forget decision")}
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
  /** وكلاء ACP المضافين؛ null = ما وصلت من الخادم بعد */
  acpAgents?: AcpAgentsState | null;
  /** حالة التحديثات؛ null = ما وصلت من الخادم بعد */
  updates?: UpdateInfo | null;
  /** الإعدادات العامة؛ null = ما وصلت من الخادم بعد */
  preferences?: Preferences | null;
  /** المحرّكات الجاهزة (لاختيار الحَكَم) */
  readyEngines?: Engine[];
  onOpenUpdate?: () => void;
  onClose: () => void;
}) {
  const lang = activeLang();
  return (
    <Modal title={tx("الإعدادات", "Settings")} onClose={props.onClose} className="settings">
      <div className="modal-body">
        <fieldset className="field">
          <legend>{tx("المظهر", "Appearance")}</legend>
          <div className="seg lang-choice" role="radiogroup" aria-label={tx("لغة الواجهة", "Interface language")}>
            {(["ar", "en"] as const).map((l) => (
              <label key={l} className={lang === l ? "on" : ""}>
                <input type="radio" name="lang" checked={lang === l} onChange={() => selectLang(l)} />
                {l === "ar" ? "العربية" : "English"}
              </label>
            ))}
          </div>
          <div className="seg">
            {(["dark", "light"] as const).map((t) => (
              <label key={t} className={props.theme === t ? "on" : ""}>
                <input type="radio" name="theme" checked={props.theme === t} onChange={() => props.onTheme(t)} />
                {t === "dark" ? tx("داكن", "Dark") : tx("فاتح", "Light")}
              </label>
            ))}
          </div>
        </fieldset>

        <ApprovalDefaultSection />

        <AlertsSection alerts={props.alerts} onAlerts={props.onAlerts} />
        {isRemoteMode() && <PhonePushSection connected={props.connected} send={props.send} />}

        <ClaudeSection auth={props.claudeAuth} keyTest={props.keyTest} onClearKeyTest={props.onClearKeyTest} connected={props.connected} send={props.send} />

        <TrustSection list={props.trustList} connected={props.connected} send={props.send} />

        <RemoteSection connected={props.connected} send={props.send} />

        <section aria-labelledby="set-eng" className="field">
          <div className="row">
            <h3 id="set-eng">{tx("المحرّكات", "Engines")}</h3>
            <button type="button" className="btn small push" disabled={props.checking} onClick={props.onRecheck}>
              {props.checking ? tx("جارٍ الفحص…", "Checking…") : tx("إعادة الفحص", "Check again")}
            </button>
          </div>
          <EngineCards engines={props.engines} inSettings />
        </section>

        <AcpAgentsSection state={props.acpAgents ?? null} connected={props.connected} send={props.send} />

        <section aria-labelledby="set-handoff" className="field">
          <h3 id="set-handoff">{tx("تبديل المحرّك", "Switching engines")}</h3>
          <label className="check-row">
            <input type="checkbox" checked={props.preferences?.handoff ?? true} disabled={!props.connected || !props.preferences} onChange={(e) => props.send({ type: "set-preference", key: "handoff", value: e.target.checked })} />
            {tx("انقل سياق المحادثة للمحرّك الجديد (المهمة والخطة والتعديلات والأوامر والرسائل، بدون مخرجات الأدوات)", "Pass the conversation context to the new engine (task, plan, edits, commands and messages, without tool output)")}
          </label>
        </section>

        <ClaudeExtrasSection preferences={props.preferences} connected={props.connected} send={props.send} />

        <DelegationSection preferences={props.preferences} connected={props.connected} send={props.send} />

        <AgentProjectsSection preferences={props.preferences} connected={props.connected} send={props.send} />
        <AutoCompactSection preferences={props.preferences} connected={props.connected} send={props.send} />
        <LargeReadsSection preferences={props.preferences} connected={props.connected} send={props.send} />
        <OutputStyleSection preferences={props.preferences} connected={props.connected} send={props.send} />

        <EngineChoiceSection preferences={props.preferences} engines={props.readyEngines ?? []} connected={props.connected} send={props.send} />

        <UpdatesSection info={props.updates ?? null} connected={props.connected} send={props.send} onOpenPanel={props.onOpenUpdate ?? (() => {})} />

        <section aria-labelledby="set-cost" className="field">
          <h3 id="set-cost">{tx("التكلفة", "Cost")}</h3>
          <TotalCost sessions={props.sessions} />
        </section>
      </div>
    </Modal>
  );
}

/** نسخ سكلز المستخدم ووكلائه وأوامره وCLAUDE.md من Claude Code لمجلد Claude الخاص بـ Kecode (باتجاه واحد) */
export function ClaudeExtrasSection(props: { preferences?: Preferences | null; connected: boolean; send: (cmd: ClientCommand) => void }) {
  const p = props.preferences;
  return (
    <section aria-labelledby="set-claude-extras" className="field">
      <h3 id="set-claude-extras">{tx("سكلز Claude ووكلاؤه", "Claude skills and agents")}</h3>
      <label className="check-row">
        <input type="checkbox" checked={p?.shareClaudeExtras ?? true} disabled={!props.connected || !p} onChange={(e) => props.send({ type: "set-preference", key: "shareClaudeExtras", value: e.target.checked })} />
        {tx("استخدم سكلزي ووكلائي وأوامري وCLAUDE.md من مجلد ~/.claude", "Use my skills, agents, commands and CLAUDE.md from ~/.claude")}
      </label>
      <p className="muted small-text">{tx("Kecode ينسخها عند كل تشغيل لـ Claude وما يعدّل الأصل، واللي تحذفه من الأصل ينحذف من النسخة. الإعدادات العامة (قواعد السماح وhooks) وخوادم MCP والإضافات ما تنتقل.", "Kecode copies them each time Claude starts and never changes the originals. What you delete there is removed from the copy. Global settings (allow rules and hooks), MCP servers and plugins are not carried over.")}</p>
    </section>
  );
}

/** هل وكيل الجلسة يقدر يقرأ قائمة المشاريع ومهامها (أداة list_projects) */
export function AgentProjectsSection(props: { preferences?: Preferences | null; connected: boolean; send: (cmd: ClientCommand) => void }) {
  const p = props.preferences;
  return (
    <section aria-labelledby="set-agent-projects" className="field">
      <h3 id="set-agent-projects">{tx("الوكيل ومشاريعك", "The agent and your projects")}</h3>
      <label className="check-row">
        <input type="checkbox" checked={p?.agentListsProjects ?? true} disabled={!props.connected || !p} onChange={(e) => props.send({ type: "set-preference", key: "agentListsProjects", value: e.target.checked })} />
        {tx("الوكيل يقدر يشوف قائمة مشاريعك ومهامها (قراءة بس)", "The agent can see the list of your projects and their tasks (read-only)")}
      </label>
      <p className="muted small-text">{tx("لما يستخدمها، توصل أسماء المشاريع ومساراتها وعناوين مهامها للمحرّك اللي تكلمه. نص محادثاتك ما ينرسل معها.", "When it uses the list, project names, folder paths and task titles go to the engine you are chatting with. What was said in your chats is not included.")}</p>
      <label className="check-row">
        <input type="checkbox" checked={p?.agentApp ?? true} disabled={!props.connected || !p} onChange={(e) => props.send({ type: "set-preference", key: "agentApp", value: e.target.checked })} />
        {tx("الوكيل يقدر يدير التطبيق لما تطلب منه: المهام والمواعيد والمشاريع والمحادثات", "The agent can manage the app when you ask: tasks, schedules, projects and chats")}
      </label>
      <p className="muted small-text">{tx("الحذف يطلع لك فيه بطاقة موافقة دايماً، حتى في الوصول الكامل. وما يقدر يغيّر الصلاحيات أو المفاتيح أو تسجيل الدخول. ينطبق من تشغيل المحرّك الجاي.", "Deleting always asks you with a card, even with full access. It can't change permissions, keys or sign-ins. Applies from the next engine start.")}</p>
      <label className="check-row">
        <input type="checkbox" checked={p?.agentChats ?? true} disabled={!props.connected || !p} onChange={(e) => props.send({ type: "set-preference", key: "agentChats", value: e.target.checked })} />
        {tx("الوكيل يقدر يقرأ محادثات نفس المشروع ويراسل وكلاءها", "The agent can read other chats of the same project and message their agents")}
      </label>
      <p className="muted small-text">{tx("آخر الرسائل في المحادثة الثانية توصل للمحرّك اللي تكلمه، بدون سؤال. إرسال رسالة لها يحتاج موافقتك، إلا في الوصول الكامل. ينطبق من تشغيل المحرّك الجاي.", "The latest messages of the other chat go to the engine you are chatting with, without asking. Sending a message there needs your approval, except in full access. Applies the next time the engine starts.")}</p>
    </section>
  );
}

/** الضغط التلقائي لسياق المحادثة */
export function AutoCompactSection(props: { preferences?: Preferences | null; connected: boolean; send: (cmd: ClientCommand) => void }) {
  const p = props.preferences;
  return (
    <section aria-labelledby="set-auto-compact" className="field">
      <h3 id="set-auto-compact">{tx("سياق المحادثة", "Chat context")}</h3>
      <label className="check-row">
        <input type="checkbox" checked={p?.autoCompact ?? true} disabled={!props.connected || !p} onChange={(e) => props.send({ type: "set-preference", key: "autoCompact", value: e.target.checked })} />
        {tx("اضغط السياق تلقائياً لما يقرب من حد النموذج", "Compact the context automatically when it gets close to the model's limit")}
      </label>
      <p className="muted small-text">{tx("الوكيل يلخّص المحادثة ويكمل من الملخّص، ويطلع لك سطر في المحادثة. رسائلك تبقى مكانها، بس الوكيل ممكن ينسى تفاصيل قديمة. لو طفّيته، المحرّك نفسه ممكن يضغط لما يمتلي السياق.", "The agent summarizes the chat and continues from the summary, and a line appears in the chat. Your messages stay, but the agent may forget older details. If you turn this off, the engine itself may still compact when the context is full.")}</p>
    </section>
  );
}

/** تنبيه لما الوكيل يقرأ ملفاً كبيراً كامل، وتوجيه له يقرأ اللي يحتاجه بس */
export function LargeReadsSection(props: { preferences?: Preferences | null; connected: boolean; send: (cmd: ClientCommand) => void }) {
  const p = props.preferences;
  return (
    <section aria-labelledby="set-large-reads" className="field">
      <h3 id="set-large-reads">{tx("الملفات الكبيرة", "Large files")}</h3>
      <label className="check-row">
        <input type="checkbox" checked={p?.warnLargeReads ?? true} disabled={!props.connected || !p} onChange={(e) => props.send({ type: "set-preference", key: "warnLargeReads", value: e.target.checked })} />
        {tx("نبّهني لما الوكيل يقرأ ملفاً أكبر من 50KB كامل، واطلب منه يقرأ الجزء اللي يحتاجه", "Tell me when the agent reads a whole file larger than 50 KB, and ask it to read only the part it needs")}
      </label>
      <p className="muted small-text">{tx("محتوى الملف ينرسل للمحرّك مع كل خطوة بعد قراءته، فالملفات الكبيرة تستهلك من اشتراكك بسرعة. الطلب من الوكيل يطبّق من تشغيل المحرّك الجاي.", "A file's content is sent to the engine with every step after it is read, so large files use up your plan quickly. The request to the agent applies the next time the engine starts.")}</p>
    </section>
  );
}

/** التفويض بين المحرّكات: هل وكيل الجلسة يقدر يطلب تفويض (أداة kecode_delegate)، ومهلة الوكيل الفرعي */
export function DelegationSection(props: { preferences?: Preferences | null; connected: boolean; send: (cmd: ClientCommand) => void }) {
  const p = props.preferences;
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? String(p?.delegationTimeoutMin ?? DEFAULT_PREFERENCES.delegationTimeoutMin);
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= DELEGATION_TIMEOUT_RANGE.min && n <= DELEGATION_TIMEOUT_RANGE.max;
  const commit = () => {
    if (draft === null) return;
    if (valid && n !== p?.delegationTimeoutMin) props.send({ type: "set-preference", key: "delegationTimeoutMin", value: n });
    if (valid) setDraft(null);
  };
  return (
    <section aria-labelledby="set-delegation" className="field">
      <h3 id="set-delegation">{tx("التفويض بين المحرّكات", "Delegating between engines")}</h3>
      <label className="check-row">
        <input type="checkbox" checked={p?.allowAgentDelegation ?? true} disabled={!props.connected || !p} onChange={(e) => props.send({ type: "set-preference", key: "allowAgentDelegation", value: e.target.checked })} />
        {tx("وكيل الجلسة يقدر يطلب تفويض مهمة لمحرّك ثاني (كل طلب يحتاج موافقتك)", "The session's agent can ask to delegate a task to another engine (each request needs your approval)")}
      </label>
      <label className="check-row">
        {tx("مهلة الوكيل الفرعي بالدقائق", "Sub-agent timeout in minutes")}
        <input
          type="number"
          inputMode="numeric"
          min={DELEGATION_TIMEOUT_RANGE.min}
          max={DELEGATION_TIMEOUT_RANGE.max}
          step={1}
          className="num-input"
          value={value}
          aria-invalid={!valid}
          disabled={!props.connected || !p}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
        />
      </label>
      {!valid && <p className="error-text" role="alert">{tx(`رقم صحيح من ${DELEGATION_TIMEOUT_RANGE.min} إلى ${DELEGATION_TIMEOUT_RANGE.max}.`, `A whole number from ${DELEGATION_TIMEOUT_RANGE.min} to ${DELEGATION_TIMEOUT_RANGE.max}.`)}</p>}
    </section>
  );
}
