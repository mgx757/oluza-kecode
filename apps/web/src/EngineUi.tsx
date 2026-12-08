import { useEffect, useState } from "react";
import {
  ENGINES,
  type ClientCommand,
  type EngineLoginState,
  type EngineState,
  type EngineStatus,
  type LoginEngine,
} from "@kecode/shared";
import { EngineIcon } from "./icons";
import type { EnginesInfo } from "./useServer";
import { composerText as tx } from "./composerLocale";
import { EngineErrorMessage, engineErrorText } from "./EngineErrorMessage";
import { Modal } from "./Modal";

const STATE_LABELS: Record<EngineState, [string, string]> = {
  ready: ["متصل", "Connected"],
  "not-installed": ["غير مثبّت", "Not installed"],
  "needs-login": ["يحتاج تسجيل دخول", "Needs sign-in"],
  "needs-api-key": ["يحتاج مفتاح API", "Needs an API key"],
  unsupported: ["إصدار غير مدعوم", "Unsupported version"],
  unknown: ["غير معروف", "Unknown"],
  error: ["تعذّر الفحص", "Check failed"],
};

/** اسم حالة المحرّك بلغة الواجهة */
export const stateLabel = (state: EngineState) => tx(...STATE_LABELS[state]);

/** طلب فتح الإعدادات من أي مكان (بطاقات المحرّكات وقائمة المحرّك)؛ App يستمع له */
const OPEN_SETTINGS = "kecode:open-settings";
export const openSettings = () =>
  window.dispatchEvent(new Event(OPEN_SETTINGS));
export function onOpenSettingsRequest(fn: () => void): () => void {
  window.addEventListener(OPEN_SETTINGS, fn);
  return () => window.removeEventListener(OPEN_SETTINGS, fn);
}

/** زر «فتح الإعدادات» لحالة «يحتاج مفتاح API» */
export function OpenSettingsButton() {
  return (
    <button type="button" className="btn small" onClick={openSettings}>
      {tx("فتح الإعدادات", "Open settings")}
    </button>
  );
}

/** أمر الطرفية المناسب للحالة: التثبيت إذا غير مثبّت، وتسجيل الدخول إذا يحتاج أو غير معروف؛ settings = زر يفتح الإعدادات */
export function hintFor(
  s: EngineStatus,
): { title: string; command?: string; settings?: boolean } | null {
  if (s.state === "ready" || s.state === "error") return null;
  if (s.state === "needs-api-key")
    return {
      title: tx("أدخل مفتاح API في الإعدادات.", "Add an API key in Settings."),
      settings: true,
    };
  if (s.state === "not-installed")
    return {
      title: engineErrorText("missing_dependency"),
      command: s.installCommand,
    };
  if (s.state === "needs-login" && s.engine === "claude-code")
    return {
      title: tx(
        "سجّل الدخول إلى Claude من الإعدادات.",
        "Sign in to Claude from Settings.",
      ),
      settings: true,
    };
  if (s.state === "needs-login")
    return {
      title: tx(
        "سجّل الدخول من الطرفية ثم أعد الفحص.",
        "Sign in from the terminal, then recheck.",
      ),
      command: s.loginCommand,
    };
  if (s.state === "unsupported")
    return {
      title: engineErrorText("unsupported_version"),
      command: s.installCommand,
    };
  return {
    title: tx(
      "تعذّر تحديد حالة المحرّك.",
      "The engine status could not be determined.",
    ),
    command: s.loginCommand,
  };
}

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn small"
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
    >
      {done ? tx("تم النسخ", "Copied") : tx("نسخ", "Copy")}
    </button>
  );
}

/** بطاقات المحرّكات وحالتها (شاشة الترحيب والإعدادات)؛ inSettings = داخل الإعدادات نفسها، فما نعرض زر فتحها */
/** تسجيل الدخول من داخل Kecode: حالته لكل محرّك وطريقة إرسال الأوامر */
export type EngineSetup = {
  logins: Partial<Record<LoginEngine, EngineLoginState>>;
  send: (cmd: ClientCommand) => boolean;
  connected: boolean;
};

