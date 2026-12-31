import { useState, useSyncExternalStore } from "react";
import { ENGINE_SETUP_SCOPE, type ClientCommand, type EngineLoginState, type EngineStatus, type LoginEngine } from "@seework/shared";
import { Modal } from "./Modal";
import { TerminalView } from "./TerminalPanel";
import { terminalStore } from "./terminals";
import { canLoginInApp, commandUrls, engineSetupStore, IN_APP_LOGIN, setupActionFor, type SetupFlow } from "./engineSetupStore";
import { stateLabel } from "./EngineUi";
import { composerText as tx, serverText } from "./composerLocale";
import { EXTERNAL_REL, externalHref } from "./safeUrl";

const title = (f: Pick<SetupFlow, "action" | "label">) =>
  f.action === "install" ? tx(`تثبيت ${f.label}`, `Install ${f.label}`) : f.action === "login" ? tx(`تسجيل الدخول في ${f.label}`, `Sign in to ${f.label}`) : tx(`تحديث ${f.label}`, `Update ${f.label}`);

/** نتيجة التشغيل بعد إعادة الفحص */
export function setupResultText(f: SetupFlow): string {
  if (f.phase.kind !== "done") return "";
  const { code, state } = f.phase;
  if (code === 0 && state === "ready") return tx(`تم. ${f.label} جاهز الآن.`, `Done. ${f.label} is ready now.`);
  const ended = code === null ? tx("انتهى الأمر بدون رمز خروج", "The command ended without an exit code") : tx(`انتهى الأمر بالرمز ${code}`, `The command exited with code ${code}`);
  const now = state ? tx(`حالة ${f.label} بعد إعادة الفحص: ${stateLabel(state)}.`, `${f.label} after rechecking: ${stateLabel(state)}.`) : tx("تعذّرت إعادة الفحص.", "Rechecking failed.");
  // المثبّت نجح والأمر لسا مو موجود: غالباً أضافه للـ PATH في طرفية جديدة بس
  const path = code === 0 && f.action === "install" && state === "not-installed" ? tx(" إذا أضافه المثبّت إلى PATH، فأعد تشغيل SeeWork ثم أعد الفحص.", " If the installer added it to PATH, restart SeeWork and recheck.") : "";
  return `${ended}. ${now}${path}`;
}