const LOGIN_ENGINES: readonly string[] = ["claude-code", "codex"];
/** المحرّك يقدر Kecode يسجّل دخوله: مثبّت، وClaude بطريقة تسجيل الدخول (مو المفتاح) */
const canLogin = (
  st: EngineStatus | undefined,
): st is EngineStatus & { engine: LoginEngine } =>
  !!st &&
  LOGIN_ENGINES.includes(st.engine) &&
  st.state !== "not-installed" &&
  st.state !== "unsupported" &&
  st.auth !== "apiKey";

export function EngineCards({
  engines,
  inSettings,
  setup,
}: {
  engines: EnginesInfo | null;
  inSettings?: boolean;
  setup?: EngineSetup;
}) {
  return (
    <div className="engine-cards">
      {ENGINES.map((e) => {
        const st = engines?.statuses.find((x) => x.engine === e.id);
        const login = setup && canLogin(st) ? st.engine : null;
        // زر تسجيل الدخول يغني عن تلميح «سجّل الدخول»
        const hint =
          st && !(login && st.state === "needs-login") ? hintFor(st) : null;
        const soon = !e.available;
        const ready = st?.state === "ready";
        return (
          <div key={e.id} className={`engine-card ${soon ? "soon" : ""}`}>
            <div className="engine-card-title">
              <EngineIcon engine={e.id} size={22} />
              <strong>{e.label}</strong>
            </div>
            <span className={`engine-state ${ready ? "ready" : ""}`}>
              <i aria-hidden="true" />
              {soon
                ? tx("قريباً", "Coming soon")
                : st
                  ? stateLabel(st.state)
                  : tx("جاري الفحص…", "Checking…")}
            </span>
            {st?.version && (
              <span className="mono muted" dir="ltr">
                {st.version}
              </span>
            )}
            {st?.state === "error" && !soon && (
              <div className="engine-hint" role="status">
                <EngineErrorMessage
                  message={st.message}
                  engine={e.id}
                  context={tx(
                    "تعذّر فحص المحرّك.",
                    "Couldn’t check the engine.",
                  )}
                />
              </div>
            )}
            {hint && !soon && (
              <div className="engine-hint">
                <span>{hint.title}</span>
                {hint.command && (
                  <div className="cmd-row">
                    <code dir="ltr">{hint.command}</code>
                    <CopyButton text={hint.command} />
                  </div>
                )}
                {hint.settings && !inSettings && <OpenSettingsButton />}
              </div>
            )}
            {login && setup && !soon && (
              <div className="engine-hint">
                <EngineLoginControls
                  engine={login}
                  login={setup.logins[login]}
                  send={setup.send}
                  connected={setup.connected}
                  signedIn={st?.state === "ready"}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * أزرار تسجيل دخول محرّك من داخل Kecode (claude auth login / codex login في الخادم): يفتح المتصفح،
 * ورابط احتياطي، وخانة للرمز (Claude بس: Codex يرجع للتطبيق تلقائياً)
 */
export function EngineLoginControls({
  engine,
  login,
  send,
  connected,
  signedIn,
}: {
  engine: LoginEngine;
  login?: EngineLoginState;
  send: (cmd: ClientCommand) => boolean;
  connected: boolean;
  signedIn: boolean;
}) {
  const [code, setCode] = useState("");
  const waiting = login?.state === "waiting";
  const offline = !connected;
  const account =
    engine === "codex"
      ? tx("حساب ChatGPT", "ChatGPT account")
      : tx("حسابك الشخصي (Pro أو Max)", "your personal account (Pro or Max)");
  return (
    <div className="engine-login">
      <div className="row">
        {waiting ? (
          <button
            type="button"
            className="btn small"
            disabled={offline}
            onClick={() => send({ type: "engine-login-cancel", engine })}
          >
            {tx("إلغاء تسجيل الدخول", "Cancel sign-in")}
          </button>
        ) : (
          <button
            type="button"
            className={`btn small ${signedIn ? "" : "primary"}`}
            disabled={offline}
            onClick={() => send({ type: "engine-login-start", engine })}
          >
            {signedIn
              ? tx("تسجيل الدخول بحساب آخر", "Sign in with another account")
              : tx("تسجيل الدخول", "Sign in")}
          </button>
        )}
      </div>
      {waiting && (
        <>
          <p className="muted small-text" role="status">
            {tx(
              `انفتح المتصفح. سجّل الدخول بـ${account} ثم ارجع هنا.`,
              `Your browser opened. Sign in with ${account}, then come back here.`,
            )}{" "}
            {login.url && (
              <a href={login.url} target="_blank" rel="noreferrer">
                {tx("ما انفتح؟ افتح الرابط", "Didn't open? Open the link")}
              </a>
            )}
          </p>
          {engine === "claude-code" && (
            <form
              className="row key-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  code.trim() &&
                  send({ type: "engine-login-code", engine, code: code.trim() })
                )
                  setCode("");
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
                placeholder={tx(
                  "لو أعطاك المتصفح رمزاً الصقه هنا",
                  "If the browser shows a code, paste it here",
                )}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <button
                type="submit"
                className="btn small"
                disabled={offline || !code.trim()}
              >
                {tx("إرسال الرمز", "Submit code")}
              </button>
            </form>
          )}
        </>
      )}
      {login?.state === "done" && (
        <p className="small-text accent" role="status">
          {tx(
            "تم تسجيل الدخول. الرسائل الجاية تستخدم هذا الحساب.",
            "Signed in. New messages will use this account.",
          )}
        </p>
      )}
      {login?.state === "failed" && (
        <p className="form-error" role="alert">
          {login.message}
        </p>
      )}
    </div>
  );
}

/** «تجهيز المحركات»: يفحص المحرّكات أول ما ينفتح، ولكل محرّك خطوته (أمر التثبيت أو تسجيل الدخول) */
export function EngineSetupDialog({
  engines,
  checking,
  setup,
  onRecheck,
  onClose,
}: {
  engines: EnginesInfo | null;
  checking: boolean;
  setup: EngineSetup;
  onRecheck: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (setup.connected) onRecheck();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const available = ENGINES.filter((e) => e.available);
  const ready = available.filter(
    (e) => engines?.statuses.find((x) => x.engine === e.id)?.state === "ready",
  ).length;
  return (
    <Modal
      title={tx("تجهيز المحركات", "Set up engines")}
      onClose={onClose}
      className="engine-setup"
    >
      <div className="modal-body">
        <p className="muted small-text">
          {tx(
            "نفحص المحركات على جهازك. المثبّت منها تقدر تسجّل دخوله من هنا مباشرة، وغير المثبّت انسخ أمر تثبيته وشغّله في الطرفية ثم أعد الفحص.",
            "We check the engines on your device. Sign in to installed ones right here; for missing ones, copy the install command, run it in a terminal, then check again.",
          )}
        </p>
        <div className="row">
          <span className="small-text" role="status">
            {checking
              ? tx("جارٍ الفحص…", "Checking…")
              : tx(
                  `الجاهز: ${ready} من ${available.length}`,
                  `Ready: ${ready} of ${available.length}`,
                )}
          </span>
          <button
            type="button"
            className="btn small push"
            disabled={checking || !setup.connected}
            onClick={onRecheck}
          >
            {checking
              ? tx("جارٍ الفحص…", "Checking…")
              : tx("إعادة الفحص", "Check again")}
          </button>
        </div>
        <EngineCards engines={engines} setup={setup} />
      </div>
    </Modal>
  );
}