/** نافذة التأكيد ثم الطرفية المستقلة ثم النتيجة؛ تنرسم مرة وحدة في App */
export function EngineSetupDialog({ send, statuses }: { send: (cmd: ClientCommand) => boolean; statuses?: readonly EngineStatus[] | undefined }) {
  useSyncExternalStore(engineSetupStore.subscribe, engineSetupStore.getVersion);
  useSyncExternalStore(terminalStore.subscribe, terminalStore.getVersion);
  const f = engineSetupStore.current;
  if (!f) return null;
  const { phase } = f;
  const terminalId = phase.kind === "running" || phase.kind === "rechecking" || phase.kind === "done" ? phase.terminalId : null;
  const entry = terminalId ? terminalStore.list(ENGINE_SETUP_SCOPE).find((t) => t.id === terminalId) : undefined;
  const running = phase.kind === "starting" || phase.kind === "running";

  const close = () => {
    // إغلاق النافذة والأمر شغّال يوقفه (ويقتل عملياته)؛ والنتيجة تنعرض لو رجع الحدث قبل الإغلاق
    if (phase.kind === "login" && phase.login.state === "waiting" && canLoginInApp(f.engine)) send({ type: "engine-login-cancel", engine: f.engine });
    else if (phase.kind === "running") {
      terminalStore.markClosing(phase.terminalId);
      send({ type: "terminal-close", terminalId: phase.terminalId });
    } else if (terminalId) terminalStore.remove(terminalId);
    engineSetupStore.dismiss();
  };

  if (phase.kind === "confirm")
    return <SetupConfirm flow={f} onRun={() => engineSetupStore.confirm(send)} onSignIn={canLoginInApp(f.engine) && f.action === "login" ? () => engineSetupStore.confirmInApp(send) : undefined} onCancel={close} />;
  if (phase.kind === "login" && canLoginInApp(f.engine)) return <InAppLogin flow={f} engine={f.engine} login={phase.login} send={send} onClose={close} />;

  // تثبّت ويحتاج دخولاً: الخطوة الجاية من نفس النافذة بدل ما يرجع المستخدم يدوّر عليها
  const status = statuses?.find((x) => x.engine === f.engine);
  const then = phase.kind === "done" && phase.state === "needs-login" && f.action !== "login" && status ? setupActionFor(status) : null;

  return (
    <Modal title={title(f)} onClose={close} className="engine-setup-modal">
      <div className="modal-body engine-setup">
        <p className="cmd-row">
          <code dir="ltr">{f.command}</code>
        </p>
        <div className="engine-setup-term" dir="ltr">
          {entry ? <TerminalView entry={entry} visible send={send} /> : <p className="muted" dir="auto">{phase.kind === "error" ? "" : tx("جارٍ فتح الطرفية…", "Opening terminal…")}</p>}
        </div>
        <p role="status" className={phase.kind === "error" ? "form-error" : "small-text"}>
          {phase.kind === "starting" && tx("جارٍ التشغيل…", "Starting…")}
          {phase.kind === "running" && tx("الأمر قيد التشغيل. تابع المطلوب في الطرفية (فتح المتصفح، رمز الجهاز…).", "The command is running. Follow any prompts in the terminal (browser sign-in, device code…).")}
          {phase.kind === "rechecking" && tx("انتهى الأمر. جارٍ إعادة فحص المحرّكات…", "The command finished. Rechecking engines…")}
          {phase.kind === "done" && setupResultText(f)}
          {phase.kind === "error" && (phase.message ? serverText(phase.message) : tx("الخادم غير متصل.", "The server isn't connected."))}
        </p>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn small" onClick={close}>
          {running ? tx("إيقاف وإغلاق", "Stop and close") : tx("إغلاق", "Close")}
        </button>
        {then?.action === "login" && (
          <button
            type="button"
            className="btn small primary"
            data-action="login"
            onClick={() => {
              close();
              engineSetupStore.ask({ engine: f.engine, label: f.label, ...then });
            }}
          >
            {tx("تسجيل الدخول", "Sign in")}
          </button>
        )}
      </footer>
    </Modal>
  );
}

/**
 * التأكيد: الأمر كاملاً كما هو، وروابط التحميل بوضوح. ما يشتغل شي إلا بضغطة «شغّل».
 * onSignIn = تسجيل دخول Claude أو Codex بدون طرفية (الخيار الأساسي)، والطرفية تبقى خياراً ثانياً
 */
export function SetupConfirm({ flow, onRun, onSignIn, onCancel }: { flow: SetupFlow; onRun: () => void; onSignIn?: () => void; onCancel: () => void }) {
  const urls = commandUrls(flow.command);
  return (
    <Modal title={title(flow)} onClose={onCancel}>
      <div className="modal-body engine-setup-confirm" role="alertdialog" aria-label={title(flow)}>
        <p className="small-text">
          {onSignIn
            ? tx(
                "سيشغّل SeeWork هذا الأمر على جهازك ويفتح المتصفح لتسجيل الدخول، وإذا أعطاك المتصفح رمزاً فالصقه هنا. يمكنك بدلاً من ذلك تشغيله في طرفية. لن يعمل شيء إلا عندما تضغط.",
                "SeeWork will run this command on your computer and open your browser to sign in; if the browser shows a code, you paste it here. You can run it in a terminal instead. Nothing runs until you press a button.",
              )
            : tx(
                "سيشغّل SeeWork هذا الأمر في طرفية على جهازك بصلاحياتك، ويمكنك متابعة مخرجاته والتفاعل معه. لن يعمل إلا عندما تضغط «شغّل».",
                "SeeWork will run this command in a terminal on your computer with your permissions; you can watch and interact with it. Nothing runs until you press “Run”.",
              )}
        </p>
        <pre className="engine-setup-command" dir="ltr">
          <code>{flow.command}</code>
        </pre>
        {urls.length > 0 && (
          <div className="engine-setup-urls" role="note">
            <strong>{tx("الأمر يحمّل سكربتاً من الإنترنت ويشغّله:", "This command downloads a script from the internet and runs it:")}</strong>
            <ul>
              {urls.map((u) => (
                <li key={u}>
                  <bdi dir="ltr" className="mono">{u}</bdi>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <footer className="modal-foot">
        {/* «إلغاء» أول عنصر ياخذ التركيز، فـ Enter ما يشغّل شي بالغلط */}
        <button type="button" className="btn small" onClick={onCancel}>
          {tx("إلغاء", "Cancel")}
        </button>
        {onSignIn ? (
          <>
            <button type="button" className="btn small" onClick={onRun}>
              {tx("شغّل في طرفية", "Run in a terminal")}
            </button>
            <button type="button" className="btn small primary" onClick={onSignIn}>
              {tx("سجّل الدخول في المتصفح", "Sign in with the browser")}
            </button>
          </>
        ) : (
          <button type="button" className="btn small primary" onClick={onRun}>
            {tx("شغّل", "Run")}
          </button>
        )}
      </footer>
    </Modal>
  );
}

/** تسجيل الدخول بدون طرفية: رابط احتياطي، وخانة للرمز (Claude بس: Codex يرجع للتطبيق تلقائياً)، ثم النتيجة */
export function InAppLogin({ flow, engine, login, send, onClose }: { flow: SetupFlow; engine: LoginEngine; login: EngineLoginState; send: (cmd: ClientCommand) => boolean; onClose: () => void }) {
  const [code, setCode] = useState("");
  const waiting = login.state === "waiting";
  const account = tx(...IN_APP_LOGIN[engine].account);
  return (
    <Modal title={title(flow)} onClose={onClose} className="engine-setup-modal">
      <div className="modal-body engine-login">
        {waiting && (
          <>
            <p className="small-text" role="status">
              {tx(`فُتح المتصفح. سجّل الدخول بـ${account} ثم عُد إلى هنا.`, `Your browser opened. Sign in with ${account}, then come back here.`)}{" "}
              {externalHref(login.url) && (
                <a href={externalHref(login.url)} target="_blank" rel={EXTERNAL_REL}>
                  {tx("لم يُفتح؟ افتح الرابط", "Didn't open? Open the link")}
                </a>
              )}
            </p>
            {IN_APP_LOGIN[engine].pastesCode && (
              <form
                className="row key-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim() && send({ type: "engine-login-code", engine, code: code.trim() })) setCode("");
                }}
              >
                <label htmlFor={`login-code-${engine}`} className="sr-only">
                  {tx("رمز تسجيل الدخول", "Sign-in code")}
                </label>
                <input
                  id={`login-code-${engine}`}
                  className="input mono grow"
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                  placeholder={tx("إذا أعطاك المتصفح رمزاً فالصقه هنا", "If the browser shows a code, paste it here")}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button type="submit" className="btn small" disabled={!code.trim()}>
                  {tx("إرسال الرمز", "Submit code")}
                </button>
              </form>
            )}
          </>
        )}
        {login.state === "done" && (
          <p className="small-text accent" role="status">
            {tx("تم تسجيل الدخول. ستستخدم الرسائل التالية هذا الحساب.", "Signed in. New messages will use this account.")}
          </p>
        )}
        {login.state === "cancelled" && (
          <p className="small-text" role="status">
            {tx("أُلغي تسجيل الدخول.", "Sign-in cancelled.")}
          </p>
        )}
        {login.state === "failed" && (
          <p className="form-error" role="alert">
            {serverText(login.message)}
          </p>
        )}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn small" onClick={onClose}>
          {waiting ? tx("إلغاء تسجيل الدخول", "Cancel sign-in") : tx("إغلاق", "Close")}
        </button>
      </footer>
    </Modal>
  );
}
